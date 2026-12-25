import 'dart:io';

import 'package:material_ui/material_ui.dart';

import 'dialogs.dart';
import 'sync.dart';
import 'theme.dart';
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
          destructive: true,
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
    bool mono = false,
    double bottomPadding = 14,
  }) => Padding(
    padding: EdgeInsets.only(bottom: bottomPadding),
    child: TextField(
      controller: controller,
      obscureText: secret,
      enableSuggestions: false,
      autocorrect: false,
      textInputAction: TextInputAction.next,
      style: mono ? PosternTheme.monoStyle(fontSize: 13.5) : null,
      decoration: InputDecoration(labelText: label),
    ),
  );

  Widget _banner(
    PosternColors c,
    String text, {
    required Color bg,
    required Color border,
    required Color fg,
    required IconData icon,
  }) => Container(
    margin: const EdgeInsets.only(top: 12),
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: bg,
      borderRadius: const BorderRadius.all(Radius.circular(10)),
      border: Border.all(color: border),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 18, color: fg),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: TextStyle(color: fg, fontSize: 13.5, fontWeight: FontWeight.w500),
          ),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final c = PosternColors.of(context);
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
                child: Column(
                  children: [
                    if (busy) const LinearProgressIndicator(minHeight: 2),
                    Expanded(
                      child: ListView(
                        padding: const EdgeInsets.all(16),
                        children: [
                          if (account == null) ...[
                            Card(
                              child: Padding(
                                padding: const EdgeInsets.all(16),
                                child: Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Container(
                                      width: 40,
                                      height: 40,
                                      decoration: BoxDecoration(
                                        color: c.accentSoft,
                                        borderRadius: const BorderRadius.all(
                                          Radius.circular(10),
                                        ),
                                        border: Border.all(
                                          color: c.accentBorder,
                                        ),
                                      ),
                                      child: Icon(
                                        Icons.enhanced_encryption_outlined,
                                        size: 20,
                                        color: c.accentText,
                                      ),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            'Postern Vault 端到端加密同步',
                                            style: TextStyle(
                                              color: c.textPrimary,
                                              fontSize: 15,
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                          const SizedBox(height: 4),
                                          Text(
                                            '使用与桌面端一致的同步服务器和独立口令，双向同步主机库与身份凭据。',
                                            style: TextStyle(
                                              color: c.textMuted,
                                              fontSize: 13,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            const SizedBox(height: 12),
                            Card(
                              child: Padding(
                                padding: const EdgeInsets.all(16),
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Text(
                                      '服务器与账号',
                                      style: TextStyle(
                                        color: c.textMuted,
                                        fontSize: 12.5,
                                        fontWeight: FontWeight.w600,
                                        letterSpacing: 0.3,
                                      ),
                                    ),
                                    const SizedBox(height: 12),
                                    field(
                                      server,
                                      '同步服务器（https://）',
                                      mono: true,
                                    ),
                                    field(username, '账号'),
                                    field(password, '账号密码', secret: true),
                                    field(
                                      phrase,
                                      '同步口令（与桌面端一致）',
                                      secret: true,
                                    ),
                                    field(
                                      device,
                                      '设备名称（英文或数字）',
                                      mono: true,
                                      bottomPadding: vault.hosts.isNotEmpty
                                          ? 8
                                          : 0,
                                    ),
                                    if (vault.hosts.isNotEmpty)
                                      SwitchListTile(
                                        contentPadding: EdgeInsets.zero,
                                        title: Text(
                                          '合并本机 ${vault.hosts.length} 台主机',
                                        ),
                                        subtitle: const Text(
                                          '新增到账号，不覆盖同地址登录记录。',
                                        ),
                                        value: mergeLocal,
                                        onChanged: (v) =>
                                            setState(() => mergeLocal = v),
                                      ),
                                  ],
                                ),
                              ),
                            ),
                            const SizedBox(height: 12),
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: c.elevated,
                                borderRadius: const BorderRadius.all(
                                  Radius.circular(10),
                                ),
                                border: Border.all(color: c.borderSubtle),
                              ),
                              child: Text(
                                '登录后会在本机安全存储中保存加密工作区的密钥、会话和同步凭据。原本机主机库会保留。',
                                style: TextStyle(
                                  color: c.textMuted,
                                  fontSize: 12.5,
                                  height: 1.5,
                                ),
                              ),
                            ),
                          ] else ...[
                            Card(
                              child: Padding(
                                padding: const EdgeInsets.all(16),
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Row(
                                      children: [
                                        Container(
                                          width: 42,
                                          height: 42,
                                          decoration: BoxDecoration(
                                            color: vault.pending
                                                ? c.warningSoft
                                                : c.successSoft,
                                            borderRadius:
                                                const BorderRadius.all(
                                                  Radius.circular(10),
                                                ),
                                            border: Border.all(
                                              color: vault.pending
                                                  ? c.warning
                                                  : c.success,
                                              width: 0.9,
                                            ),
                                          ),
                                          child: Icon(
                                            vault.pending
                                                ? Icons.cloud_upload_outlined
                                                : Icons.cloud_done_outlined,
                                            size: 20,
                                            color: vault.pending
                                                ? c.warning
                                                : c.success,
                                          ),
                                        ),
                                        const SizedBox(width: 12),
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                account.username,
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  color: c.textPrimary,
                                                  fontSize: 18,
                                                  fontWeight: FontWeight.w700,
                                                ),
                                              ),
                                              const SizedBox(height: 2),
                                              Text(
                                                '${account.device} · 版本 ${account.revision}',
                                                style: TextStyle(
                                                  color: c.textMuted,
                                                  fontSize: 13,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 8,
                                            vertical: 3,
                                          ),
                                          decoration: BoxDecoration(
                                            color: vault.pending
                                                ? c.warningSoft
                                                : c.accentSoft,
                                            borderRadius:
                                                const BorderRadius.all(
                                                  Radius.circular(999),
                                                ),
                                            border: Border.all(
                                              color: vault.pending
                                                  ? c.warning
                                                  : c.accentBorder,
                                            ),
                                          ),
                                          child: Text(
                                            vault.pending ? '待上传' : '已同步',
                                            style: TextStyle(
                                              color: vault.pending
                                                  ? c.warning
                                                  : c.accentText,
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 14),
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 12,
                                        vertical: 10,
                                      ),
                                      decoration: BoxDecoration(
                                        color: c.elevated,
                                        borderRadius: const BorderRadius.all(
                                          Radius.circular(10),
                                        ),
                                        border: Border.all(color: c.border),
                                      ),
                                      child: Text(
                                        account.endpoint,
                                        style: PosternTheme.monoStyle(
                                          fontSize: 12.5,
                                          color: c.textSecondary,
                                        ),
                                      ),
                                    ),
                                    if (vault.pending)
                                      _banner(
                                        c,
                                        '本机有改动待上传',
                                        bg: c.warningSoft,
                                        border: c.warning,
                                        fg: c.warning,
                                        icon: Icons.pending_outlined,
                                      ),
                                  ],
                                ),
                              ),
                            ),
                          ],
                          if (status != null)
                            _banner(
                              c,
                              status!,
                              bg: c.successSoft,
                              border: c.success,
                              fg: c.success,
                              icon: Icons.check_circle_outline_rounded,
                            ),
                          if (error != null)
                            _banner(
                              c,
                              error!,
                              bg: c.dangerSoft,
                              border: c.dangerBorder,
                              fg: c.danger,
                              icon: Icons.error_outline_rounded,
                            ),
                          const SizedBox(height: 16),
                          SizedBox(
                            width: double.infinity,
                            height: 46,
                            child: FilledButton.icon(
                              onPressed: busy ? null : () => run(),
                              icon: const Icon(Icons.sync_rounded, size: 19),
                              label: Text(account == null ? '登录并同步' : '立即同步'),
                            ),
                          ),
                          if (account != null) ...[
                            const SizedBox(height: 10),
                            SizedBox(
                              width: double.infinity,
                              height: 44,
                              child: OutlinedButton.icon(
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: c.danger,
                                  side: BorderSide(color: c.dangerBorder),
                                  backgroundColor: c.dangerSoft,
                                ),
                                onPressed: busy
                                    ? null
                                    : () => run(logout: true),
                                icon: const Icon(
                                  Icons.logout_rounded,
                                  size: 18,
                                ),
                                label: const Text('退出同步账号'),
                              ),
                            ),
                          ],
                        ],
                      ),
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
