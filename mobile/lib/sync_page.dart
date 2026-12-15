import 'dart:io';

import 'package:material_ui/material_ui.dart';

import 'dialogs.dart';
import 'sync.dart';
import 'vault.dart';
import 'workspace.dart';

String syncStatus(Vault vault, int conflicts) {
  final account = vault.account!;
  final skipped = account.base.rows.length - account.base.hosts.length;
  return [
    '已同步至版本 ${account.revision}',
    if (conflicts > 0) '$conflicts 项冲突或重复，已保留服务器版本',
    if (skipped > 0) '$skipped 台主机需在桌面端检查路线或配置',
  ].join('。');
}

class SyncPage extends StatefulWidget {
  final Vault vault;
  const SyncPage({super.key, required this.vault});
  @override
  State<SyncPage> createState() => _SyncPageState();
}

class _SyncPageState extends State<SyncPage> {
  final server = TextEditingController(),
      username = TextEditingController(),
      password = TextEditingController(),
      phrase = TextEditingController(),
      device = TextEditingController(
        text: Platform.isIOS ? 'Postern iOS' : 'Postern Android',
      );
  bool busy = false, mergeLocal = false;
  String? error, status;
  Vault get vault => widget.vault;

  @override
  void dispose() {
    for (final field in [server, username, password, phrase, device]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> run({bool logout = false}) async {
    if (busy) return;
    if (logout &&
        !await confirm(
          context,
          '退出同步账号？',
          '将从本机移除同步凭据、工作区和未上传的改动，恢复登录前的本机主机库。',
          '退出',
        )) {
      return;
    }
    if (!mounted) return;
    setState(() {
      error = status = null;
      busy = true;
    });
    try {
      if (logout) {
        await vault.logout();
        status = '已退出，已恢复本机主机库。';
      } else {
        final login = vault.account != null
            ? null
            : await SyncAccount.login(
                server: server.text,
                username: username.text,
                password: password.text,
                phrase: phrase.text,
                device: device.text,
              );
        final conflicts = await vault.sync(
          login: login,
          mergeLocal: mergeLocal,
        );
        status = syncStatus(vault, conflicts);
        password.clear();
        phrase.clear();
        mergeLocal = false;
      }
    } on SyncError catch (e) {
      error = logout ? '已在本机退出，服务器会话未能注销，请在管理页撤销设备。' : e.message;
    } catch (_) {
      error = '无法完成操作，请检查本机安全存储。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget field(
    TextEditingController controller,
    String label, {
    bool secret = false,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: TextField(
      controller: controller,
      obscureText: secret,
      enableSuggestions: false,
      autocorrect: false,
      textInputAction: TextInputAction.next,
      decoration: InputDecoration(labelText: label),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final account = vault.account;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(title: const Text('加密同步')),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: AbsorbPointer(
                absorbing: busy,
                child: ListView(
                  padding: const EdgeInsets.all(20),
                  children: [
                    if (account == null) ...[
                      field(server, '同步服务器（https://）'),
                      field(username, '账号'),
                      field(password, '账号密码', secret: true),
                      field(phrase, '同步口令（与桌面端一致）', secret: true),
                      field(device, '设备名称（英文或数字）'),
                      if (vault.hosts.isNotEmpty)
                        SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text('合并本机 ${vault.hosts.length} 台主机'),
                          subtitle: const Text('新增到账号，不覆盖同地址登录记录。'),
                          value: mergeLocal,
                          onChanged: (v) => setState(() => mergeLocal = v),
                        ),
                      const Text('登录后会在本机安全存储中保存加密工作区的密钥、会话和同步凭据。原本机主机库会保留。'),
                    ] else ...[
                      Text(
                        account.username,
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                      const SizedBox(height: 8),
                      Text(account.endpoint),
                      Text('${account.device} · 版本 ${account.revision}'),
                      if (vault.pending) const Text('本机有改动待上传'),
                    ],
                    const SizedBox(height: 16),
                    if (busy) const LinearProgressIndicator(),
                    if (status != null) Text(status!),
                    if (error != null)
                      Text(
                        error!,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                    const SizedBox(height: 16),
                    FilledButton.icon(
                      onPressed: busy ? null : () => run(),
                      icon: const Icon(Icons.sync),
                      label: Text(account == null ? '登录并同步' : '立即同步'),
                    ),
                    if (account != null)
                      TextButton(
                        onPressed: busy ? null : () => run(logout: true),
                        child: const Text('退出同步账号'),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
