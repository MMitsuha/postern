import 'package:material_ui/material_ui.dart';
import 'package:uuid/uuid.dart';

import 'continuity.dart';
import 'hosts.dart';
import 'sync.dart';
import 'sync_continuity.dart';
import 'vault.dart';
import 'workspace.dart';

class ProjectEditor extends StatefulWidget {
  final Vault vault;
  final SyncAccount account;
  final SessionAccess? session;
  final String? cwd;
  final Json? original;
  final Future<void> Function(AccountAction action, Json project) save;

  const ProjectEditor(
    this.vault,
    this.account, {
    required this.save,
    this.session,
    this.cwd,
    this.original,
    super.key,
  });

  @override
  State<ProjectEditor> createState() => _ProjectEditorState();
}

class _ProjectEditorState extends State<ProjectEditor> {
  late final String id = widget.original?['id'] ?? const Uuid().v4();
  late String name = widget.original?['name'] ?? '';
  final entries = <Json>[];
  late Set<String> snippets = Set<String>.from(
    widget.original?['snippetIds'] ?? [],
  );
  String error = '';
  bool saving = false;

  @override
  void initState() {
    super.initState();
    if (widget.original != null) {
      for (final entry in widget.original!['entries']) {
        entries.add({
          ...entry as Json,
          'ports': List<Json>.from(entry['ports']),
        });
      }
    } else if (widget.session case final session?) {
      entries.add(newEntry(session.host));
    }
  }

  Json newEntry(Host host) {
    final path = host.id == widget.session?.host.id ? widget.cwd ?? '' : '';
    return {
      ...hostRef(host),
      'cwd': validProjectDirectory(path) ? path : '',
      'ports': <Json>[],
    };
  }

  Future<void> save() async {
    if (saving) return;
    final project = <String, dynamic>{
      'id': id,
      'name': name.trim(),
      'entries': entries,
      'snippetIds': snippets.toList(),
    };
    if (!validProject(project)) {
      setState(() => error = '请填写项目名称，添加至少一台主机，并检查目录、端口和片段。');
      return;
    }
    final action = AccountAction(
      context,
      widget.vault,
      widget.account,
      session: widget.session,
    );
    final before = List<Json>.from(widget.original?['entries'] ?? []);
    if (entries.any(
      (entry) =>
          savedHost(widget.vault, widget.account, entry) == null &&
          !before.any((original) => sameJson(original, entry)),
    )) {
      setState(() => error = '主机已变化，请移除失效主机或重新选择。');
      return;
    }
    setState(() {
      saving = true;
      error = '';
    });
    try {
      action.check();
      await widget.save(action, project);
      action.check();
      if (mounted) Navigator.pop(context, project);
    } on Revoked {
      if (identical(widget.vault.account, widget.account)) {
        if (mounted) Navigator.popUntil(context, (r) => r.isFirst);
        await widget.vault.revoke();
      }
    } catch (e) {
      error = e is SyncError ? e.message : '保存失败，请检查连接后重试。';
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<Set<String>?> pick(
    Map<String, String> labels, {
    bool multiple = false,
  }) {
    final selection = multiple ? {...snippets} : <String>{};
    final kind = multiple ? '片段' : '主机';
    var query = '';
    return Navigator.push<Set<String>>(
      context,
      MaterialPageRoute(
        builder: (_) => StatefulBuilder(
          builder: (context, update) {
            final options = labels.entries
                .where((row) => row.value.toLowerCase().contains(query))
                .toList();
            return Scaffold(
              appBar: AppBar(
                title: Text('选择$kind'),
                actions: [
                  if (multiple)
                    TextButton(
                      onPressed: () => Navigator.pop(context, selection),
                      child: const Text('完成'),
                    ),
                ],
              ),
              body: SafeArea(
                child: Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(12),
                      child: TextField(
                        autocorrect: false,
                        enableSuggestions: false,
                        decoration: InputDecoration(labelText: '搜索$kind'),
                        onChanged: (text) =>
                            update(() => query = text.toLowerCase()),
                      ),
                    ),
                    if (options.isEmpty) const Text('暂无匹配项'),
                    Expanded(
                      child: ListView.builder(
                        keyboardDismissBehavior:
                            ScrollViewKeyboardDismissBehavior.onDrag,
                        itemCount: options.length,
                        itemBuilder: (_, index) {
                          final MapEntry(key: id, value: label) =
                              options[index];
                          if (!multiple) {
                            return ListTile(
                              title: Text(label),
                              onTap: () => Navigator.pop(context, {id}),
                            );
                          }
                          return CheckboxListTile(
                            title: Text(label),
                            value: selection.contains(id),
                            onChanged:
                                !selection.contains(id) &&
                                    selection.length >= 100
                                ? null
                                : (value) => update(() {
                                    if (value == true) {
                                      selection.add(id);
                                    } else {
                                      selection.remove(id);
                                    }
                                  }),
                          );
                        },
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  Future<void> addHost() async {
    final hosts = {
      for (final host in widget.vault.hosts)
        if (syncedDirectHost(widget.account, host)) host.id: host,
    };
    if (hosts.isEmpty) {
      setState(() => error = '请先同步一台个人 SSH 直连主机。');
      return;
    }
    final selected = await pick(
      hosts.map((id, h) => MapEntry(id, '${h.name}\n${h.endpoint}')),
    );
    if (selected == null || !mounted) return;
    final host = hosts[selected.single]!;
    if (savedHost(widget.vault, widget.account, hostRef(host)) == null) {
      setState(() => error = '主机已变化，请重新选择。');
      return;
    }
    setState(() => entries.add(newEntry(host)));
  }

  Future<void> chooseSnippets() async {
    final available = projectSnippets(widget.vault);
    final result = await pick({
      for (final id in {...snippets, ...available.keys})
        id: available[id]?['name'] ?? '片段已失效 · $id',
    }, multiple: true);
    if (result != null && mounted) setState(() => snippets = result);
  }

  Future<void> addPort(List<Json> ports) async {
    var name = '', host = '127.0.0.1', protocol = 'http';
    int? number;
    final result = await showDialog<Json>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) {
          final duplicate = ports.any(
            (p) => p['host'] == host && p['port'] == number,
          );
          final valid =
              name.trim().isNotEmpty &&
              number != null &&
              number! >= 1 &&
              number! <= 65535 &&
              !duplicate;
          return AlertDialog(
            scrollable: true,
            title: const Text('添加回环端口'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextFormField(
                  maxLength: 100,
                  decoration: const InputDecoration(labelText: '端口名称'),
                  onChanged: (value) => update(() => name = value),
                ),
                TextFormField(
                  keyboardType: TextInputType.number,
                  decoration: InputDecoration(
                    labelText: '端口号',
                    helperText: '1 – 65535',
                    errorText: duplicate ? '此端口已添加' : null,
                  ),
                  onChanged: (value) =>
                      update(() => number = int.tryParse(value)),
                ),
                const SizedBox(height: 12),
                SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: '127.0.0.1', label: Text('IPv4')),
                    ButtonSegment(value: '::1', label: Text('IPv6')),
                  ],
                  selected: {host},
                  onSelectionChanged: (values) =>
                      update(() => host = values.first),
                ),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: 'http', label: Text('HTTP')),
                    ButtonSegment(value: 'https', label: Text('HTTPS')),
                  ],
                  selected: {protocol},
                  onSelectionChanged: (values) =>
                      update(() => protocol = values.first),
                ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('取消'),
              ),
              FilledButton(
                onPressed: !valid
                    ? null
                    : () => Navigator.pop(context, <String, dynamic>{
                        'name': name.trim(),
                        'host': host,
                        'port': number,
                        'protocol': protocol,
                      }),
                child: const Text('添加'),
              ),
            ],
          );
        },
      ),
    );
    if (result != null && mounted) setState(() => ports.add(result));
  }

  Widget entryForm(Json entry) {
    final host = savedHost(widget.vault, widget.account, entry);
    final ports = entry['ports'] as List<Json>;
    return Column(
      key: ObjectKey(entry),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(),
        ListTile(
          title: Text(host?.name ?? '主机已失效'),
          subtitle: Text(entryEndpoint(entry)),
          trailing: IconButton(
            tooltip: '移除主机',
            icon: const Icon(Icons.close),
            onPressed: () => setState(() => entries.remove(entry)),
          ),
        ),
        TextFormField(
          initialValue: entry['cwd'],
          autocorrect: false,
          enableSuggestions: false,
          decoration: InputDecoration(
            labelText: '工作目录',
            helperText: '远端绝对路径，留空使用主目录',
            errorText: validProjectDirectory(entry['cwd'])
                ? null
                : '请输入有效的远端绝对路径。',
          ),
          onChanged: (value) => setState(() => entry['cwd'] = value),
        ),
        for (final port in ports)
          ListTile(
            title: Text(port['name']),
            subtitle: Text(portLabel(port)),
            trailing: IconButton(
              tooltip: '移除端口',
              icon: const Icon(Icons.close),
              onPressed: () => setState(() => ports.remove(port)),
            ),
          ),
        TextButton(
          onPressed: ports.length >= 16 ? null : () => addPort(ports),
          child: const Text('添加端口'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.original == null ? '新建项目' : '编辑项目')),
    body: SafeArea(
      child: AbsorbPointer(
        absorbing: saving,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            TextFormField(
              initialValue: name,
              maxLength: 64,
              decoration: const InputDecoration(labelText: '项目名称'),
              onChanged: (value) => name = value,
            ),
            for (final entry in entries) entryForm(entry),
            const Divider(),
            OutlinedButton(
              onPressed: entries.length >= 20 ? null : addHost,
              child: const Text('添加主机'),
            ),
            OutlinedButton(
              onPressed: chooseSnippets,
              child: const Text('选择片段'),
            ),
            Text(
              '已选择 ${snippets.length} 个片段。仅同步主机引用、远端目录、回环端口和片段引用。布局和本地目录授权留在本机。',
            ),
            if (error.isNotEmpty)
              Text(
                error,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            if (saving) const LinearProgressIndicator(),
            FilledButton(onPressed: save, child: const Text('保存到账号')),
          ],
        ),
      ),
    ),
  );
}
