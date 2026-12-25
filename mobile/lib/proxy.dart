import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dartssh2/dartssh2.dart';

import 'hosts.dart';

class ProxySocket implements SSHSocket {
  final Socket raw;
  late final StreamIterator<Uint8List> chunks = StreamIterator(raw);
  Uint8List buffer = Uint8List(0);
  ProxySocket(this.raw);
  Future<Uint8List> take(int n) async {
    final result = BytesBuilder(copy: false);
    while (result.length < n) {
      if (buffer.isEmpty) {
        if (!await chunks.moveNext()) throw const SocketException('代理连接提前关闭');
        buffer = chunks.current;
      }
      final len = (n - result.length).clamp(0, buffer.length);
      result.add(Uint8List.sublistView(buffer, 0, len));
      buffer = Uint8List.sublistView(buffer, len);
    }
    return result.takeBytes();
  }

  Future<void> handshake(Host host, String password) async {
    final p = host.proxy!, user = p['user'] as String;
    if (p['kind'] == 'http') {
      final target =
          '${host.address.contains(':') ? '[${host.address}]' : host.address}:${host.port}';
      final auth = user.isEmpty
          ? ''
          : 'Proxy-Authorization: Basic ${base64Encode(utf8.encode('$user:$password'))}\r\n';
      raw.write('CONNECT $target HTTP/1.1\r\nHost: $target\r\n$auth\r\n');
      final head = <int>[];
      while (head.length < 16384) {
        head.add((await take(1)).first);
        if (head.length >= 4 &&
            head[head.length - 4] == 13 &&
            head[head.length - 3] == 10 &&
            head[head.length - 2] == 13 &&
            head.last == 10) {
          if (!RegExp(r'^HTTP/1\.[01] 200[ \r]')
              .hasMatch(latin1.decode(head))) {
            throw const SocketException('HTTP 代理拒绝连接');
          }
          return;
        }
      }
      throw const SocketException('代理响应过长');
    }
    final method = user.isEmpty ? 0 : 2;
    raw.add([5, 1, method]);
    final choice = await take(2);
    if (choice[0] != 5 || choice[1] != method) {
      throw const SocketException('代理认证方式不匹配');
    }
    if (method == 2) {
      final u = utf8.encode(user), s = utf8.encode(password);
      if (u.length > 255 || s.isEmpty || s.length > 255) {
        throw const SocketException('代理认证参数无效');
      }
      raw.add([1, u.length, ...u, s.length, ...s]);
      final auth = await take(2);
      if (auth.first != 1 || auth.last != 0) {
        throw const SocketException('代理认证失败');
      }
    }
    final ip = InternetAddress.tryParse(host.address),
        domain = utf8.encode(host.address);
    raw.add([
      5,
      1,
      0,
      if (ip == null) ...[
        3,
        domain.length,
        ...domain,
      ] else ...[
        ip.type == InternetAddressType.IPv4 ? 1 : 4,
        ...ip.rawAddress,
      ],
      host.port >> 8,
      host.port & 255,
    ]);
    final header = await take(4);
    if (header[0] != 5 || header[1] != 0 || header[2] != 0) {
      throw const SocketException('代理拒绝连接');
    }
    final size = switch (header.last) {
      1 => 4,
      4 => 16,
      3 => (await take(1)).first,
      _ => throw const SocketException('代理响应无效'),
    };
    await take(size + 2);
  }

  static Future<ProxySocket> connect(Host host, String password) async {
    final p = host.proxy!;
    const timeout = Duration(seconds: 15);
    final proxy = ProxySocket(
      await Socket.connect(p['address'], p['port'], timeout: timeout),
    );
    try {
      await proxy.handshake(host, password).timeout(timeout);
      return proxy;
    } catch (_) {
      proxy.destroy();
      rethrow;
    }
  }

  @override
  Stream<Uint8List> get stream async* {
    if (buffer.isNotEmpty) yield buffer;
    while (await chunks.moveNext()) {
      yield chunks.current;
    }
  }

  @override
  StreamSink<List<int>> get sink => raw;
  @override
  Future<void> get done => raw.done;
  @override
  Future<void> close() async {
    await raw.close();
  }

  @override
  void destroy() {
    unawaited(chunks.cancel());
    raw.destroy();
  }

  @override
  Future<void> flush() => raw.flush();
}
