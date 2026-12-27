import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/continuity.dart';
import 'package:postern/device_notes.dart';
import 'package:postern/hosts.dart';
import 'package:postern/preview_session.dart';
import 'package:postern/vault.dart';

import 'continuity_fixture.dart';

void main() {
  late Vault vault;
  late TestAccount account;
  late TestConnection connection;
  bool personal = true;
  String? inserted, attached;
  bool Function()? canAttach;
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    account = TestAccount();
    vault = Vault()
      ..hosts = [saved]
      ..account = account;
    connection = TestConnection();
    personal = true;
    inserted = attached = null;
  });

  SessionAccess? session() =>
      SessionAccess.forSession(vault, saved, connection, () => personal);
  Future<void> setup(WidgetTester tester) async {
    final notes = DeviceNotes(session()!);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => Column(
              children: [
                TextButton(
                  onPressed: () => notes.receive(
                    context,
                    insert: (value) => inserted = value,
                    attach: (name, current) async {
                      attached = name;
                      canAttach = current;
                    },
                  ),
                  child: const Text('接收'),
                ),
                TextButton(
                  onPressed: () => notes.sendCommand(context),
                  child: const Text('命令'),
                ),
                TextButton(
                  onPressed: () => notes.sendLocation(context, '/work/data', 3),
                  child: const Text('位置'),
                ),
                TextButton(
                  onPressed: () => notes.sendTmux(context, 'dev'),
                  child: const Text('会话'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> tap(WidgetTester tester, String text) async {
    await tester.tap(find.text(text));
    await tester.pumpAndSettle();
  }

  test('requires a direct personal session and an unchanged saved host in the synced workspace', () {
    expect(session(), isNotNull);
    personal = false;
    expect(session(), isNull);
    personal = true;
    for (final change in [
      {'port': 2222},
      {'id': 'different'},
      {'address': 'other.test'},
      {'username': 'root'},
      {'proxyJumpId': 'jump'},
      {'transport': 'mosh'},
    ]) {
      vault.hosts = [
        Host.fromMap({...saved.toMap(), ...change}),
      ];
      expect(session(), isNull);
    }
    vault.hosts = [saved];
    account.base.rows[saved.id]!['team'] = 'team';
    expect(session(), isNull);
  });

  testWidgets(
    'draft insertion is editable, explicit, single-line, and sends no return',
    (tester) async {
      account.notes = [
        note({'kind': 'command', 'text': 'echo one'}),
        note({'kind': 'command', 'text': 'wrong', 'sshPort': 2222}),
        note({'kind': 'command', 'text': 'expired'}, expired: true),
        note({'kind': 'command', 'text': 'bad\ncommand'}),
      ];
      await setup(tester);
      await tap(tester, '接收');
      expect(find.text('echo one'), findsOneWidget);
      expect(find.textContaining('ops@dev.example:22'), findsOneWidget);
      expect(inserted, isNull);
      await tester.enterText(find.byType(TextFormField), 'bad\rcommand');
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, '插入'))
            .onPressed,
        isNull,
      );
      await tester.enterText(find.byType(TextFormField), 'echo 中文');
      await tester.pump();
      await tap(tester, '插入');
      expect(inserted, 'echo 中文');
    },
  );

  testWidgets(
    'cancel, withdrawal, identity change, lock and connection loss invalidate dialogs',
    (tester) async {
      account.notes = [
        note({'kind': 'command', 'text': 'echo one'}),
      ];
      await setup(tester);
      await tap(tester, '接收');
      await tap(tester, '取消');
      expect(inserted, isNull);
      for (final invalidate in [
        () {
          account.notes = [];
        },
        () {
          account.notes = [
            note({'kind': 'command', 'text': 'different'}),
          ];
        },
        () {
          vault.account = TestAccount();
        },
        () {
          vault.hosts = [];
        },
        () {
          personal = false;
        },
        () {
          connection.active = false;
        },
        PreviewSession.stopAll,
      ]) {
        vault.account = account;
        vault.hosts = [saved];
        personal = connection.active = true;
        account.notes = [
          note({'kind': 'command', 'text': 'echo one'}),
        ];
        await tap(tester, '接收');
        invalidate();
        await tap(tester, '插入');
        expect(inserted, isNull);
      }
    },
  );

  testWidgets(
    'tmux handoff only attaches after confirmation and account revalidation',
    (tester) async {
      account.notes = [
        note({'kind': 'tmux', 'name': 'dev'}),
      ];
      await setup(tester);
      await tap(tester, '接收');
      expect(attached, isNull);
      await tap(tester, '进入');
      expect(attached, 'dev');
      expect(canAttach!(), isTrue);
      vault.hosts = [];
      expect(canAttach!(), isFalse);
      vault.hosts = [saved];
      attached = null;
      await tap(tester, '接收');
      account.revoked = true;
      await tap(tester, '进入');
      expect(attached, isNull);
      expect(vault.account, isNull);
    },
  );

  testWidgets(
    'only the requested file location, session name or explicit draft is sent',
    (tester) async {
      await setup(tester);
      await tap(tester, '位置');
      await tap(tester, '取消');
      expect(account.sent, isEmpty);
      await tap(tester, '位置');
      await tap(tester, '发送');
      await tap(tester, '会话');
      await tap(tester, '发送');
      await tap(tester, '命令');
      await tester.enterText(find.byType(TextFormField), 'git status');
      await tester.pump();
      await tap(tester, '发送');
      expect(account.sent, [
        {'kind': 'file', 'path': '/work/data', 'line': 3},
        {'kind': 'tmux', 'name': 'dev'},
        {'kind': 'command', 'text': 'git status'},
      ]);
    },
  );
}
