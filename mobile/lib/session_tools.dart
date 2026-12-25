import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import 'connection.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'tunnels.dart';
import 'vault.dart';
import 'workspace.dart';

class SessionTools extends StatefulWidget {
  final Vault vault;
  final Connection? connection;
  final Host host;
  const SessionTools(this.connection, this.vault, this.host, {super.key});
  @override
  State<SessionTools> createState() => _SessionToolsState();
}

class _SessionToolsState extends State<SessionTools> {
  List<Rule> local = [];
  bool busy = true;
  String error = '', query = '';
  String get key =>
      'postern.tools.v1.${base64Url.encode(utf8.encode(jsonEncode([widget.vault.account?.endpoint, widget.vault.account?.username])))}';
  @override
  void initState() {
    super.initState();
    run(() async {
      final raw = await widget.vault.storage.read(key: key);
      local = List<Rule>.from(jsonDecode(raw ?? '[]'));
    });
  }

  Future<void> run(Future<void> Function() operation) async {
    setState(() {
      busy = true;
      error = '';
    });
    try {
      await operation();
    } catch (e) {
      error = e is SyncError
          ? e.message
          : e is FormatException
          ? e.message
          : '操作失败，请检查连接、端口占用和设备安全存储。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save(List<Rule> next) async {
    await widget.vault.storage.write(key: key, value: jsonEncode(next));
    local = next;
  }

  bool canSync(bool snippet) =>
      widget.vault.account != null &&
      (snippet ||
          widget.vault.account!.base.hosts[widget.host.id]?.endpoint ==
              widget.host.endpoint);
  Future<void> publish(bool snippet, Rule data) async {
    final id = data['id'] ?? randomId(16);
    final route = data['route'];
    if (!snippet) {
      final host = route['remoteHost'] ?? route['targetHost'];
      if (host != null &&
          (!RegExp(r'^[a-zA-Z0-9.:%_\-]{1,253}$').hasMatch(host))) {
        throw const FormatException('目标地址无效。');
      }
    }
    await widget.vault.changeItem(snippet ? 'snippets' : 'tunnels', id, {
      'id': id,
      'name': data['name'],
      if (snippet) ...{
        'command': data['command'],
        'group': data['group'] ?? '',
      } else ...{
        'route': route,
        'hostId': widget.host.id,
        'favorite': data['favorite'] ?? false,
      },
    });
  }

  Future<void> edit(bool snippet, [Rule? original, bool synced = false]) async {
    final item = await Navigator.push<Rule>(
      context,
      MaterialPageRoute(
        builder: (_) => ToolEditor(snippet, original, widget.host),
      ),
    );
    if (item == null || !mounted) return;
    await run(
      () => synced
          ? publish(snippet, item)
          : save([...local.where((r) => r != original), item]),
    );
  }

  Future<void> remove(Rule row) async {
    if (await confirm(
          context,
          local.contains(row) ? '移除本机记录？' : '从所有设备移除此记录？',
          row['name'],
          '移除',
        ) &&
        mounted) {
      await run(
        () => local.contains(row)
            ? save(local.where((item) => item != row).toList())
            : widget.vault.changeItem(
                row['route'] == null ? 'snippets' : 'tunnels',
                row['id'],
                null,
              ),
      );
    }
  }

  Future<void> use(Rule row) async {
    final route = row['route'];
    if (route == null) {
      final text = (row['command'] as String).trimRight();
      if (text.isEmpty ||
          RegExp(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]').hasMatch(text)) {
        setState(() => error = '命令为空或含控制字符。');
        return;
      }
      if (await confirm(
            context,
            '插入到 ${widget.host.name}？',
            '${widget.host.endpoint}\n\n$text\n\n多行命令可能被 Shell 立即执行。',
            '插入',
          ) &&
          mounted) {
        Navigator.pop(context, text);
      }
      return;
    }
    if (await confirm(
          context,
          '启动端口转发？',
          '${widget.host.endpoint}\n${describeRoute(route)}\n关闭 SSH 会话将停止监听。',
          '启动',
        ) &&
        mounted) {
      await run(() => widget.connection!.startTunnel(row['name'], route));
    }
  }

  Widget page(bool snippet) {
    final doc = widget.vault.working?.document;
    final synced = List<Rule>.from(
      doc?[snippet ? 'snippets' : 'tunnels'] ?? [],
    );
    final rows = [...local, ...synced]
        .where(
          (r) =>
              (r['command'] != null) == snippet &&
              (snippet ||
                  (r['hostId'] == widget.host.id &&
                      (r['endpoint'] == null ||
                          r['endpoint'] == widget.host.key))) &&
              '${r["name"]} ${r["group"] ?? ""} ${r["command"] ?? ""}'
                  .toLowerCase()
                  .contains(query),
        )
        .toList();
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        if (!snippet)
          for (final t in widget.connection?.tunnels ?? const <Tunnel>[])
            ListTile(
              leading: const Icon(Icons.play_circle),
              title: Text(t.name),
              subtitle: Text(describeRoute(t.route)),
              trailing: TextButton(
                onPressed: busy
                    ? null
                    : () => run(() => widget.connection!.stopTunnel(t)),
                child: const Text('停止'),
              ),
            ),
        FilledButton.tonalIcon(
          onPressed: busy ? null : () => edit(snippet),
          icon: const Icon(Icons.add),
          label: Text(snippet ? '新建本机片段' : '新建本机规则'),
        ),
        if (canSync(snippet))
          OutlinedButton.icon(
            onPressed: busy ? null : () => edit(snippet, null, true),
            icon: const Icon(Icons.sync),
            label: Text(snippet ? '新建同步片段' : '新建同步规则'),
          ),
        if (widget.vault.pending) const Text('有离线修改待上传'),
        if (snippet)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: TextField(
              decoration: const InputDecoration(labelText: '搜索名称、分组或命令'),
              onChanged: (v) => setState(() => query = v.toLowerCase()),
            ),
          ),
        if (rows.isEmpty)
          const Center(
            child: Padding(padding: EdgeInsets.all(20), child: Text('暂无匹配项')),
          ),
        for (final row in rows)
          ListTile(
            title: Text(row['name']),
            leading: row['favorite'] == true ? const Icon(Icons.star) : null,
            onTap: busy || widget.connection == null ? null : () => use(row),
            subtitle: Text(
              '${local.contains(row) ? "本机" : "同步"} · ${snippet ? row["command"] : describeRoute(row["route"])}',
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: PopupMenuButton<String>(
              enabled: !busy,
              onSelected: (v) {
                if (v == 'sync') {
                  run(() => publish(snippet, row));
                } else if (v == 'edit') {
                  edit(snippet, row, !local.contains(row));
                } else {
                  remove(row);
                }
              },
              itemBuilder: (_) => [
                if (local.contains(row) && canSync(snippet))
                  const PopupMenuItem(value: 'sync', child: Text('复制到同步库')),
                const PopupMenuItem(value: 'edit', child: Text('编辑')),
                const PopupMenuItem(value: 'remove', child: Text('移除')),
              ],
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    child: Scaffold(
      appBar: AppBar(
        title: Text(widget.host.name),
        bottom: const TabBar(
          tabs: [
            Tab(text: '命令片段'),
            Tab(text: '端口转发'),
          ],
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (widget.connection == null)
              const Text('可离线管理。请在已连接的终端中插入片段或启动转发。'),
            if (busy) const LinearProgressIndicator(),
            if (error.isNotEmpty) Text(error),
            Expanded(child: TabBarView(children: [page(true), page(false)])),
          ],
        ),
      ),
    ),
  );
}

class ToolEditor extends StatefulWidget {
  final bool snippet;
  final Rule? original;
  final Host host;
  const ToolEditor(this.snippet, this.original, this.host, {super.key});
  @override
  State<ToolEditor> createState() => _ToolEditorState();
}

class _ToolEditorState extends State<ToolEditor> {
  late final Rule data = {...?widget.original};
  late final Rule route = {...?widget.original?['route'] as Rule?};
  late String kind = route['kind'] ?? 'local';
  String error = '';
  Widget field(
    Rule map,
    String key,
    String label, {
    bool number = false,
    int lines = 1,
    String fallback = '',
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: TextFormField(
      key: ValueKey(key),
      initialValue: (map[key] ?? fallback).toString(),
      decoration: InputDecoration(labelText: label),
      maxLines: lines,
      autocorrect: false,
      enableSuggestions: false,
      keyboardType: number ? TextInputType.number : TextInputType.multiline,
      onChanged: (v) => map[key] = number ? int.tryParse(v) : v,
    ),
  );
  void submit() {
    if ((data['name'] ?? '').trim().isEmpty) {
      setState(() => error = '请输入名称');
      return;
    }
    if (widget.snippet) {
      if ((data['group'] ?? '').length > 60 ||
          (data['command'] ?? '').length > 100000) {
        setState(() => error = '分组限 60 个字符，命令限 100000 个字符。');
        return;
      }
      if ((data['command'] ?? '').trim().isEmpty) {
        setState(() => error = '请输入命令');
        return;
      }
    } else {
      final remote = kind == 'remote';
      final port = route[remote ? 'bindPort' : 'localPort'];
      final dest = route[remote ? 'targetPort' : 'remotePort'];
      if (port == null ||
          port < 1024 ||
          port > 65535 ||
          (kind != 'dynamic' && (dest == null || dest < 1 || dest > 65535))) {
        setState(() => error = '监听端口为 1024 至 65535，目标端口为 1 至 65535');
        return;
      }
      data['hostId'] = widget.host.id;
      data['endpoint'] = widget.host.key;
      data['route'] = {
        'kind': kind,
        if (remote) ...{
          'bindPort': port,
          'bindAddress': route['bindAddress'] ?? '127.0.0.1',
          'targetHost': route['targetHost'] ?? '127.0.0.1',
          'targetPort': dest,
        } else ...{
          'localPort': port,
          if (kind == 'local') ...{
            'remoteHost': route['remoteHost'] ?? '127.0.0.1',
            'remotePort': dest,
          },
        },
      };
    }
    Navigator.pop(context, data);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.snippet ? '命令片段' : '端口转发')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        field(data, 'name', '名称'),
        if (widget.snippet) ...[
          field(data, 'group', '分组（可选）'),
          field(data, 'command', '命令', lines: 6),
        ] else ...[
          SwitchListTile(
            title: const Text('收藏规则'),
            value: data['favorite'] == true,
            onChanged: (v) => setState(() => data['favorite'] = v),
          ),
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'local', label: Text('本地')),
              ButtonSegment(value: 'remote', label: Text('远程')),
              ButtonSegment(value: 'dynamic', label: Text('SOCKS5')),
            ],
            selected: {kind},
            onSelectionChanged: (v) => setState(() => kind = v.first),
          ),
          const SizedBox(height: 16),
          field(
            route,
            kind == 'remote' ? 'bindPort' : 'localPort',
            '监听端口',
            number: true,
          ),
          if (kind != 'dynamic') ...[
            field(
              route,
              kind == 'remote' ? 'targetHost' : 'remoteHost',
              '目标地址',
              fallback: '127.0.0.1',
            ),
            field(
              route,
              kind == 'remote' ? 'targetPort' : 'remotePort',
              '目标端口',
              number: true,
            ),
          ],
          const Text('仅监听回环地址。保存后点击规则启动。'),
        ],
        if (error.isNotEmpty) Text(error),
        FilledButton(onPressed: submit, child: const Text('保存')),
      ],
    ),
  );
}
