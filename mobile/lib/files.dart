import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:dartssh2/dartssh2.dart';

import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'transfer_cache.dart';

import 'package:share_plus/share_plus.dart' show SharePlus, ShareParams;

import 'transfer.dart';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/foundation.dart' show listEquals;
import 'package:material_ui/material_ui.dart';

import 'connection.dart';
import 'dialogs.dart';
import 'sync_continuity.dart';

const maxText = 1024 * 1024;
bool validName(String s) =>
    s.isNotEmpty &&
    !inRemoteTrash(s) &&
    s != '.' &&
    s != '..' &&
    !RegExp(r'[\\/\x00-\x1f\x7f]').hasMatch(s);
String childPath(String parent, String name) {
  if (inRemoteTrash(parent) || !validName(name)) {
    throw const FormatException('文件名无效或位于回收站。');
  }
  return parent == '/' ? '/$name' : '$parent/$name';
}

Future<Uint8List> readFileBytes(
  SftpClient client,
  String path,
  int limit,
) async {
  if (inRemoteTrash(path)) throw const FormatException('不能直接打开回收站内容。');
  final attrs = await client.stat(path, followLink: false);
  if (!attrs.isFile || attrs.size == null || attrs.size! > limit) {
    throw FormatException('仅支持不超过 ${limit ~/ 1024 ~/ 1024} MiB 的普通文件。');
  }
  final file = await client.open(path);
  try {
    final bytes = await file.readBytes(length: attrs.size!);
    if (bytes.length != attrs.size) throw const FormatException('文件未完整读取，请重试。');
    return bytes;
  } finally {
    await file.close();
  }
}

Future<void> writeNew(
  SftpClient client,
  String path,
  Uint8List bytes, {
  SftpFileMode? mode,
}) async {
  if (bytes.length > maxText) throw const FormatException('文本超过 1 MiB。');
  final file = await client.open(
    path,
    mode:
        SftpFileOpenMode.write |
        SftpFileOpenMode.create |
        SftpFileOpenMode.exclusive,
  );
  try {
    try {
      await file.setStat(SftpFileAttrs(mode: mode ?? SftpFileMode.value(384)));
      await file.writeBytes(bytes);
    } finally {
      await file.close();
    }
  } catch (_) {
    try {
      await client.remove(path);
    } catch (_) {}
    rethrow;
  }
}

Future<void> replaceText(
  SftpClient client,
  String path,
  Uint8List before,
  String text,
) async {
  final bytes = utf8.encode(text);
  if (bytes.length > maxText) throw const FormatException('文本超过 1 MiB。');
  final attrs = await client.stat(path, followLink: false);
  if (!attrs.isFile || attrs.mode == null) {
    throw const FormatException('目标已变化。');
  }
  final random = Random.secure();
  final tmp =
      '$path.postern-${List.generate(16, (_) => random.nextInt(256).toRadixString(16)).join()}';
  await writeNew(client, tmp, bytes);
  try {
    if (!listEquals(before, await readFileBytes(client, path, maxText))) {
      throw const FormatException('远端内容已变化，请保留草稿并重新打开。');
    }
    await client.setStat(
      tmp,
      SftpFileAttrs(mode: SftpFileMode.value(attrs.mode!.value & 511)),
    );
    await client.rename(tmp, path);
  } catch (_) {
    try {
      await client.remove(tmp);
    } catch (_) {}
    rethrow;
  }
}

typedef SendLocation = Future<void> Function(
  BuildContext context,
  String path,
  int line,
);

Future<void> openRemoteText(
  BuildContext context,
  SftpClient client,
  String path, {
  int? line,
  SendLocation? sendLocation,
  void Function()? check,
  bool Function()? canSave,
}) async {
  check?.call();
  final bytes = await readFileBytes(client, path, maxText);
  if (!context.mounted || ModalRoute.isCurrentOf(context) != true) return;
  check?.call();
  if (bytes.contains(0)) throw const FormatException('仅支持 UTF-8 文本。');
  final String original;
  try {
    original = utf8.decode(bytes);
  } on FormatException {
    throw const FormatException('仅支持 UTF-8 文本。');
  }
  await Navigator.push(
    context,
    MaterialPageRoute<void>(
      builder: (_) => TextEditor(
        path,
        original,
        (text) {
          if (canSave?.call() == false) {
            throw const FormatException('账号、主机或连接已变化，草稿仍在。');
          }
          return replaceText(client, path, bytes, text);
        },
        line: line,
        sendLocation: sendLocation,
      ),
    ),
  );
}

class RemoteFiles extends StatefulWidget {
  final Connection connection;
  final String host;
  final FlutterSecureStorage storage;
  final String initialPath;
  final SendLocation? sendLocation;
  const RemoteFiles(
    this.connection,
    this.host,
    this.storage, {
    this.initialPath = '.',
    this.sendLocation,
    super.key,
  });
  @override
  State<RemoteFiles> createState() => _RemoteFilesState();
}

class _RemoteFilesState extends State<RemoteFiles> {
  MobileTransfer? transfer;
  int done = 0, total = 0;
  bool checking = false;
  Future<MobileTransfer> start() async {
    final cache = await TransferCache.open(widget.storage);
    if (!mounted) throw const FormatException('文件页已关闭');
    final task = MobileTransfer(
      client!,
      cache,
      widget.connection.transferScope,
      (n, size, verify) {
        if (mounted) {
          setState(() {
            done = n;
            total = size;
            checking = verify;
          });
        }
      },
    );
    setState(() {
      transfer = task;
      done = total = 0;
      checking = false;
    });
    return task;
  }

  SftpClient? client;
  String path = '.', error = '';
  List<SftpName> items = [];
  bool busy = false;
  @override
  void initState() {
    super.initState();
    run(() => load(widget.initialPath));
  }

  @override
  void dispose() {
    transfer?.paused = true;
    unawaited(client?.close().catchError((_) {}));
    super.dispose();
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = '';
    });
    try {
      await action();
    } catch (e) {
      if (mounted) {
        setState(
          () => error = e is FormatException
              ? e.message
              : '操作失败，请检查权限、文件名或连接。上传不会覆盖已有文件。',
        );
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          transfer = null;
        });
      }
    }
  }

  Future<void> load(String target) async {
    if (inRemoteTrash(target)) throw const FormatException('请通过桌面端恢复回收站中的文件。');
    final s = client ??= await widget.connection.sftp();
    if (!mounted) {
      await s.close();
      return;
    }
    final dir = await s.absolute(target);
    if (inRemoteTrash(dir)) throw const FormatException('请通过桌面端恢复回收站中的文件。');
    final listing = await s.listdir(dir);
    listing.removeWhere((item) => !validName(item.filename));
    listing.sort(
      (a, b) => a.attr.isDirectory == b.attr.isDirectory
          ? a.filename.compareTo(b.filename)
          : a.attr.isDirectory
          ? -1
          : 1,
    );
    if (mounted) {
      setState(() {
        path = dir;
        items = listing;
      });
    }
  }

  Future<void> upload() async {
    final file = await openFile();
    if (file == null || !mounted) return;
    final target = childPath(path, file.name);
    if (!mounted ||
        !await confirm(context, '上传文件？', target, '上传') ||
        !mounted) {
      return;
    }
    await (await start()).upload(File(file.path), target);
    if (mounted) await load(path);
  }

  Future<void> act(SftpName item, String action) async {
    final s = client!, target = childPath(path, item.filename);
    if (action == 'delete') {
      if (!await confirm(context, '永久删除？', target, '删除') || !mounted) return;
      if (item.attr.isDirectory) {
        await s.rmdir(target);
      } else {
        await s.remove(target);
      }
      if (mounted) await load(path);
      return;
    }
    if (action == 'download') {
      await (await start()).download(target, item.filename, (file) async {
        if (!mounted) throw const FormatException('文件页已关闭。');
        final box = context.findRenderObject()! as RenderBox;
        await SharePlus.instance.share(
          ShareParams(
            files: [XFile(file.path)],
            sharePositionOrigin: box.localToGlobal(Offset.zero) & box.size,
          ),
        );
      });
    } else {
      await openRemoteText(
        context,
        s,
        target,
        sendLocation: widget.sendLocation,
      );
      if (mounted) await load(path);
    }
  }

  Future<void> create() async {
    String name = '';
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('新建文件夹'),
        content: TextField(autofocus: true, onChanged: (value) => name = value),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, name),
            child: const Text('创建'),
          ),
        ],
      ),
    );
    if (result == null || !mounted) return;
    await client!.mkdir(childPath(path, result));
    if (mounted) await load(path);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.host),
      actions: [
        IconButton(
          tooltip: '上传',
          onPressed: busy || path == '.' ? null : () => run(upload),
          icon: const Icon(Icons.upload_file),
        ),
        IconButton(
          tooltip: '新建文件夹',
          onPressed: busy || path == '.' ? null : () => run(create),
          icon: const Icon(Icons.create_new_folder_outlined),
        ),
        IconButton(
          tooltip: '刷新',
          onPressed: busy ? null : () => run(() => load(path)),
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: Column(
        children: [
          ListTile(
            leading: const Icon(Icons.arrow_upward),
            title: Text(path, maxLines: 2, overflow: TextOverflow.ellipsis),
            onTap: busy || path == '/' || path == '.'
                ? null
                : () => run(() => load('$path/..')),
          ),
          if (busy)
            LinearProgressIndicator(value: total == 0 ? null : done / total),
          if (transfer != null)
            ListTile(
              title: Text(
                '${transfer!.exporting
                    ? "准备分享"
                    : checking
                    ? "核对断点"
                    : "传输"} · ${(done / 1048576).toStringAsFixed(2)} / ${(total / 1048576).toStringAsFixed(2)} MiB',
              ),
              trailing: TextButton(
                onPressed: () => transfer?.paused = true,
                child: const Text('暂停'),
              ),
            ),
          if (error.isNotEmpty)
            Padding(padding: const EdgeInsets.all(12), child: Text(error)),
          if (!busy && error.isEmpty && items.isEmpty) const Text('空文件夹'),
          Expanded(
            child: ListView.builder(
              itemCount: items.length,
              itemBuilder: (context, index) {
                final item = items[index], dir = item.attr.isDirectory;
                return ListTile(
                  leading: Icon(
                    dir ? Icons.folder : Icons.description_outlined,
                  ),
                  title: Text(item.filename),
                  subtitle: Text(
                    dir
                        ? '文件夹'
                        : item.attr.isFile
                        ? '${item.attr.size ?? 0} B'
                        : '链接或特殊文件',
                  ),
                  onTap: busy
                      ? null
                      : dir
                      ? () => run(() => load(childPath(path, item.filename)))
                      : item.attr.isFile
                      ? () => run(() => act(item, 'download'))
                      : null,
                  trailing: PopupMenuButton<String>(
                    enabled: !busy,
                    onSelected: (value) => run(() => act(item, value)),
                    itemBuilder: (_) => [
                      if (item.attr.isFile)
                        const PopupMenuItem(
                          value: 'download',
                          child: Text('下载'),
                        ),
                      if (item.attr.isFile)
                        const PopupMenuItem(value: 'edit', child: Text('编辑文本')),
                      const PopupMenuItem(value: 'delete', child: Text('删除')),
                    ],
                  ),
                );
              },
            ),
          ),
        ],
      ),
    ),
  );
}

class TextEditor extends StatefulWidget {
  final String path, text;
  final Future<void> Function(String) save;
  final int? line;
  final SendLocation? sendLocation;
  const TextEditor(
    this.path,
    this.text,
    this.save, {
    this.line,
    this.sendLocation,
    super.key,
  });
  @override
  State<TextEditor> createState() => _TextEditorState();
}

class _TextEditorState extends State<TextEditor> {
  static final _newline = RegExp(r'\r\n|\r|\n');
  late final field = TextEditingController(text: widget.text);
  bool busy = false;
  String error = '';
  @override
  void initState() {
    super.initState();
    final requested = widget.line;
    if (requested == null) return;
    var line = 1, offset = 0;
    for (final match in _newline.allMatches(field.text)) {
      if (line >= requested) break;
      line++;
      offset = match.end;
    }
    field.selection = TextSelection.collapsed(offset: offset);
    if (line < requested) error = '文件不足 $requested 行，已定位到第 $line 行。';
  }

  Future<void> send() async {
    final offset = max(field.selection.extentOffset, 0);
    final line =
        _newline.allMatches(field.text.substring(0, offset)).length + 1;
    setState(() => busy = true);
    try {
      await widget.sendLocation!(context, widget.path, line);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  void dispose() {
    field.dispose();
    super.dispose();
  }

  Future<void> save() async {
    if (!await confirm(
          context,
          '替换远端文本？',
          '${widget.path}\n将使用临时文件替换，保留普通权限位。',
          '保存',
        ) ||
        !mounted) {
      return;
    }
    setState(() => busy = true);
    try {
      await widget.save(field.text);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = e is FormatException
              ? e.message
              : '保存失败，草稿仍在。请检查权限和服务器的重命名支持。';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.path),
      actions: [
        if (widget.sendLocation != null)
          IconButton(
            tooltip: '发送文件位置',
            icon: const Icon(Icons.send_outlined),
            onPressed: busy ? null : send,
          ),
        TextButton(onPressed: busy ? null : save, child: const Text('保存')),
      ],
    ),
    body: SafeArea(
      child: Column(
        children: [
          if (error.isNotEmpty) Text(error),
          if (busy) const LinearProgressIndicator(),
          Expanded(
            child: TextField(
              controller: field,
              autofocus: widget.line != null,
              readOnly: busy,
              expands: true,
              maxLines: null,
              textAlignVertical: TextAlignVertical.top,
              autocorrect: false,
              enableSuggestions: false,
              style: const TextStyle(fontFamily: 'monospace'),
            ),
          ),
        ],
      ),
    ),
  );
}
