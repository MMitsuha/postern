import 'dart:async';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';

import 'dialogs.dart';
import 'preview_session.dart';
import 'team.dart';

// Each user action on a long-lived page gets its own foreground lifetime.
class ForegroundAction {
  final AppLockState? _lock;
  final int _generation = PreviewSession.generation;
  ForegroundAction(BuildContext context) : _lock = AppLock.of(context);

  bool get active =>
      _lock?.locked != true && _generation == PreviewSession.generation;
}

class AppLock extends StatefulWidget {
  final Widget child;
  final FlutterSecureStorage storage;
  final Future<bool> Function()? verify;
  const AppLock({
    super.key,
    required this.storage,
    required this.child,
    this.verify,
  });
  static AppLockState? of(BuildContext context) =>
      context.findAncestorStateOfType<AppLockState>();
  @override
  State<AppLock> createState() => AppLockState();
}

class AppLockState extends State<AppLock> with WidgetsBindingObserver {
  static const keyName = 'postern.lock.v1';
  bool enabled = false,
      ready = false,
      locked = true,
      prompting = false,
      started = false;
  String error = '';
  Timer? timer;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    load();
  }

  Future<void> load() async {
    try {
      final value = await widget.storage.read(key: keyName);
      if (!mounted) return;
      setState(() {
        ready = true;
        locked = enabled = value != null;
        started = !locked;
        error = '';
      });
    } catch (_) {
      if (mounted) setState(() => error = '无法读取安全存储，请重试');
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    super.dispose();
  }

  void reset() {
    if (!enabled || locked) return;
    timer?.cancel();
    timer = Timer(const Duration(minutes: 5), lock);
  }

  void lock() {
    if (!enabled || locked) return;
    PreviewSession.stopAll();
    LiveLink.stopAll();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      locked = true;
      error = '';
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      PreviewSession.stopAll();
      LiveLink.stopAll();
    }
    if (!prompting &&
        (state == AppLifecycleState.paused ||
            state == AppLifecycleState.hidden ||
            state == AppLifecycleState.inactive)) {
      lock();
    }
  }

  Future<bool> verify() async {
    if (prompting) return false;
    setState(() => prompting = true);
    try {
      return await (widget.verify?.call() ??
          LocalAuthentication().authenticate(
            localizedReason: '验证身份以访问 Postern',
            persistAcrossBackgrounding: true,
          ));
    } catch (_) {
      return false;
    } finally {
      if (mounted) setState(() => prompting = false);
    }
  }

  Future<void> unlock() async {
    final ok = await verify();
    if (!mounted) return;
    setState(() {
      locked = !ok;
      if (ok) started = true;
      error = ok ? '' : '验证未完成，请重试';
    });
    reset();
  }

  Future<void> settings(BuildContext context) async {
    final wasEnabled = enabled;
    if (!await confirm(
      context,
      enabled ? '关闭应用锁？' : '启用应用锁？',
      '启动、切到后台或 5 分钟无触摸后锁定。使用系统生物识别或设备密码解锁。',
      enabled ? '关闭并验证' : '启用并验证',
    )) {
      return;
    }
    if (!mounted || locked) return;
    try {
      if (!await verify()) throw StateError('未验证');
      if (!mounted || locked) return;
      await widget.storage.write(key: keyName, value: wasEnabled ? null : '1');
      if (!mounted) return;
      setState(() => enabled = !wasEnabled);
      timer?.cancel();
      reset();
      if (context.mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(enabled ? '应用锁已开启' : '应用锁已关闭')));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('未能更改应用锁，请确认已设置设备密码或生物识别。')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      onPointerDown: (_) => reset(),
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (started)
            ExcludeFocus(
              excluding: locked,
              child: Offstage(offstage: locked, child: widget.child),
            ),
          if (locked)
            Material(
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.lock_outline, size: 44),
                    const SizedBox(height: 18),
                    if (error.isNotEmpty) Text(error),
                    if (ready)
                      FilledButton(
                        onPressed: prompting ? null : unlock,
                        child: const Text('解锁 Postern'),
                      )
                    else if (error.isNotEmpty)
                      TextButton(onPressed: load, child: const Text('重试'))
                    else
                      const CircularProgressIndicator(),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}
