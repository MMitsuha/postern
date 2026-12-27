import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dartssh2/dartssh2.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:xterm/xterm.dart';

import 'app_lock.dart';
import 'assistant.dart';
import 'connection.dart';
import 'continuity.dart';
import 'device_notes.dart';
import 'dialogs.dart';
import 'files.dart';
import 'hosts.dart';
import 'projects.dart';
import 'session_tools.dart';
import 'shortcut_editor.dart';
import 'shortcut_layout.dart';
import 'snippet.dart';
import 'team.dart';
import 'team_page.dart';
import 'terminal_gestures.dart';
import 'terminal_shortcuts.dart';
import 'terminal_tools.dart';
import 'theme.dart';
import 'tmux.dart';
import 'tmux_page.dart';
import 'vault.dart';
import 'workspace.dart';

// Obsidian Terminal Theme — matches Desktop `obsidian` preset
const _obsidianTerminalTheme = TerminalTheme(
  cursor: Color(0xFF2DD4BF),
  selection: Color(0x4014B8A6),
  foreground: Color(0xFFE6EDF3),
  background: Color(0xFF0E1117),
  black: Color(0xFF161B22),
  red: Color(0xFFF87171),
  green: Color(0xFF34D399),
  yellow: Color(0xFFFBBF24),
  blue: Color(0xFF60A5FA),
  magenta: Color(0xFFC084FC),
  cyan: Color(0xFF2DD4BF),
  white: Color(0xFFD1D5DB),
  brightBlack: Color(0xFF6B7280),
  brightRed: Color(0xFFFCA5A5),
  brightGreen: Color(0xFF6EE7B7),
  brightYellow: Color(0xFFFDE047),
  brightBlue: Color(0xFF93C5FD),
  brightMagenta: Color(0xFFD8B4FE),
  brightCyan: Color(0xFF5EEAD4),
  brightWhite: Color(0xFFF9FAFB),
  searchHitBackground: Color(0x66F59E0B),
  searchHitBackgroundCurrent: Color(0xCCF59E0B),
  searchHitForeground: Color(0xFF0E1117),
);

class _StickyModifierHandler implements TerminalInputHandler {
  final VoidCallback onChanged;
  bool ctrl = false;
  bool alt = false;

  _StickyModifierHandler(this.onChanged);

  void toggleCtrl() {
    ctrl = !ctrl;
    onChanged();
  }

  void toggleAlt() {
    alt = !alt;
    onChanged();
  }

  void clear() {
    if (!ctrl && !alt) return;
    ctrl = false;
    alt = false;
    onChanged();
  }

  void reset() {
    ctrl = false;
    alt = false;
  }

  @override
  String? call(TerminalKeyboardEvent event) {
    final useCtrl = event.ctrl || ctrl;
    final useAlt = event.alt || alt;
    final stickyActive = ctrl || alt;

    String? result;
    final key = event.key;
    final isAlpha =
        key.index >= TerminalKey.keyA.index &&
        key.index <= TerminalKey.keyZ.index;

    if (stickyActive && isAlpha) {
      final offset = key.index - TerminalKey.keyA.index;
      if (useCtrl && useAlt) {
        result = String.fromCharCodes([0x1b, offset + 1]);
      } else if (useCtrl) {
        result = String.fromCharCode(offset + 1);
      } else if (useAlt) {
        result = String.fromCharCodes([0x1b, (event.shift ? 65 : 97) + offset]);
      }
    }

    result ??= defaultInputHandler(
      stickyActive ? event.copyWith(ctrl: useCtrl, alt: useAlt) : event,
    );

    if (stickyActive && result != null) {
      ctrl = false;
      alt = false;
      onChanged();
    }
    return result;
  }
}

class Console extends StatefulWidget {
  final List<Hop> route;
  final Vault vault;
  final bool active, teamSession, visible;
  final String? alias, initialProjectId;
  final ShortcutPreferences? shortcuts;
  final VoidCallback home, close;
  const Console(
    this.route,
    this.vault, {
    super.key,
    required this.active,
    this.teamSession = false,
    this.visible = true,
    this.alias,
    this.initialProjectId,
    this.shortcuts,
    required this.home,
    required this.close,
  });
  @override
  State<Console> createState() => _ConsoleState();
}

class _ConsoleState extends State<Console> with WidgetsBindingObserver {
  static const _minFontSize = 11.0;
  static const _maxFontSize = 20.0;

  late final _StickyModifierHandler _modifiers = _StickyModifierHandler(() {
    if (mounted) setState(() {});
  });
  late final Terminal terminal = Terminal(
    maxLines: 5000,
    inputHandler: _modifiers,
  );
  final focus = FocusNode();
  final remotePaths = RemotePaths();
  final terminalController = TerminalController();
  Connection? connection;
  LiveLink? sharing;
  SSHSession? channel;
  SSHSession? _tmux;
  Terminal? _tmuxTerminal;
  String? _tmuxTarget;
  bool _entering = false;
  bool _openedProject = false;
  Terminal get _input => _tmuxTerminal ?? terminal;
  List<Json> participants = [];
  List<String> history = [], hints = [];
  bool remember = false;
  bool _skipHistory = false;
  bool _toolsCollapsed = false;
  double _pinchStart = 13;
  late final shortcuts =
      widget.shortcuts ??
      ShortcutPreferences(
        widget.vault,
        ShortcutPreferences.keyFor(
          widget.vault,
          host,
          team: widget.teamSession,
        ),
      );
  String prefix = '';
  String? cwd;
  bool pathsEnabled = false;
  String status = '正在连接';
  bool connected = false;
  bool busy = true;
  double fontSize = 13.0;

  Host get host => widget.route.last.host;

  SessionAccess? _sessionAccess() {
    final current = connection;
    final attached = _tmux;
    return SessionAccess.forSession(
      widget.vault,
      host,
      current,
      () =>
          mounted &&
          widget.visible &&
          connected &&
          !widget.teamSession &&
          sharing == null &&
          connection == current &&
          _tmux == attached,
    );
  }

  Future<void> _receive(DeviceNotes notes) async {
    await notes.receive(
      context,
      insert: (text) {
        _skipHistory = true;
        terminal.paste(text);
        if (widget.active) focus.requestFocus();
      },
      attach: (name, current) => _enterTmux(
        _tmuxClient(notes.session.connection, claimCurrent: current),
        name,
      ),
    );
  }

  Future<void> _openProjects(
    SessionAccess session, {
    String? initialProjectId,
  }) async {
    if (!session.available ||
        ModalRoute.isCurrentOf(context) != true ||
        AppLock.of(context)?.locked == true) {
      return;
    }
    final choice = await Navigator.push<ProjectChoice>(
      context,
      MaterialPageRoute(
        builder: (_) => ProjectsPage(
          session.vault,
          session.account,
          session: session,
          cwd: cwd,
          initialProjectId: initialProjectId,
          bracketedPaste: () => terminal.bracketedPasteMode,
        ),
      ),
    );
    if (!mounted || choice == null) return;
    final command = choice.command;
    if (command == null ||
        !session.available ||
        !choice.foreground.active ||
        ModalRoute.isCurrentOf(context) != true ||
        !matchesHost(host, hostRef(choice.host))) {
      return;
    }
    final issue = snippetIssue(
      command,
      bracketedPaste: terminal.bracketedPasteMode,
    );
    if (issue != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(issue)));
      return;
    }
    _skipHistory = true;
    terminal.paste(command);
    if (widget.active) focus.requestFocus();
  }

  TmuxClient _tmuxClient(Connection client, {bool Function()? claimCurrent}) {
    final account = widget.vault.account;
    final foreground = ForegroundAction(context);
    return client.tmux(
      host,
      () =>
          mounted &&
          widget.visible &&
          connected &&
          !widget.teamSession &&
          sharing == null &&
          connection == client &&
          identical(widget.vault.account, account) &&
          foreground.active &&
          (claimCurrent?.call() ?? true),
    );
  }

  void _detach({bool interrupted = false}) {
    final session = _tmux;
    _tmux = null;
    _tmuxTerminal?.onOutput = null;
    _tmuxTerminal?.onResize = null;
    _tmuxTerminal = null;
    if (!interrupted) _tmuxTarget = null;
    if (session != null) {
      detachTmux(session);
      terminalController.clearSelection();
      _modifiers.reset();
      focus.unfocus();
    }
  }

  Future<void> _enterTmux(TmuxClient client, String name) async {
    if (_tmux != null || _entering || !mounted) return;
    setState(() => _entering = true);
    try {
      final session = await client.attach(name);
      if (!mounted || ModalRoute.isCurrentOf(context) != true) {
        detachTmux(session);
        return;
      }
      final view = Terminal(maxLines: 5000, inputHandler: _modifiers);
      _modifiers.reset();
      terminalController.clearSelection();
      remotePaths.cancel();
      setState(() {
        _tmuxTarget = name;
        _tmux = session;
        _tmuxTerminal = view;
      });
      view.onOutput = (data) {
        if (_tmux == session) session.write(utf8.encode(data));
      };
      view.onResize = session.resizeTerminal;
      void ended() {
        if (!mounted || _tmux != session) return;
        final code = session.exitCode;
        setState(() => _detach(interrupted: code == null));
        if (code != null && code != 0) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('无法进入 tmux 会话，请确认它仍然存在。')),
          );
        }
      }

      for (final stream in [session.stdout, session.stderr]) {
        stream
            .cast<List<int>>()
            .transform(const Utf8Decoder(allowMalformed: true))
            .listen((data) {
              if (_tmux == session) view.write(data);
            }, onError: (_) => ended());
      }
      session.done.then((_) => ended(), onError: (_) => ended());
      if (widget.active) focus.requestFocus();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              e is FormatException ? e.message : '无法进入 tmux 会话，请检查连接。',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _entering = false);
    }
  }

  Future<void> _chooseTmux({bool resume = false}) async {
    final current = connection;
    if (!mounted ||
        current == null ||
        !connected ||
        _entering ||
        widget.teamSession ||
        sharing != null ||
        _tmux != null ||
        !widget.visible ||
        ModalRoute.isCurrentOf(context) != true) {
      return;
    }
    if (resume) {
      final name = _tmuxTarget;
      if (name == null || AppLock.of(context)?.locked == true) return;
      final client = _tmuxClient(current);
      final accepted = await confirm(
        context,
        '恢复 tmux 会话？',
        '${host.endpoint}\n$name',
        '恢复',
      );
      if (!mounted || connection != current) return;
      setState(() => _tmuxTarget = null);
      if (accepted && ModalRoute.isCurrentOf(context) == true) {
        await _enterTmux(client, name);
      }
      return;
    }
    final account = widget.vault.account;
    final choice = await Navigator.push<TmuxChoice>(
      context,
      MaterialPageRoute(
        builder: (_) => TmuxPage(
          host,
          () => _tmuxClient(
            current,
            claimCurrent: () => identical(widget.vault.account, account),
          ),
        ),
      ),
    );
    if (mounted &&
        current == connection &&
        choice != null &&
        ModalRoute.isCurrentOf(context) == true) {
      await _enterTmux(choice.client, choice.name);
    }
  }

  Future<void> share() async {
    final ch = channel;
    if (ch == null) return;
    final selection =
        await Navigator.push<
          ({TeamClient api, Json group, List<String> guests})
        >(
          context,
          MaterialPageRoute(
            builder: (_) => TeamPage(widget.vault, sharing: true),
          ),
        );
    if (selection == null || !mounted || ch != channel || !connected) return;
    try {
      final link = await LiveLink.start(
        selection.api,
        selection.group,
        selection.guests,
        (data) {
          if (mounted && ch == channel) ch.write(utf8.encode(data));
        },
        () {
          if (mounted) setState(() {});
        },
        (reason) {
          if (mounted && sharing != null) {
            setState(() => sharing = null);
            ScaffoldMessenger.of(context)
                .showSnackBar(SnackBar(content: Text(reason)));
          }
        },
      );
      if (!mounted || ch != channel) {
        link.stop();
        return;
      }
      participants = List<Json>.from(selection.group['members'])
          .where((m) => selection.guests.contains(m['key']))
          .toList();
      setState(() => sharing = link);
      link.cols = terminal.viewWidth;
      link.rows = terminal.viewHeight;
      await link.connect();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('共享失败，请刷新团队或重新登录。')));
      }
    }
  }

  Future<void> assistant([String? selected]) async {
    final current = connection;
    final result = await Navigator.push<String>(
      context,
      MaterialPageRoute(
        builder: (_) => AssistantPage(widget.vault, selection: selected),
      ),
    );
    if (mounted && current == connection && connected && result != null) {
      terminal.paste(result);
    }
  }

  Future<void> search() async {
    final lines = terminal.buffer.getText().split('\n');
    final selected = await Navigator.push<String>(
      context,
      MaterialPageRoute(builder: (_) => OutputSearch(lines)),
    );
    if (mounted && selected != null) await assistant(selected);
  }

  late final historyKey =
      'postern.history.${base64Url.encode(utf8.encode(jsonEncode([widget.vault.account?.workspaceId, host.key])))}';

  Future<void> readHistory() async {
    try {
      final cached = await widget.vault.storage.read(key: historyKey);
      if (cached != null && mounted) {
        setState(() {
          history = List<String>.from(jsonDecode(cached))
              .where((command) => !hasSnippetVariables(command))
              .toList();
          remember = true;
        });
      }
    } catch (_) {}
  }

  String line() {
    if (terminal.isUsingAltBuffer) return '';
    final b = terminal.buffer, row = b.lines[b.absoluteCursorY];
    if (row.getText(b.cursorX).trim().isNotEmpty) return '';
    return shellCommand(row.getText(0, b.cursorX));
  }

  void updateHints() {
    if (!mounted || !connected || _tmux != null) return;
    final text = line();
    if (prefix == text) return;
    prefix = text;
    final entries = widget.vault
        .items('snippets')
        .map((s) => s['command'] as String)
        .where((command) => !hasSnippetVariables(command));
    final next = text.isEmpty ? <String>[] : complete(text, history, entries);
    if (next.isNotEmpty || hints.isNotEmpty) setState(() => hints = next);
    final current = connection;
    if (pathsEnabled &&
        current != null &&
        !host.mosh &&
        sharing?.writable != false) {
      remotePaths.request(PathQuery.parse(text, cwd), current.sftp, (paths) {
        if (mounted &&
            current == connection &&
            prefix == text &&
            line() == text) {
          setState(() => hints = {...paths, ...next}.take(8).toList());
        }
      });
    } else {
      remotePaths.cancel();
    }
  }

  void record(String data) {
    if (data != '\r' && data != '\n') return;
    final cmd = line();
    if (!_skipHistory &&
        remember &&
        cmd.isNotEmpty &&
        !hasSnippetVariables(cmd)) {
      history = {cmd, ...history}.take(300).toList();
      unawaited(
        widget.vault.storage
            .write(key: historyKey, value: jsonEncode(history))
            .catchError((_) {}),
      );
    }
    _skipHistory = false;
    remotePaths.cancel();
    prefix = '';
    if (hints.isNotEmpty) setState(() => hints = []);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      sharing?.stop();
    }
    if (state == AppLifecycleState.resumed) {
      unawaited(connection?.mosh?.rehome().catchError((_) {}));
    }
  }

  Future<String?> askProxy(String user) async {
    String secret = '';
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('代理认证 · $user'),
        content: TextField(
          obscureText: true,
          autofocus: true,
          onChanged: (s) => secret = s,
          decoration: const InputDecoration(
            labelText: '本次代理密码',
            helperText: '代理认证本身未加密',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, secret),
            child: const Text('连接'),
          ),
        ],
      ),
    );
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    terminal.onPrivateOSC = (code, args) {
      if (code == '7') {
        cwd = shellDirectory(args);
        prefix = '';
        remotePaths.cancel();
      }
    };
    shortcuts.addListener(_modifiers.clear);
    unawaited(shortcuts.load().catchError((_) {}));
    readHistory();
    connect();
  }

  @override
  void didUpdateWidget(Console oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !oldWidget.active && connected) focus.requestFocus();
  }

  Future<void> _editShortcuts() async {
    final current = connection;
    final refocus = focus.hasFocus;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(builder: (_) => ShortcutEditor(shortcuts, host.name)),
    );
    if (!mounted) return;
    if (refocus && current == connection && widget.visible && connected) {
      focus.requestFocus();
    }
  }

  void _toggleTools() {
    setState(() {
      _toolsCollapsed = !_toolsCollapsed;
      if (_toolsCollapsed) _modifiers.reset();
    });
  }

  void _press(ShortcutKey shortcut) {
    if (!connected || !widget.visible || sharing?.writable == false) return;
    if (shortcut == ShortcutKey.ctrl) {
      _modifiers.toggleCtrl();
    } else if (shortcut == ShortcutKey.alt) {
      _modifiers.toggleAlt();
    } else if (shortcut.key case final key?) {
      if (shortcut.control) _modifiers.clear();
      _input.keyInput(key, ctrl: shortcut.control);
    } else {
      _sendSymbol(shortcut.label);
    }
    if (widget.active) focus.requestFocus();
  }

  void _adjustFontSize(double delta) {
    final next = (fontSize + delta).clamp(_minFontSize, _maxFontSize);
    if (next == fontSize) return;
    setState(() => fontSize = next);
  }

  void _sendSymbol(String symbol) {
    final terminal = _input;
    if (_modifiers.ctrl) {
      if (symbol == '_' || symbol == '/') {
        terminal.textInput('\x1f');
      } else if (RegExp(r'^[a-zA-Z]$').hasMatch(symbol)) {
        terminal.textInput(
          String.fromCharCode(symbol.toUpperCase().codeUnitAt(0) - 64),
        );
      } else {
        terminal.textInput(symbol);
      }
      _modifiers.clear();
    } else if (_modifiers.alt) {
      terminal.textInput('\x1b$symbol');
      _modifiers.clear();
    } else {
      terminal.textInput(symbol);
    }
  }

  Future<bool> trust(Host host, String fingerprint) async {
    if (!mounted) return false;
    final c = PosternColors.of(context);
    final allowed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('核对服务器指纹'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                host.endpoint,
                style: PosternTheme.monoStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: c.textPrimary,
                ),
              ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: c.elevated,
                  borderRadius: const BorderRadius.all(Radius.circular(10)),
                  border: Border.all(color: c.border),
                ),
                child: SelectableText(
                  fingerprint,
                  style: PosternTheme.monoStyle(
                    fontSize: 12.5,
                    color: c.accentText,
                  ),
                ),
              ),
              const SizedBox(height: 12),
              const Text('请通过可信渠道核对。确认后将在本机记住此指纹。'),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('信任并连接'),
          ),
        ],
      ),
    );
    if (!mounted || allowed != true) return false;
    await widget.vault.save(widget.vault.hosts, {
      ...widget.vault.pins,
      host.pinKey: fingerprint,
    });
    return true;
  }

  Future<void> connect() async {
    final current = Connection(personal: !widget.teamSession);
    connection = current;
    if (!busy) {
      setState(() {
        busy = true;
        status = '正在重连';
      });
    }
    void finish(String message) {
      if (!mounted || connection != current) return;
      connection = null;
      channel = null;
      _detach(interrupted: true);
      remotePaths.cancel();
      prefix = '';
      hints = [];
      cwd = null;
      pathsEnabled = false;
      sharing?.stop();
      terminal.onOutput = null;
      terminal.onResize = null;
      _modifiers.reset();
      _skipHistory = false;
      current.close();
      setState(() {
        connected = false;
        busy = false;
        status = message;
      });
    }

    try {
      final proxy = widget.route.first.host.proxy;
      if (proxy != null && proxy['user'] != '') {
        await WidgetsBinding.instance.endOfFrame;
        if (!mounted) return;
        final password = await askProxy(proxy['user']);
        if (password == null || password.isEmpty) {
          finish('已取消代理连接');
          return;
        }
        current.proxyPassword = password;
      }
      if (host.mosh) {
        final m = await current.openMosh(
          widget.route,
          (h) => widget.vault.pins[h.pinKey],
          widget.vault.allowsPin,
          trust,
        );
        if (!mounted || connection != current) {
          current.close();
          return;
        }
        terminal.onOutput = (data) {
          record(data);
          m.send(utf8.encode(data));
        };
        terminal.onResize = (w, h, _, _) => m.resize(w, h);
        m.resize(terminal.viewWidth, terminal.viewHeight);
        m.stdout.transform(const Utf8Decoder(allowMalformed: true)).listen((
          text,
        ) {
          if (connection == current) {
            terminal.write(text);
            updateHints();
          }
        });
        m.errors.listen((_) {
          if (mounted && connection == current) {
            setState(() => status = 'Mosh 网络波动');
          }
        });
        setState(() {
          busy = false;
          connected = true;
          status = 'Mosh';
        });
        if (widget.active) focus.requestFocus();
        await m.done;
        finish('Mosh 会话结束');
        return;
      }
      final shell = await current.openRoute(
        widget.route,
        (h) => widget.vault.pins[h.pinKey],
        widget.vault.allowsPin,
        trust,
      );
      if (!mounted || connection != current) {
        current.close();
        return;
      }
      channel = shell;
      terminal.onOutput = (data) {
        if (sharing?.writable == false) return;
        record(data);
        shell.write(utf8.encode(data));
      };
      terminal.onResize = (w, h, pw, ph) {
        sharing?.cols = w;
        sharing?.rows = h;
        shell.resizeTerminal(w, h, pw, ph);
      };
      shell.resizeTerminal(terminal.viewWidth, terminal.viewHeight);
      for (final source in [shell.stdout, shell.stderr]) {
        source
            .cast<List<int>>()
            .transform(const Utf8Decoder(allowMalformed: true))
            .listen((data) {
              if (connection == current) {
                terminal.write(data);
                sharing?.enqueue(data);
                updateHints();
              }
            }, onError: (_) => finish('连接已中断'));
      }
      setState(() {
        connected = true;
        busy = false;
        status = '已连接';
      });
      if (widget.active) focus.requestFocus();
      if (_tmuxTarget != null) {
        unawaited(_chooseTmux(resume: true));
      } else if (!_openedProject && widget.initialProjectId != null) {
        _openedProject = true;
        final session = _sessionAccess();
        if (session != null) {
          unawaited(
            _openProjects(session, initialProjectId: widget.initialProjectId),
          );
        }
      }
      await shell.done;
      finish('连接已关闭');
    } catch (e) {
      finish(switch (e) {
        PinMismatch() => '服务器指纹已变化，已阻止连接。请向管理员核实。',
        TrustRejected() => '未能确认服务器指纹',
        TimeoutException() => '连接超时',
        SocketException() => '网络连接失败，请检查地址和端口',
        SSHAuthFailError() => '身份验证失败，请检查用户名和凭据',
        _ =>
          host.mosh
              ? '请检查远端 mosh-server、UTF-8 环境和 UDP 端口。'
              : '无法建立终端，请检查服务器和登录凭据',
      });
    }
  }

  Future<bool> confirmHistory() async =>
      await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('开启本机命令历史？'),
          content: const Text('在安全存储中保存最近 300 条已回显的命令。敏感信息过滤可能遗漏。'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('开启'),
            ),
          ],
        ),
      ) ??
      false;

  Future<void> paste() async {
    final current = connection;
    final terminal = _input;
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
    if (!mounted ||
        text == null ||
        text.isEmpty ||
        !connected ||
        current != connection) {
      return;
    }
    final c = PosternColors.of(context);
    final allowed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('粘贴到终端？'),
        content: SingleChildScrollView(
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: c.elevated,
              borderRadius: const BorderRadius.all(Radius.circular(10)),
              border: Border.all(color: c.border),
            ),
            child: Text(
              text,
              style: PosternTheme.monoStyle(
                fontSize: 12.5,
                color: c.textPrimary,
              ),
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('粘贴'),
          ),
        ],
      ),
    );
    if (mounted &&
        connected &&
        current == connection &&
        terminal == _input &&
        allowed == true) {
      terminal.paste(text);
    }
  }

  @override
  void dispose() {
    final previous = sharing;
    sharing = null;
    previous?.stop();
    _detach();
    connection?.close();
    connection = null;
    WidgetsBinding.instance.removeObserver(this);
    remotePaths.cancel();
    terminalController.clearSelection();
    terminalController.dispose();
    shortcuts.removeListener(_modifiers.clear);
    if (widget.shortcuts == null) shortcuts.dispose();
    focus.dispose();
    super.dispose();
  }

  Widget _buildHintsBar() {
    const dark = PosternColors.dark;
    return Container(
      height: 40,
      decoration: BoxDecoration(
        color: dark.rail,
        border: Border(top: BorderSide(color: dark.borderSubtle)),
      ),
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
        children: [
          for (final hint in hints)
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: Material(
                color: dark.accentSoft,
                shape: RoundedRectangleBorder(
                  borderRadius: const BorderRadius.all(Radius.circular(7)),
                  side: BorderSide(color: dark.accentBorder),
                ),
                child: InkWell(
                  borderRadius: const BorderRadius.all(Radius.circular(7)),
                  onTap: () {
                    final text = line();
                    if (text.isNotEmpty && hint.startsWith(text)) {
                      terminal.paste(hint.substring(text.length));
                      setState(() => hints = []);
                    }
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    child: Center(
                      child: Text(
                        hint,
                        style: PosternTheme.monoStyle(
                          fontSize: 12.5,
                          color: dark.accentText,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildVirtualKeyboard() {
    return ValueListenableBuilder(
      valueListenable: shortcuts,
      builder: (_, layouts, _) => TerminalShortcuts(
        key: ObjectKey(_tmux ?? connection),
        layouts: layouts,
        ctrl: _modifiers.ctrl,
        alt: _modifiers.alt,
        enabled: widget.visible && connected && sharing?.writable != false,
        onPress: _press,
        onEdit: _editShortcuts,
      ),
    );
  }

  Widget _buildSharingBar(LiveLink link) {
    const dark = PosternColors.dark;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: dark.elevated,
        border: Border(bottom: BorderSide(color: dark.accentBorder)),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: dark.accentSoft,
              borderRadius: const BorderRadius.all(Radius.circular(999)),
              border: Border.all(color: dark.accentBorder),
            ),
            child: Text(
              '共享中',
              style: TextStyle(
                color: dark.accentText,
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: DropdownButton<String>(
              isExpanded: true,
              isDense: true,
              underline: const SizedBox.shrink(),
              dropdownColor: dark.surface,
              iconEnabledColor: dark.textSecondary,
              style: TextStyle(color: dark.textPrimary, fontSize: 13.5),
              value: link.control ?? '',
              items: [
                const DropdownMenuItem(value: '', child: Text('我来输入')),
                for (final m in participants)
                  DropdownMenuItem(
                    value: m['key'] as String,
                    child: Text(m['username']),
                  ),
              ],
              onChanged: (k) async {
                if (k == null) return;
                if (k.isNotEmpty &&
                    !await confirm(
                      context,
                      '授予输入权？',
                      '对方可使用你的登录身份执行命令。',
                      '允许',
                    )) {
                  return;
                }
                try {
                  await link.handover(k.isEmpty ? null : k);
                } catch (_) {
                  link.stop('输入权变更失败，共享已结束。');
                }
              },
            ),
          ),
          TextButton(
            style: TextButton.styleFrom(foregroundColor: dark.danger),
            onPressed: () => link.stop(),
            child: const Text('停止共享'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    const dark = PosternColors.dark;
    final session = _sessionAccess();
    final notes = session == null ? null : DeviceNotes(session);
    final moshWarning = connected && status == 'Mosh 网络波动';
    final stateColor = moshWarning
        ? dark.warning
        : connected
        ? dark.success
        : busy
        ? dark.warning
        : dark.danger;
    final stateBg = moshWarning
        ? dark.warningSoft
        : connected
        ? dark.successSoft
        : busy
        ? dark.warningSoft
        : dark.dangerSoft;
    final stateLabel = moshWarning
        ? '网络波动'
        : connected
        ? (_tmux != null
              ? 'tmux'
              : host.mosh
              ? 'Mosh'
              : '已连接')
        : busy
        ? '连接中'
        : '已断开';

    return Scaffold(
      backgroundColor: dark.canvas,
      appBar: AppBar(
        backgroundColor: dark.rail,
        foregroundColor: dark.textPrimary,
        iconTheme: IconThemeData(color: dark.textSecondary, size: 22),
        actionsIconTheme: IconThemeData(color: dark.textSecondary, size: 20),
        shape: Border(bottom: BorderSide(color: dark.borderSubtle)),
        titleSpacing: 4,
        leading: IconButton(
          tooltip: '返回主机',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: widget.home,
        ),
        title: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onDoubleTap: _toggleTools,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 7,
                    height: 7,
                    decoration: BoxDecoration(
                      color: stateColor,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      _tmux != null ? _tmuxTarget! : widget.alias ?? host.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: dark.textPrimary,
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 1.5,
                    ),
                    decoration: BoxDecoration(
                      color: stateBg,
                      borderRadius: const BorderRadius.all(
                        Radius.circular(999),
                      ),
                    ),
                    child: Text(
                      stateLabel,
                      style: TextStyle(
                        color: stateColor,
                        fontSize: 10.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 1),
              Text(
                host.endpoint,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: PosternTheme.monoStyle(
                  fontSize: 11.5,
                  color: dark.textMuted,
                ),
              ),
            ],
          ),
        ),
        actions: [
          if (!_toolsCollapsed)
            IconButton(
              tooltip: 'SFTP 文件',
              visualDensity: VisualDensity.compact,
              icon: const Icon(Icons.folder_open_rounded),
              onPressed: !connected
                  ? null
                  : () {
                      final client = connection!;
                      Navigator.push(
                        context,
                        MaterialPageRoute<void>(
                          builder: (_) => RemoteFiles(
                            client,
                            host.name,
                            widget.vault.storage,
                            sendLocation: notes?.sendLocation,
                          ),
                        ),
                      );
                    },
            ),
          if (_tmux != null && notes != null)
            IconButton(
              tooltip: '发送 tmux 会话',
              icon: const Icon(Icons.send_outlined),
              onPressed: () => notes.sendTmux(context, _tmuxTarget!),
            ),
          if (_tmux != null)
            IconButton(
              tooltip: '分离 tmux',
              icon: const Icon(Icons.exit_to_app),
              onPressed: () => setState(() => _detach()),
            )
          else
            PopupMenuButton<String>(
              tooltip: '会话操作',
              enabled: !_entering,
              itemBuilder: (_) => [
                PopupMenuItem(
                  value: 'tools',
                  enabled: connected,
                  child: const Text('命令片段与端口转发'),
                ),
                if (!host.mosh && !widget.teamSession && sharing == null)
                  PopupMenuItem(
                    value: 'tmux',
                    enabled: connected,
                    child: const Text('tmux 会话'),
                  ),
                if (connected && _tmuxTarget != null && sharing == null)
                  const PopupMenuItem(
                    value: 'resume',
                    child: Text('恢复 tmux 会话'),
                  ),
                if (notes != null) ...[
                  const PopupMenuItem(value: 'receive', child: Text('接收接力')),
                  const PopupMenuItem(value: 'draft', child: Text('发送命令草稿')),
                  const PopupMenuItem(value: 'projects', child: Text('同步项目')),
                ],
                const PopupMenuItem(value: 'search', child: Text('搜索终端输出')),
                const PopupMenuItem(value: 'shortcuts', child: Text('快捷键布局')),
                PopupMenuItem(
                  value: 'toggle',
                  child: Text(_toolsCollapsed ? '展开工具栏' : '收起工具栏'),
                ),
                if (!host.mosh)
                  PopupMenuItem(
                    value: 'paths',
                    enabled: connected,
                    child: Text(pathsEnabled ? '关闭路径补全' : '开启 SFTP 路径补全'),
                  ),
                if (terminalController.selection != null)
                  const PopupMenuItem(
                    value: 'selection',
                    child: Text('分析选中内容'),
                  ),
                PopupMenuItem(
                  value: 'ai',
                  enabled: connected,
                  child: const Text('终端 AI'),
                ),
                PopupMenuItem(
                  value: 'history',
                  child: Text(remember ? '关闭并清除本机历史' : '开启本机历史'),
                ),
                if (remember)
                  const PopupMenuItem(value: 'commands', child: Text('历史命令')),
                if (widget.vault.account != null &&
                    !widget.teamSession &&
                    !host.mosh &&
                    sharing == null)
                  PopupMenuItem(
                    value: 'share',
                    enabled: connected,
                    child: const Text('共享终端'),
                  ),
                if (host.mosh)
                  const PopupMenuItem(
                    value: 'roam',
                    child: Text('重新绑定 Mosh 网络'),
                  ),
                PopupMenuItem(
                  value: 'font_up',
                  enabled: fontSize < _maxFontSize,
                  child: Text('增大字号（${fontSize.toInt()}pt）'),
                ),
                PopupMenuItem(
                  value: 'font_down',
                  enabled: fontSize > _minFontSize,
                  child: const Text('减小字号'),
                ),
                const PopupMenuItem(value: 'close', child: Text('断开连接')),
              ],
              onSelected: (value) async {
                if (value == 'projects') {
                  if (session != null) await _openProjects(session);
                  return;
                }
                if (value == 'receive' || value == 'draft') {
                  if (notes == null) return;
                  if (value == 'draft') {
                    await notes.sendCommand(context);
                  } else {
                    await _receive(notes);
                  }
                  return;
                }
                if (value == 'tmux' || value == 'resume') {
                  await _chooseTmux(resume: value == 'resume');
                  return;
                }
                if (value == 'close') {
                  widget.close();
                  return;
                }
                if (value == 'shortcuts') {
                  await _editShortcuts();
                  return;
                }
                if (value == 'toggle') {
                  _toggleTools();
                  return;
                }
                if (value == 'font_up') {
                  _adjustFontSize(1);
                  return;
                }
                if (value == 'font_down') {
                  _adjustFontSize(-1);
                  return;
                }
                if (value == 'share') {
                  await share();
                  return;
                }
                if (value == 'history') {
                  if (!remember && !await confirmHistory()) return;
                  final next = !remember;
                  await widget.vault.storage.write(
                    key: historyKey,
                    value: next ? '[]' : null,
                  );
                  if (mounted) {
                    setState(() {
                      history = [];
                      remember = next;
                      hints = [];
                    });
                  }
                  return;
                }
                if (value == 'commands') {
                  final current = connection;
                  final cmd = await showDialog<String>(
                    context: context,
                    builder: (ctx) => SimpleDialog(
                      title: const Text('历史命令'),
                      children: [
                        if (history.isEmpty)
                          const Padding(
                            padding: EdgeInsets.symmetric(
                              horizontal: 24,
                              vertical: 12,
                            ),
                            child: Text('暂无命令'),
                          ),
                        for (final row in history)
                          SimpleDialogOption(
                            onPressed: () => Navigator.pop(ctx, row),
                            child: Text(
                              row,
                              style: PosternTheme.monoStyle(fontSize: 13),
                            ),
                          ),
                      ],
                    ),
                  );
                  if (mounted &&
                      connected &&
                      current == connection &&
                      cmd != null) {
                    terminal.paste(cmd);
                  }
                  return;
                }
                if (value == 'roam') {
                  await connection?.mosh?.rehome();
                  return;
                }
                if (value == 'search') {
                  await search();
                  return;
                }
                if (value == 'paths') {
                  remotePaths.cancel();
                  setState(() {
                    pathsEnabled = !pathsEnabled;
                    prefix = '';
                    hints = [];
                  });
                  updateHints();
                  return;
                }
                if (value == 'selection') {
                  final selection = terminalController.selection;
                  if (selection != null) {
                    await assistant(terminal.buffer.getText(selection));
                  }
                  return;
                }
                if (value == 'ai') {
                  await assistant();
                  return;
                }
                final current = connection;
                if (current == null) return;
                final text = await Navigator.push<String>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => SessionTools(
                      current,
                      widget.vault,
                      host,
                      personal: !widget.teamSession && sharing == null,
                      bracketedPaste: () =>
                          connected &&
                          connection == current &&
                          terminal.bracketedPasteMode,
                    ),
                  ),
                );
                if (context.mounted &&
                    connected &&
                    connection == current &&
                    sharing?.writable != false &&
                    text != null) {
                  if (requiresMultilineConfirmation(text) &&
                      !terminal.bracketedPasteMode) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('终端已退出括号粘贴模式，未插入多行命令。')),
                    );
                    return;
                  }
                  // A rendered snippet may contain private parameter values.
                  _skipHistory = true;
                  terminal.paste(text);
                }
              },
            ),
          if (!_toolsCollapsed)
            IconButton(
              tooltip: '粘贴',
              visualDensity: VisualDensity.compact,
              icon: const Icon(Icons.content_paste_rounded),
              onPressed: connected ? paste : null,
            ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (sharing case final link?) _buildSharingBar(link),
            if (busy || _entering)
              LinearProgressIndicator(
                minHeight: 2,
                color: dark.accent,
                backgroundColor: dark.borderSubtle,
              ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                child: RawGestureDetector(
                  gestures: {
                    TerminalPinch:
                        GestureRecognizerFactoryWithHandlers<TerminalPinch>(
                          TerminalPinch.new,
                          (pinch) {
                            pinch.onStart = () => _pinchStart = fontSize;
                            pinch.onScale = (scale) => _adjustFontSize(
                              (_pinchStart * scale).roundToDouble() - fontSize,
                            );
                          },
                        ),
                  },
                  child: TerminalView(
                    _input,
                    key: ObjectKey(_input),
                    controller: terminalController,
                    focusNode: focus,
                    readOnly:
                        !connected || _entering || sharing?.writable == false,
                    theme: _obsidianTerminalTheme,
                    textStyle: TerminalStyle(fontSize: fontSize),
                  ),
                ),
              ),
            ),
            if (!connected)
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                decoration: BoxDecoration(
                  color: busy ? dark.rail : dark.dangerSoft,
                  border: Border(
                    top: BorderSide(
                      color: busy ? dark.border : dark.dangerBorder,
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      busy ? Icons.sync_rounded : Icons.wifi_off_rounded,
                      size: 18,
                      color: busy ? dark.warning : dark.danger,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        status,
                        style: TextStyle(
                          color: dark.textPrimary,
                          fontSize: 13.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                    if (!busy && !widget.teamSession) ...[
                      const SizedBox(width: 10),
                      FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: dark.primaryBg,
                          foregroundColor: dark.primaryFg,
                          minimumSize: const Size(0, 38),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 8,
                          ),
                        ),
                        onPressed: connect,
                        icon: const Icon(Icons.refresh_rounded, size: 17),
                        label: const Text('重新连接'),
                      ),
                    ],
                  ],
                ),
              ),
            if (connected && !_toolsCollapsed && !_entering) ...[
              if (_tmux == null && hints.isNotEmpty) _buildHintsBar(),
              _buildVirtualKeyboard(),
            ],
          ],
        ),
      ),
    );
  }
}
