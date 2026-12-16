import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:xterm/xterm.dart';
import 'package:dartssh2/dartssh2.dart';

import 'connection.dart';
import 'hosts.dart';
import 'vault.dart';
import 'files.dart';
import 'assistant.dart';
import 'terminal_tools.dart';
import 'team.dart';
import 'team_page.dart';
import 'workspace.dart';
import 'dialogs.dart';
import 'session_tools.dart';

class Console extends StatefulWidget {
  final List<Hop> route;
  final Vault vault;
  final bool active, teamSession;
  final VoidCallback home, close;
  const Console(
    this.route,
    this.vault, {
    super.key,
    required this.active,
    this.teamSession = false,
    required this.home,
    required this.close,
  });
  @override
  State<Console> createState() => _ConsoleState();
}

class _ConsoleState extends State<Console> with WidgetsBindingObserver {
  LiveLink? sharing;
  SSHSession? channel;
  List<Json> participants = [];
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

  List<String> history = [], hints = [];
  bool remember = false;
  String prefix = '';
  String? cwd;
  bool pathsEnabled = false;
  final remotePaths = RemotePaths();
  final terminalController = TerminalController();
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

  String get historyKey =>
      'postern.history.${base64Url.encode(utf8.encode(jsonEncode([widget.vault.account?.workspaceId, host.key])))}';
  Future<void> readHistory() async {
    try {
      final cached = await widget.vault.storage.read(key: historyKey);
      if (cached != null && mounted) {
        setState(() {
          history = List<String>.from(jsonDecode(cached));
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
    if (!mounted || !connected) return;
    final text = line();
    if (prefix == text) return;
    prefix = text;
    final entries = widget.vault
        .items('snippets')
        .map((s) => s['command'] as String);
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
    if (remember && cmd.isNotEmpty) {
      history = {cmd, ...history}.take(300).toList();
      unawaited(
        widget.vault.storage
            .write(key: historyKey, value: jsonEncode(history))
            .catchError((_) {}),
      );
    }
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

  final terminal = Terminal(maxLines: 5000);
  final focus = FocusNode();
  Connection? connection;
  String status = '正在连接';
  bool connected = false;
  bool busy = true;
  Host get host => widget.route.last.host;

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
    readHistory();
    connect();
  }

  @override
  void didUpdateWidget(Console oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !oldWidget.active && connected) focus.requestFocus();
  }

  Future<bool> trust(Host host, String fingerprint) async {
    if (!mounted) return false;
    final allowed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('核对服务器指纹'),
        content: SingleChildScrollView(
          child: SelectableText(
            '${host.endpoint}\n\n$fingerprint\n\n请通过可信渠道核对。确认后将在本机记住此指纹。',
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
    final current = Connection();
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
      remotePaths.cancel();
      prefix = '';
      hints = [];
      cwd = null;
      pathsEnabled = false;
      sharing?.stop();
      terminal.onOutput = null;
      terminal.onResize = null;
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
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
    if (!mounted || text == null || text.isEmpty || !connected) return;
    final allowed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('粘贴到终端？'),
        content: SingleChildScrollView(child: Text(text)),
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
    if (mounted && connected && allowed == true) terminal.paste(text);
  }

  @override
  void dispose() {
    final previous = sharing;
    sharing = null;
    previous?.stop();
    connection?.close();
    connection = null;
    WidgetsBinding.instance.removeObserver(this);
    remotePaths.cancel();
    terminalController.clearSelection();
    terminalController.dispose();
    focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xff17191f),
      appBar: AppBar(
        leading: IconButton(
          tooltip: '返回主机',
          icon: const Icon(Icons.arrow_back),
          onPressed: widget.home,
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(host.name, maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(
              host.endpoint,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'SFTP 文件',
            icon: const Icon(Icons.folder_open),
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
                        ),
                      ),
                    );
                  },
          ),
          PopupMenuButton<String>(
            tooltip: '会话操作',
            itemBuilder: (_) => [
              PopupMenuItem(
                value: 'tools',
                enabled: connected,
                child: const Text('命令片段与端口转发'),
              ),
              const PopupMenuItem(value: 'search', child: Text('搜索终端输出')),
              if (!host.mosh)
                PopupMenuItem(
                  value: 'paths',
                  enabled: connected,
                  child: Text(pathsEnabled ? '关闭路径补全' : '开启 SFTP 路径补全'),
                ),
              if (terminalController.selection != null)
                const PopupMenuItem(value: 'selection', child: Text('分析选中内容')),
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
                const PopupMenuItem(value: 'roam', child: Text('重新绑定 Mosh 网络')),
              const PopupMenuItem(value: 'close', child: Text('断开连接')),
            ],
            onSelected: (value) async {
              if (value == 'close') {
                widget.close();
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
                final cmd = await showDialog<String>(
                  context: context,
                  builder: (ctx) => SimpleDialog(
                    title: const Text('历史命令'),
                    children: [
                      if (history.isEmpty) const Text('暂无命令'),
                      for (final row in history)
                        SimpleDialogOption(
                          onPressed: () => Navigator.pop(ctx, row),
                          child: Text(row),
                        ),
                    ],
                  ),
                );
                if (mounted && connected && cmd != null) terminal.paste(cmd);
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
                  builder: (_) => SessionTools(current, widget.vault, host),
                ),
              );
              if (mounted &&
                  connected &&
                  connection == current &&
                  text != null) {
                terminal.paste(text);
              }
            },
          ),
          IconButton(
            tooltip: '粘贴',
            icon: const Icon(Icons.content_paste),
            onPressed: connected ? paste : null,
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (sharing case final link?)
              Material(
                color: const Color(0xffefe8ff),
                child: Row(
                  children: [
                    const Padding(
                      padding: EdgeInsets.all(6),
                      child: Text('共享中', style: TextStyle(color: Colors.black)),
                    ),
                    Expanded(
                      child: DropdownButton<String>(
                        isExpanded: true,
                        value: link.control ?? '',
                        items: [
                          const DropdownMenuItem(
                            value: '',
                            child: Text('我来输入'),
                          ),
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
                      onPressed: () => link.stop(),
                      child: const Text('停止共享'),
                    ),
                  ],
                ),
              ),
            if (busy) const LinearProgressIndicator(),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 5),
                child: TerminalView(
                  terminal,
                  controller: terminalController,
                  focusNode: focus,
                  readOnly: !connected || sharing?.writable == false,
                  textStyle: const TerminalStyle(fontSize: 13),
                ),
              ),
            ),
            if (!connected)
              Padding(
                padding: const EdgeInsets.all(14),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        status,
                        style: const TextStyle(color: Colors.white),
                      ),
                    ),
                    if (!busy && !widget.teamSession)
                      FilledButton(
                        onPressed: connect,
                        child: const Text('重新连接'),
                      ),
                  ],
                ),
              ),
            if (connected && hints.isNotEmpty)
              SizedBox(
                height: 42,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    for (final hint in hints)
                      TextButton(
                        onPressed: () {
                          final text = line();
                          if (text.isNotEmpty && hint.startsWith(text)) {
                            terminal.paste(hint.substring(text.length));
                            setState(() => hints = []);
                          }
                        },
                        child: Text(
                          hint,
                          style: const TextStyle(color: Colors.lightBlueAccent),
                        ),
                      ),
                  ],
                ),
              ),
            if (connected)
              SizedBox(
                height: 50,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    for (final entry in {
                      'Esc': TerminalKey.escape,
                      'Tab': TerminalKey.tab,
                      'Ctrl+C': TerminalKey.keyC,
                      '↑': TerminalKey.arrowUp,
                      '↓': TerminalKey.arrowDown,
                      '←': TerminalKey.arrowLeft,
                      '→': TerminalKey.arrowRight,
                      'Enter': TerminalKey.enter,
                    }.entries)
                      TextButton(
                        onPressed: () {
                          terminal.keyInput(
                            entry.value,
                            ctrl: entry.key == 'Ctrl+C',
                          );
                          if (widget.active) focus.requestFocus();
                        },
                        child: Text(
                          entry.key,
                          style: const TextStyle(color: Colors.white),
                        ),
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
