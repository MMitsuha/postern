import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';

import 'hosts.dart';
import 'theme.dart';
import 'vault.dart';

Future<bool> confirm(
  BuildContext context,
  String title,
  String body,
  String action, {
  bool destructive = false,
}) async {
  final c = PosternColors.of(context);
  final onError = Theme.of(context).colorScheme.onError;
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
              style: destructive
                  ? FilledButton.styleFrom(
                      backgroundColor: c.danger,
                      foregroundColor: onError,
                    )
                  : null,
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;
}

class LoginDialog extends StatefulWidget {
  final Host? host;
  final Credential? credential;
  final String? target;
  const LoginDialog({super.key, this.host, this.credential, this.target});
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
    final c = PosternColors.of(context);
    final host = widget.host;
    return AlertDialog(
      scrollable: true,
      title: Row(
        children: [
          Container(
            width: 30,
            height: 30,
            decoration: BoxDecoration(
              color: c.accentSoft,
              borderRadius: const BorderRadius.all(Radius.circular(8)),
              border: Border.all(color: c.accentBorder),
            ),
            child: Icon(
              host == null
                  ? Icons.enhanced_encryption_outlined
                  : widget.target == null
                  ? Icons.terminal_rounded
                  : Icons.route_outlined,
              size: 16,
              color: c.accentText,
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              host == null
                  ? '导入加密备份'
                  : widget.target == null
                  ? '连接主机'
                  : '连接跳板机',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (host != null) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: c.elevated,
                borderRadius: const BorderRadius.all(Radius.circular(10)),
                border: Border.all(color: c.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    host.endpoint,
                    style: PosternTheme.monoStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: c.textPrimary,
                    ),
                  ),
                  if (widget.target != null) ...[
                    const SizedBox(height: 4),
                    Text(
                      '目标：${widget.target}',
                      style: TextStyle(color: c.textMuted, fontSize: 12),
                    ),
                  ],
                ],
              ),
            ),
            if (widget.credential case final credential?)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: FilledButton.icon(
                  icon: const Icon(Icons.key_rounded, size: 18),
                  onPressed: () => Navigator.pop(context, credential.login),
                  label: Text(
                    '使用已保存${credential.login.keyText == null ? "密码" : "私钥"}：${credential.name}',
                  ),
                ),
              ),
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
            if (useKey) ...[
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: chooseKey,
                icon: Icon(
                  fileName == null
                      ? Icons.key_rounded
                      : Icons.check_circle_outline_rounded,
                  size: 18,
                  color: fileName == null ? c.textSecondary : c.success,
                ),
                label: Text(
                  fileName ?? '选择私钥',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: fileName == null
                      ? null
                      : PosternTheme.monoStyle(
                          fontSize: 13,
                          color: c.textPrimary,
                        ),
                ),
              ),
            ],
          ],
          const SizedBox(height: 14),
          TextField(
            controller: input,
            autofocus: widget.credential == null,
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
  final bool lockTarget;
  final bool lockGroup;
  const HostEditor({
    this.lockGroup = false,
    super.key,
    this.original,
    this.quick = false,
    this.lockTarget = false,
  });
  @override
  State<HostEditor> createState() => _HostEditorState();
}

class _HostEditorState extends State<HostEditor> {
  late final Map<String, dynamic> fields =
      widget.original?.toMap() ?? {'port': 22};
  String? error;
  late String mode = widget.original?.mosh == true
      ? 'mosh'
      : widget.original?.proxy?['kind'] ?? 'ssh';
  late String proxyAddress = widget.original?.proxy?['address'] ?? '';
  late String proxyPort = widget.original?.proxy?['port']?.toString() ?? '';
  late String proxyUser = widget.original?.proxy?['user'] ?? '';

  Widget field(
    String key,
    String label, {
    bool number = false,
    bool mono = false,
    double bottomPadding = 14,
  }) => Padding(
    padding: EdgeInsets.only(bottom: bottomPadding),
    child: TextFormField(
      readOnly:
          (key == 'group' && widget.lockGroup) ||
          (widget.lockTarget && ['address', 'port', 'username'].contains(key)),
      initialValue: fields[key]?.toString(),
      onChanged: (text) => fields[key] = text,
      keyboardType: number ? TextInputType.number : TextInputType.text,
      autocorrect: false,
      enableSuggestions: false,
      textInputAction: TextInputAction.next,
      style: mono ? PosternTheme.monoStyle(fontSize: 14) : null,
      decoration: InputDecoration(labelText: label),
    ),
  );

  void submit() {
    try {
      fields.remove('proxy');
      fields.remove('transport');
      if (mode == 'mosh') fields['transport'] = 'mosh';
      if (['socks5', 'http'].contains(mode)) {
        fields['proxy'] = {
          'kind': mode,
          'address': proxyAddress.trim(),
          'port': int.tryParse(proxyPort) ?? 0,
          'user': proxyUser.trim(),
        };
      }
      final host = Host.fromMap({
        ...fields,
        'port': int.tryParse(fields['port'].toString()) ?? 0,
      });
      Navigator.pop(context, host);
    } on FormatException catch (e) {
      setState(() => error = e.message);
    }
  }

  Widget _sectionLabel(PosternColors c, String title) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Text(
      title,
      style: TextStyle(
        color: c.textMuted,
        fontSize: 12.5,
        fontWeight: FontWeight.w600,
        letterSpacing: 0.3,
      ),
    ),
  );

  Widget _noteBox(
    PosternColors c,
    String text, {
    bool warning = false,
    IconData? icon,
  }) => Container(
    margin: const EdgeInsets.only(top: 12),
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: warning ? c.warningSoft : c.elevated,
      borderRadius: const BorderRadius.all(Radius.circular(10)),
      border: Border.all(color: warning ? c.warning : c.borderSubtle),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (icon != null) ...[
          Icon(icon, size: 17, color: warning ? c.warning : c.textMuted),
          const SizedBox(width: 8),
        ],
        Expanded(
          child: Text(
            text,
            style: TextStyle(
              color: warning ? c.textPrimary : c.textMuted,
              fontSize: 12.5,
              height: 1.45,
            ),
          ),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final c = PosternColors.of(context);
    return Scaffold(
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
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560),
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _sectionLabel(c, widget.quick ? '临时连接目标' : '连接配置'),
                        if (!widget.quick) field('name', '主机名称（可选）'),
                        if (widget.lockTarget)
                          Container(
                            margin: const EdgeInsets.only(bottom: 14),
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: c.warningSoft,
                              borderRadius: const BorderRadius.all(
                                Radius.circular(10),
                              ),
                              border: Border.all(color: c.warning),
                            ),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Icon(
                                  Icons.lock_outline_rounded,
                                  size: 18,
                                  color: c.warning,
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    '此主机关联了身份、跳板或其他桌面配置。请在桌面端修改连接目标。',
                                    style: TextStyle(
                                      color: c.textPrimary,
                                      fontSize: 13,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        field('address', '主机名或 IP 地址', mono: true),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(
                              child: field(
                                'username',
                                '用户名',
                                mono: true,
                                bottomPadding: 0,
                              ),
                            ),
                            const SizedBox(width: 12),
                            SizedBox(
                              width: 100,
                              child: field(
                                'port',
                                '端口',
                                number: true,
                                mono: true,
                                bottomPadding: 0,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                if (!widget.quick) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          _sectionLabel(c, '分组与标记'),
                          field('group', '分组（可选）'),
                          Padding(
                            padding: const EdgeInsets.only(bottom: 6),
                            child: TextFormField(
                              initialValue: widget.original?.tags.join(', '),
                              autocorrect: false,
                              enableSuggestions: false,
                              textInputAction: TextInputAction.next,
                              decoration: const InputDecoration(
                                labelText: '标签（空格或逗号分隔）',
                              ),
                              onChanged: (s) => fields['tags'] = s
                                  .split(RegExp(r'[,，\s]+'))
                                  .where((tag) => tag.isNotEmpty)
                                  .toSet()
                                  .toList(),
                            ),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('加入收藏'),
                            value: fields['favorite'] == true,
                            onChanged: (v) =>
                                setState(() => fields['favorite'] = v),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
                if (!widget.lockTarget) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          _sectionLabel(c, '传输与代理'),
                          DropdownButtonFormField<String>(
                            isExpanded: true,
                            initialValue: mode,
                            decoration: const InputDecoration(
                              labelText: '连接方式',
                            ),
                            items: const [
                              DropdownMenuItem(
                                value: 'ssh',
                                child: Text('SSH'),
                              ),
                              DropdownMenuItem(
                                value: 'mosh',
                                child: Text('Mosh · 直连 UDP'),
                              ),
                              DropdownMenuItem(
                                value: 'http',
                                child: Text('HTTP CONNECT'),
                              ),
                              DropdownMenuItem(
                                value: 'socks5',
                                child: Text('SOCKS5'),
                              ),
                            ],
                            onChanged: (s) => setState(() => mode = s!),
                          ),
                          if (mode == 'mosh')
                            _noteBox(
                              c,
                              '需要可达的 UDP 端口和远端 mosh-server。',
                              icon: Icons.info_outline_rounded,
                            ),
                          if (['http', 'socks5'].contains(mode)) ...[
                            const SizedBox(height: 14),
                            TextFormField(
                              initialValue: proxyAddress,
                              autocorrect: false,
                              enableSuggestions: false,
                              textInputAction: TextInputAction.next,
                              style: PosternTheme.monoStyle(fontSize: 14),
                              decoration: const InputDecoration(
                                labelText: '代理地址',
                              ),
                              onChanged: (v) => proxyAddress = v,
                            ),
                            const SizedBox(height: 14),
                            TextFormField(
                              initialValue: proxyPort,
                              autocorrect: false,
                              enableSuggestions: false,
                              textInputAction: TextInputAction.next,
                              keyboardType: TextInputType.number,
                              style: PosternTheme.monoStyle(fontSize: 14),
                              decoration: const InputDecoration(
                                labelText: '代理端口',
                              ),
                              onChanged: (v) => proxyPort = v,
                            ),
                            const SizedBox(height: 14),
                            TextFormField(
                              initialValue: proxyUser,
                              autocorrect: false,
                              enableSuggestions: false,
                              textInputAction: TextInputAction.done,
                              style: PosternTheme.monoStyle(fontSize: 14),
                              decoration: const InputDecoration(
                                labelText: '代理用户名（可选）',
                              ),
                              onChanged: (v) => proxyUser = v,
                            ),
                            _noteBox(
                              c,
                              '仅在可信网络中使用，代理认证本身未加密。',
                              warning: true,
                              icon: Icons.warning_amber_rounded,
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ],
                if (error != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: c.dangerSoft,
                      borderRadius: const BorderRadius.all(Radius.circular(10)),
                      border: Border.all(color: c.dangerBorder),
                    ),
                    child: Text(
                      error!,
                      style: TextStyle(
                        color: c.danger,
                        fontSize: 13.5,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 16),
                SizedBox(
                  width: double.infinity,
                  height: 46,
                  child: FilledButton(
                    onPressed: submit,
                    child: Text(widget.quick ? '选择登录方式' : '保存主机'),
                  ),
                ),
              ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
