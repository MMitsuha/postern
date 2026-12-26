// Keep the placeholder syntax and first-occurrence defaults aligned with
// src/renderer/snippet.ts. Substitutions are literal, never evaluated.
final _placeholder = RegExp(r'\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*)|\s*)\}\}');
const maxSnippetLength = 100000;

String normalizeSnippet(String command) {
  var end = command.length;
  while (end > 0 && (command[end - 1] == '\r' || command[end - 1] == '\n')) {
    end--;
  }
  return command.substring(0, end);
}

bool requiresMultilineConfirmation(String command) =>
    normalizeSnippet(command).contains(RegExp(r'[\r\n]'));

bool hasSnippetVariables(String command) => _placeholder.hasMatch(command);

Map<String, String> extractSnippetVariables(String command) {
  final variables = <String, String>{};
  for (final match in _placeholder.allMatches(command)) {
    variables.putIfAbsent(match[1]!, () => match[2]?.trim() ?? '');
  }
  return variables;
}

String renderSnippetTemplate(String command, Map<String, String> values) {
  final defaults = <String, String>{};
  final result = StringBuffer();
  var end = 0;
  for (final match in _placeholder.allMatches(command)) {
    final name = match[1]!;
    final fallback = defaults.putIfAbsent(name, () => match[2]?.trim() ?? '');
    final value = values[name] ?? '';
    final replacement = value.isEmpty ? fallback : value;
    result.write(command.substring(end, match.start));
    if (result.length + replacement.length > maxSnippetLength) {
      throw const FormatException('替换后的命令超过 100000 个字符。');
    }
    result.write(replacement);
    end = match.end;
  }
  result.write(command.substring(end));
  if (result.length > maxSnippetLength) {
    throw const FormatException('替换后的命令超过 100000 个字符。');
  }
  return result.toString();
}

String? snippetIssue(String text, {required bool bracketedPaste}) {
  if (text.trim().isEmpty ||
      RegExp(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]').hasMatch(text)) {
    return '命令为空或含控制字符。';
  }
  if (text.length > maxSnippetLength) return '命令超过 100000 个字符。';
  if (!bracketedPaste && requiresMultilineConfirmation(text)) {
    return '当前终端未启用括号粘贴，多行命令可能立即执行。请分成单行片段。';
  }
  return null;
}
