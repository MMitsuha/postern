import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/connection.dart';
import 'package:postern/hosts.dart';
import 'package:postern/session_tools.dart';
import 'package:postern/snippet.dart';
import 'package:postern/vault.dart';

void main() {
  test(
    'first occurrence decides order and default, replacements stay literal',
    () {
      const template =
          r'ssh {{ user }}@{{host: test.local }} -p {{port:22}}'
          r' && echo {{user:ignored}} {{ dir.path }} {{opt-1:$&}}';
      expect(extractSnippetVariables(template), {
        'user': '',
        'host': 'test.local',
        'port': '22',
        'dir.path': '',
        'opt-1': r'$&',
      });
      expect(hasSnippetVariables(template), isTrue);
      expect(
        hasSnippetVariables(r'echo ${HOME} {not} {{ bad name }}'),
        isFalse,
      );
      expect(
        renderSnippetTemplate(template, {'user': r'$1', 'port': ''}),
        r'ssh $1@test.local -p 22 && echo $1  $&',
      );
      expect(renderSnippetTemplate('{{x:a:b}} {{x}}', {}), 'a:b a:b');
      expect(
        renderSnippetTemplate('{{x}} {{x:b}}', {'x': '{{v}}'}),
        '{{v}} {{v}}',
      );
    },
  );

  test('only trailing returns are removed, unsafe pastes are blocked', () {
    expect(normalizeSnippet('  echo hi \r\n\n'), '  echo hi ');
    expect(requiresMultilineConfirmation('\necho hi'), isTrue);
    expect(requiresMultilineConfirmation('echo hi\n'), isFalse);
    expect(snippetIssue('echo hi\npwd', bracketedPaste: false), isNotNull);
    expect(snippetIssue('echo hi\npwd', bracketedPaste: true), isNull);
    expect(snippetIssue('echo hi\x1b', bracketedPaste: true), isNotNull);
    expect(snippetIssue('  ', bracketedPaste: true), isNotNull);
    expect(
      () => renderSnippetTemplate('{{x}}' * 100, {'x': 'a' * 1001}),
      throwsFormatException,
    );
  });

  testWidgets(
    'target confirmation preserves editing, insertion never saves values',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      final host = Host.fromMap({'address': 'demo.test', 'username': 'ops'});
      final key =
          'postern.tools.v1.${base64Url.encode(utf8.encode('[null,null]'))}';
      final saved = jsonEncode([
        {
          'name': '发版',
          'command': 'deploy {{env}} --tag {{tag:latest}} && echo {{env}}\r\n',
        },
      ]);
      FlutterSecureStorage.setMockInitialValues({key: saved});
      final vault = Vault();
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
                      builder: (_) => SessionTools(Connection(), vault, host),
                    ),
                  );
                },
                child: const Text('tools'),
              ),
            ),
          ),
        ),
      );
      Future<void> tap(String label) async {
        await tester.ensureVisible(find.text(label).last);
        await tester.tap(find.text(label).last);
        await tester.pumpAndSettle();
      }

      await tap('tools');
      await tap('发版');
      expect(find.byType(TextFormField), findsNWidgets(2));
      await tester.enterText(find.byKey(const ValueKey('env')), 'staging');
      await tester.pump();
      expect(
        find.text('deploy staging --tag latest && echo staging'),
        findsOneWidget,
      );
      await tap('核对目标');
      expect(find.textContaining(host.endpoint), findsOneWidget);
      expect(inserted, isNull);
      await tap('取消');
      await tester.enterText(find.byKey(const ValueKey('tag')), 'v2');
      await tester.pump();
      await tap('核对目标');
      await tap('插入');
      expect(inserted, 'deploy staging --tag v2 && echo staging');
      expect(await vault.storage.read(key: key), saved);
      await tap('tools');
      await tap('发版');
      expect(find.textContaining('staging'), findsNothing);
      expect(find.text('deploy  --tag latest && echo '), findsOneWidget);
    },
  );
}
