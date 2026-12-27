import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postern/hosts.dart';
import 'package:postern/team.dart';
import 'package:postern/sync.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

void main() {
  test(
    'local bindings stay on rename and are cleared on host replacement',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      final vault = Vault();
      final host = Host.fromMap({
        'id': 'a',
        'name': 'server',
        'address': 'a.test',
        'username': 'a',
      });
      await vault.save([host]);
      await vault.changeItem('identities', 'i', {
        'id': 'i',
        'name': 'local',
        'kind': 'password',
        'secret': {'password': 'fixture'},
      });
      await vault.changeItem('binding', host.id, {'identityId': 'i'});
      final renamed = Host.fromMap({...host.toMap(), 'name': 'renamed'});
      await vault.save([renamed]);
      expect(vault.credential(renamed)?.login.secret, 'fixture');
      final changed = Host.fromMap({...renamed.toMap(), 'address': 'b.test'});
      await vault.save([changed]);
      await vault.load();
      expect(vault.credential(changed), isNull);
      await vault.changeItem('identities', 'i', null);
    },
  );

  test(
    'collection merge ignores nested key order but rejects conflicting changes',
    () {
      final original = {
        'id': 't',
        'name': 'old',
        'hostId': 'a',
        'route': {'kind': 'dynamic', 'localPort': 10080},
      };
      final remote = Workspace({
        ...emptyWorkspace,
        'hosts': [
          {
            'id': 'a',
            'name': 'a',
            'address': 'a.test',
            'username': 'a',
            'identityId': '',
          },
        ],
        'tunnels': [
          {
            ...original,
            'route': {'localPort': 10080, 'kind': 'dynamic'},
          },
        ],
      });
      final change = {
        'id': 't',
        'collection': 'tunnels',
        'before': original,
        'after': {...original, 'name': 'new'},
      };
      final result = applyEdits(remote, [change]);
      expect(result.conflicts, 0);
      expect(result.workspace.document['tunnels'].single['name'], 'new');
      expect(
        applyEdits(result.workspace, [
          {...change, 'after': null},
        ]).conflicts,
        1,
      );
    },
  );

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
      final mobile = Vault();
      Future<SyncAccount> phone(String username) => SyncAccount.login(
        server: url,
        username: username,
        password: 'phone-test-password',
        phrase: 'device-passphrase',
        device: 'test',
        register: true,
      );
      await mobile.save([
        Host.fromMap({'address': 'phone-host.test', 'username': 'test'}),
      ]);
      await mobile.sync(login: await phone('phone'), mergeLocal: true);
      final mobileId = mobile.hosts.single.id;
      await mobile.changeItem('identities', 'test', {
        'id': 'test',
        'kind': 'password',
        'username': 'test',
        'name': 'demo',
        'createdAt': '',
        'publicKey': '',
        'fingerprint': '',
        'secret': {'password': 'one'},
      });
      await mobile.changeItem('binding', mobileId, {'identityId': 'test'});
      await mobile.changeItem('snippets', 'snip', {
        'id': 'snip',
        'name': 'time',
        'command': 'date',
        'group': '',
      });
      await mobile.changeItem('tunnels', 'port', {
        'id': 'port',
        'name': 'proxy',
        'hostId': mobileId,
        'favorite': false,
        'route': {'kind': 'dynamic', 'localPort': 4500},
      });
      await command('mobile');
      await mobile.sync();
      expect(mobile.items('snippets').single['command'], 'pwd');
      expect(mobile.items('tunnels').single['route']['localPort'], 4501);
      final api = TeamClient(mobile.account!);
      await api.list();
      await command('invite');
      final team = (await api.list()).single['id'];
      final data = await api.view(team);
      final secret = await api.resolve(team, data['items'][0]);
      expect(secret?['password'], 'team-private');
      final friend = TeamClient(await phone('friend'));
      await friend.list();
      final peer = friend.me;
      await api.publish(data, {
        'kind': 'snippet',
        'name': 'time',
        'command': 'date',
        'group': '',
      });
      expect((await api.view(team))['items'].length, 2);
      final created = await api.account.team({
        'op': 'create',
        'name': 'collaboration',
      });
      final teamId = created['id'];
      await api.account.team({
        'op': 'invite',
        'team': teamId,
        'revision': 1,
        'key': peer,
        'role': 'viewer',
        'data': {},
      });
      final desktop = await api.account.team({
        'op': 'lookup',
        'team': teamId,
        'username': 'tester',
      });
      await api.account.team({
        'op': 'invite',
        'team': teamId,
        'revision': 2,
        'key': desktop['key'],
        'role': 'viewer',
        'data': {},
      });
      final identity = mobile.items('identities').single;
      final asset = <String, dynamic>{
        'name': 'original',
        'kind': 'host',
        'username': 'user',
        'address': 'server.test',
        'port': 22,
        'group': '',
      };
      Future<Json> current() => api.view(teamId);
      final initial = await current();
      await expectLater(
        api.publish(
          initial,
          asset,
          identity: {...identity, 'syncMode': 'metadata'},
        ),
        throwsA(isA<SyncError>()),
      );
      await api.publish(initial, asset, identity: identity);
      final published = await current();
      final item = published['items'].single;
      expect((await api.resolve(teamId, item))?['password'], 'one');
      expect(await friend.resolve(teamId, item), isNull);
      await expectLater(
        friend.remove(await friend.view(teamId), item),
        throwsA(isA<SyncError>()),
      );
      await api.grant(published, item, desktop['key'], true);
      await expectLater(api.remove(published, item), throwsA(isA<SyncError>()));
      await api.grant(await current(), item, peer, true);
      final original = await current();
      final rotated = {...asset, 'name': 'rotated'};
      await api.replace(
        original,
        original['items'].single,
        rotated,
        identity: {
          ...identity,
          'secret': {'password': 'two'},
        },
      );
      final updated = await current();
      expect(
        (await friend.resolve(teamId, updated['items'].single))?['password'],
        'two',
      );
      await command('rotation');
      final snapshot = await api.snapshot(updated, original['revision']);
      expect(snapshot.items.single['asset'], asset);
      await expectLater(
        friend.snapshot(await friend.view(teamId), original['revision']),
        throwsA(isA<SyncError>()),
      );
      await api.remove(updated, updated['items'].single);
      await expectLater(
        api.restore(updated, snapshot),
        throwsA(isA<SyncError>()),
      );
      await api.restore(await current(), snapshot);
      final restoredView = await current();
      expect(
        (await api.resolve(teamId, restoredView['items'].single))?['password'],
        'one',
      );
      expect(await friend.resolve(teamId, item), isNull);
      expect(restoredView['members'].length, 3);
      await command('restored');
      final output = StringBuffer(), inputs = StringBuffer();
      final link = await LiveLink.start(
        api,
        await api.view(teamId),
        [peer],
        inputs.write,
        () {},
        (_) {},
      );
      await link.connect();
      final room = (await friend.view(teamId))['rooms'][0];
      final guest = await LiveLink.join(
        friend,
        room,
        output.write,
        () {},
        (_) {},
      );
      await guest.connect();
      Future<void> waitUntil(bool Function() condition) async {
        for (int n = 0; n < 100; n++) {
          if (condition()) return;
          await Future<void>.delayed(const Duration(milliseconds: 40));
        }
        fail('协作消息未收到');
      }

      try {
        expect(guest.writable, isFalse);
        link.enqueue('hello');
        await waitUntil(() => output.toString() == 'hello');
        await link.handover(peer);
        await waitUntil(() => guest.writable);
        guest.enqueue('date');
        await waitUntil(() => inputs.toString() == 'date');
        LiveLink.stopAll();
        expect(link.stopped && guest.stopped, isTrue);
      } finally {
        guest.stop();
        link.stop();
      }
      await mobile.changeItem('snippets', 'snip', null);
      await mobile.changeItem('tunnels', 'port', null);
      expect(mobile.items('snippets'), isEmpty);
      expect(mobile.items('tunnels'), isEmpty);
      await command('preview');
      await command('desktop-notes');
      expect(await mobile.account!.deviceNotes(), isEmpty);
      expect((await mobile.account!.loadProjects()).items, isEmpty);
      expect(await mobile.account!.previewInvites(), isEmpty);
      await mobile.logout();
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
      final invitations = await vault.account!.previewInvites();
      expect(invitations, hasLength(1));
      final invite = invitations.single;
      expect(invite.matches(a), isTrue);
      expect(invite.matches(b), isFalse);
      expect(
        invite.matches(Host.fromMap({...a.toMap(), 'port': 2022})),
        isFalse,
      );
      expect(invite.port, 5173);
      expect(invite.protocol, 'http');
      expect(invite.host, '127.0.0.1');
      expect(invite.expiresAt.isAfter(DateTime.now()), isTrue);
      final notes = await vault.account!.deviceNotes();
      expect(notes.first['name'], 'build');
      expect(notes.last['line'], 72);
      expect(notes.last['path'], '/var/日志.txt');
      expect(notes.last['hostId'], a.id);
      await vault.account!.sendDeviceNote(a, {
        'kind': 'command',
        'text': 'echo 早上好',
      });
      await expectLater(
        vault.account!.sendDeviceNote(b, {'kind': 'tmux', 'name': 'bad'}),
        throwsA(isA<SyncError>()),
      );
      await expectLater(
        vault.account!.sendDeviceNote(a, {'kind': 'command', 'text': 'a\nb'}),
        throwsA(isA<SyncError>()),
      );
      final projects = await vault.account!.loadProjects();
      expect(projects.items.single['name'], '示例');
      expect(projects.items.single['entries'][0]['cwd'], '/srv/site');
      projects.items.single['name'] = '手机更新';
      expect(
        await vault.account!.saveProjects(projects.revision, projects.items),
        2,
      );
      await expectLater(
        vault.account!.saveProjects(1, []),
        throwsA(isA<SyncError>()),
      );
      await command('phone-notes');
      expect(vault.account!.revision, 1);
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
      var closed = false;
      restored.onAccountClosed = () => closed = true;
      await command('revoke');
      await expectLater(restored.sync(), throwsA(isA<Revoked>()));
      expect(restored.account, isNull);
      expect(closed, isTrue);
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
