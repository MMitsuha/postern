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

class Console extends StatefulWidget {
  final Host host;
  final Vault vault;
  final String secret;
  final String? privateKey;
  const Console(
    this.host,
    this.vault,
    this.secret,
    this.privateKey, {
    super.key,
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
  Host get host => widget.host;

  @override
  void initState() {
    super.initState();
    connect();
  }

  Future<bool> trust(String fingerprint) async {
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
      final shell = await current.open(
        host,
        widget.secret,
        widget.privateKey,
        widget.vault.pins[host.pinKey],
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
                          focus.requestFocus();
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
