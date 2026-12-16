import 'dart:async';
import 'dart:io';

import 'package:dartssh2/dartssh2.dart';

typedef Rule = Map<String, dynamic>;

String describeRoute(Rule route) {
  switch (route['kind']) {
    case 'local':
      return '本地 ${route["localPort"]} → ${route["remoteHost"]}:${route["remotePort"]}';
    case 'remote':
      return '远端 ${route["bindAddress"]}:${route["bindPort"]} → ${route["targetHost"]}:${route["targetPort"]}';
    case 'dynamic':
      return 'SOCKS5 127.0.0.1:${route["localPort"]}';
    default:
      throw const FormatException('无法识别此转发规则。');
  }
}

class Tunnel {
  final String name;
  final Rule route;
  final _sockets = <Socket>{};
  final _channels = <SSHForwardChannel>{};
  Future<void> Function()? _stop;
  bool stopped = false;
  Tunnel(this.name, this.route);

  Future<void> _bridge(
    Future<Socket> local,
    Future<SSHForwardChannel> remote,
  ) async {
    Socket? socket;
    SSHForwardChannel? channel;
    try {
      await Future.wait([
        local.then((s) {
          socket = s;
          _sockets.add(s);
        }),
        remote.then((c) {
          channel = c;
          _channels.add(c);
        }),
      ]);
      if (stopped) return;
      final s = socket!, c = channel!;
      await Future.wait([
        s.cast<List<int>>().pipe(c.sink),
        c.stream.cast<List<int>>().pipe(s),
      ], eagerError: true);
    } catch (_) {
      // Each incoming connection has an independent lifetime.
    } finally {
      socket?.destroy();
      channel?.destroy();
      _sockets.remove(socket);
      _channels.remove(channel);
    }
  }

  Future<void> start(SSHClient client) async {
    final kind = route['kind'];
    final port = route[kind == 'remote' ? 'bindPort' : 'localPort'];
    if (port is! int || port < 1 || port > 65535) {
      throw const FormatException('监听端口无效。');
    }
    if (kind == 'dynamic') {
      final forward = await client.forwardDynamic(
        bindHost: '127.0.0.1',
        bindPort: port,
      );
      _stop = forward.close;
      return;
    }
    final host = route[kind == 'remote' ? 'targetHost' : 'remoteHost'];
    final target = route[kind == 'remote' ? 'targetPort' : 'remotePort'];
    if (host is! String ||
        host.trim().isEmpty ||
        target is! int ||
        target < 1 ||
        target > 65535) {
      throw const FormatException('目标地址或端口无效。');
    }
    if (kind == 'local') {
      final listener = await ServerSocket.bind(
        InternetAddress.loopbackIPv4,
        port,
      );
      listener.listen((socket) {
        if (stopped) {
          socket.destroy();
          return;
        }
        unawaited(
          _bridge(Future.value(socket), client.forwardLocal(host, target)),
        );
      }, onError: (_) {});
      _stop = () async {
        await listener.close();
      };
    } else if (kind == 'remote') {
      final bind = route['bindAddress'];
      if (!['127.0.0.1', '::1', 'localhost'].contains(bind)) {
        throw const FormatException('手机仅允许回环监听，请在桌面修改此规则。');
      }
      final remote = await client.forwardRemote(host: bind, port: port);
      if (remote == null) throw const FormatException('服务器拒绝了转发。');
      final subscription = remote.connections.listen((channel) {
        if (stopped) {
          channel.destroy();
          return;
        }
        unawaited(
          _bridge(
            Socket.connect(host, target, timeout: const Duration(seconds: 10)),
            Future.value(channel),
          ),
        );
      }, onError: (_) {});
      _stop = () async {
        await subscription.cancel();
        if (!await client.cancelForwardRemote(remote)) {
          throw const FormatException('服务器未确认停止，请关闭会话。');
        }
      };
    } else {
      throw const FormatException('不支持此规则。');
    }
  }

  Future<void> stop() async {
    if (stopped) return;
    stopped = true;
    for (final s in _sockets.toList()) {
      s.destroy();
    }
    for (final c in _channels.toList()) {
      c.destroy();
    }
    await _stop?.call();
  }
}
