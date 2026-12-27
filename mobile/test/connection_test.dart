import 'dart:async';
import 'dart:convert';

import 'package:postern/terminal_tools.dart';

import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
import 'package:postern/files.dart';
import 'package:postern/transfer.dart';
import 'package:postern/transfer_cache.dart';
import 'package:postern/identities.dart';
import 'package:postern/assistant.dart';
import 'package:postern/hosts.dart';
import 'package:postern/sync_continuity.dart';

void main() {
  test(
    'reserves trash for desktop recovery when browsing and receiving paths',
    () {
      expect(validName('.POSTERN-TRASH'), isFalse);
      expect(validName('.postern-trash.old'), isTrue);
      expect(
        () => childPath('/dev/.postern-trash', 'x'),
        throwsFormatException,
      );
      expect(validProjectDirectory('/dev/.postern-trash/old'), isFalse);
      expect(
        validDeviceItem({
          'kind': 'file',
          'path': '/.postern-trash/x',
          'line': 1,
        }),
        isFalse,
      );
    },
  );
  test('generated private key reimports and command suggestions exclude password prompts', () {
    final pair = keyData('', '', true);
    expect(
      keyData(pair['secret']['privateKey'], '', false)['publicKey'],
      pair['publicKey'],
    );
    expect(
      complete('docker logs --ta', [], []),
      contains('docker logs --tail'),
    );
    expect(shellCommand('Password: test'), isEmpty);
    expect(shellCommand(r'ops@host $ git status'), 'git status');
    expect(
      shellCommand(r'ops@host $ curl -H "Authorization: Bearer secret"'),
      isEmpty,
    );
    expect(
      complete(
        'git s',
        ['git status'],
        ['git show', 'git status', 'git status\ndate'],
      ),
      ['git status', 'git show', 'git switch'],
    );
  });
  test(
    'opens an SSH PTY, validates a saved pin and rejects a changed host key',
    () async {
      final udp = await RawDatagramSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(udp.close);
      final server = await Process.start(
        'node',
        ['test/fixture.mjs'],
        environment: {'TEST_MOSH_PORT': udp.port.toString()},
      );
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
      final paths = RemotePaths();
      addTearDown(paths.cancel);
      final result = Completer<List<String>>();
      paths.request(
        PathQuery.parse('cat /var/lo', null),
        first.sftp,
        (_) => fail('stale query'),
      );
      paths.request(
        PathQuery.parse('cd /var/lo', null),
        first.sftp,
        result.complete,
      );
      expect(await result.future.timeout(const Duration(seconds: 4)), [
        'cd /var/local/',
        'cd /var/log/',
      ]);
      final moshConn = Connection();
      addTearDown(moshConn.close);
      final hostMosh = Host.fromMap({...host.toMap(), 'transport': 'mosh'});
      final session = await moshConn.openMosh(
        [(host: hostMosh, secret: 'fixture-only', privateKey: null)],
        (_) => pin,
        (_, actual) => actual == pin,
        (_, _) async => false,
      );
      session.send(utf8.encode('hello-mosh'));
      final datagram = await udp
          .where((event) => event == RawSocketEvent.read)
          .map((_) => udp.receive())
          .where((packet) => packet != null)
          .cast<Datagram>()
          .first
          .timeout(const Duration(seconds: 4));
      expect(datagram.data.length, greaterThan(16));
      expect(
        utf8.decode(datagram.data, allowMalformed: true),
        isNot(contains('hello-mosh')),
      );
      await session.rehome();
      moshConn.close();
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
      final temp = await Directory.systemTemp.createTemp('mobile-transfer-');
      addTearDown(() => temp.delete(recursive: true));
      final source = File('${temp.path}/file');
      final output = source.openWrite();
      for (int i = 0; i < 132; i++) {
        output.add(Uint8List(blockSize)..fillRange(0, blockSize, i));
        await output.flush();
      }
      await output.close();
      late MobileTransfer transfer;
      bool pause = true;
      int verifiedBytes = 0;
      final key = randomBytes(32);
      MobileTransfer create() => MobileTransfer(
        sftp,
        TransferCache(Directory('${temp.path}/postern-parts'), key),
        first.transferScope,
        (done, total, checking) {
          if (checking) {
            verifiedBytes = done;
          } else if (pause && done >= blockSize) {
            transfer.paused = true;
          }
        },
      );
      transfer = create();
      await expectLater(
        transfer.upload(source, '/large'),
        throwsFormatException,
      );
      pause = false;
      await create().upload(source, '/large');
      expect(verifiedBytes, blockSize);
      verifiedBytes = 0;
      pause = true;
      transfer = create();
      await expectLater(
        transfer.download(
          '/large',
          'large',
          (_) => fail('shared incomplete file'),
        ),
        throwsFormatException,
      );
      pause = false;
      final partial = File(
        '${transfer.directory.path}/${transfer.tag("down", "/large")}.enc',
      );
      expect(await partial.length(), blockSize + TransferCache.overhead);
      expect((await partial.openRead(0, 64).first).any((b) => b != 0), true);
      await partial.writeAsBytes([1, 2, 3], mode: FileMode.append);
      late File exported;
      await create().download('/large', 'large', (saved) async {
        exported = saved;
        expect(verifiedBytes, blockSize);
        expect(await saved.length(), 33 * 1024 * 1024);
        expect(
          await sha256.bind(saved.openRead()).single,
          await sha256.bind(source.openRead()).single,
        );
        await expectLater(MobileTransfer.clear(), throwsFormatException);
      });
      expect(await exported.exists(), false);
      expect(await partial.exists(), false);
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
    timeout: const Timeout(Duration(minutes: 3)),
  );
}
