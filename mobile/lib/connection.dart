import 'dart:async';
import 'dart:convert';

import 'package:dartssh2/dartssh2.dart';

import 'hosts.dart';

class PinMismatch implements Exception {}

class TrustRejected implements Exception {}

class Connection {
  SSHClient? _client;
  SSHSocket? _socket;
  bool _closed = false;

  Future<SSHSession> open(
    Host host,
    String secret,
    String? privateKey,
    String? pin,
    Future<bool> Function(String) confirm,
  ) async {
    final keys = privateKey == null
        ? null
        : SSHKeyPair.fromPem(privateKey, secret.isEmpty ? null : secret);
    final socket = await SSHSocket.connect(
      host.address,
      host.port,
      timeout: const Duration(seconds: 15),
    );
    if (_closed) {
      socket.destroy();
      throw StateError('会话已关闭');
    }
    _socket = socket;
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
          if (pin != null) {
            if (actual != pin) verification = PinMismatch();
            return actual == pin;
          }
          bool accepted = false;
          try {
            accepted = await confirm(actual);
          } catch (_) {
            accepted = false;
          }
          if (!accepted) verification = TrustRejected();
          return accepted && !_closed;
        },
      );
      _client = client;
      await client.authenticated.timeout(const Duration(minutes: 2));
      return await client
          .shell(pty: const SSHPtyConfig(type: 'xterm-256color'))
          .timeout(const Duration(seconds: 15));
    } catch (error) {
      close();
      if (verification != null) throw verification!;
      rethrow;
    }
  }

  void close() {
    if (_closed) return;
    _closed = true;
    _client?.close();
    _socket?.destroy();
  }
}
