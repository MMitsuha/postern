import 'dart:convert';
import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/console.dart';
import 'package:postern/continuity.dart';
import 'package:postern/files.dart';
import 'package:postern/hosts.dart';
import 'package:postern/preview_session.dart';
import 'package:postern/vault.dart';
import 'package:xterm/xterm.dart';

import 'continuity_fixture.dart';

class _Vault extends Vault {
  @override
  Future<void> save(List<Host> next, [Map<String, String>? trust]) async {
    pins = trust ?? pins;
    hosts = next;
  }
}

void main() {
  testWidgets(
    'tmux creation, detach and reconnect keep the base shell and require consent to resume',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(350, 680);
      addTearDown(tester.view.reset);
      final server = (await tester.runAsync(
        () => Process.start(
          'node',
          ['test/fixture.mjs'],
          environment: {'TEST_TMUX': 'present'},
        ),
      ))!;
      addTearDown(() async {
        server.kill();
        await server.exitCode;
      });
      final port = int.parse(
        (await tester.runAsync(
          () => server.stdout
              .transform(utf8.decoder)
              .transform(const LineSplitter())
              .first,
        ))!,
      );
      final host = Host.fromMap({
        'id': 'saved',
        'address': '127.0.0.1',
        'port': port,
        'username': 'tester',
      });
      final account = TestAccount(host);
      final vault = _Vault()
        ..hosts = [host]
        ..account = account;
      await tester.pumpWidget(
        MaterialApp(
          home: Console(
            [(host: host, secret: 'fixture-only', privateKey: null)],
            vault,
            active: true,
            home: () {},
            close: () {},
          ),
        ),
      );
      Future<void> waitFor(Finder item) async {
        for (var i = 0; i < 80; i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 30)),
          );
          await tester.pump(const Duration(milliseconds: 100));
          if (item.hitTestable().evaluate().isNotEmpty) {
            await tester.pump(const Duration(milliseconds: 300));
            return;
          }
        }
        expect(item, findsOneWidget);
      }

      Future<void> tap(Finder item) async {
        await waitFor(item);
        await tester.tap(item);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
      }

      Future<void> manager() async {
        await waitFor(find.text('已连接'));
        await tap(find.byTooltip('会话操作'));
        await tap(find.text('tmux 会话'));
      }

      await tap(find.text('信任并连接'));
      await manager();
      await waitFor(find.text('暂无可进入的会话'));
      await tap(find.byTooltip('新建 tmux 会话'));
      await tester.enterText(find.byType(TextFormField), 'dev');
      await tap(find.text('创建'));
      await tap(find.text('dev'));
      await tap(find.byTooltip('发送 tmux 会话'));
      await tap(find.text('发送'));
      expect(account.sent.single, {'kind': 'tmux', 'name': 'dev'});
      await tap(find.byTooltip('分离 tmux'));
      await manager();
      await tap(find.byTooltip('重命名'));
      await tester.enterText(find.byType(TextFormField), 'deploy');
      await tap(find.text('保存'));
      await tap(find.text('deploy'));
      await waitFor(find.byTooltip('分离 tmux'));
      server.stdin.writeln('disconnect');
      await tap(find.text('重新连接'));
      await waitFor(find.text('恢复 tmux 会话？'));
      expect(find.textContaining('deploy'), findsOneWidget);
      expect(find.byTooltip('分离 tmux'), findsNothing);
      await tap(find.text('恢复'));
      await waitFor(find.byTooltip('分离 tmux'));
      server.stdin.writeln('disconnect');
      await tap(find.text('重新连接'));
      await tap(find.text('取消'));
      expect(find.byTooltip('分离 tmux'), findsNothing);
      await waitFor(find.text('已连接'));
      account.notes = [
        note({
          ...hostRef(host),
          'kind': 'file',
          'path': '/srv/work.txt',
          'line': 3,
        }),
      ];
      await tap(find.byTooltip('会话操作'));
      await tap(find.text('接收接力'));
      await waitFor(find.textContaining('第 3 行'));
      expect(find.byType(TextEditor), findsNothing);
      await tap(find.text('打开'));
      await waitFor(find.byTooltip('发送文件位置'));
      final field = tester
          .widget<TextField>(
            find.descendant(
              of: find.byType(TextEditor),
              matching: find.byType(TextField),
            ),
          )
          .controller!;
      expect(field.text, 'SFTP\n示例\nline three');
      expect(field.selection.baseOffset, 8);
      field.text = 'pending local edit';
      await tap(find.text('保存'));
      vault.hosts = [];
      await tap(find.widgetWithText(FilledButton, '保存'));
      await waitFor(find.textContaining('主机或连接已变化'));
      expect(field.text, 'pending local edit');
      vault.hosts = [host];
      await tester.pageBack();
      await tester.pumpAndSettle();
      account.notes = [
        note({...hostRef(host), 'kind': 'command', 'text': 'pwd'}),
      ];
      await tap(find.byTooltip('会话操作'));
      await tap(find.text('接收接力'));
      await waitFor(find.text('pwd'));
      await tester.enterText(find.byType(TextFormField), 'git status');
      await tester.pump();
      await tap(find.text('插入'));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 100)),
      );
      await tester.pump();
      final buffer = tester
          .widget<TerminalView>(find.byType(TerminalView))
          .terminal
          .buffer;
      expect(buffer.lines[0].getText().trimRight(), 'echo:git status');
      expect(buffer.cursorX, 15);
      account.projects = [
        {
          'id': '00000000-0000-4000-8000-000000000002',
          'name': '部署',
          'entries': [
            {...hostRef(host), 'cwd': '/var', 'ports': []},
          ],
          'snippetIds': ['s1'],
        },
      ];
      await tap(find.byTooltip('会话操作'));
      await tap(find.text('同步项目'));
      await tap(find.text('部署'));
      await tap(find.text('打开远端目录'));
      await tap(find.text('打开'));
      await waitFor(find.text('login.txt'));
      expect(buffer.cursorX, 15);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tap(find.text('查看日志'));
      PreviewSession.stopAll();
      await tap(find.text('插入'));
      expect(buffer.cursorX, 15);
      expect(find.text('同步项目'), findsOneWidget);
      await tap(find.text('查看日志'));
      await tap(find.text('插入'));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 100)),
      );
      await tester.pump();
      expect(
        buffer.getText().replaceAll('\n', '').trimRight(),
        'echo:git statusecho:tail service.log',
      );
      expect(buffer.cursorX, greaterThan(0));
      await manager();
      await waitFor(find.text('deploy'));
      PreviewSession.stopAll();
      await tap(find.text('deploy'));
      await waitFor(find.byTooltip('分离 tmux'));
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
