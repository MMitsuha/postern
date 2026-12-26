import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/app_lock.dart';
import 'package:postern/hosts.dart';
import 'package:postern/main.dart';
import 'package:postern/shortcut_layout.dart';
import 'package:postern/sync.dart';
import 'package:postern/terminal_shortcuts.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

class _MemoryVault extends Vault {
  @override
  Future<void> load() async {}
}

Host host(String name) => Host.fromMap({'address': name, 'username': 'dev'});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test(
    'all four profiles can change independently and reset one at a time',
    () {
      final layouts = ShortcutLayouts();
      for (final p in ShortcutPreset.values) {
        layouts.selected = p;
        expect(layouts.rows, p.defaults());
        layouts.move(ShortcutKey.tab, 1, 0);
        layouts.rows.first.remove(ShortcutKey.escape);
        expect(layouts.hidden, contains(ShortcutKey.escape));
      }
      final loaded = ShortcutLayouts.decode(layouts.encode());
      expect(loaded.selected, ShortcutPreset.logs);
      for (final p in ShortcutPreset.values) {
        loaded.selected = p;
        expect(loaded.rows.last.first, ShortcutKey.tab);
        expect(loaded.hidden, contains(ShortcutKey.escape));
        loaded.reset();
        expect(loaded.rows, p.defaults());
      }
    },
  );

  test('bad data and duplicate or unknown key IDs never become input', () {
    for (final source in [
      '{',
      'null',
      '{"shell":[["ctrl"],["ctrl"]]}',
      '{"shell":[["arbitrary text"],[]]}',
      '{"shell":[["ctrl"],[true]]}',
    ]) {
      expect(
        ShortcutLayouts.decode(source).rows,
        ShortcutPreset.shell.defaults(),
      );
    }
  });

  test(
    'stored layouts are private to each account, host and team scope',
    () async {
      final vault = _MemoryVault();
      final h = host('one.example');
      final local = ShortcutPreferences.keyFor(vault, h);
      final prefs = ShortcutPreferences(vault, local);
      await prefs.save(ShortcutLayouts()..selected = ShortcutPreset.tmux);
      final reopened = ShortcutPreferences(
        vault,
        ShortcutPreferences.keyFor(vault, h),
      );
      await reopened.load();
      expect(reopened.value.selected, ShortcutPreset.tmux);
      final keys = {
        local,
        ShortcutPreferences.keyFor(vault, host('two.example')),
        ShortcutPreferences.keyFor(vault, h, team: true),
      };
      for (final (server, user, id) in [
        ('a.example', 'dev', 'a'),
        ('a.example', 'ops', 'a'),
        ('b.example', 'dev', 'a'),
        ('a.example', 'dev', 'b'),
      ]) {
        vault.account = SyncAccount.restore({
          'endpoint': 'https://$server',
          'username': user,
          'workspaceId': id,
          'revision': 1,
          'device': 'device',
          'token': 'fixture-only',
          'key': base64Encode(List.filled(32, 1)),
          'base': emptyWorkspace,
        });
        final key = ShortcutPreferences.keyFor(vault, h);
        keys.add(key);
        final other = ShortcutPreferences(vault, key);
        await other.load();
        expect(other.value.selected, ShortcutPreset.shell);
        other.dispose();
      }
      expect(keys, hasLength(7));
      expect(
        (await vault.storage.readAll()).toString(),
        isNot(contains('example')),
      );
      prefs.dispose();
      reopened.dispose();
    },
  );

  testWidgets(
    'phone editor reorders, hides, restores into another row and saves',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      final h = host('host.example');
      final vault = _MemoryVault()..hosts = [h];
      await tester.pumpWidget(Postern(vault: vault));
      await tester.pumpAndSettle();

      Future<void> tap(Finder item) async {
        await tester.ensureVisible(item);
        await tester.tap(item);
        await tester.pumpAndSettle();
      }

      await tap(find.byTooltip('主机操作'));
      await tap(find.text('快捷键布局'));
      final ctrl = find.byKey(const ValueKey(ShortcutKey.ctrl));
      final alt = find.byKey(const ValueKey(ShortcutKey.alt));
      final contact = await tester.startGesture(tester.getCenter(ctrl));
      await tester.pump(const Duration(milliseconds: 550));
      await contact.moveTo(tester.getCenter(alt));
      await tester.pump();
      await contact.up();
      await tester.pumpAndSettle();
      expect(tester.getCenter(ctrl).dx, greaterThan(tester.getCenter(alt).dx));
      await tap(find.text('Esc'));
      await tap(find.text('Esc'));
      await tap(find.text('放入第二行'));
      await tap(find.text('Vim'));
      await tap(find.text('重置此布局'));
      await tap(find.text('保存'));
      final prefs = ShortcutPreferences(
        vault,
        ShortcutPreferences.keyFor(vault, h),
      );
      await prefs.load();
      expect(prefs.value.selected, ShortcutPreset.vim);
      prefs.value.selected = ShortcutPreset.shell;
      expect(prefs.value.rows.first.take(2), [
        ShortcutKey.alt,
        ShortcutKey.ctrl,
      ]);
      expect(prefs.value.rows.last.last, ShortcutKey.escape);
      expect(prefs.value.rows.first, isNot(contains(ShortcutKey.escape)));
      prefs.dispose();
    },
  );

  testWidgets(
    'hold arrows only, stop on release, cancel, background and disable',
    (tester) async {
      final keys = <ShortcutKey>[];
      var edits = 0;
      final layouts = ShortcutLayouts();
      Future<void> keyboard(bool enabled) async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: TerminalShortcuts(
                layouts: layouts,
                ctrl: false,
                alt: false,
                enabled: enabled,
                onPress: keys.add,
                onEdit: () => edits++,
              ),
            ),
          ),
        );
      }

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await keyboard(true);
      await tester.longPress(find.text('Alt'));
      expect(edits, 1);
      expect(keys, isEmpty);
      await tester.tap(find.text('↑'));
      expect(keys, [ShortcutKey.up]);

      for (final interruption in [
        'release',
        'cancel',
        'background',
        'disable',
        'dispose',
      ]) {
        final hold = await tester.startGesture(
          tester.getCenter(find.text('↑')),
        );
        final before = keys.length;
        await tester.pump(const Duration(milliseconds: 780));
        expect(keys.length - before, greaterThanOrEqualTo(3));
        switch (interruption) {
          case 'release':
            await hold.up();
          case 'cancel':
            await hold.cancel();
          case 'background':
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.inactive,
            );
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.resumed,
            );
          case 'disable':
            await keyboard(false);
          case 'dispose':
            await tester.pumpWidget(const SizedBox.shrink());
        }
        final after = keys.length;
        await tester.pump(const Duration(milliseconds: 400));
        expect(keys, hasLength(after), reason: interruption);
        if (!['release', 'cancel'].contains(interruption)) await hold.up();
        if (interruption == 'disable') await keyboard(true);
      }
      expect(edits, 1);
    },
  );

  testWidgets(
    'locking cancels held arrows even when the keyboard stays mounted',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({AppLockState.keyName: '1'});
      final keys = <ShortcutKey>[];
      final lock = GlobalKey<AppLockState>();
      await tester.pumpWidget(
        MaterialApp(
          builder: (_, child) => AppLock(
            key: lock,
            storage: const FlutterSecureStorage(),
            verify: () async => true,
            child: child!,
          ),
          home: Scaffold(
            body: TerminalShortcuts(
              layouts: ShortcutLayouts(),
              ctrl: false,
              alt: false,
              enabled: true,
              onPress: keys.add,
              onEdit: () {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.tap(find.text('解锁 Postern'));
      await tester.pumpAndSettle();
      final hold = await tester.startGesture(tester.getCenter(find.text('↓')));
      await tester.pump(const Duration(milliseconds: 800));
      expect(keys.length, greaterThan(2));
      lock.currentState!.lock();
      final after = keys.length;
      await tester.pump(const Duration(milliseconds: 400));
      await hold.cancel();
      expect(keys, hasLength(after));
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
