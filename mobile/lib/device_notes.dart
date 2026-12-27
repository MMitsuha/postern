import 'package:material_ui/material_ui.dart';

import 'continuity.dart';
import 'dialogs.dart';
import 'files.dart';
import 'preview_browser.dart';
import 'sync_continuity.dart';
import 'workspace.dart';

bool _validDraft(String text) =>
    validDeviceItem({'kind': 'command', 'text': text});

class DeviceNotes {
  final SessionAccess session;
  DeviceNotes(this.session);

  static const _expired = SyncError('接力已过期或撤回，请重新发送。');
  static const _notice = '仅同一账号的设备可接收，15 分钟后失效。';

  Future<void> _run(
    BuildContext context,
    Future<void> Function(AccountAction) operation,
  ) async {
    final action = AccountAction(
      context,
      session.vault,
      session.account,
      session: session,
    );
    try {
      action.check();
      await operation(action);
    } catch (e) {
      if (e is Revoked && identical(session.vault.account, session.account)) {
        if (context.mounted) {
          Navigator.popUntil(context, (route) => route.isFirst);
        }
        await session.vault.revoke();
      }
      if (context.mounted) {
        final text = switch (e) {
          SyncError() => e.message,
          FormatException() => e.message,
          _ => '无法完成接力，请检查连接和远端文件。',
        };
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(text)));
      }
    }
  }

  Future<String?> _draft(BuildContext context, [String? initial]) {
    final sending = initial == null;
    var text = initial ?? '';
    return showDialog<String>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          scrollable: true,
          title: Text(sending ? '发送命令草稿' : '核对命令草稿'),
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(session.host.endpoint),
              const SizedBox(height: 12),
              TextFormField(
                initialValue: text,
                autocorrect: false,
                enableSuggestions: false,
                enableIMEPersonalizedLearning: false,
                smartDashesType: SmartDashesType.disabled,
                smartQuotesType: SmartQuotesType.disabled,
                minLines: 2,
                maxLines: 5,
                decoration: InputDecoration(
                  labelText: '单行命令',
                  errorText: text.isNotEmpty && !_validDraft(text)
                      ? '限 4096 字符，不能包含换行或控制字符。'
                      : null,
                  errorMaxLines: 3,
                ),
                onChanged: (value) => update(() => text = value),
              ),
              const SizedBox(height: 12),
              Text(sending ? '$_notice 请勿发送密码或密钥。' : '请确认终端正在等待命令。仅插入，不追加回车。'),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: _validDraft(text)
                  ? () => Navigator.pop(context, text)
                  : null,
              child: Text(sending ? '发送' : '插入'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _send(
    BuildContext context,
    AccountAction action,
    Json item,
  ) async {
    action.check();
    if (!validDeviceItem(item)) throw const SyncError('请检查接力内容。');
    await session.account.sendDeviceNote(session.host, item);
    action.check();
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('接力已发送，15 分钟内有效。')));
    }
  }

  Future<void> sendCommand(BuildContext context) =>
      _run(context, (action) async {
        final text = await _draft(context);
        if (text != null && context.mounted) {
          await _send(context, action, {'kind': 'command', 'text': text});
        }
      });

  Future<void> sendLocation(
    BuildContext context,
    String path,
    int line,
  ) => _run(context, (action) async {
    if (await confirm(
          context,
          '发送文件位置？',
          '${session.host.endpoint}\n$path · 第 $line 行\n\n不发送文件内容和未保存的更改。$_notice',
          '发送',
        ) &&
        context.mounted) {
      await _send(context, action, {
        'kind': 'file',
        'path': path,
        'line': line,
      });
    }
  });

  Future<void> sendTmux(BuildContext context, String name) =>
      _run(context, (action) async {
        if (await confirm(
              context,
              '发送 tmux 会话？',
              '${session.host.endpoint}\n$name\n\n接收端需自行登录这台主机。$_notice',
              '发送',
            ) &&
            context.mounted) {
          await _send(context, action, {'kind': 'tmux', 'name': name});
        }
      });

  bool _matches(Json item) {
    if (!matchesHost(session.host, item) ||
        item['expiresAt'] is! int ||
        item['expiresAt'] <= DateTime.now().millisecondsSinceEpoch) {
      return false;
    }
    final metadata = {'id', 'expiresAt', ...hostRef(session.host).keys};
    return validDeviceItem(
      {...item}..removeWhere((key, _) => metadata.contains(key)),
    );
  }

  String _label(Json item) => switch (item['kind']) {
    'file' => '${item["path"]} · 第 ${item["line"]} 行',
    'tmux' => 'tmux · ${item["name"]}',
    _ => '命令草稿 · ${item["text"]}',
  };

  Future<void> receive(
    BuildContext context, {
    required void Function(String text) insert,
    required Future<void> Function(String name, bool Function() current) attach,
  }) => _run(context, (action) async {
    final items = (await session.account.deviceNotes())
        .where(_matches)
        .toList();
    action.check();
    if (items.isEmpty) throw const SyncError('这台主机暂无有效接力。请在同一账号的其他设备上发送。');
    if (!context.mounted) return;
    final item = items.length == 1
        ? items.single
        : await showDialog<Json>(
            context: context,
            builder: (context) => SimpleDialog(
              title: const Text('接收接力'),
              children: [
                for (final note in items)
                  SimpleDialogOption(
                    onPressed: () => Navigator.pop(context, note),
                    child: Text(
                      '${_label(note)}\n${previewTime(DateTime.fromMillisecondsSinceEpoch(note["expiresAt"]))} 到期',
                      maxLines: 4,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('取消'),
                ),
              ],
            ),
          );
    if (item == null || !context.mounted) return;
    void check() {
      action.check();
      if (!_matches(item)) throw _expired;
    }

    check();
    String? command;
    final file = item['kind'] == 'file';
    if (item['kind'] == 'command') {
      command = await _draft(context, item['text']);
      if (command == null || !_validDraft(command)) return;
    } else if (!await confirm(
      context,
      file ? '通过 SFTP 打开文件？' : '进入 tmux 会话？',
      '${session.host.endpoint}\n${_label(item)}',
      file ? '打开' : '进入',
    )) {
      return;
    }
    check();
    final latest = await session.account.deviceNotes();
    check();
    if (!latest.any((entry) => sameJson(entry, item))) throw _expired;
    if (command != null) {
      insert(command);
    } else if (!file) {
      await attach(item['name'], () => action.active && _matches(item));
    } else {
      final client = await session.connection.sftp();
      try {
        final path = item['path'] as String;
        final folder = path.substring(0, path.lastIndexOf('/'));
        final resolved = await client.absolute(folder.isEmpty ? '/' : folder);
        if (inRemoteTrash(resolved)) {
          throw const FormatException('不能直接打开回收站内容。');
        }
        check();
        if (!context.mounted) return;
        await openRemoteText(
          context,
          client,
          path,
          line: item['line'],
          sendLocation: sendLocation,
          check: check,
          canSave: () => session.available,
        );
      } finally {
        await client.close();
      }
    }
  });
}
