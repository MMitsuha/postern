import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/main.dart';
import 'package:postern/hosts.dart';
import 'package:postern/vault.dart';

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
  testWidgets('encrypted sync validates server before sending credentials', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 640);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(Postern(vault: MemoryVault()));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('加密同步'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'http://example.com');
    await tester.ensureVisible(find.text('登录并同步'));
    await tester.tap(find.text('登录并同步'));
    await tester.pumpAndSettle();
    expect(find.textContaining('必须使用 HTTPS'), findsOneWidget);
  });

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
