import 'package:material_ui/material_ui.dart';

import 'shortcut_layout.dart';
import 'theme.dart';

class ShortcutEditor extends StatefulWidget {
  final ShortcutPreferences preferences;
  final String host;
  const ShortcutEditor(this.preferences, this.host, {super.key});

  @override
  State<ShortcutEditor> createState() => _ShortcutEditorState();
}

class _ShortcutEditorState extends State<ShortcutEditor> {
  ShortcutLayouts? draft;
  bool failed = false, saving = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      await widget.preferences.load();
      if (!mounted) return;
      setState(() {
        draft = ShortcutLayouts.copy(widget.preferences.value);
      });
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  Future<void> save() async {
    setState(() => saving = true);
    try {
      await widget.preferences.save(draft!);
      if (mounted) Navigator.pop(context);
    } catch (_) {
      if (!mounted) return;
      setState(() => saving = false);
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('无法保存快捷键布局，请检查本机安全存储。')));
    }
  }

  Future<void> restore(ShortcutKey key) async {
    final target = await showDialog<int>(
      context: context,
      builder: (context) => SimpleDialog(
        title: Text('添加 ${key.label}'),
        children: [
          for (final i in [0, 1])
            SimpleDialogOption(
              onPressed: () => Navigator.pop(context, i),
              child: Text(i == 0 ? '放入第一行' : '放入第二行'),
            ),
        ],
      ),
    );
    if (mounted && target != null) setState(() => draft!.move(key, target));
  }

  Widget keyCap(ShortcutKey key, {int? row}) {
    final c = PosternColors.of(context);
    final hidden = row == null;
    final action = hidden ? '添加' : '隐藏';
    final label = Text(
      key.label,
      style: PosternTheme.monoStyle(
        fontWeight: FontWeight.w600,
        color: c.textPrimary,
      ),
    );
    final button = Semantics(
      label: '$action ${key.label}',
      button: true,
      child: Material(
        color: hidden ? c.canvas : c.elevated,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(8),
          side: BorderSide(color: c.border),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: hidden
              ? () => restore(key)
              : () => setState(() => draft!.rows[row].remove(key)),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 11),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                label,
                const SizedBox(width: 5),
                Icon(
                  hidden ? Icons.add : Icons.remove,
                  size: 14,
                  color: c.textMuted,
                ),
              ],
            ),
          ),
        ),
      ),
    );
    final draggable = LongPressDraggable<ShortcutKey>(
      key: ValueKey(key),
      data: key,
      feedback: Material(
        elevation: 4,
        color: c.accentSoft,
        borderRadius: BorderRadius.circular(8),
        child: Padding(padding: const EdgeInsets.all(12), child: label),
      ),
      childWhenDragging: Opacity(opacity: .35, child: button),
      child: button,
    );
    if (hidden) return draggable;
    return DragTarget<ShortcutKey>(
      onAcceptWithDetails: (details) => setState(() {
        draft!.move(details.data, row, draft!.rows[row].indexOf(key));
      }),
      builder: (_, candidates, _) => DecoratedBox(
        decoration: BoxDecoration(
          border: Border(
            left: BorderSide(
              width: 3,
              color: candidates.isEmpty ? Colors.transparent : c.accent,
            ),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.only(left: 3),
          child: draggable,
        ),
      ),
    );
  }

  Widget keyRow(int index) {
    final c = PosternColors.of(context);
    final keys = draft!.rows[index];
    return DragTarget<ShortcutKey>(
      onAcceptWithDetails: (d) => setState(() => draft!.move(d.data, index)),
      builder: (_, candidates, _) => Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          color: c.rail,
          border: Border.all(
            color: candidates.isEmpty ? c.borderSubtle : c.accent,
          ),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              index == 0 ? '第一行' : '第二行',
              style: TextStyle(color: c.textSecondary, fontSize: 13),
            ),
            const SizedBox(height: 8),
            if (keys.isEmpty)
              const SizedBox(height: 40, child: Center(child: Text('拖到这里添加按键')))
            else
              Wrap(
                spacing: 4,
                runSpacing: 6,
                children: [for (final key in keys) keyCap(key, row: index)],
              ),
          ],
        ),
      ),
    );
  }

  Widget editor(ShortcutLayouts layouts) {
    final c = PosternColors.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            '${widget.host} · 仅本机',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: c.textSecondary, fontSize: 13),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              for (final preset in ShortcutPreset.values)
                Expanded(
                  child: Semantics(
                    selected: layouts.selected == preset,
                    child: TextButton(
                      style: TextButton.styleFrom(
                        padding: const EdgeInsets.symmetric(horizontal: 2),
                        backgroundColor: layouts.selected == preset
                            ? c.accentSoft
                            : null,
                        foregroundColor: layouts.selected == preset
                            ? c.accentText
                            : c.textSecondary,
                      ),
                      onPressed: () =>
                          setState(() => layouts.selected = preset),
                      child: Text(preset.label),
                    ),
                  ),
                ),
            ],
          ),
          Row(
            children: [
              Expanded(
                child: Text(
                  '长按拖动排序或换行，点按隐藏',
                  style: TextStyle(fontSize: 12, color: c.textMuted),
                ),
              ),
              TextButton(
                onPressed: () => setState(layouts.reset),
                child: const Text('重置此布局'),
              ),
            ],
          ),
          keyRow(0),
          keyRow(1),
          if (layouts.hidden.isNotEmpty) ...[
            Text('已隐藏', style: TextStyle(color: c.textSecondary, fontSize: 13)),
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [for (final key in layouts.hidden) keyCap(key)],
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !saving,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('快捷键布局'),
          actions: [
            TextButton(
              onPressed: draft == null || saving ? null : save,
              child: const Text('保存'),
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 680),
              child: draft != null
                  ? AbsorbPointer(absorbing: saving, child: editor(draft!))
                  : failed
                  ? TextButton(
                      onPressed: load,
                      child: const Text('无法读取布局，点击重试'),
                    )
                  : const CircularProgressIndicator(),
            ),
          ),
        ),
      ),
    );
  }
}
