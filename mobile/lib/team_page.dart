import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:xterm/xterm.dart';

import 'connection.dart';
import 'console.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'team.dart';
import 'team_editor.dart';
import 'vault.dart';
import 'workspace.dart';

class TeamPage extends StatefulWidget {
  final Vault vault;
  final bool sharing;
  const TeamPage(this.vault, {super.key, this.sharing = false});
  @override
  State<TeamPage> createState() => _TeamPageState();
}

class _TeamPageState extends State<TeamPage> {
  late final api = TeamClient(widget.vault.account!);
  List<Json> teams = [];
  Json? group;
  String error = '';
  bool busy = false;
  final guests = <String>{};
  @override
  void initState() {
    super.initState();
    run(() async {});
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = '';
    });
    try {
      await action();
      teams = await api.list();
      final current = group?['id'];
      final next = teams.any((row) => row['id'] == current)
          ? current
          : teams.firstOrNull?['id'];
      group = next == null ? null : await api.view(next);
    } catch (e) {
      error = e is SyncError ? e.message : '无法打开团队库，请检查网络、服务版本和同步口令。';
      if (e is Revoked) {
        if (mounted) Navigator.pop(context);
        await widget.vault.revoke();
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<String?> ask(String title) async {
    String value = '';
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: TextField(
          autofocus: true,
          maxLength: 100,
          onChanged: (s) => value = s.trim(),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, value),
            child: const Text('确认'),
          ),
        ],
      ),
    );
  }

  Future<void> create() async {
    final name = await ask('团队工作区名称');
    if (name == null || name.isEmpty || !mounted) return;
    await run(() async {
      group = await api.account.team({'op': 'create', 'name': name});
      guests.clear();
    });
  }

  Future<void> invite() async {
    final name = await ask('添加成员（对方应先打开团队页面）');
    if (name == null || name.isEmpty || !mounted) return;
    if (!await confirm(context, '添加只读成员？', '允许 $name 查看当前及后续发布的团队条目。', '添加') ||
        !mounted) {
      return;
    }
    await run(() async {
      final g = group!, team = g['id'];
      final member = await api.account.team({
        'op': 'lookup',
        'username': name,
        'team': team,
      });
      await api.account.team({
        'op': 'invite',
        'key': member['key'],
        'role': 'viewer',
        'team': team,
        'revision': g['revision'],
        'data': {
          for (final item in g['items'])
            item['id']: api.wrap(
              member['key'],
              '$team/${item["id"]}/asset',
              item['asset'],
            ),
        },
      });
    });
  }

  Future<void> publish() async {
    final vault = widget.vault;
    final data = await showDialog<Json>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('选择发布的内容'),
        children: [
          for (final h in vault.hosts)
            if (!h.mosh && h.proxy == null && h.proxyJumpId.isEmpty)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, <String, dynamic>{
                  'kind': 'host',
                  'address': h.address,
                  'port': h.port,
                  'name': h.name,
                  'group': h.group,
                  'username': h.username,
                }),
                child: Text(h.name),
              ),
          for (final s in vault.items('snippets'))
            SimpleDialogOption(
              onPressed: () => Navigator.pop(ctx, <String, dynamic>{
                'kind': 'snippet',
                'name': s['name'],
                'group': s['group'],
                'command': s['command'],
              }),
              child: Text(s['name']),
            ),
        ],
      ),
    );
    if (data != null && mounted) await edit(data);
  }

  bool get owner => (group!['members'] as List).any(
    (m) => m['key'] == api.me && m['role'] == 'owner',
  );

  Future<void> edit(Json asset, {Json? item}) async {
    final g = group!;
    final change = await Navigator.push<TeamEdit>(
      context,
      MaterialPageRoute(
        builder: (_) => TeamEditor(
          asset,
          editing: item != null,
          protected: item?['secret'] != null,
          identities: owner && asset['kind'] == 'host'
              ? widget.vault
                    .items('identities')
                    .where(shareableIdentity)
                    .toList()
              : [],
          recipients: [
            for (final m in g['members'])
              if (m['key'] != api.me &&
                  (item?['granted'] ?? []).contains(m['key']))
                m['username'],
          ],
        ),
      ),
    );
    if (change == null || !mounted) return;
    await run(
      () => item == null
          ? api.publish(g, change.asset, identity: change.identity)
          : api.replace(g, item, change.asset, identity: change.identity),
    );
  }

  Future<void> remove(Json item) async {
    final g = group!;
    if (await confirm(
          context,
          '从团队移除条目？',
          '${item["asset"]["name"]}\n成员将无法再获取此条目，已经取得的副本无法收回。',
          '移除',
        ) &&
        mounted) {
      await run(() => api.remove(g, item));
    }
  }

  Future<void> preview(int version) => run(() async {
    final g = group!;
    final snapshot = await api.snapshot(g, version);
    if (!mounted) return;
    final ok = await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => SnapshotPreview(g, snapshot)),
    );
    if (ok == true && mounted) await api.restore(g, snapshot);
  });

  Future<void> use(Json item) async {
    final Json asset = item['asset'];
    if (asset['kind'] == 'snippet') {
      if (await confirm(context, '复制团队片段？', asset['command'], '复制')) {
        await Clipboard.setData(ClipboardData(text: asset['command']));
      }
      return;
    }
    final h = Host.fromMap({...asset, 'id': item['id']});
    final secret = await api.resolve(group!['id'], item);
    if (!mounted) return;
    final credential = secret == null
        ? null
        : (
            name: '团队授权',
            login: (
              secret:
                  (secret['password'] ?? secret['passphrase'] ?? '') as String,
              keyText: secret['privateKey'] as String?,
            ),
          );
    final auth = await showDialog<Login>(
      context: context,
      builder: (_) => LoginDialog(host: h, credential: credential),
    );
    if (auth == null || !mounted) return;
    // The login dialog may have stayed open after a grant was revoked.
    final latest = await api.resolve(group!['id'], item);
    if (credential != null &&
        auth == credential.login &&
        !sameJson(latest, secret)) {
      throw const SyncError('团队授权已变更，请重新选择凭据。');
    }
    if (!mounted) return;
    final route = <Hop>[
      (host: h, secret: auth.secret, privateKey: auth.keyText),
    ];
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (ctx) => Console(
          route,
          widget.vault,
          teamSession: true,
          active: true,
          home: () => Navigator.pop(ctx),
          close: () => Navigator.pop(ctx),
        ),
      ),
    );
  }

  Future<void> grant(Json item, Json member, bool enable) async {
    if (!await confirm(
          context,
          enable ? '允许使用服务器凭据？' : '撤销后续访问？',
          '${member["username"]} · ${item["asset"]["name"]}\n已获得的副本无法远程收回。',
          '确认',
        ) ||
        !mounted) {
      return;
    }
    await run(() => api.grant(group!, item, member['key'], enable));
  }

  @override
  Widget build(BuildContext context) {
    final g = group;
    final members = List<Json>.from(g?['members'] ?? []);
    final role = members.where((m) => m['key'] == api.me).firstOrNull?['role'];
    return Scaffold(
      appBar: AppBar(
        title: const Text('团队工作区'),
        actions: [
          IconButton(
            tooltip: '刷新',
            onPressed: busy ? null : () => run(() async {}),
            icon: const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: '创建团队',
            onPressed: busy ? null : create,
            icon: const Icon(Icons.add),
          ),
        ],
      ),
      body: AbsorbPointer(
        absorbing: busy,
        child: ListView(
          padding: const EdgeInsets.all(14),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (error.isNotEmpty) Text(error),
            if (!busy && teams.isEmpty) const Text('暂无团队。可创建工作区，或请所有者添加你的账号。'),
            if (g != null) ...[
              DropdownButton<String>(
                isExpanded: true,
                value: teams.any((t) => t['id'] == g['id']) ? g['id'] : null,
                items: [
                  for (final t in teams)
                    DropdownMenuItem<String>(
                      value: t['id'],
                      child: Text(t['name']),
                    ),
                ],
                onChanged: (id) => run(() async {
                  group = await api.view(id!);
                  guests.clear();
                }),
              ),
              if (widget.sharing) ...[
                if (role == 'viewer') const Text('只读成员不能发起共享。'),
                for (final m in members)
                  if (m['key'] != api.me)
                    CheckboxListTile(
                      value: guests.contains(m['key']),
                      title: Text(m['username']),
                      onChanged: (v) => setState(() {
                        if (v == true) {
                          guests.add(m['key']);
                        } else {
                          guests.remove(m['key']);
                        }
                      }),
                    ),
                FilledButton(
                  onPressed: guests.isEmpty || role == 'viewer'
                      ? null
                      : () async {
                          if (await confirm(
                                context,
                                '开始共享？',
                                '所选成员将看到此后终端输出。请避免显示敏感信息。',
                                '开始',
                              ) &&
                              context.mounted) {
                            Navigator.pop(context, (
                              api: api,
                              group: g,
                              guests: guests.toList(),
                            ));
                          }
                        },
                  child: const Text('共享当前终端'),
                ),
              ] else ...[
                Wrap(
                  children: [
                    if (role == 'owner')
                      TextButton(onPressed: invite, child: const Text('邀请成员')),
                    if (role != 'viewer')
                      TextButton(
                        onPressed: publish,
                        child: const Text('发布主机或片段'),
                      ),
                  ],
                ),
                ExpansionTile(
                  title: Text('成员 · ${members.length}'),
                  children: [
                    for (final m in members)
                      ListTile(
                        title: Text(m['username']),
                        subtitle: SelectableText('${m["role"]} · ${m["key"]}'),
                        trailing: role != 'owner' || m['key'] == api.me
                            ? null
                            : PopupMenuButton<String>(
                                itemBuilder: (_) => const [
                                  PopupMenuItem(
                                    value: 'viewer',
                                    child: Text('只读'),
                                  ),
                                  PopupMenuItem(
                                    value: 'editor',
                                    child: Text('编辑者'),
                                  ),
                                  PopupMenuItem(
                                    value: 'remove',
                                    child: Text('移除'),
                                  ),
                                ],
                                onSelected: (action) async {
                                  if (await confirm(
                                        context,
                                        '更改成员权限？',
                                        m['username'],
                                        '确认',
                                      ) &&
                                      mounted) {
                                    await run(() async {
                                      await api.account.team({
                                        'op': 'member',
                                        'team': g['id'],
                                        'revision': g['revision'],
                                        'key': m['key'],
                                        'role': action == 'remove'
                                            ? null
                                            : action,
                                      });
                                    });
                                  }
                                },
                              ),
                      ),
                  ],
                ),
                if (role == 'owner')
                  ExpansionTile(
                    title: const Text('版本历史'),
                    children: [
                      if ((g['history'] ?? []).isEmpty)
                        const ListTile(title: Text('暂无历史版本')),
                      for (final entry in g['history'] ?? [])
                        ListTile(
                          title: Text(
                            'v${entry["version"]} · ${entry["count"]} 项 · ${entry["actor"]}',
                          ),
                          subtitle: Text(
                            '${DateTime.fromMillisecondsSinceEpoch(entry["time"]).toLocal().toString().split(".").first} · 操作前',
                          ),
                          trailing: const Text('预览'),
                          onTap: () => preview(entry['version']),
                        ),
                    ],
                  ),
                for (final room in g['rooms'])
                  if (room['owner'] != api.me)
                    ListTile(
                      leading: const Icon(Icons.people),
                      title: Text(room['name']),
                      subtitle: const Text('加入实时协作'),
                      onTap: () => Navigator.push(
                        context,
                        MaterialPageRoute<void>(
                          builder: (_) => GuestTerminal(api, room),
                        ),
                      ),
                    ),
                for (final row in g['items'])
                  Card(
                    child: Column(
                      children: [
                        ListTile(
                          title: Text(row['asset']['name']),
                          subtitle: Text(
                            row['asset']['kind'] == 'host'
                                ? '${row["asset"]["username"]}@${row["asset"]["address"]}:${row["asset"]["port"]}'
                                : '命令片段',
                          ),
                          onTap: () => run(() => use(row)),
                          leading: Icon(
                            row['secret'] != null
                                ? Icons.key
                                : row['kind'] == 'host'
                                ? Icons.dns_outlined
                                : Icons.code,
                          ),
                          trailing:
                              role == 'owner' ||
                                  (role == 'editor' && row['secret'] == null)
                              ? PopupMenuButton<String>(
                                  tooltip: '条目操作',
                                  itemBuilder: (_) => [
                                    PopupMenuItem(
                                      value: 'edit',
                                      child: Text(
                                        row['secret'] != null
                                            ? '编辑或轮换凭据'
                                            : '编辑',
                                      ),
                                    ),
                                    const PopupMenuItem(
                                      value: 'remove',
                                      child: Text('移除'),
                                    ),
                                  ],
                                  onSelected: (v) => v == 'edit'
                                      ? edit(row['asset'], item: row)
                                      : remove(row),
                                )
                              : const Icon(Icons.chevron_right),
                        ),
                        if (role == 'owner' && row['secret'] != null)
                          ExpansionTile(
                            title: const Text('成员凭据授权'),
                            children: [
                              for (final m in members)
                                if (m['key'] != api.me)
                                  SwitchListTile(
                                    title: Text(m['username']),
                                    value: row['granted'].contains(m['key']),
                                    onChanged: (value) => grant(row, m, value),
                                  ),
                            ],
                          ),
                      ],
                    ),
                  ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class GuestTerminal extends StatefulWidget {
  final TeamClient api;
  final Json room;
  const GuestTerminal(this.api, this.room, {super.key});
  @override
  State<GuestTerminal> createState() => _GuestTerminalState();
}

class _GuestTerminalState extends State<GuestTerminal>
    with WidgetsBindingObserver {
  final term = Terminal(maxLines: 5000);
  LiveLink? link;
  String status = '正在加入…';
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    join();
  }

  Future<void> join() async {
    try {
      final next = await LiveLink.join(
        widget.api,
        widget.room,
        term.write,
        () {
          if (mounted && link != null) setState(() {});
        },
        (text) {
          if (mounted && link != null) setState(() => status = text);
        },
      );
      if (!mounted) {
        next.stop();
        return;
      }
      link = next;
      term.onOutput = next.enqueue;
      next.connect();
      setState(() => status = '');
    } catch (_) {
      if (mounted) setState(() => status = '无法加入，请刷新团队。');
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      link?.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final old = link;
    link = null;
    old?.stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        status.isNotEmpty
            ? status
            : link!.writable
            ? '协作 · 可输入'
            : '协作 · 只读',
      ),
    ),
    body: TerminalView(
      term,
      readOnly: link?.writable != true || status.isNotEmpty,
    ),
  );
}
