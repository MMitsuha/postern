import 'dart:convert';
import 'dart:isolate';

import 'package:crypto/crypto.dart';
import 'package:dartssh2/dartssh2.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pinenacl/ed25519.dart' as ed;
import 'package:uuid/uuid.dart';

import 'dialogs.dart';
import 'hosts.dart';
import 'vault.dart';
import 'workspace.dart';

Json keyData(String pem, String phrase, bool generate) {
  if (generate) {
    final signing = ed.SigningKey.fromSeed(randomBytes(32));
    final pair = OpenSSHEd25519KeyPair(
      signing.verifyKey.asTypedList,
      signing.asTypedList,
      'postern-mobile',
    );
    pem = pair.toPem(passphrase: phrase);
  }
  final key = SSHKeyPair.fromPem(pem, phrase.isEmpty ? null : phrase).single;
  final bytes = key.toPublicKey().encode();
  return {
    'fingerprint':
        'SHA256:${base64Encode(sha256.convert(bytes).bytes).replaceAll('=', '')}',
    'publicKey': '${SSHHostKey.getType(bytes)} ${base64Encode(bytes)}',
    'secret': {'privateKey': pem, 'passphrase': phrase},
  };
}

class Identities extends StatefulWidget {
  final Vault vault;
  const Identities(this.vault, {super.key});
  @override
  State<Identities> createState() => _IdentitiesState();
}

class _IdentitiesState extends State<Identities> {
  Vault get v => widget.vault;
  bool busy = false;
  String error = '';
  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = '';
    });
    try {
      await action();
    } catch (e) {
      error = e is SyncError ? e.message : '无法保存，请检查密钥或系统安全存储。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit([Json? row]) async {
    final next = await Navigator.push<Json>(
      context,
      MaterialPageRoute(builder: (_) => IdentityEditor(row, v.account != null)),
    );
    if (next != null && mounted) {
      await run(() => v.changeItem('identities', next['id'], next));
    }
  }

  Future<void> bind(Host h) async {
    final id = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: Text('为 ${h.name} 选择身份'),
        children: [
          SimpleDialogOption(
            onPressed: () => Navigator.pop(ctx, ''),
            child: const Text('连接时手工输入'),
          ),
          for (final item in v.items('identities'))
            if (v.loginFor(item) != null)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, item['id']),
                child: Text(item['name']),
              ),
        ],
      ),
    );
    if (id != null && mounted) {
      await run(() => v.changeItem('binding', h.id, {'identityId': id}));
    }
  }

  @override
  Widget build(BuildContext context) {
    final identities = v.items('identities'), workspace = v.working;
    return Scaffold(
      appBar: AppBar(
        title: const Text('身份与密钥'),
        actions: [
          IconButton(
            onPressed: busy ? null : edit,
            tooltip: '新建身份',
            icon: const Icon(Icons.add),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            v.account == null
                ? '凭据仅保存在本机安全存储。'
                : '本页更改会同步至账号工作区。仅身份信息和 Agent 条目由桌面管理。',
          ),
          if (busy) const LinearProgressIndicator(),
          if (v.pending) const Text('存在待上传修改'),
          if (error.isNotEmpty)
            Text(
              error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          for (final row in identities)
            Card(
              child: ExpansionTile(
                title: Text(row['name']),
                subtitle: Text('${row["kind"]} · ${row["username"]}'),
                children: [
                  if ((row['fingerprint'] ?? '') != '')
                    SelectableText(row['fingerprint']),
                  Wrap(
                    children: [
                      if ((row['publicKey'] ?? '') != '')
                        TextButton(
                          onPressed: () => Clipboard.setData(
                            ClipboardData(text: row['publicKey']),
                          ),
                          child: const Text('复制公钥'),
                        ),
                      if (v.loginFor(row) != null)
                        TextButton(
                          onPressed: busy ? null : () => edit(row),
                          child: const Text('编辑或轮换'),
                        ),
                      if (v.loginFor(row) != null)
                        TextButton(
                          onPressed: busy
                              ? null
                              : () async {
                                  if (await confirm(
                                        context,
                                        '删除身份？',
                                        row['name'],
                                        '删除',
                                      ) &&
                                      mounted) {
                                    await run(
                                      () => v.changeItem(
                                        'identities',
                                        row['id'],
                                        null,
                                      ),
                                    );
                                  }
                                },
                          child: const Text('删除'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          const Divider(),
          const Text('主机关联'),
          for (final h in v.hosts)
            Builder(
              builder: (context) {
                final row = workspace?.rows[h.id];
                final selected = row?['identityId'] ?? v.localBindings[h.id];
                return ListTile(
                  title: Text(h.name),
                  subtitle: Text(
                    identities
                            .where((i) => i['id'] == selected)
                            .firstOrNull?['name'] ??
                        '连接时输入',
                  ),
                  trailing: const Icon(Icons.link),
                  onTap:
                      busy ||
                          (workspace != null &&
                              (row == null ||
                                  (row['inherit'] as List? ?? []).contains(
                                    'identityId',
                                  )))
                      ? null
                      : () => bind(h),
                );
              },
            ),
        ],
      ),
    );
  }
}

class IdentityEditor extends StatefulWidget {
  final Json? row;
  final bool synced;
  const IdentityEditor(this.row, this.synced, {super.key});
  @override
  State<IdentityEditor> createState() => _IdentityEditorState();
}

class _IdentityEditorState extends State<IdentityEditor> {
  late String name = widget.row?['name'] ?? '',
      user = widget.row?['username'] ?? '';
  String password = '', pem = '', phrase = '', error = '', file = '';
  late String kind = widget.row?['kind'] ?? 'password';
  bool busy = false;
  Future<void> submit() async {
    if (name.trim().isEmpty) return;
    setState(() => busy = true);
    try {
      final old = widget.row;
      final isPassword = kind == 'password';
      final replacing =
          kind == 'generate' ||
          (isPassword ? password.isNotEmpty : pem.isNotEmpty);
      if (!replacing && (old == null || old['kind'] != kind)) {
        throw const FormatException('请输入密码或选择私钥文件。');
      }
      if (!isPassword &&
          kind != 'generate' &&
          pem.isEmpty &&
          phrase.isNotEmpty) {
        throw const FormatException('请同时选择新私钥。');
      }
      if (widget.synced &&
          replacing &&
          !await confirm(
            context,
            '同步完整凭据？',
            '密码或私钥与口令将加密上传到账号工作区。更改会影响所有关联主机。',
            '确认同步',
          )) {
        return;
      }
      final input = pem, pass = phrase, generate = kind == 'generate';
      final Json material = !replacing
          ? old!
          : isPassword
          ? {
              'secret': {'password': password},
              'publicKey': '',
              'fingerprint': '',
            }
          : await Isolate.run(() => keyData(input, pass, generate));
      if (mounted) {
        Navigator.pop(context, <String, dynamic>{
          ...material,
          'id': old?['id'] ?? randomId(16),
          'revision': const Uuid().v4(),
          'createdAt':
              old?['createdAt'] ?? DateTime.now().toUtc().toIso8601String(),
          'kind': isPassword ? 'password' : 'key',
          'name': name.trim(),
          'username': user.trim(),
          'syncMode': widget.synced ? 'full' : 'local',
        });
      }
    } catch (e) {
      if (mounted) {
        setState(
          () => error = e is FormatException ? e.message : '密钥无效、文件格式不支持或口令错误。',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.row == null ? '新建身份' : '编辑身份')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        TextFormField(
          initialValue: name,
          maxLength: 100,
          decoration: const InputDecoration(labelText: '身份名称'),
          onChanged: (s) => name = s,
        ),
        TextFormField(
          initialValue: user,
          maxLength: 100,
          decoration: const InputDecoration(labelText: '默认用户名'),
          onChanged: (s) => user = s,
        ),
        if (widget.row != null) const Text('留空保留旧凭据。请先完成服务器端的更新。'),
        const SizedBox(height: 10),
        DropdownButtonFormField<String>(
          initialValue: kind,
          items: const [
            DropdownMenuItem(value: 'password', child: Text('密码')),
            DropdownMenuItem(value: 'key', child: Text('导入 OpenSSH / PEM 私钥')),
            DropdownMenuItem(value: 'generate', child: Text('生成 Ed25519 密钥')),
          ],
          onChanged: busy ? null : (v) => setState(() => kind = v!),
          decoration: const InputDecoration(labelText: '凭据类型'),
        ),
        const SizedBox(height: 12),
        if (kind == 'password')
          TextField(
            obscureText: true,
            maxLength: 10000,
            decoration: const InputDecoration(labelText: '登录密码'),
            onChanged: (s) => password = s,
          )
        else ...[
          if (kind == 'key')
            TextButton(
              onPressed: () async {
                try {
                  final f = await openFile();
                  if (f == null) return;
                  if (await f.length() > 100000) throw const FormatException();
                  pem = await f.readAsString();
                  if (mounted) setState(() => file = f.name);
                } catch (_) {
                  if (mounted) setState(() => error = '无法读取私钥文件。');
                }
              },
              child: Text(file.isEmpty ? '选择私钥文件' : file),
            ),
          TextField(
            obscureText: true,
            maxLength: 10000,
            decoration: const InputDecoration(labelText: '私钥口令（可选）'),
            onChanged: (s) => phrase = s,
          ),
        ],
        if (error.isNotEmpty) Text(error),
        FilledButton(
          onPressed: busy ? null : submit,
          child: const Text('保存身份'),
        ),
      ],
    ),
  );
}
