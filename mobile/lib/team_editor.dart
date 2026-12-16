import 'package:material_ui/material_ui.dart';

import 'team.dart';
import 'workspace.dart';
import 'dialogs.dart';

typedef TeamEdit = ({Json asset, Json? identity});

String describeAsset(Json asset) => asset['kind'] == 'host'
    ? '${asset["username"]}@${asset["address"]}:${asset["port"]}'
    : asset['command'];

class TeamEditor extends StatefulWidget {
  final Json asset;
  final List<Json> identities;
  final bool editing, protected;
  final List<String> recipients;
  const TeamEditor(
    this.asset, {
    super.key,
    required this.editing,
    required this.identities,
    required this.protected,
    required this.recipients,
  });
  @override
  State<TeamEditor> createState() => _TeamEditorState();
}

class _TeamEditorState extends State<TeamEditor> {
  late final data = {...widget.asset};
  String error = '', identity = '';
  Widget field(String key, String label, int limit, {int lines = 1}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextFormField(
      initialValue: data[key].toString(),
      maxLength: limit,
      maxLines: lines,
      autocorrect: false,
      enableSuggestions: false,
      keyboardType: key == 'port' ? TextInputType.number : null,
      decoration: InputDecoration(labelText: label),
      onChanged: (s) => data[key] = key == 'port' ? int.tryParse(s) : s,
    ),
  );
  Future<void> save() async {
    try {
      final asset = teamAsset(data);
      final selected = widget.identities
          .where((i) => i['id'] == identity)
          .firstOrNull;
      final caption = widget.editing ? '保存修改' : '发布';
      final description = [
        '团队成员都能看到「${asset["name"]}」及以下内容。',
        describeAsset(asset),
        if (selected != null) '将使用「${selected["name"]}」的完整凭据。此次操作不会修改 SSH 服务器。',
        if (selected != null || widget.protected)
          widget.recipients.isEmpty
              ? '当前仅所有者可使用凭据。'
              : '以下成员将继续获得凭据：${widget.recipients.join("、")}',
        if (widget.protected &&
            [
              'address',
              'port',
              'username',
            ].any((k) => asset[k] != widget.asset[k]))
          '连接目标已更改，请核实凭据是否适用于新目标。',
      ];
      if (await confirm(
            context,
            '$caption？',
            description.join('\n\n'),
            caption,
          ) &&
          mounted) {
        Navigator.pop(context, (asset: asset, identity: selected));
      }
    } on SyncError catch (e) {
      setState(() => error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.editing ? '编辑团队条目' : '发布到团队')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          field('name', '名称', 100),
          field('group', '分组', 60),
          if (data['kind'] == 'snippet')
            field('command', '命令', 100000, lines: 6)
          else ...[
            field('address', '主机地址', 253),
            field('port', '端口', 5),
            field('username', '用户名', 100),
            if (widget.identities.isNotEmpty)
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: '',
                decoration: const InputDecoration(labelText: '团队登录凭据'),
                items: [
                  DropdownMenuItem(
                    value: '',
                    child: Text(widget.protected ? '保留现有凭据' : '不附带凭据'),
                  ),
                  for (final i in widget.identities)
                    DropdownMenuItem(
                      value: i['id'],
                      child: Text('${i["name"]} · ${i["kind"]}'),
                    ),
                ],
                onChanged: (v) => setState(() => identity = v ?? ''),
              ),
            if (widget.protected)
              const Text('更换凭据会保留已有授权。需要撤销时，请先在成员凭据授权中关闭。')
            else if (widget.identities.isNotEmpty)
              const Text('默认只发布主机。附带的凭据仅供所有者使用，其他成员需单独授权。'),
          ],
          if (error.isNotEmpty)
            Text(
              error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          const SizedBox(height: 16),
          FilledButton(onPressed: save, child: const Text('检查并确认')),
        ],
      ),
    ),
  );
}

class SnapshotPreview extends StatelessWidget {
  final Json team;
  final TeamSnapshot snapshot;
  const SnapshotPreview(this.team, this.snapshot, {super.key});
  @override
  Widget build(BuildContext context) {
    final before = <String, Json>{for (final r in team['items']) r['id']: r};
    final after = <String, Json>{for (final r in snapshot.items) r['id']: r};
    final ids = {...before.keys, ...after.keys};
    return Scaffold(
      appBar: AppBar(title: Text('恢复预览 · v${snapshot.version}')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              '「${team["name"]}」将从 ${before.length} 项变为 ${after.length} 项。成员及角色不变，历史凭据仅恢复给所有者，所有成员凭据授权均会清除。',
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () async {
                if (await confirm(
                      context,
                      '替换当前团队库？',
                      '当前版本会存入历史。请在恢复后重新核对主机、密码和成员授权。',
                      '恢复版本',
                    ) &&
                    context.mounted) {
                  Navigator.pop(context, true);
                }
              },
              child: const Text('恢复此版本'),
            ),
            for (final id in ids) tile(before[id], after[id]),
          ],
        ),
      ),
    );
  }

  Widget tile(Json? old, Json? next) {
    final label = old == null
        ? '新增'
        : next == null
        ? '移除'
        : sameJson(old['asset'], next['asset'])
        ? '资料不变'
        : '修改';
    return ExpansionTile(
      title: Text('$label · ${(next ?? old!)["asset"]["name"]}'),
      subtitle: next?['secret'] == null ? null : const Text('含历史凭据，仅所有者可用'),
      children: [
        for (final r in [old, next])
          if (r != null)
            ListTile(
              title: Text(
                '${identical(r, old) ? "当前" : "恢复后"} · ${r["asset"]["group"]} / ${r["asset"]["name"]}',
              ),
              subtitle: SelectableText(describeAsset(r['asset'])),
            ),
      ],
    );
  }
}
