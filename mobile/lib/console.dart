import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dartssh2/dartssh2.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:xterm/xterm.dart';

import 'connection.dart';
import 'hosts.dart';
import 'theme.dart';
import 'vault.dart';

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

const _devSymbols = <String>[
  '|',
  '~',
  '/',
  '-',
  '_',
  '&',
  '>',
  '<',
  r'$',
  '*',
  "'",
  '"',
];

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
        result = String.fromCharCodes([
          0x1b,
          (event.shift ? 65 : 97) + offset,
        ]);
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
  const Console(this.route, this.vault, {super.key});
  @override
  State<Console> createState() => _ConsoleState();
}

class _ConsoleState extends State<Console> {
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
  Connection? connection;
  String status = '正在连接';
  bool connected = false;
  bool busy = true;
  double fontSize = 13.0;

  Host get host => widget.route.last.host;

  @override
  void initState() {
    super.initState();
    connect();
  }

  void _adjustFontSize(double delta) {
    final next = (fontSize + delta).clamp(_minFontSize, _maxFontSize);
    if (next == fontSize) return;
    setState(() => fontSize = next);
  }

  void _sendKey(TerminalKey key, {bool ctrl = false}) {
    if (ctrl) {
      _modifiers.clear();
      terminal.keyInput(key, ctrl: true);
    } else {
      terminal.keyInput(key);
    }
    focus.requestFocus();
  }

  void _sendSymbol(String symbol) {
    if (_modifiers.ctrl) {
      if (symbol == '_' || symbol == '/') {
        terminal.textInput('\x1f');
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
    focus.requestFocus();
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
      terminal.onOutput = null;
      terminal.onResize = null;
      _modifiers.reset();
      current.close();
      setState(() {
        connected = false;
        busy = false;
        status = message;
      });
    }

    try {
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
      terminal.onOutput = (data) => shell.write(utf8.encode(data));
      terminal.onResize = (w, h, pw, ph) => shell.resizeTerminal(w, h, pw, ph);
      shell.resizeTerminal(terminal.viewWidth, terminal.viewHeight);
      for (final source in [shell.stdout, shell.stderr]) {
        source
            .cast<List<int>>()
            .transform(const Utf8Decoder(allowMalformed: true))
            .listen((data) {
              if (connection == current) terminal.write(data);
            }, onError: (_) => finish('连接已中断'));
      }
      setState(() {
        connected = true;
        busy = false;
        status = '已连接';
      });
      focus.requestFocus();
      await shell.done;
      finish('连接已关闭');
    } catch (e) {
      finish(switch (e) {
        PinMismatch() => '服务器指纹已变化，已阻止连接。请向管理员核实。',
        TrustRejected() => '未能确认服务器指纹',
        TimeoutException() => '连接超时',
        SocketException() => '网络连接失败，请检查地址和端口',
        SSHAuthFailError() => '身份验证失败，请检查用户名和凭据',
        _ => '无法建立终端，请检查服务器和登录凭据',
      });
    }
  }

  Future<void> paste() async {
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
    if (!mounted || text == null || text.isEmpty || !connected) return;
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
              style: PosternTheme.monoStyle(fontSize: 12.5, color: c.textPrimary),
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
    if (mounted && connected && allowed == true) terminal.paste(text);
  }

  @override
  void dispose() {
    connection?.close();
    connection = null;
    focus.dispose();
    super.dispose();
  }

  Widget _keyCap({
    required String label,
    required VoidCallback onTap,
    bool active = false,
    bool mono = false,
    double minWidth = 42,
    double height = 34,
  }) {
    const dark = PosternColors.dark;
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: Material(
        color: active ? dark.accent : dark.elevated,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.all(Radius.circular(7)),
          side: BorderSide(color: active ? dark.accentHover : dark.border),
        ),
        child: InkWell(
          onTap: onTap,
          borderRadius: const BorderRadius.all(Radius.circular(7)),
          splashColor: dark.accentSoft,
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: minWidth, minHeight: height),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: Center(
                child: Text(
                  label,
                  style: mono
                      ? PosternTheme.monoStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: active ? dark.primaryFg : dark.textPrimary,
                        )
                      : TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: active ? dark.primaryFg : dark.textPrimary,
                        ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildVirtualKeyboard() {
    const dark = PosternColors.dark;
    return Container(
      decoration: const BoxDecoration(
        color: dark.rail,
        border: Border(top: BorderSide(color: dark.border)),
      ),
      padding: const EdgeInsets.fromLTRB(8, 7, 8, 7),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(
            height: 36,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                _keyCap(
                  label: 'Ctrl',
                  active: _modifiers.ctrl,
                  onTap: () {
                    _modifiers.toggleCtrl();
                    focus.requestFocus();
                  },
                ),
                _keyCap(
                  label: 'Alt',
                  active: _modifiers.alt,
                  onTap: () {
                    _modifiers.toggleAlt();
                    focus.requestFocus();
                  },
                ),
                _keyCap(
                  label: 'Esc',
                  onTap: () => _sendKey(TerminalKey.escape),
                ),
                _keyCap(
                  label: 'Tab',
                  onTap: () => _sendKey(TerminalKey.tab),
                ),
                _keyCap(
                  label: 'Ctrl+C',
                  onTap: () => _sendKey(TerminalKey.keyC, ctrl: true),
                ),
                _keyCap(
                  label: '↑',
                  minWidth: 38,
                  onTap: () => _sendKey(TerminalKey.arrowUp),
                ),
                _keyCap(
                  label: '↓',
                  minWidth: 38,
                  onTap: () => _sendKey(TerminalKey.arrowDown),
                ),
                _keyCap(
                  label: '←',
                  minWidth: 38,
                  onTap: () => _sendKey(TerminalKey.arrowLeft),
                ),
                _keyCap(
                  label: '→',
                  minWidth: 38,
                  onTap: () => _sendKey(TerminalKey.arrowRight),
                ),
                _keyCap(
                  label: 'Enter',
                  onTap: () => _sendKey(TerminalKey.enter),
                ),
              ],
            ),
          ),
          const SizedBox(height: 6),
          SizedBox(
            height: 32,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final symbol in _devSymbols)
                  _keyCap(
                    label: symbol,
                    mono: true,
                    minWidth: 34,
                    height: 30,
                    onTap: () => _sendSymbol(symbol),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    const dark = PosternColors.dark;
    final stateColor = connected
        ? dark.success
        : busy
        ? dark.warning
        : dark.danger;
    final stateLabel = connected
        ? '已连接'
        : busy
        ? '连接中'
        : '已断开';

    return Scaffold(
      backgroundColor: dark.canvas,
      appBar: AppBar(
        backgroundColor: dark.rail,
        foregroundColor: dark.textPrimary,
        iconTheme: const IconThemeData(color: dark.textSecondary, size: 22),
        actionsIconTheme: const IconThemeData(
          color: dark.textSecondary,
          size: 20,
        ),
        shape: const Border(bottom: BorderSide(color: dark.borderSubtle)),
        titleSpacing: 4,
        title: Column(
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
                    host.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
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
                    color: connected
                        ? dark.successSoft
                        : busy
                        ? dark.warningSoft
                        : dark.dangerSoft,
                    borderRadius: const BorderRadius.all(Radius.circular(999)),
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
        actions: [
          IconButton(
            tooltip: '减小字号',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.text_decrease_rounded),
            onPressed: fontSize > _minFontSize
                ? () => _adjustFontSize(-1)
                : null,
          ),
          IconButton(
            tooltip: '增大字号',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.text_increase_rounded),
            onPressed: fontSize < _maxFontSize
                ? () => _adjustFontSize(1)
                : null,
          ),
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
            if (busy)
              const LinearProgressIndicator(
                minHeight: 2,
                color: dark.accent,
                backgroundColor: dark.borderSubtle,
              ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                child: TerminalView(
                  terminal,
                  focusNode: focus,
                  readOnly: !connected,
                  theme: _obsidianTerminalTheme,
                  textStyle: TerminalStyle(fontSize: fontSize),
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
                        style: const TextStyle(
                          color: dark.textPrimary,
                          fontSize: 13.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                    if (!busy) ...[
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
            if (connected) _buildVirtualKeyboard(),
          ],
        ),
      ),
    );
  }
}
