import 'dart:io';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/assistant.dart';
import 'package:postern/hosts.dart';
import 'package:postern/team.dart';
import 'package:postern/team_editor.dart';
import 'package:postern/terminal_tools.dart';
import 'package:postern/transfer_cache.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

void main() {
  test('cache authenticates path, offset, key and contents', () {
    final cache = TransferCache(Directory.systemTemp, randomBytes(32));
    final bytes = utf8.encode('partial data');
    final ciphertext = cache.seal('host-a', 32, bytes);
    expect(ciphertext.length, bytes.length + TransferCache.overhead);
    expect(cache.unseal('host-a', 32, ciphertext), bytes);
    expect(cache.seal('host-a', 32, bytes), isNot(ciphertext));
    expect(() => cache.unseal('host-b', 32, ciphertext), throwsFormatException);
    expect(() => cache.unseal('host-a', 0, ciphertext), throwsFormatException);
    expect(
      () => TransferCache(
        Directory.systemTemp,
        randomBytes(32),
      ).unseal('host-a', 32, ciphertext),
      throwsFormatException,
    );
    ciphertext.last ^= 1;
    expect(() => cache.unseal('host-a', 32, ciphertext), throwsFormatException);
  });
  test('share failure removes the transient plaintext', () async {
    final root = await Directory.systemTemp.createTemp('cache-test-');
    addTearDown(() => root.delete(recursive: true));
    final cache = TransferCache(
      Directory('${root.path}/parts'),
      randomBytes(32),
    );
    late File exported;
    await expectLater(
      cache.export(
        'sample',
        (file) async {
          await file.writeString('hello');
        },
        (file) async {
          exported = file;
          expect(await file.readAsString(), 'hello');
          throw StateError('share failed');
        },
      ),
      throwsStateError,
    );
    expect(await exported.exists(), isFalse);
  });
  test('completion requires a known cwd for relative paths and rejects shell syntax', () {
    final dir = shellDirectory(['file://server/home/A%20B']);
    expect(dir, '/home/A B');
    expect(shellDirectory(['https://server/foo']), isNull);
    expect(shellDirectory(['file:///tmp/%00']), isNull);
    expect(PathQuery.parse('cat work/ar', null), isNull);
    final q = PathQuery.parse('cat work/ar', dir)!;
    expect(q.directory, '/home/A B/work/');
    expect(q.match('archive', false), 'cat work/archive');
    expect(q.match('archive;id', false), isNull);
    expect(q.match('archive\nid', false), isNull);
    expect(
      PathQuery.parse('cd ~/.co', null)!.match('.config', true),
      'cd ~/.config/',
    );
    expect(PathQuery.parse('cat /', dir)!.match('.profile', false), isNull);
    expect(PathQuery.parse('cat "work/x', dir), isNull);
    expect(PathQuery.parse(r'cat $HOME/zz', dir), isNull);
  });
  testWidgets('search and preview selected terminal rows in output order', (
    tester,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    final v = Vault();
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () async {
                final selected = await Navigator.push<String>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => const OutputSearch([
                      'First Error',
                      'Other',
                      'Last error',
                    ]),
                  ),
                );
                if (context.mounted) {
                  await Navigator.push<void>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => AssistantPage(v, selection: selected),
                    ),
                  );
                }
              },
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'error');
    await tester.pumpAndSettle();
    expect(find.text('Other'), findsNothing);
    await tester.tap(find.byTooltip('区分大小写'));
    await tester.pumpAndSettle();
    expect(find.text('First Error'), findsNothing);
    await tester.tap(find.byTooltip('区分大小写'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Last error'));
    await tester.tap(find.text('First Error'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('预览并分析'));
    await tester.pumpAndSettle();
    expect(find.text('First Error\nLast error'), findsOneWidget);
    expect(find.textContaining('尚未发送'), findsOneWidget);
  });
  test(
    'team asset projection strips unrelated fields and rejects invalid ports',
    () {
      final asset = {
        'kind': 'host',
        'name': 'server',
        'address': 'host.test',
        'port': 22,
        'username': 'root',
        'group': '',
      };
      expect(
        teamAsset({...asset, 'identityId': 'private', 'startupCommand': 'pwd'}),
        asset,
      );
      expect(
        () => teamAsset({...asset, 'port': 65536}),
        throwsA(isA<SyncError>()),
      );
      expect(
        shareableIdentity({
          'kind': 'key',
          'syncMode': 'local',
          'secret': {'privateKey': 'k'},
        }),
        false,
      );
    },
  );
  testWidgets(
    'team edits confirm recipients and never display private material',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(420, 926);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        const MaterialApp(
          home: TeamEditor(
            {
              'kind': 'host',
              'name': 'demo',
              'address': 'host.test',
              'port': 22,
              'username': 'user',
              'group': '',
            },
            identities: [
              {
                'id': 'a',
                'kind': 'password',
                'name': 'new password',
                'secret': {'password': 'fixture-only'},
              },
            ],
            editing: true,
            protected: true,
            recipients: ['operator'],
          ),
        ),
      );
      await tester.tap(find.text('保留现有凭据').first);
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('new password').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('检查并确认'));
      await tester.pumpAndSettle();
      expect(find.textContaining('operator'), findsOneWidget);
      expect(find.textContaining('fixture-only'), findsNothing);
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();
      expect(find.byType(TeamEditor), findsOneWidget);
    },
  );
  testWidgets(
    'snapshot preview discloses removed entries and requires confirmation',
    (tester) async {
      final team = <String, dynamic>{
        'name': 'demo',
        'items': [
          {
            'id': 'one',
            'asset': {
              'name': 'old',
              'kind': 'snippet',
              'command': 'echo ok',
              'group': '',
            },
          },
        ],
      };
      await tester.pumpWidget(
        MaterialApp(
          home: SnapshotPreview(team, (
            team: 'id',
            version: 7,
            items: <Json>[],
          )),
        ),
      );
      expect(find.text('移除 · old'), findsOneWidget);
      await tester.tap(find.text('恢复此版本'));
      await tester.pumpAndSettle();
      expect(find.text('替换当前团队库？'), findsOneWidget);
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();
      expect(find.byType(SnapshotPreview), findsOneWidget);
    },
  );
}
