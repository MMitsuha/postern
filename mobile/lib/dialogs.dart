import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';

import 'hosts.dart';

Future<bool> confirm(
  BuildContext context,
  String title,
  String body,
  String action,
) async {
  return await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(title),
          content: SingleChildScrollView(child: Text(body)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;
}

typedef Login = ({String secret, String? keyText});

class LoginDialog extends StatefulWidget {
  final Host? host;
  const LoginDialog({super.key, this.host});
  @override
  State<LoginDialog> createState() => _LoginState();
}

class _LoginState extends State<LoginDialog> {
  final input = TextEditingController();
  String? keyText, fileName, error;
  bool useKey = false;
  @override
  void dispose() {
    input.dispose();
    super.dispose();
  }

  Future<void> chooseKey() async {
    try {
      final file = await openFile();
      if (file == null) return;
      if (await file.length() > 100000) throw const FormatException();
      final text = await file.readAsString();
      if (!text.contains('PRIVATE KEY-----')) throw const FormatException();
      if (mounted) {
        setState(() {
          keyText = text;
          fileName = file.name;
          error = null;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          error = '无法读取私钥，请选择有效的 PEM 或 OpenSSH 私钥。';
          keyText = null;
          fileName = null;
        });
      }
    }
  }

  void submit() {
    if (useKey ? keyText == null : input.text.isEmpty) {
      setState(() {
        error = useKey ? '请选择私钥文件' : '请输入口令或密码';
      });
      return;
    }
    Navigator.pop(context, (
      secret: input.text,
      keyText: useKey ? keyText : null,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final host = widget.host;
    return AlertDialog(
      scrollable: true,
      title: Text(host == null ? '导入加密备份' : '连接主机'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (host != null) ...[
            Text(host.endpoint),
            const SizedBox(height: 16),
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: false, label: Text('密码')),
                ButtonSegment(value: true, label: Text('私钥')),
              ],
              showSelectedIcon: false,
              selected: {useKey},
              onSelectionChanged: (v) => setState(() {
                input.clear();
                useKey = v.first;
                error = null;
              }),
            ),
            if (useKey)
              OutlinedButton.icon(
                onPressed: chooseKey,
                icon: const Icon(Icons.key),
                label: Text(
                  fileName ?? '选择私钥',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
          const SizedBox(height: 16),
          TextField(
            controller: input,
            autofocus: true,
            obscureText: true,
            enableSuggestions: false,
            autocorrect: false,
            onSubmitted: (_) => submit(),
            decoration: InputDecoration(
              labelText: host == null
                  ? '备份口令'
                  : useKey
                  ? '私钥口令（可选）'
                  : '本次登录密码',
              errorText: error,
              errorMaxLines: 3,
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: submit,
          child: Text(host == null ? '解密' : '连接'),
        ),
      ],
    );
  }
}

class HostEditor extends StatefulWidget {
  final Host? original;
  final bool quick;
  const HostEditor({super.key, this.original, this.quick = false});
  @override
  State<HostEditor> createState() => _HostEditorState();
}

class _HostEditorState extends State<HostEditor> {
  late final Map<String, dynamic> fields =
      widget.original?.toMap() ?? {'port': 22};
  String? error;
  Widget field(String key, String label, {bool number = false}) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: TextFormField(
      initialValue: fields[key]?.toString(),
      onChanged: (text) => fields[key] = text,
      keyboardType: number ? TextInputType.number : TextInputType.text,
      autocorrect: false,
      enableSuggestions: false,
      textInputAction: TextInputAction.next,
      decoration: InputDecoration(labelText: label),
    ),
  );
  void submit() {
    try {
      final host = Host.fromMap({
        ...fields,
        'port': int.tryParse(fields['port'].toString()) ?? 0,
      });
      Navigator.pop(context, host);
    } on FormatException catch (e) {
      setState(() => error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        widget.quick
            ? '快速连接'
            : widget.original == null
            ? '新建主机'
            : '编辑主机',
      ),
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          if (!widget.quick) field('name', '主机名称（可选）'),
          field('address', '主机名或 IP 地址'),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: field('username', '用户名')),
              const SizedBox(width: 12),
              SizedBox(width: 100, child: field('port', '端口', number: true)),
            ],
          ),
          if (!widget.quick) ...[
            field('group', '分组（可选）'),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('加入收藏'),
              value: fields['favorite'] == true,
              onChanged: (v) => setState(() => fields['favorite'] = v),
            ),
          ],
          if (error != null)
            Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: submit,
            child: Text(widget.quick ? '选择登录方式' : '保存主机'),
          ),
        ],
      ),
    ),
  );
}
