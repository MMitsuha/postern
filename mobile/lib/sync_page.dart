import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:file_selector/file_selector.dart';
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
      ),
      repeat = TextEditingController();
  bool busy = false, mergeLocal = false, register = false;
  String? error, status;
  Vault get vault => widget.vault;

  @override
  void dispose() {
    for (final field in [server, username, password, phrase, device, repeat]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> run({bool logout = false}) async {
    if (busy) return;
    var discard = false;
    if (logout && vault.pending) {
      final c = PosternColors.of(context);
      final choice = await showDialog<String>(
        context: context,
        builder: (ctx) => SimpleDialog(
          title: const Text('退出前处理离线修改'),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 12),
              child: Text(vault.describeChanges(vault.changes)),
            ),
            for (final label in [
              '同步成功后退出',
              '加密保留在本机并退出',
              '加密导出后退出',
              '放弃修改',
              '取消',
            ])
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, label),
                child: Text(
                  label,
                  style: label == '放弃修改'
                      ? TextStyle(color: c.danger, fontWeight: FontWeight.w600)
                      : null,
                ),
              ),
          ],
        ),
      );
      if (!mounted || choice == null || choice == '取消') return;
      if (choice == '同步成功后退出') {
        await run();
        if (!mounted ||
            vault.pending ||
            vault.account == null ||
            error != null) {
          return;
        }
      }
      if (choice == '加密导出后退出' && !await exportDraftFile()) return;
      if (choice == '放弃修改') {
        if (!mounted ||
            !await confirm(
              context,
              '永久放弃离线修改？',
              '未上传的修改无法恢复。',
              '确认放弃',
              destructive: true,
            )) {
          return;
        }
        discard = true;
      }
    } else if (logout &&
        !await confirm(
          context,
          '退出同步账号？',
          '将移除账号工作区和同步凭据，恢复本机主机库。',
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
        await vault.logout(discard: discard);
        status = '已退出，已恢复本机主机库。';
      } else {
        if (vault.account == null && register && repeat.text != phrase.text) {
          throw const SyncError('两次同步口令不同。');
        }
        final login = vault.account != null
            ? null
            : await SyncAccount.login(
                server: server.text,
                username: username.text,
                password: password.text,
                phrase: phrase.text,
                device: device.text,
                register: register,
              );
        final conflicts = await vault.sync(
          login: login,
          mergeLocal: mergeLocal,
        );
        status = syncStatus(vault, conflicts);
        password.clear();
        phrase.clear();
        repeat.clear();
        register = false;
        mergeLocal = false;
      }
    } on SyncError catch (e) {
      error = logout && vault.account == null
          ? '已在本机退出，服务器会话未能注销，请在管理页撤销设备。'
          : e.message;
    } catch (_) {
      error = '无法完成操作，请检查本机安全存储。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<bool> exportDraftFile() async {
    try {
      if (vault.edits.any((row) => row['collection'] == 'identities') &&
          !await confirm(
            context,
            '导出含凭据的加密草稿？',
            '身份变更可能包含新旧密码、私钥和口令。请妥善保存导出文件，与同步口令分开存放。',
            '加密导出',
          )) {
        return false;
      }
      return await FilePicker.saveFile(
            fileName:
                'offline-${DateTime.now().millisecondsSinceEpoch}.postern-draft',
            bytes: utf8.encode(vault.exportDraft()),
          ) !=
          null;
    } catch (_) {
      if (mounted) setState(() => error = '导出失败，未退出账号。');
      return false;
    }
  }

  Future<void> recover({String? content}) async {
    try {
      if (content == null) {
        final file = await openFile();
        if (file == null) return;
        if (await file.length() > 20000000) throw const SyncError('离线文件过大。');
        content = await file.readAsString();
      }
      final rows = vault.account!.decryptDraft(content);
      if (!mounted ||
          !await confirm(
            context,
            '恢复为本机待上传修改？',
            vault.describeChanges(rows),
            '恢复',
          )) {
        return;
      }
      await vault.restoreDraft(content);
      if (mounted) {
        setState(() {
          status = '已恢复，请检查并立即同步。';
          error = null;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => error = e is SyncError ? e.message : '未能读取离线文件。');
      }
    }
  }

  Widget field(
    TextEditingController controller,
    String label, {
    bool secret = false,
    bool mono = false,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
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

  List<Widget> loginFields(PosternColors c) => [
    SegmentedButton<bool>(
      segments: const [
        ButtonSegment(value: false, label: Text('登录')),
        ButtonSegment(value: true, label: Text('注册')),
      ],
      showSelectedIcon: false,
      selected: {register},
      onSelectionChanged: (v) => setState(() {
        register = v.first;
        error = status = null;
      }),
    ),
    const SizedBox(height: 16),
    field(server, '同步服务器（https://）', mono: true),
    field(username, '账号'),
    field(password, register ? '账号密码（至少 12 位）' : '账号密码', secret: true),
    field(phrase, register ? '独立同步口令（至少 12 位）' : '同步口令', secret: true),
    if (register) field(repeat, '确认同步口令', secret: true),
    field(device, '设备名称（英文、数字或符号）', mono: true),
    if (vault.hosts.isNotEmpty)
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: Text('合并本机 ${vault.hosts.length} 台主机'),
        subtitle: const Text('跳过已有主机，不上传本机身份。'),
        value: mergeLocal,
        onChanged: (v) => setState(() => mergeLocal = v),
      ),
    if (register) const Text('同步口令须与账号密码不同，丢失后无法找回。'),
    Text(
      '会话和同步密钥保存在本机安全存储中。原有主机库会保留。',
      style: TextStyle(color: c.textMuted, fontSize: 13, height: 1.5),
    ),
  ];

  List<Widget> accountDetails(SyncAccount account, PosternColors c) => [
    Text(account.username, style: Theme.of(context).textTheme.titleMedium),
    const SizedBox(height: 4),
    Text(
      account.endpoint,
      style: PosternTheme.monoStyle(color: c.textSecondary),
    ),
    Text(account.device, style: TextStyle(color: c.textMuted)),
    if (vault.pending) ...[
      const SizedBox(height: 12),
      Text(
        '待上传的修改 · 版本 ${account.revision}',
        style: TextStyle(color: c.warning),
      ),
      Text(vault.describeChanges(vault.changes)),
    ] else if (error != null)
      Text('当前版本 ${account.revision}')
    else if (status == null)
      Text(syncStatus(vault, 0)),
  ];

  Widget archivedDrafts() => FutureBuilder<String?>(
    future: vault.archived(),
    builder: (_, snapshot) {
      if (!snapshot.hasData) return const SizedBox.shrink();
      final drafts = List<String>.from(jsonDecode(snapshot.data!));
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, draft) in drafts.indexed)
            OutlinedButton(
              onPressed: busy ? null : () => recover(content: draft),
              child: Text('查看本机离线副本 ${i + 1}'),
            ),
        ],
      );
    },
  );

  Widget content(PosternColors c) {
    final account = vault.account;
    final message = error ?? status;
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (account == null)
            ...loginFields(c)
          else
            ...accountDetails(account, c),
          if (message != null) ...[
            const SizedBox(height: 12),
            Text(
              message,
              style: TextStyle(color: error == null ? c.success : c.danger),
            ),
          ],
          const SizedBox(height: 16),
          FilledButton(
            onPressed: busy ? null : () => run(),
            child: Text(
              account != null
                  ? '立即同步'
                  : register
                  ? '注册并同步'
                  : '登录并同步',
            ),
          ),
          if (account != null) ...[
            const SizedBox(height: 8),
            if (vault.pending)
              OutlinedButton(
                onPressed: busy ? null : exportDraftFile,
                child: const Text('加密导出待上传修改'),
              )
            else ...[
              archivedDrafts(),
              OutlinedButton(
                onPressed: busy ? null : () => recover(),
                child: const Text('导入加密离线修改'),
              ),
            ],
            const SizedBox(height: 8),
            TextButton(
              style: TextButton.styleFrom(foregroundColor: c.danger),
              onPressed: busy ? null : () => run(logout: true),
              child: const Text('退出同步账号'),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => PopScope(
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
                  Expanded(child: content(PosternColors.of(context))),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
