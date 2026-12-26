import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/console.dart';
import 'package:postern/hosts.dart';
import 'package:postern/main.dart';
import 'package:postern/vault.dart';
import 'package:xterm/xterm.dart';

class _Fixture extends Vault {
  @override
  Future<void> load() async {}
}

const _frame = Duration(milliseconds: 400);

Future<Vault> setup(WidgetTester tester, Size size) async {
  FlutterSecureStorage.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  final vault = _Fixture()
    ..hosts = [
      for (final name in ['alpha', 'beta', 'gamma'])
        Host.fromMap({
          'name': name,
          'address': '127.0.0.1',
          'port': 1,
          'username': name,
        }),
    ];
  await tester.pumpWidget(Postern(vault: vault));
  await tester.pumpAndSettle();
  return vault;
}

Future<void> open(WidgetTester tester, String name) async {
  if (find.byType(Console).evaluate().isNotEmpty) {
    await tester.tap(find.byTooltip('主机列表'));
    await tester.pump(_frame);
  }
  await tester.tap(find.text(name).first);
  await tester.pump();
  await tester.pump(_frame);
  await tester.enterText(find.byType(TextField).last, 'fixture');
  await tester.tap(find.text('连接'));
  await tester.pump(_frame);
  await tester.pump(_frame);
  await tester.pump(_frame);
}

Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(seconds: 16));
}

Future<void> swipe(WidgetTester tester, {bool left = true}) async {
  final y = tester.getCenter(find.byTooltip('主机列表')).dy;
  await tester.flingFrom(
    Offset(left ? 225 : 90, y),
    Offset(left ? -115 : 115, 0),
    1250,
  );
  await tester.pump();
  await tester.pump(_frame);
}

void main() {
  testWidgets(
    'phone swipes wrap, reveal selected tab, and rename only this session',
    (tester) async {
      final vault = await setup(tester, const Size(320, 640));
      await open(tester, 'alpha');
      final alpha = tester.state(find.byType(Console));
      await open(tester, 'beta');
      await open(tester, 'gamma');
      expect(find.text('3 · gamma').hitTestable(), findsOneWidget);
      await swipe(tester);
      expect(tester.state(find.byType(Console)), same(alpha));
      expect(find.text('1 · alpha').hitTestable(), findsOneWidget);
      await tester.longPress(find.text('1 · alpha'));
      await tester.pump();
      await tester.pump(_frame);
      expect(find.text('重命名会话'), findsOneWidget);
      await tester.enterText(find.byType(TextField).last, '转发节点');
      await tester.tap(find.text('保存'));
      await tester.pump(_frame);
      await tester.pump(_frame);
      expect(find.text('1 · 转发节点'), findsOneWidget);
      expect(find.text('转发节点'), findsOneWidget);
      expect(vault.hosts.first.name, 'alpha');
      expect(tester.state(find.byType(Console)), same(alpha));
      await swipe(tester, left: false);
      expect(find.text('3 · gamma').hitTestable(), findsOneWidget);
      expect(
        tester.widget<Console>(find.byType(Console)).route.last.host.name,
        'gamma',
      );
      await finish(tester);
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.iOS,
      TargetPlatform.android,
    }),
  );

  testWidgets(
    'tablet swipes keep split and swap the pinned terminal in place',
    (tester) async {
      await setup(tester, const Size(1152, 760));
      await open(tester, 'alpha');
      await open(tester, 'beta');
      await open(tester, 'gamma');
      await tester.tap(find.byTooltip('左右分屏'));
      await tester.pump();
      final consoles = find.byType(Console);
      final active = find.byWidgetPredicate((w) => w is Console && w.active);
      expect(consoles, findsNWidgets(2));
      final alpha = tester.state(consoles.first);
      final gamma = tester.state(active);
      await swipe(tester);
      expect(tester.state(active), same(alpha));
      expect(tester.state(consoles.last), same(gamma));
      await swipe(tester);
      expect(tester.widget<Console>(active).route.last.host.name, 'beta');
      expect(tester.state(consoles.last), same(gamma));
      tester.view.physicalSize = const Size(320, 640);
      await tester.pump();
      await tester.pump(_frame);
      expect(consoles, findsOneWidget);
      expect(find.text('2 · beta').hitTestable(), findsOneWidget);
      tester.view.physicalSize = const Size(1152, 760);
      await tester.pump(_frame);
      expect(consoles, findsNWidgets(2));
      expect(tester.state(consoles.last), same(gamma));
      await finish(tester);
    },
  );

  testWidgets(
    'pinch scales only the terminal and title toggles tools without changing selection',
    (tester) async {
      await setup(tester, const Size(320, 640));
      await open(tester, 'alpha');
      final finder = find.byType(TerminalView);
      TerminalView view() => tester.widget<TerminalView>(finder);
      final initialState = tester.state(finder);
      final output = <String>[];
      final terminal = view().terminal;
      terminal.onOutput = output.add;
      terminal.write('sample text');
      await tester.pump();
      await tester.longPressAt(tester.getTopLeft(finder) + const Offset(18, 8));
      expect(view().controller!.selection, isNotNull);

      Future<void> toggle() async {
        await tester.tap(find.text('alpha'));
        await tester.pump(const Duration(milliseconds: 80));
        await tester.tap(find.text('alpha'));
        await tester.pump(_frame);
      }

      await toggle();
      expect(find.byTooltip('SFTP 文件'), findsNothing);
      expect(view().controller!.selection, isNotNull);
      await toggle();
      expect(find.byTooltip('SFTP 文件'), findsOneWidget);
      expect(tester.state(finder), same(initialState));
      expect(view().controller!.selection, isNotNull);

      view().controller!.clearSelection();
      terminal.write('\x1b[?1049h');
      await tester.pump();
      expect(terminal.isUsingAltBuffer, isTrue);
      view().focusNode!.requestFocus();
      await tester.pump();
      expect(view().focusNode!.hasFocus, isTrue);
      final center = tester.getCenter(finder);
      final a = await tester.startGesture(center - const Offset(0, 40));
      final b = await tester.startGesture(center + const Offset(0, 40));
      await a.moveBy(const Offset(0, -60));
      await b.moveBy(const Offset(0, 60));
      await tester.pump();
      expect(view().textStyle.fontSize, 20);
      await a.moveTo(center - const Offset(0, 20));
      await b.moveTo(center + const Offset(0, 20));
      await tester.pump();
      await a.up();
      await b.up();
      expect(view().textStyle.fontSize, 11);
      expect(output, isEmpty);
      expect(view().focusNode!.hasFocus, isTrue);
      expect(tester.state(finder), same(initialState));
      await tester.drag(finder, const Offset(0, -100));
      await tester.pump();
      expect(output, isNotEmpty);
      expect(view().textStyle.fontSize, 11);
      await finish(tester);
    },
  );
}
