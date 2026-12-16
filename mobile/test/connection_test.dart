import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
import 'package:postern/files.dart';
import 'package:postern/hosts.dart';

void main() {
  test(
    'opens an SSH PTY, validates a saved pin and rejects a changed host key',
    () async {
      final server = await Process.start('node', ['test/fixture.mjs']);
      addTearDown(() async {
        server.kill();
        await server.exitCode;
      });
      final port = int.parse(
        await server.stdout
            .transform(utf8.decoder)
            .transform(const LineSplitter())
            .first,
      );
      final host = Host.fromMap({
        'address': '127.0.0.1',
        'port': port,
        'username': 'tester',
      });
      String? pin;
      Future<bool> trust(String fingerprint) async {
        expect(fingerprint, startsWith('SHA256:'));
        pin = fingerprint;
        return true;
      }

      final first = Connection();
      addTearDown(first.close);
      final channel = await first.open(host, 'fixture-only', null, null, trust);
      channel.resizeTerminal(97, 31);
      channel.write(utf8.encode('test'));
      expect(utf8.decode(await channel.stdout.first), 'echo:test');
      final available = await ServerSocket.bind(
        InternetAddress.loopbackIPv4,
        0,
      );
      final localPort = available.port;
      await available.close();
      await first.startTunnel('test', {
        'kind': 'local',
        'localPort': localPort,
        'remoteHost': 'echo.test',
        'remotePort': 1234,
      });
      final socket = await Socket.connect(
        InternetAddress.loopbackIPv4,
        localPort,
      );
      socket.add(utf8.encode('via-ssh'));
      expect(
        utf8.decode(await socket.first.timeout(const Duration(seconds: 4))),
        'via-ssh',
      );
      socket.destroy();
      await first.stopTunnel(first.tunnels.single);
      expect(first.tunnels, isEmpty);
      await first.startTunnel('dynamic', {
        'kind': 'dynamic',
        'localPort': localPort,
      });
      final socks = await Socket.connect(
        InternetAddress.loopbackIPv4,
        localPort,
      );
      socks.add([5, 1, 0]);
      expect(await socks.first.timeout(const Duration(seconds: 4)), [5, 0]);
      socks.destroy();
      await first.stopTunnel(first.tunnels.single);
      await expectLater(
        first.startTunnel('public', {
          'kind': 'remote',
          'bindAddress': '0.0.0.0',
          'bindPort': 4400,
          'targetHost': 'localhost',
          'targetPort': 22,
        }),
        throwsFormatException,
      );
      final listener = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final incoming = listener.first;
      await first.startTunnel('reverse', {
        'kind': 'remote',
        'bindAddress': '127.0.0.1',
        'bindPort': 4431,
        'targetHost': '127.0.0.1',
        'targetPort': listener.port,
      });
      final forwarded = await incoming.timeout(const Duration(seconds: 4));
      expect(
        utf8.decode(await forwarded.first.timeout(const Duration(seconds: 4))),
        'incoming',
      );
      forwarded.destroy();
      await first.stopTunnel(first.tunnels.single);
      await listener.close();
      final sftp = await first.sftp();
      final initial = utf8.encode('原始文件');
      await writeNew(sftp, '/readme', initial);
      await expectLater(
        writeNew(sftp, '/readme', utf8.encode('other')),
        throwsA(anything),
      );
      expect(await readFileBytes(sftp, '/readme', maxText), initial);
      await replaceText(sftp, '/readme', initial, 'updated');
      await expectLater(
        replaceText(sftp, '/readme', initial, 'stale'),
        throwsFormatException,
      );
      expect(
        utf8.decode(await readFileBytes(sftp, '/readme', maxText)),
        'updated',
      );
      await sftp.close();
      first.close();
      final again = Connection();
      addTearDown(again.close);
      await again.open(host, 'fixture-only', null, pin, (fp) async => false);
      final wrong = Connection();
      addTearDown(wrong.close);
      await expectLater(
        wrong.open(host, 'fixture-only', null, 'SHA256:other', trust),
        throwsA(isA<PinMismatch>()),
      );
      final behind = Host.fromMap({
        'id': 'private',
        'address': 'behind.test',
        'username': 'tester',
        'proxyJumpId': host.id,
      });
      await expectLater(
        Connection().open(behind, 'fixture-only', null, null, trust),
        throwsStateError,
      );
      final proxied = Connection();
      addTearDown(proxied.close);
      final route = [
        for (final h in [host, behind])
          (host: h, secret: 'fixture-only', privateKey: null),
      ];
      final verified = <String>[];
      final shell = await proxied.openRoute(
        route,
        (_) => null,
        (_, fp) => fp == pin,
        (h, fp) async {
          verified.add(h.address);
          return true;
        },
      );
      expect(verified, ['127.0.0.1', 'behind.test']);
      shell.write(utf8.encode('jump'));
      expect(utf8.decode(await shell.stdout.first), 'echo:jump');
      proxied.close();
      final mismatch = Connection();
      addTearDown(mismatch.close);
      await expectLater(
        mismatch.openRoute(
          route,
          (_) => pin,
          (h, _) => h != behind,
          (_, _) async => true,
        ),
        throwsA(isA<PinMismatch>()),
      );
    },
  );
}
