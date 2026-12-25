import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart' show listEquals;
import 'package:dartssh2/dartssh2.dart';

import 'hosts.dart';
import 'transfer_cache.dart';

const blockSize = 256 * 1024;

class MobileTransfer {
  final SftpClient sftp;
  final TransferCache cache;
  Directory get directory => cache.directory;
  bool exporting = false;
  final String scope;
  final void Function(int done, int total, bool checking) progress;
  bool paused = false;
  MobileTransfer(this.sftp, this.cache, this.scope, this.progress);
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
  static bool _clearing = false;
  static Future<void> clear() async {
    if (_clearing || _active.isNotEmpty) {
      throw const FormatException('请在所有传输和分享结束后清理。');
    }
    _clearing = true;
    try {
      final directory = await TransferCache.partsDirectory();
      if (await directory.exists()) await directory.delete(recursive: true);
      await TransferCache.cleanupExports();
    } finally {
      _clearing = false;
    }
  }

  Future<T> _exclusive<T>(
    String direction,
    String path,
    Future<T> Function() action,
  ) async {
    if (_clearing) throw const FormatException('正在清理缓存，请稍后再试。');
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
    final previous = exists ? await info.readAsBytes() : null;
    final label = tag('up', path);
    // Previous versions wrote just the random 32-character upload id.
    final id = previous == null
        ? randomId(16)
        : utf8.decode(
            previous.length == 32 ? previous : cache.unseal(label, 0, previous),
          );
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
    if (!exists || previous?.length == 32) {
      final tempInfo = File('${info.path}.next');
      await tempInfo.writeAsBytes(
        cache.seal(label, 0, utf8.encode(id)),
        flush: true,
      );
      await tempInfo.rename(info.path);
    }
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

  Future<void> download(
    String path,
    String name,
    Future<void> Function(File) share,
  ) => _exclusive('down', path, () => _download(path, name, share));

  Future<void> _download(
    String path,
    String name,
    Future<void> Function(File) share,
  ) async {
    if (name.isEmpty ||
        name == '.' ||
        name == '..' ||
        RegExp(r'[\\/\x00-\x1f\x7f]').hasMatch(name)) {
      throw const FormatException('文件名无效。');
    }
    final first = await stat(path);
    if (first == null || !first.isFile || first.size == null) {
      throw const FormatException('只能下载普通文件。');
    }
    final size = first.size!, label = tag('down', path);
    await directory.create(recursive: true);
    final file = File('${directory.path}/$label.enc');
    final remote = await sftp.open(path);
    try {
      final local = await file.open(mode: FileMode.append);
      try {
        final previous = await local.length();
        await local.setPosition(0);
        var reusing = previous > 0;
        for (int offset = 0; offset < size;) {
          check();
          final count = min(blockSize, size - offset);
          final bytes = await remote.readBytes(length: count, offset: offset);
          if (bytes.length != count) throw const FormatException('下载未完成，请重试。');
          check();
          if (reusing) {
            final position = await local.position();
            final record = await local.read(count + TransferCache.overhead);
            try {
              reusing =
                  record.length == count + TransferCache.overhead &&
                  listEquals(cache.unseal(label, offset, record), bytes);
            } on FormatException {
              reusing = false;
            }
            if (!reusing) {
              // Discard only the unverified tail, including a torn final write.
              await local.truncate(position);
              await local.setPosition(position);
            }
          }
          if (!reusing) await local.writeFrom(cache.seal(label, offset, bytes));
          offset += count;
          progress(offset, size, reusing);
        }
        await local.truncate(await local.position());
        await local.flush();
      } finally {
        await local.close();
      }
    } finally {
      await remote.close();
    }
    check();
    final last = await stat(path);
    if (last == null ||
        !last.isFile ||
        last.size != size ||
        last.modifyTime != first.modifyTime) {
      throw const FormatException('远端文件发生变化，请重新下载。');
    }
    exporting = true;
    await cache.export(name, (sink) async {
      final source = await file.open();
      try {
        for (int offset = 0; offset < size;) {
          check();
          final count = min(blockSize, size - offset);
          final record = await source.read(count + TransferCache.overhead);
          if (record.length != count + TransferCache.overhead) {
            throw const FormatException('缓存不完整，请重新下载。');
          }
          await sink.writeFrom(cache.unseal(label, offset, record));
          offset += count;
          progress(offset, size, false);
        }
        check();
      } finally {
        await source.close();
      }
    }, share);
    await file.delete();
  }
}
