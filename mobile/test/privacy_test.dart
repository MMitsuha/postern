import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/app_lock.dart';
import 'package:postern/connection.dart';
import 'package:postern/session_tools.dart';
import 'package:postern/vault.dart';
import 'package:postern/files.dart';
import 'package:postern/hosts.dart';

void main() {
  testWidgets(
    'local snippets persist and require a confirmed target before insertion',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      final host = Host.fromMap({'address': 'demo.test', 'username': 'ops'});
      String? inserted;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () async {
                  inserted = await Navigator.push<String>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => SessionTools(Connection(), Vault(), host),
                    ),
                  );
                },
                child: const Text('tools'),
              ),
            ),
          ),
        ),
      );
      Future<void> tap(String text) async {
        await tester.tap(find.text(text).first);
        await tester.pumpAndSettle();
      }

      await tap('tools');
      await tap('新建本机片段');
      await tester.enterText(find.byType(TextFormField).first, 'uptime check');
      await tester.enterText(find.byType(TextFormField).last, 'uptime');
      await tap('保存');
      await tap('uptime check');
      expect(inserted, isNull);
      await tap('插入');
      expect(inserted, 'uptime');
      await tap('tools');
      expect(find.text('uptime check'), findsOneWidget);
    },
  );
  test(
    'rejects directory traversal and keeps host tags through serialization',
    () {
      expect(childPath('/', '中文'), '/中文');
      for (final name in ['..', '.', 'a/b', r'a\b', '\x00']) {
        expect(() => childPath('/home', name), throwsFormatException);
      }
      final h = Host.fromMap({
        'address': 'example.org',
        'username': 'test',
        'tags': ['dev', 'web'],
      });
      expect(Host.fromMap(h.toMap()).tags, ['dev', 'web']);
    },
  );
  testWidgets(
    'startup, failed verification, inactivity and backgrounding gate the whole navigator',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({AppLockState.keyName: '1'});
      var success = false;
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => AppLock(
            storage: const FlutterSecureStorage(),
            verify: () async => success,
            child: child!,
          ),
          home: const Scaffold(body: Text('private workspace')),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('private workspace'), findsNothing);
      Future<void> unlock() async {
        await tester.tap(find.text('解锁 Postern'));
        await tester.pumpAndSettle();
      }

      await unlock();
      expect(find.text('private workspace'), findsNothing);
      success = true;
      await unlock();
      expect(find.text('private workspace'), findsOneWidget);
      await tester.pump(const Duration(minutes: 5));
      expect(find.text('private workspace'), findsNothing);
      await unlock();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(find.text('private workspace'), findsNothing);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
