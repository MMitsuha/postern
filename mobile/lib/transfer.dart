import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart' show listEquals;
import 'package:dartssh2/dartssh2.dart';

import 'hosts.dart';

const blockSize = 256 * 1024;

class MobileTransfer {
  final SftpClient sftp;
  final Directory directory;
  final String scope;
  final void Function(int done, int total, bool checking) progress;
  bool paused = false;
  MobileTransfer(this.sftp, this.directory, this.scope, this.progress);
  String tag(String direction, String path) => sha256
      .convert(utf8.encode(jsonEncode([scope, direction, path])))
      .toString();
  void check() {
    if (paused) throw const FormatException('已暂停。再次选择相同文件和路径可继续。');
  }

  Future<SftpFileAttrs?> stat(String path) async {
    try {
      return await sftp.stat(path, followLink: false);
    } on SftpStatusError catch (e) {
      if (e.code == 2) return null;
      rethrow;
    }
  }

  Future<void> compare(
    RandomAccessFile local,
    SftpFile remote,
    int count,
  ) async {
    await local.setPosition(0);
    for (int offset = 0; offset < count;) {
      check();
      final size = min(blockSize, count - offset);
      final data = await remote.readBytes(offset: offset, length: size);
      if (data.length != size || !listEquals(data, await local.read(size))) {
        throw const FormatException('断点内容与原文件不同，未继续传输。');
      }
      offset += size;
      progress(offset, count, true);
    }
  }

  static final _active = <String>{};
  Future<T> _exclusive<T>(
    String direction,
    String path,
    Future<T> Function() action,
  ) async {
    final id = tag(direction, path);
    if (!_active.add(id)) throw const FormatException('同一文件已在另一个会话中传输。');
    try {
      return await action();
    } finally {
      _active.remove(id);
    }
  }

  Future<void> upload(File source, String path) =>
      _exclusive('up', path, () => _upload(source, path));

  Future<void> _upload(File source, String path) async {
    final original = await source.stat();
    if (original.type != FileSystemEntityType.file) {
      throw const FormatException('请选择普通文件。');
    }
    if (await stat(path) != null) {
      throw const FormatException('目标已存在，请改名或选择其他目录。');
    }
    await directory.create(recursive: true);
    final info = File('${directory.path}/${tag("up", path)}.part');
    final exists = await info.exists();
    final id = exists ? await info.readAsString() : randomId(16);
    if (!RegExp(r'^[0-9a-f]{32}$').hasMatch(id)) {
      throw const FormatException('本机断点损坏。');
    }
    final temp =
        '${path.substring(0, path.lastIndexOf('/') + 1)}.postern-$id.part';
    final attrs = await stat(temp);
    if (attrs != null &&
        (!exists ||
            !attrs.isFile ||
            attrs.size == null ||
            attrs.size! > original.size)) {
      throw const FormatException('远端断点已变化。');
    }
    if (!exists) await info.writeAsString(id, flush: true);
    final handle = await source.open();
    try {
      final remote = await sftp.open(
        temp,
        mode: attrs == null
            ? SftpFileOpenMode.create |
                  SftpFileOpenMode.exclusive |
                  SftpFileOpenMode.write
            : SftpFileOpenMode.read | SftpFileOpenMode.write,
      );
      try {
        if (attrs == null) {
          await remote.setStat(SftpFileAttrs(mode: SftpFileMode.value(384)));
        }
        var offset = attrs?.size ?? 0;
        if (offset > 0) await compare(handle, remote, offset);
        while (offset < original.size) {
          check();
          final bytes = await handle.read(
            min(blockSize, original.size - offset),
          );
          if (bytes.isEmpty) throw const FormatException('源文件已变化。');
          await remote.writeBytes(bytes, offset: offset);
          offset += bytes.length;
          progress(offset, original.size, false);
        }
      } finally {
        await remote.close();
      }
    } finally {
      await handle.close();
    }
    check();
    final current = await source.stat();
    if (current.size != original.size ||
        current.modified != original.modified ||
        (await stat(temp))?.size != original.size ||
        await stat(path) != null) {
      throw const FormatException('文件发生变化，未发布。');
    }
    await sftp.rename(temp, path);
    await info.delete();
  }

  Future<File> download(String path, String name) =>
      _exclusive('down', path, () => _download(path, name));

  Future<File> _download(String path, String name) async {
    if (name.isEmpty ||
        name == '.' ||
        name == '..' ||
        name.contains('/') ||
        name.contains('\\')) {
      throw const FormatException('文件名无效。');
    }
    final first = await stat(path);
    if (first == null || !first.isFile || first.size == null) {
      throw const FormatException('只能下载普通文件。');
    }
    final folder = Directory('${directory.path}/${tag("down", path)}');
    await folder.create(recursive: true);
    final file = File('${folder.path}/$name');
    final remote = await sftp.open(path);
    try {
      var offset = await file.exists() ? await file.length() : 0;
      try {
        if (offset > first.size!) throw const FormatException('远端文件缩短。');
        if (offset > 0) {
          final local = await file.open();
          try {
            await compare(local, remote, offset);
          } finally {
            await local.close();
          }
        }
      } on FormatException {
        check();
        offset = 0;
      }
      final sink = await file.open(
        mode: offset == 0 ? FileMode.write : FileMode.append,
      );
      try {
        while (offset < first.size!) {
          check();
          final size = min(blockSize, first.size! - offset);
          final bytes = await remote.readBytes(length: size, offset: offset);
          if (bytes.length != size) throw const FormatException('下载未完成，请重试。');
          await sink.writeFrom(bytes);
          offset += bytes.length;
          progress(offset, first.size!, false);
        }
        await sink.flush();
      } finally {
        await sink.close();
      }
    } finally {
      await remote.close();
    }
    final last = await stat(path);
    if (last?.size != first.size ||
        last?.modifyTime != first.modifyTime ||
        await file.length() != first.size) {
      throw const FormatException('远端文件发生变化，请重新下载。');
    }
    check();
    return file;
  }
}
