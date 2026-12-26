import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'shortcut_layout.dart';
import 'theme.dart';

class TerminalShortcuts extends StatefulWidget {
  final ShortcutLayouts layouts;
  final bool ctrl, alt, enabled;
  final ValueChanged<ShortcutKey> onPress;
  final VoidCallback onEdit;
  const TerminalShortcuts({
    super.key,
    required this.layouts,
    required this.ctrl,
    required this.alt,
    required this.enabled,
    required this.onPress,
    required this.onEdit,
  });

  @override
  State<TerminalShortcuts> createState() => _TerminalShortcutsState();
}

class _TerminalShortcutsState extends State<TerminalShortcuts>
    with WidgetsBindingObserver {
  Timer? repeat;
  ShortcutKey? pressed;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didUpdateWidget(TerminalShortcuts oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.enabled || oldWidget.layouts != widget.layouts) release();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) release();
  }

  @override
  void dispose() {
    release();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void release() {
    repeat?.cancel();
    repeat = null;
    pressed = null;
  }

  bool get canPress =>
      mounted &&
      widget.enabled &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed &&
      AppLock.of(context)?.locked != true &&
      ModalRoute.isCurrentOf(context) != false;

  void hold(ShortcutKey key) {
    if (pressed != key || !canPress) return;
    widget.onPress(key);
    repeat = Timer.periodic(const Duration(milliseconds: 90), (_) {
      if (pressed != key || !canPress) {
        release();
      } else {
        widget.onPress(key);
      }
    });
  }

  Widget keyCap(ShortcutKey key) {
    const dark = PosternColors.dark;
    final active =
        (key == ShortcutKey.ctrl && widget.ctrl) ||
        (key == ShortcutKey.alt && widget.alt);
    final style = key.isText
        ? PosternTheme.monoStyle(fontSize: 14)
        : const TextStyle(fontSize: 12.5);
    final cap = Material(
      color: active ? dark.accent : dark.elevated,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(7),
        side: BorderSide(color: active ? dark.accentHover : dark.border),
      ),
      child: InkWell(
        onTap: () {
          if (canPress) widget.onPress(key);
        },
        onLongPress: key.isArrow
            ? null
            : () {
                if (canPress) widget.onEdit();
              },
        borderRadius: BorderRadius.circular(7),
        splashColor: dark.accentSoft,
        child: Container(
          constraints: BoxConstraints(
            minWidth: key.isText
                ? 34
                : key.isArrow
                ? 38
                : 42,
          ),
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          child: Text(
            key.label,
            style: style.copyWith(
              fontWeight: FontWeight.w600,
              color: active ? dark.primaryFg : dark.textPrimary,
            ),
          ),
        ),
      ),
    );
    return Padding(
      key: ValueKey(key),
      padding: const EdgeInsets.only(right: 6),
      child: !key.isArrow
          ? cap
          : GestureDetector(
              onLongPressDown: (_) {
                release();
                pressed = key;
              },
              onLongPressStart: (_) => hold(key),
              onLongPressMoveUpdate: (details) {
                if (details.offsetFromOrigin.distance > 32) release();
              },
              onLongPressEnd: (_) => release(),
              onLongPressCancel: release,
              child: Listener(
                onPointerCancel: (_) => release(),
                onPointerUp: (_) => release(),
                child: cap,
              ),
            ),
    );
  }

  @override
  Widget build(BuildContext context) {
    const dark = PosternColors.dark;
    final rows = widget.layouts.rows;
    if (rows.every((row) => row.isEmpty)) return const SizedBox.shrink();
    return Container(
      decoration: BoxDecoration(
        color: dark.rail,
        border: Border(top: BorderSide(color: dark.border)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 7),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final (index, keys) in rows.indexed)
            if (keys.isNotEmpty) ...[
              if (index > 0 && rows.first.isNotEmpty) const SizedBox(height: 6),
              SizedBox(
                height: index == 0 ? 36 : 32,
                child: ListView(
                  key: ValueKey((widget.layouts, index)),
                  scrollDirection: Axis.horizontal,
                  children: [for (final key in keys) keyCap(key)],
                ),
              ),
            ],
        ],
      ),
    );
  }
}
