import 'package:material_ui/material_ui.dart';

import 'hosts.dart';
import 'tmux.dart';

typedef TmuxChoice = ({String name, TmuxClient client});

class TmuxPage extends StatefulWidget {
  final Host host;
  final TmuxClient Function() start;
  const TmuxPage(this.host, this.start, {super.key});

  @override
  State<TmuxPage> createState() => _TmuxPageState();
}

class _TmuxPageState extends State<TmuxPage> {
  List<String> names = [];
  bool busy = false;
  String error = '';

  @override
  void initState() {
    super.initState();
    refresh();
  }

  Future<void> refresh({
    TmuxClient? operation,
    String? name,
    String? before,
  }) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = '';
    });
    try {
      final client = operation ?? widget.start();
      if (name != null) {
        if (before == null) {
          await client.create(name);
        } else {
          await client.rename(before, name);
        }
      }
      if (mounted) names = await client.list();
    } catch (e) {
      error = e is FormatException ? e.message : '无法读取 tmux 会话，请检查 SSH 连接。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit([String? before]) async {
    final operation = widget.start();
    var name = before ?? '';
    final next = await showDialog<String>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: Text(before == null ? '新建 tmux 会话' : '重命名 tmux 会话'),
          scrollable: true,
          content: TextFormField(
            initialValue: name,
            autofocus: true,
            maxLength: 64,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(
              labelText: '会话名',
              helperText: '英文、数字、下划线或短横线，不能以短横线开头',
              helperMaxLines: 3,
            ),
            onChanged: (value) => update(() => name = value),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: validTmuxName(name) && name != before
                  ? () => Navigator.pop(context, name)
                  : null,
              child: Text(before == null ? '创建' : '保存'),
            ),
          ],
        ),
      ),
    );
    if (next != null && mounted && ModalRoute.isCurrentOf(context) == true) {
      await refresh(operation: operation, name: next, before: before);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('tmux 会话'),
      actions: [
        IconButton(
          tooltip: '刷新',
          onPressed: busy ? null : refresh,
          icon: const Icon(Icons.refresh),
        ),
        IconButton(
          tooltip: '新建 tmux 会话',
          onPressed: busy ? null : edit,
          icon: const Icon(Icons.add),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Text(widget.host.endpoint),
          const SizedBox(height: 8),
          const Text('点按名称进入。分离只关闭本机的 tmux 终端，远端会话继续运行。'),
          const Divider(),
          if (busy) const LinearProgressIndicator(),
          if (error.isNotEmpty) Text(error),
          if (!busy && error.isEmpty && names.isEmpty) const Text('暂无可进入的会话'),
          for (final name in names)
            ListTile(
              title: Text(name),
              leading: const Icon(Icons.terminal),
              onTap: busy
                  ? null
                  : () => Navigator.pop<TmuxChoice>(context, (
                      name: name,
                      client: widget.start(),
                    )),
              trailing: IconButton(
                tooltip: '重命名',
                onPressed: busy ? null : () => edit(name),
                icon: const Icon(Icons.edit_outlined),
              ),
            ),
        ],
      ),
    ),
  );
}
