import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'connection.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'preview_browser.dart';
import 'preview_session.dart';
import 'sync.dart';
import 'vault.dart';
import 'workspace.dart';

class PreviewInbox {
  final Vault vault;
  final Host host;
  final Connection connection;
  final SyncAccount account;

  PreviewInbox._(this.vault, this.host, this.connection, this.account);

  static PreviewInbox? forSession(
    Vault vault,
    Host host,
    Connection? connection, {
    required bool personal,
  }) {
    final account = vault.account;
    if (!personal || connection == null || account == null) return null;
    final inbox = PreviewInbox._(vault, host, connection, account);
    return inbox._available ? inbox : null;
  }

  bool get _available {
    if (!identical(vault.account, account) ||
        account.workspaceId.isEmpty ||
        !connection.directSession(host)) {
      return false;
    }
    final row = account.base.rows[host.id];
    if (row == null ||
        row.containsKey('temporary') ||
        row.containsKey('team')) {
      return false;
    }
    bool matches(Host? saved) =>
        saved != null &&
        saved.id == host.id &&
        saved.endpoint == host.endpoint &&
        !saved.mosh &&
        saved.proxy == null &&
        saved.proxyJumpId.isEmpty;
    return matches(account.base.hosts[host.id]) &&
        matches(vault.hosts.where((h) => h.id == host.id).firstOrNull);
  }

  bool _matches(PreviewInvite item) =>
      item.matches(host) && item.expiresAt.isAfter(DateTime.now());

  String _label(PreviewInvite item) =>
      '${item.protocol}://${item.host == '::1' ? '[::1]' : item.host}:${item.port}';

  Future<void> open(BuildContext context) async {
    final generation = PreviewSession.generation;
    final route = ModalRoute.of(context);
    final lock = AppLock.of(context);
    bool current() =>
        context.mounted &&
        generation == PreviewSession.generation &&
        lock?.locked != true &&
        _available;
    const expired = SyncError('预览、账号或连接已变化，请重新接收。');
    void check([PreviewInvite? item]) {
      if (!current() ||
          route?.isCurrent != true ||
          (item != null && !_matches(item))) {
        throw expired;
      }
    }

    try {
      check();
      final items = (await account.previewInvites()).where(_matches).toList();
      check();
      if (items.isEmpty) {
        throw const SyncError('此主机暂无有效预览。请在登录同一账号的电脑上发送。');
      }
      if (!context.mounted) return;
      final chosen = items.length == 1
          ? items.single
          : await showDialog<PreviewInvite>(
              context: context,
              builder: (ctx) => SimpleDialog(
                title: const Text('选择电脑预览'),
                children: [
                  for (final item in items)
                    SimpleDialogOption(
                      onPressed: () => Navigator.pop(ctx, item),
                      child: Text(
                        '${_label(item)}\n${previewTime(item.expiresAt)} 到期',
                      ),
                    ),
                  SimpleDialogOption(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('取消'),
                  ),
                ],
              ),
            );
      if (chosen == null || !context.mounted) return;
      check(chosen);
      if (!await confirm(
        context,
        '通过 ${host.name} 打开预览？',
        '${host.endpoint}\n${_label(chosen)}\n${previewTime(chosen.expiresAt)} 到期\n\n'
            '手机将通过当前 SSH 连接访问服务。网页可运行同源脚本，请只打开可信预览。关闭页面或锁定应用会停止转发。',
        '打开预览',
      )) {
        return;
      }
      check(chosen);
      final latest = await account.previewInvites();
      check(chosen);
      if (!latest.any(
        (item) =>
            _matches(item) &&
            item.id == chosen.id &&
            item.host == chosen.host &&
            item.port == chosen.port &&
            item.protocol == chosen.protocol &&
            item.expiresAt == chosen.expiresAt,
      )) {
        throw expired;
      }
      final session = await connection.startPreview(
        host,
        Uri(scheme: chosen.protocol, host: chosen.host, port: chosen.port),
        chosen.expiresAt,
        current,
      );
      try {
        check(chosen);
        if (!context.mounted) return;
        await Navigator.push<void>(
          context,
          MaterialPageRoute(builder: (_) => PreviewBrowser(session)),
        );
      } finally {
        session.stop();
      }
    } on Revoked {
      if (identical(vault.account, account)) {
        if (context.mounted && route?.isCurrent == true) Navigator.pop(context);
        await vault.revoke();
      }
      rethrow;
    }
  }
}
