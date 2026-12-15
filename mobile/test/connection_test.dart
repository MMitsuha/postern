import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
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
