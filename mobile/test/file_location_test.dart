import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/files.dart';

void main() {
  testWidgets(
    'file locations move the caret into view at the requested line and send its current one-based number',
    (tester) async {
      final text = '首行😀\r\n${'其他\n' * 80}目标行\n末尾';
      (String, int)? sent;
      await tester.pumpWidget(
        MaterialApp(
          home: TextEditor(
            '/srv/f',
            text,
            (_) async {},
            line: 82,
            sendLocation: (_, path, line) async {
              sent = (path, line);
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      final field = tester
          .widget<TextField>(find.byType(TextField))
          .controller!;
      expect(
        field.selection,
        TextSelection.collapsed(offset: text.indexOf('目标行')),
      );
      final viewport = tester
          .state<EditableTextState>(find.byType(EditableText))
          .renderEditable;
      expect(
        viewport.getLocalRectForCaret(field.selection.extent).top,
        inInclusiveRange(0, viewport.size.height),
      );
      field.selection = TextSelection.collapsed(offset: text.indexOf('其他'));
      await tester.tap(find.byTooltip('发送文件位置'));
      await tester.pumpAndSettle();
      expect(sent, ('/srv/f', 2));
    },
  );

  testWidgets('a stale line opens the final real line and explains the move', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(home: TextEditor('/srv/f', 'a\nb', (_) async {}, line: 500)),
    );
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<TextField>(find.byType(TextField))
          .controller!
          .selection
          .baseOffset,
      2,
    );
    expect(find.textContaining('第 2 行'), findsOneWidget);
    expect(find.byTooltip('发送文件位置'), findsNothing);
  });
}
