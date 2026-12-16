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
import 'session_tools.dart';

class Console extends StatefulWidget {
  final List<Hop> route;
  final Vault vault;
  final bool active;
  final VoidCallback home, close;
  const Console(
    this.route,
    this.vault, {
    super.key,
    required this.active,
    required this.home,
    required this.close,
  });
  @override
  State<Console> createState() => _ConsoleState();
}

class _ConsoleState extends State<Console> {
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
        _ => '无法建立终端，请检查服务器和登录凭据',
      });
    }
  }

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
    connection?.close();
    connection = null;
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
                        builder: (_) => RemoteFiles(client, host.name),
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
              const PopupMenuItem(value: 'close', child: Text('断开连接')),
            ],
            onSelected: (value) async {
              if (value == 'close') {
                widget.close();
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
            if (busy) const LinearProgressIndicator(),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 5),
                child: TerminalView(
                  terminal,
                  focusNode: focus,
                  readOnly: !connected,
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
                    if (!busy)
                      FilledButton(
                        onPressed: connect,
                        child: const Text('重新连接'),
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
