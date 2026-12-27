import 'package:material_ui/material_ui.dart';

import 'dialogs.dart';
import 'hosts.dart';
import 'snippet.dart';
import 'theme.dart';

Future<bool> confirmSnippet(BuildContext context, Host host, String text) {
  final note = requiresMultilineConfirmation(text)
      ? '多行命令将以括号粘贴方式插入。请核对每一行。'
      : '仅插入，不追加回车。';
  return confirm(
    context,
    '插入到 ${host.name}？',
    '${host.endpoint}\n\n$text\n\n$note',
    '插入',
  );
}

class SnippetForm extends StatefulWidget {
  final String name, command;
  final Host host;
  final bool canInsert;
  final bool Function()? bracketedPaste;
  final Future<bool> Function(BuildContext context, String text)? confirm;
  const SnippetForm({
    super.key,
    required this.name,
    required this.command,
    required this.host,
    required this.canInsert,
    this.bracketedPaste,
    this.confirm,
  });

  @override
  State<SnippetForm> createState() => _SnippetFormState();
}

class _SnippetFormState extends State<SnippetForm> {
  late final variables = extractSnippetVariables(widget.command).entries
      .toList();
  final values = <String, String>{};

  @override
  Widget build(BuildContext context) {
    String preview = '';
    String? issue;
    try {
      preview = normalizeSnippet(renderSnippetTemplate(widget.command, values));
      issue = snippetIssue(
        preview,
        bracketedPaste: widget.bracketedPaste?.call() ?? false,
      );
    } on FormatException catch (e) {
      issue = e.message;
    }
    return Scaffold(
      appBar: AppBar(title: Text(widget.name)),
      body: SafeArea(
        child: ListView.builder(
          padding: const EdgeInsets.all(16),
          itemCount: variables.length + 1,
          itemBuilder: (context, index) {
            if (index < variables.length) {
              final variable = variables[index];
              return Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: TextFormField(
                  key: ValueKey(variable.key),
                  initialValue: values[variable.key],
                  textInputAction: index + 1 < variables.length
                      ? TextInputAction.next
                      : TextInputAction.done,
                  decoration: InputDecoration(
                    labelText: '参数 ${variable.key}',
                    helperText: variable.value.isEmpty
                        ? null
                        : '默认值 · ${variable.value}',
                  ),
                  autocorrect: false,
                  smartDashesType: SmartDashesType.disabled,
                  smartQuotesType: SmartQuotesType.disabled,
                  enableSuggestions: false,
                  enableIMEPersonalizedLearning: false,
                  autofillHints: null,
                  onChanged: (value) =>
                      setState(() => values[variable.key] = value),
                ),
              );
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('命令预览', style: Theme.of(context).textTheme.titleSmall),
                const SizedBox(height: 8),
                Text(preview, style: PosternTheme.monoStyle(height: 1.55)),
                const SizedBox(height: 12),
                const Text('参数按原文插入，请自行处理引号和转义。本次输入不会保存到片段。'),
                if (issue != null)
                  Text(
                    issue,
                    style: TextStyle(color: PosternColors.of(context).danger),
                  ),
                if (!widget.canInsert) const Text('请在已连接的终端中插入片段。'),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: !widget.canInsert || issue != null
                      ? null
                      : () async {
                          if (await (widget.confirm?.call(context, preview) ??
                                  confirmSnippet(
                                    context,
                                    widget.host,
                                    preview,
                                  )) &&
                              context.mounted) {
                            Navigator.pop(context, preview);
                          }
                        },
                  child: const Text('核对目标'),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
