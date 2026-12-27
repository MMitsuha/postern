import 'dart:async';
import 'dart:convert';

import 'package:dartssh2/dartssh2.dart';

import 'package:dart_mosh/dart_mosh.dart';

import 'proxy.dart';
import 'hosts.dart';
import 'preview_session.dart';
import 'tmux.dart';
import 'tunnels.dart';

class PinMismatch implements Exception {}

class TrustRejected implements Exception {}

typedef Hop = ({Host host, String secret, String? privateKey});

class Connection {
  final bool personal;
  Connection({this.personal = true});

  final List<SSHClient> _clients = [];
  final List<SSHSocket> _sockets = [];
  final _previews = <PreviewSession>{};
  Host? _shellHost;
  bool _closed = false;
  final _verified = <String>[];
  String get transferScope => jsonEncode(_verified);
  String proxyPassword = '';
  MoshSession? mosh;
  Future<MoshSession> openMosh(
    List<Hop> route,
    String? Function(Host) pin,
    bool Function(Host, String) allowed,
    Future<bool> Function(Host, String) confirm,
  ) async {
    if (route.length != 1 ||
        route.first.host.proxy != null ||
        route.first.host.proxyJumpId.isNotEmpty) {
      throw StateError('Mosh 需要直连');
    }
    final h = route.first;
    await _connect(h, pin(h.host), allowed, confirm);
    final output = await _clients.last
        .run(const MoshSshBootstrap().command())
        .timeout(const Duration(seconds: 20));
    final config = MoshServerConfig.parse(
      utf8.decode(output),
      host: h.host.address,
    );
    final session = await MoshSession.connect(
      server: config,
      cipher: MoshPacketCipher.aesOcb(config.key),
      columns: 80,
      rows: 24,
    );
    if (_closed) {
      await session.close();
      throw StateError('会话已关闭');
    }
    return mosh = session;
  }

  Future<SSHSession> open(
    Host host,
    String secret,
    String? privateKey,
    String? pin,
    Future<bool> Function(String) confirm,
  ) => openRoute(
    [(host: host, secret: secret, privateKey: privateKey)],
    (_) => pin,
    (_, _) => true,
    (_, actual) => confirm(actual),
  );

  Future<SSHSession> openRoute(
    List<Hop> route,
    String? Function(Host) pin,
    bool Function(Host, String) allowed,
    Future<bool> Function(Host, String) confirm,
  ) async {
    if (route.isEmpty || route.length > 6) throw StateError('无效的跳板链');
    String previous = '';
    for (final hop in route) {
      if (hop.host.proxyJumpId != previous) throw StateError('跳板链不完整');
      previous = hop.host.id;
    }
    try {
      if (route.any((hop) => hop.host.mosh) ||
          route.skip(1).any((hop) => hop.host.proxy != null)) {
        throw StateError('不允许绕过指定的连接路径');
      }
      for (final hop in route) {
        await _connect(hop, pin(hop.host), allowed, confirm);
      }
      final session = await _clients.last
          .shell(pty: const SSHPtyConfig(type: 'xterm-256color'))
          .timeout(const Duration(seconds: 15));
      _shellHost = route.last.host;
      return session;
    } catch (_) {
      close();
      rethrow;
    }
  }

  Future<void> _connect(
    Hop hop,
    String? pin,
    bool Function(Host, String) allowed,
    Future<bool> Function(Host, String) confirm,
  ) async {
    final (:host, :secret, :privateKey) = hop;
    final keys = privateKey == null
        ? null
        : SSHKeyPair.fromPem(privateKey, secret.isEmpty ? null : secret);
    const timeout = Duration(seconds: 15);
    final socket = _clients.isEmpty
        ? host.proxy != null
              ? await ProxySocket.connect(host, proxyPassword)
              : await SSHSocket.connect(
                  host.address,
                  host.port,
                  timeout: timeout,
                )
        : await _clients.last
              .forwardLocal(host.address, host.port)
              .timeout(timeout);
    if (_closed) {
      socket.destroy();
      throw StateError('会话已关闭');
    }
    _sockets.add(socket);
    Exception? verification;
    var requested = false;
    try {
      final client = SSHClient(
        socket,
        username: host.username,
        identities: keys,
        onPasswordRequest: privateKey != null
            ? null
            : () {
                if (requested) return null;
                requested = true;
                return secret;
              },
        onVerifyHostKey: (algorithm, bytes) async {
          final actual = utf8.decode(bytes);
          if (_closed) return false;
          if (!allowed(host, actual) || (pin != null && actual != pin)) {
            verification = PinMismatch();
            return false;
          }
          _verified.add(jsonEncode([host.key, host.proxy, actual]));
          if (pin != null) return true;
          bool accepted = false;
          try {
            accepted = await confirm(host, actual);
          } catch (_) {
            accepted = false;
          }
          if (!accepted) verification = TrustRejected();
          return accepted && !_closed;
        },
      );
      _clients.add(client);
      await client.authenticated.timeout(const Duration(minutes: 2));
    } catch (error) {
      if (verification != null) throw verification!;
      rethrow;
    }
  }

  final tunnels = <Tunnel>[];
  TmuxClient tmux(Host host, bool Function() current) => TmuxClient(() {
    if (!personal ||
        _closed ||
        _shellHost?.id != host.id ||
        _shellHost?.endpoint != host.endpoint ||
        host.mosh ||
        !current()) {
      throw const FormatException('请使用当前个人 SSH 会话。');
    }
    return _clients.last;
  });

  bool directSession(Host host) =>
      personal &&
      !_closed &&
      _clients.length == 1 &&
      mosh == null &&
      !host.mosh &&
      host.proxy == null &&
      host.proxyJumpId.isEmpty &&
      _shellHost?.proxy == null &&
      _shellHost?.id == host.id &&
      _shellHost?.key == host.key;

  Future<PreviewSession> startPreview(
    Host host,
    Uri service,
    DateTime expiresAt,
    bool Function() current,
  ) async {
    bool valid() => directSession(host) && current();
    if (!valid()) throw const FormatException('预览需要当前主机的 SSH 直连会话。');
    final session = await PreviewSession.start(
      _clients.single,
      service,
      expiresAt,
      valid,
    );
    if (!session.active) {
      session.stop();
      throw const FormatException('预览已失效，请重新接收。');
    }
    _previews.add(session);
    unawaited(session.done.then((_) => _previews.remove(session)));
    return session;
  }

  Future<void> startTunnel(String name, Rule route) async {
    if (_closed || _clients.isEmpty) throw StateError('会话已关闭');
    final tunnel = Tunnel(name, route);
    await tunnel.start(_clients.last);
    if (_closed) {
      await tunnel.stop();
      throw StateError('会话已关闭');
    }
    tunnels.add(tunnel);
  }

  Future<void> stopTunnel(Tunnel tunnel) async {
    if (tunnels.remove(tunnel)) await tunnel.stop();
  }

  Future<SftpClient> sftp() {
    if (_closed || _clients.isEmpty) throw StateError('会话已断开');
    return _clients.last.sftp();
  }

  void close() {
    if (_closed) return;
    _closed = true;
    for (final session in _previews) {
      session.stop();
    }
    _previews.clear();
    unawaited(mosh?.close().catchError((_) {}));
    for (final t in tunnels) {
      unawaited(t.stop().catchError((_) {}));
    }
    tunnels.clear();
    for (final client in _clients.reversed) {
      client.close();
    }
    for (final socket in _sockets.reversed) {
      socket.destroy();
    }
  }
}
