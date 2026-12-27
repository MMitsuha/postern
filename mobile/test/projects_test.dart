import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/app_lock.dart';
import 'package:postern/continuity.dart';
import 'package:postern/hosts.dart';
import 'package:postern/main.dart';
import 'package:postern/projects.dart';
import 'package:postern/preview_session.dart';
import 'package:postern/sync.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

import 'continuity_fixture.dart';

class _Vault extends Vault {
  @override
  Future<void> load() async {}
  @override
  Future<int> sync({SyncAccount? login, bool mergeLocal = false}) async => 0;
}

const projectId = '00000000-0000-4000-8000-000000000002';
Json project() => {
  'id': projectId,
  'name': '服务端',
  'entries': [
    {
      ...target,
      'cwd': '/srv/web',
      'ports': [
        {'name': 'Web', 'host': '127.0.0.1', 'port': 8080, 'protocol': 'http'},
      ],
    },
    {...target, 'hostId': 'deleted', 'cwd': '/home/old', 'ports': []},
  ],
  'snippetIds': ['s1', 'gone'],
};

void main() {
  late Vault vault;
  late TestAccount account;
  late TestConnection connection;
  ProjectChoice? chosen;
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    account = TestAccount()..projects = [project()];
    vault = _Vault()
      ..hosts = [saved]
      ..account = account;
    connection = TestConnection();
    chosen = null;
  });

  Future<void> tap(WidgetTester tester, Finder item) async {
    await tester.pump();
    if (item.evaluate().isEmpty) {
      await tester.drag(find.byType(ListView).last, const Offset(0, -400));
      await tester.pumpAndSettle();
    }
    await tester.ensureVisible(item);
    await tester.pump();
    await tester.tap(item);
    await tester.pumpAndSettle();
  }

  Future<void> open(WidgetTester tester, {bool connected = true}) async {
    await tester.pumpWidget(
      MaterialApp(
        builder: (_, child) => AppLock(
          storage: vault.storage,
          verify: () async => true,
          child: child!,
        ),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                chosen = await Navigator.push<ProjectChoice>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => ProjectsPage(
                      vault,
                      account,
                      session: connected
                          ? SessionAccess.forSession(
                              vault,
                              saved,
                              connection,
                              () => true,
                            )
                          : null,
                      cwd: '/work/active',
                    ),
                  ),
                );
              },
              child: const Text('打开项目'),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    if (find.text('解锁 Postern').evaluate().isNotEmpty) {
      await tap(tester, find.text('解锁 Postern'));
    }
    await tap(tester, find.text('打开项目'));
  }

  Future<void> resume(WidgetTester tester) async {
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
      await tester.pump();
    }
    if (find.text('解锁 Postern').evaluate().isNotEmpty) {
      await tap(tester, find.text('解锁 Postern'));
    }
  }

  testWidgets(
    'a new save in an unlocked editor works while an old delete confirmation expires',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({AppLockState.keyName: '1'});
      await open(tester);
      await tap(tester, find.text('服务端'));
      await tap(tester, find.text('删除项目'));
      await resume(tester);
      await tap(tester, find.text('删除'));
      expect(account.projects.single, project());
      await tap(tester, find.text('编辑项目'));
      await tester.enterText(
        find.widgetWithText(TextFormField, '项目名称'),
        '回来后保存',
      );
      await resume(tester);
      await tap(tester, find.text('保存到账号'));
      expect(account.revision, 6);
      expect(account.projects.single['name'], '回来后保存');
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets(
    'a fresh save never follows an account or SSH session change after resume',
    (tester) async {
      await open(tester);
      await tap(tester, find.byTooltip('新建项目'));
      await tester.enterText(find.widgetWithText(TextFormField, '项目名称'), '未上传');
      await resume(tester);
      final other = TestAccount();
      vault.account = other;
      await tap(tester, find.text('保存到账号'));
      expect(other.revision, 5);
      expect(account.revision, 5);
      vault.account = account;
      connection.active = false;
      await tap(tester, find.text('保存到账号'));
      expect(account.revision, 5);
      expect(find.text('未上传'), findsOneWidget);
    },
  );

  testWidgets(
    'template confirmation starts after entering parameters and can be retried after a lock',
    (tester) async {
      (account.base.document['snippets'] as List).single['command'] =
          'tail {{file:service.log}}';
      await open(tester);
      await tap(tester, find.text('服务端'));
      await tap(tester, find.text('查看日志'));
      await tester.enterText(find.byType(TextFormField), 'app.log');
      await tap(tester, find.text('核对目标'));
      await resume(tester);
      await tap(tester, find.text('插入'));
      expect(chosen, isNull);
      expect(find.text('app.log'), findsOneWidget);
      await tap(tester, find.text('核对目标'));
      await tap(tester, find.text('插入'));
      expect(chosen?.command, 'tail app.log');
    },
  );

  testWidgets(
    'projects resolve direct host, ports and snippets, showing stale references without auto execution',
    (tester) async {
      await open(tester);
      await tap(tester, find.text('服务端'));
      expect(find.textContaining('/srv/web'), findsOneWidget);
      expect(find.textContaining('http://127.0.0.1:8080'), findsOneWidget);
      expect(find.textContaining('主机已失效'), findsOneWidget);
      expect(find.textContaining('片段已失效'), findsOneWidget);
      expect(chosen, isNull);
      await tap(tester, find.text('查看日志'));
      await tap(tester, find.text('取消'));
      expect(chosen, isNull);
      await tap(tester, find.text('查看日志'));
      await tap(tester, find.text('插入'));
      expect(chosen?.command, 'tail service.log');
      expect(chosen?.host, saved);
    },
  );

  testWidgets(
    'an account project selects only a verified saved host for login',
    (tester) async {
      await open(tester, connected: false);
      await tap(tester, find.text('服务端'));
      await tap(tester, find.text('登录主机'));
      expect(chosen?.host, saved);
      expect(chosen?.projectId, projectId);
      expect(chosen?.command, isNull);
    },
  );

  testWidgets(
    'the workspace menu leads to regular SSH sign-in for a project, never to a command',
    (tester) async {
      await tester.pumpWidget(Postern(vault: vault));
      await tester.pumpAndSettle();
      await tap(tester, find.byTooltip('工作区工具'));
      await tap(tester, find.text('同步项目'));
      PreviewSession.stopAll();
      await tap(tester, find.text('服务端'));
      await tap(tester, find.text('登录主机'));
      expect(find.text('连接主机'), findsOneWidget);
      expect(find.text('tail service.log'), findsNothing);
    },
  );

  testWidgets(
    'project creation syncs only host reference, cwd, loopback port and snippet ID',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(350, 700);
      addTearDown(tester.view.reset);
      await open(tester);
      await tap(tester, find.byTooltip('新建项目'));
      await tester.enterText(find.widgetWithText(TextFormField, '项目名称'), '新项目');
      await tap(tester, find.text('添加端口'));
      await tester.enterText(find.widgetWithText(TextFormField, '端口名称'), '开发');
      await tester.enterText(find.widgetWithText(TextFormField, '端口号'), '9000');
      await tap(tester, find.text('添加'));
      await tap(tester, find.text('选择片段'));
      await resume(tester);
      await tap(tester, find.text('查看日志'));
      await tap(tester, find.text('完成'));
      await tap(tester, find.text('保存到账号'));
      expect(account.revision, 6);
      expect(account.projects.first, project());
      final created = account.projects.last;
      expect(created['id'], hasLength(36));
      expect(created, {
        'id': created['id'],
        'name': '新项目',
        'entries': [
          {
            ...target,
            'cwd': '/work/active',
            'ports': [
              {
                'name': '开发',
                'host': '127.0.0.1',
                'port': 9000,
                'protocol': 'http',
              },
            ],
          },
        ],
        'snippetIds': ['s1'],
      });
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'the project picker can find a direct host and a synced snippet in long lists',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      for (var i = 0; i < 250; i++) {
        final host = Host.fromMap({
          ...saved.toMap(),
          'id': 'id$i',
          'address': 'node-$i.example',
          'name': 'machine $i',
        });
        vault.hosts.add(host);
        account.base.hosts[host.id] = host;
        account.base.rows[host.id] = {...host.toMap(), 'identityId': ''};
        (account.base.document['snippets'] as List).add({
          'id': 'step$i',
          'name': '检查 $i',
          'command': 'pwd',
        });
      }
      await open(tester, connected: false);
      await tap(tester, find.byTooltip('新建项目'));
      await tester.enterText(
        find.widgetWithText(TextFormField, '项目名称'),
        '测试服务',
      );
      await tap(tester, find.text('添加主机'));
      await tester.enterText(
        find.widgetWithText(TextField, '搜索主机'),
        'node-249',
      );
      await tap(tester, find.textContaining('node-249.example'));
      await tap(tester, find.text('选择片段'));
      await tester.enterText(find.widgetWithText(TextField, '搜索片段'), '249');
      await tap(tester, find.text('检查 249'));
      await tap(tester, find.text('完成'));
      await tap(tester, find.text('保存到账号'));
      expect(account.projects.last['snippetIds'], ['step249']);
      expect(account.projects.last['entries'].single['hostId'], 'id249');
    },
  );

  testWidgets(
    'a stale revision preserves the editor draft and requires a refresh before deletion',
    (tester) async {
      await open(tester);
      await tap(tester, find.text('服务端'));
      await tap(tester, find.text('编辑项目'));
      await tester.enterText(find.widgetWithText(TextFormField, '项目名称'), '未保存');
      account.revision++;
      await resume(tester);
      await tap(tester, find.text('保存到账号'));
      expect(find.textContaining('冲突'), findsOneWidget);
      await tester.drag(find.byType(ListView).last, const Offset(0, 550));
      await tester.pumpAndSettle();
      expect(find.text('未保存'), findsOneWidget);
      expect(account.projects.single, project());
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tap(tester, find.byTooltip('刷新项目'));
      if (find.text('删除项目').evaluate().isEmpty) {
        await tap(tester, find.text('服务端'));
      }
      await tap(tester, find.text('删除项目'));
      await tap(tester, find.text('删除'));
      expect(account.projects, isEmpty);
      expect(account.revision, 7);
    },
  );

  testWidgets('disconnect during snippet confirmation prevents insertion', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, find.text('服务端'));
    await tap(tester, find.text('查看日志'));
    connection.active = false;
    await tap(tester, find.text('插入'));
    expect(chosen, isNull);
    expect(find.textContaining('连接已变化'), findsOneWidget);
  });
}
