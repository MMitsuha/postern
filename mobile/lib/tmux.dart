import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dartssh2/dartssh2.dart';

final _tmuxName = RegExp(r'^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$');
bool validTmuxName(String name) => _tmuxName.hasMatch(name);

// An interactive tmux client can ignore EOF. Close both directions of
// only this PTY's SSH channel so the original shell remains usable.
void detachTmux(SSHSession session) => session.channel.destroy();

void _validate(String name) {
  if (!validTmuxName(name)) {
    throw const FormatException('名称限 1 至 64 个英文字母、数字、下划线或短横线，不能以短横线开头。');
  }
}

// Each invocation opens its own exec channel. In particular, detaching just
// closes the returned PTY and never changes other clients of this session.
class TmuxClient {
  final SSHClient Function() _current;
  TmuxClient(this._current);
  static const _timeout = Duration(seconds: 15);

  Future<SSHSession> _open(String command, {SSHPtyConfig? pty}) async {
    final client = _current();
    var expired = false;
    final session = await client
        .execute(command, pty: pty)
        .then((channel) {
          if (expired) detachTmux(channel);
          return channel;
        })
        .timeout(
          _timeout,
          onTimeout: () {
            expired = true;
            throw const FormatException('tmux 请求超时，请刷新后确认远端状态。');
          },
        );
    try {
      _current();
      return session;
    } catch (_) {
      detachTmux(session);
      rethrow;
    }
  }

  Future<String> _run(String command, {bool listing = false}) async {
    final session = await _open(command);
    Future<String> read(Stream<Uint8List> stream) async {
      final data = BytesBuilder(copy: false);
      await for (final chunk in stream) {
        if (data.length + chunk.length > 65536) {
          throw const FormatException('tmux 响应太长。');
        }
        data.add(chunk);
      }
      return utf8.decode(data.takeBytes(), allowMalformed: true);
    }

    try {
      final result = await Future.wait<Object?>([
        read(session.stdout),
        read(session.stderr),
        session.done.then((_) => session.exitCode),
      ], eagerError: true).timeout(_timeout);
      _current();
      final error = result[1] as String;
      if (result[2] == 127 || error.contains('tmux: command not found')) {
        throw const FormatException('请先在此主机安装 tmux，并确保 SSH 能找到它。');
      }
      if (result[2] != 0) {
        if (listing &&
            RegExp(
              r'no server running|no sessions|error connecting .*No such file or directory',
            ).hasMatch(error)) {
          return '';
        }
        throw const FormatException('tmux 操作失败，请检查名称是否重复、会话是否存在或权限是否足够。');
      }
      return result[0] as String;
    } finally {
      detachTmux(session);
    }
  }

  Future<List<String>> list() async {
    final text = await _run(
      "tmux list-sessions -F '#{session_name}'",
      listing: true,
    );
    return const LineSplitter()
        .convert(text)
        .where(validTmuxName)
        .toSet()
        .toList();
  }

  Future<void> create(String name) async {
    _validate(name);
    await _run("tmux new-session -d -s '$name'");
  }

  Future<void> rename(String name, String next) async {
    _validate(name);
    _validate(next);
    await _run("tmux rename-session -t '=$name' '$next'");
  }

  Future<SSHSession> attach(String name) async {
    _validate(name);
    if (!(await list()).contains(name)) {
      throw const FormatException('tmux 会话不存在，请刷新列表后重新选择。');
    }
    return _open("tmux attach-session -t '=$name'", pty: const SSHPtyConfig());
  }
}
