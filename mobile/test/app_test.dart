import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/main.dart';
import 'package:postern/console.dart';
import 'package:postern/hosts.dart';
import 'package:postern/sync.dart';
import 'package:postern/sync_page.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

class MemoryVault extends Vault {
  @override
  Future<void> load() async {}
  @override
  Future<void> save(List<Host> next, [Map<String, String>? trust]) async {
    hosts = next;
    pins = trust ?? pins;
  }
}

void main() {
  const phones = TargetPlatformVariant({
    TargetPlatform.android,
    TargetPlatform.iOS,
  });

  Future<void> inventory(
    WidgetTester tester,
    Size size,
    List<Host> hosts,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    final vault = MemoryVault()..hosts = hosts;
    await tester.pumpWidget(Postern(vault: vault, useLock: true));
    await tester.pumpAndSettle();
  }

  testWidgets('empty phone shows one add action and no list controls', (
    tester,
  ) async {
    await inventory(tester, const Size(320, 568), []);
    expect(find.byType(TextField), findsNothing);
    expect(find.text('收藏'), findsNothing);
    expect(find.byTooltip('新建主机'), findsNothing);
    expect(find.text('添加第一台主机'), findsOneWidget);
    expect(find.text('快速连接'), findsOneWidget);
    expect(find.byTooltip('加密同步'), findsOneWidget);
    expect(find.byTooltip('应用锁'), findsOneWidget);
    await tester.tap(find.byTooltip('工作区工具'));
    await tester.pumpAndSettle();
    expect(find.text('导入加密备份'), findsOneWidget);
    expect(find.text('身份与密钥'), findsOneWidget);
  }, variant: phones);

  testWidgets('long group and tags fit and remain searchable', (tester) async {
    final group = 'a' * 60;
    final tag = 'b' * 28 + 'tail';
    await inventory(tester, const Size(375, 667), [
      Host.fromMap({
        'address': 'dev.test',
        'username': 'dev',
        'group': group,
        'tags': [tag],
      }),
      Host.fromMap({'address': 'other.test', 'username': 'ops'}),
    ]);
    expect(tester.takeException(), isNull);
    await tester.tap(find.text(group).first);
    await tester.pumpAndSettle();
    expect(find.text('other.test'), findsNothing);
    await tester.tap(find.text('全部'));
    await tester.enterText(find.byType(TextField), 'tail');
    await tester.pumpAndSettle();
    expect(find.text('dev.test'), findsOneWidget);
    expect(find.text('other.test'), findsNothing);
    await tester.tap(find.byTooltip('主机操作'));
    await tester.pumpAndSettle();
    expect(find.text('片段与转发'), findsOneWidget);
  }, variant: phones);

  testWidgets('landscape keyboard leaves the first search result reachable', (
    tester,
  ) async {
    await inventory(tester, const Size(780, 360), [
      Host.fromMap({
        'address': 'dev.test',
        'username': 'tester',
        'group': 'Engineering/Platform/Mobile/Continuous-Integration/Staging',
        'tags': ['ios-build-agent-long-tag-1234567', 'arm64'],
      }),
    ]);
    await tester.enterText(find.byType(TextField), 'dev');
    tester.view.viewInsets = const FakeViewPadding(bottom: 190);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('dev.test').hitTestable(), findsOneWidget);
    expect(
      tester.getRect(find.byType(ListTile)).bottom,
      lessThanOrEqualTo(170),
    );
    expect(find.byTooltip('主机操作').hitTestable(), findsOneWidget);
    tester.view.resetViewInsets();
    await tester.pumpAndSettle();
    expect(find.byTooltip('新建主机'), findsOneWidget);
    tester.view.viewInsets = const FakeViewPadding(bottom: 190);
    await tester.pumpAndSettle();
    await tester.tap(find.text('dev.test'));
    await tester.pumpAndSettle();
    expect(find.text('连接主机'), findsOneWidget);
  }, variant: phones);

  testWidgets(
    'returning home keeps terminal widgets alive and each tab closes independently',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1152, 760);
      addTearDown(tester.view.reset);
      final vault = MemoryVault();
      vault.hosts = [
        for (final label in ['alpha', 'beta'])
          Host.fromMap({
            'name': label,
            'address': '127.0.0.1',
            'port': 1,
            'username': label,
          }),
      ];
      await tester.pumpWidget(Postern(vault: vault));
      await tester.pumpAndSettle();
      Future<void> open(String label) async {
        await tester.tap(find.text(label).first);
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField).last, 'fixture');
        await tester.tap(find.text('连接'));
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump(const Duration(milliseconds: 400));
      }

      await open('alpha');
      final first = tester.state(find.byType(Console));
      await tester.tap(find.byTooltip('主机列表'));
      await tester.pump(const Duration(milliseconds: 400));
      await open('beta');
      expect(find.byType(Console, skipOffstage: false), findsNWidgets(2));
      await tester.tap(find.byTooltip('左右分屏'));
      await tester.pump();
      expect(find.byType(Console), findsNWidgets(2));
      expect(tester.getSize(find.byType(Console).first).width, lessThan(600));
      await tester.tap(find.byTooltip('结束分屏'));
      await tester.pump();
      await tester.tap(find.text('1 · alpha'));
      await tester.pump();
      expect(tester.state(find.byType(Console)), same(first));
      await tester.tap(find.byTooltip('会话操作'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.text('断开连接'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.text('断开连接').last);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(Console, skipOffstage: false), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      // Drain the two socket deadlines on the widget test's virtual clock.
      await tester.pump(const Duration(seconds: 16));
    },
  );

  testWidgets('encrypted sync validates server before sending credentials', (
    tester,
  ) async {
    await inventory(tester, const Size(320, 568), []);
    await tester.tap(find.byTooltip('加密同步'));
    await tester.pumpAndSettle();
    expect(find.text('登录并同步').hitTestable(), findsOneWidget);
    expect(find.byType(SwitchListTile), findsNothing);
    await tester.enterText(find.byType(TextField).first, 'http://example.com');
    await tester.tap(find.text('登录并同步'));
    await tester.pumpAndSettle();
    expect(find.textContaining('必须使用 HTTPS'), findsOneWidget);
  }, variant: phones);

  testWidgets('registration checks the phrase and keeps host merge opt-in', (
    tester,
  ) async {
    await inventory(tester, const Size(320, 568), [
      Host.fromMap({'address': 'dev.test', 'username': 'dev'}),
    ]);
    await tester.tap(find.byTooltip('加密同步'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('注册'));
    await tester.pumpAndSettle();
    expect(find.textContaining('丢失后无法找回'), findsOneWidget);
    final merge = tester.widget<SwitchListTile>(find.byType(SwitchListTile));
    expect(merge.value, isFalse);
    await tester.enterText(find.byType(TextField).at(3), 'example phrase');
    await tester.ensureVisible(find.text('注册并同步'));
    await tester.tap(find.text('注册并同步'));
    await tester.pumpAndSettle();
    expect(find.text('两次同步口令不同。'), findsOneWidget);
    await tester.ensureVisible(find.text('登录'));
    await tester.tap(find.text('登录'));
    await tester.pumpAndSettle();
    expect(find.text('确认同步口令'), findsNothing);
    expect(find.text('两次同步口令不同。'), findsNothing);
  }, variant: phones);

  testWidgets(
    'restoring an offline copy keeps changes pending on logout cancel',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      final vault = Vault()
        ..account = SyncAccount.restore({
          'endpoint': 'https://sync.example',
          'username': 'dev',
          'revision': 3,
          'device': 'phone',
          'token': 'fixture-only',
          'key': base64Encode(List.filled(32, 1)),
          'base': emptyWorkspace,
        })
        ..hosts = [
          Host.fromMap({'address': 'dev.test', 'username': 'dev'}),
        ]
        ..pending = true;
      await vault.archive();
      vault.hosts = [];
      vault.pending = false;
      await tester.pumpWidget(MaterialApp(home: SyncPage(vault: vault)));
      await tester.pumpAndSettle();
      expect(find.textContaining('版本 3'), findsOneWidget);
      expect(find.text('导入加密离线修改'), findsOneWidget);
      await tester.tap(find.text('查看本机离线副本 1'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('恢复'));
      await tester.pumpAndSettle();
      expect(find.text('导入加密离线修改'), findsNothing);
      expect(find.text('加密导出待上传修改'), findsOneWidget);
      expect(find.textContaining('dev.test'), findsOneWidget);
      await tester.tap(find.text('退出同步账号'));
      await tester.pumpAndSettle();
      expect(find.text('同步成功后退出'), findsOneWidget);
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();
      expect(vault.pending, isTrue);
      expect(vault.hosts.single.address, 'dev.test');
      expect(find.text('立即同步').hitTestable(), findsOneWidget);
    },
  );

  testWidgets(
    'small phone: save and search a favorite, then cancel a quick login without saving the host',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      final vault = MemoryVault();
      await tester.pumpWidget(Postern(vault: vault));
      await tester.pumpAndSettle();
      Future<void> tap(String label) async {
        final item = find.text(label);
        await tester.ensureVisible(item);
        await tester.tap(item);
        await tester.pumpAndSettle();
      }

      await tap('添加第一台主机');
      await tester.enterText(find.byType(TextFormField).at(0), 'Gateway');
      await tester.enterText(find.byType(TextFormField).at(1), 'example.org');
      await tester.enterText(find.byType(TextFormField).at(2), 'alice');
      await tap('加入收藏');
      await tap('保存主机');
      expect(vault.hosts.single.favorite, isTrue);
      expect(find.text('Gateway'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'other');
      await tester.pumpAndSettle();
      expect(find.text('没有匹配的主机'), findsOneWidget);
      await tap('快速连接');
      await tester.enterText(find.byType(TextFormField).first, 'test.example');
      await tester.enterText(find.byType(TextFormField).at(1), 'demo');
      await tap('选择登录方式');
      expect(find.text('demo@test.example:22'), findsOneWidget);
      await tap('取消');
      expect(vault.hosts.length, 1);
    },
  );
}
