import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postern/hosts.dart';
import 'package:postern/sync.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

void main() {
  test(
    'allows HTTPS or loopback, rejects embedded credentials and parameters',
    () {
      for (final url in [
        'http://lan',
        'https://user@example.com',
        'https://example.com#fragment',
        'https://example.com?query',
        'http://localhost.example.com',
      ]) {
        expect(() => syncEndpoint(url), throwsA(isA<SyncError>()));
      }
      expect(
        syncEndpoint('https://example.com/api/'),
        'https://example.com/api',
      );
      expect(syncEndpoint('http://[::1]:9000'), 'http://[::1]:9000');
    },
  );

  test(
    'keeps unsupported routes, protected references and conflict winners',
    () {
      final row = {
        'id': 'a',
        'address': 'a.test',
        'username': 'a',
        'name': 'a',
        'port': 22,
        'identityId': '',
        'favorite': false,
        'group': '',
        'future': {'option': true},
      };
      final blocked = {...row, 'id': 'b', 'routeReview': true};
      final child = {...row, 'id': 'c', 'proxyJumpId': 'b'};
      final base = Workspace({
        ...emptyWorkspace,
        'hosts': [row, blocked, child],
      });
      expect(base.hosts.keys, ['a']);
      expect(() => Host.fromMap(blocked), throwsFormatException);
      final remote = Workspace({
        ...base.document,
        'hosts': [
          {...row, 'name': 'server'},
          blocked,
          child,
        ],
      });
      final merged = mergeHosts(base, [
        Host.fromMap({...row, 'name': 'local', 'group': 'mobile'}),
      ], remote);
      expect(merged.conflicts, 1);
      expect(merged.workspace.rows['a'], {
        ...row,
        'name': 'server',
        'group': 'mobile',
      });
      expect(merged.workspace.rows['b'], blocked);
      expect(merged.workspace.rows['c'], child);
      expect(mergeHosts(base, [], remote).conflicts, 1);
      final linked = Workspace({
        ...base.document,
        'tunnels': [
          {'hostId': 'a'},
        ],
      });
      expect(mergeHosts(base, [], linked).workspace.rows['a'], row);
      final removed = mergeHosts(base, [
        Host.fromMap({...row, 'name': 'local'}),
      ], Workspace(emptyWorkspace));
      expect(removed.conflicts, 1);
      expect(removed.workspace.rows, isEmpty);
    },
  );

  test(
    'real v2 service and desktop crypto: merge, restart, delete and revoke',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      final server = await Process.start('node', [
        '--experimental-transform-types',
        'test/sync_fixture.mjs',
      ]);
      final stderr = server.stderr.transform(utf8.decoder).join();
      final lines = StreamIterator(
        server.stdout.transform(utf8.decoder).transform(const LineSplitter()),
      );
      addTearDown(() async {
        server.stdin.writeln('stop');
        await server.exitCode.timeout(
          const Duration(seconds: 10),
          onTimeout: () {
            server.kill();
            return -1;
          },
        );
        await lines.cancel();
      });
      Future<String> read() async {
        if (!await lines.moveNext()) fail(await stderr);
        return lines.current;
      }

      Future<void> command(String command) async {
        server.stdin.writeln(command);
        expect(await read(), 'ok');
      }

      final url = 'http://127.0.0.1:${await read()}';
      final vault = Vault();
      final standalone = Host.fromMap({
        'address': 'local.example',
        'username': 'tester',
      });
      await vault.save([standalone]);
      Future<SyncAccount> login(String phrase) => SyncAccount.login(
        server: url,
        username: 'tester',
        password: 'sample-user-password',
        phrase: phrase,
        device: 'iPhone',
      );
      final bad = await login('incorrect-phrase');
      await expectLater(vault.sync(login: bad), throwsA(isA<SyncError>()));
      expect(vault.account, isNull);
      expect(vault.hosts.single, standalone);
      await vault.sync(login: await login('test-only-sync-passphrase'));
      expect(vault.account?.revision, 1);
      expect(vault.hosts, hasLength(2));
      final a = vault.hosts.first;
      final b = vault.hosts.last;
      expect(vault.route(b), [a, b]);
      expect(vault.credential(a)?.login.secret, 'ssh-only-secret');
      expect(vault.credential(b)?.login, (
        secret: 'ssh-key-phrase',
        keyText: 'fake-key',
      ));
      expect(vault.allowsPin(a, 'SHA256:def'), isTrue);
      expect(vault.allowsPin(a, 'SHA256:other'), isFalse);
      await command('race');
      await vault.save([
        Host.fromMap({...a.toMap(), 'favorite': true}),
        b,
        Host.fromMap({'address': 'phone.example', 'username': 'tester'}),
      ]);
      final restored = Vault();
      await restored.load();
      expect(restored.pending, isTrue);
      expect(await restored.sync(), 0);
      expect(restored.pending, isFalse);
      expect(restored.account?.revision, 3);
      expect(restored.hosts.first.group, 'remote');
      await command('check');
      await restored.save(restored.hosts.take(2).toList());
      await restored.sync();
      await command('deleted');
      await restored.save([
        ...restored.hosts,
        Host.fromMap({'address': 'offline.example', 'username': 'demo'}),
      ]);
      final account = restored.account!;
      final draft = restored.exportDraft();
      expect(draft, isNot(contains('offline.example')));
      expect(
        account.decryptDraft(draft).single['after']['address'],
        'offline.example',
      );
      await command('revoke');
      await expectLater(restored.sync(), throwsA(isA<Revoked>()));
      expect(restored.account, isNull);
      expect(await restored.storage.read(key: account.recoveryId), isNotNull);
      expect(restored.hosts.single.id, standalone.id);
      await restored.sync(login: await login('test-only-sync-passphrase'));
      final archived = List<String>.from(
        jsonDecode((await restored.archived())!),
      );
      await restored.restoreDraft(archived.single);
      expect(restored.pending, isTrue);
      expect(restored.hosts.last.address, 'offline.example');
      expect(await restored.archived(), isNull);
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
