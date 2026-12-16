import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pointycastle/export.dart'
    show
        AEADParameters,
        ChaCha20Poly1305,
        ChaCha7539Engine,
        KeyParameter,
        Poly1305;

import 'hosts.dart';

/// Scratch files are device-local. A fresh nonce protects each record. The
/// authenticated context binds the record to its route, path and byte offset.
class TransferCache {
  static const overhead = 12 + 16;
  static const _keyName = 'postern.transfer.key.v1';
  static Future<Uint8List>? _loading;
  final Directory directory;
  final Uint8List _key;
  TransferCache(this.directory, this._key);

  static Future<Uint8List> _load(FlutterSecureStorage storage) async {
    final encoded = await storage.read(key: _keyName);
    if (encoded != null) {
      final key = base64Decode(encoded);
      if (key.length != 32) throw const FormatException('传输缓存密钥无效。');
      return key;
    }
    final key = randomBytes(32);
    await storage.write(key: _keyName, value: base64Encode(key));
    return key;
  }

  static Future<TransferCache> open(FlutterSecureStorage storage) async {
    final root = await partsDirectory();
    final key = await (_loading ??= _load(storage).whenComplete(() {
      _loading = null;
    }));
    return TransferCache(root, key);
  }

  static Future<Directory> partsDirectory() async {
    final root = await getTemporaryDirectory();
    return Directory('${root.path}/postern-parts');
  }

  static Future<void> cleanupExports() async {
    final cache = await getTemporaryDirectory();
    for (final folder in [
      'postern-export',
      if (Platform.isAndroid) 'share_plus',
    ]) {
      final dir = Directory('${cache.path}/$folder');
      if (await dir.exists()) await dir.delete(recursive: true);
    }
  }

  static Future<int> size() async {
    final directory = await partsDirectory();
    var bytes = 0;
    if (await directory.exists()) {
      await for (final entry in directory.list(
        recursive: true,
        followLinks: false,
      )) {
        if (entry is File) bytes += await entry.length();
      }
    }
    return bytes;
  }

  Uint8List _crypt(
    bool encrypt,
    String tag,
    int offset,
    Uint8List nonce,
    Uint8List input,
  ) {
    final cipher = ChaCha20Poly1305(ChaCha7539Engine(), Poly1305())
      ..init(
        encrypt,
        AEADParameters(
          KeyParameter(_key),
          128,
          nonce,
          utf8.encode('postern/sftp/1/$tag/$offset'),
        ),
      );
    final output = Uint8List(cipher.getOutputSize(input.length));
    final written = cipher.processBytes(input, 0, input.length, output, 0);
    final total = written + cipher.doFinal(output, written);
    if (total != output.length) throw const FormatException('传输缓存长度错误。');
    return output;
  }

  Uint8List seal(String tag, int offset, Uint8List bytes) {
    final nonce = randomBytes(12);
    return (BytesBuilder(copy: false)
          ..add(nonce)
          ..add(_crypt(true, tag, offset, nonce, bytes)))
        .takeBytes();
  }

  Uint8List unseal(String tag, int offset, Uint8List record) {
    if (record.length >= overhead) {
      try {
        return _crypt(
          false,
          tag,
          offset,
          Uint8List.sublistView(record, 0, 12),
          Uint8List.sublistView(record, 12),
        );
      } on ArgumentError {
        // Authentication failed. The caller can re-fetch this block from SFTP.
      }
    }
    throw const FormatException('传输缓存校验失败。');
  }

  Future<void> export(
    String name,
    Future<void> Function(RandomAccessFile) write,
    Future<void> Function(File) share,
  ) async {
    if (name.isEmpty ||
        name == '.' ||
        name == '..' ||
        RegExp(r'[\\/\x00-\x1f\x7f]').hasMatch(name)) {
      throw const FormatException('文件名无效。');
    }
    final root = await Directory('${directory.parent.path}/postern-export')
        .create(recursive: true);
    final folder = await root.createTemp('share-');
    try {
      final file = File('${folder.path}/$name');
      final sink = await file.open(mode: FileMode.write);
      try {
        await write(sink);
      } finally {
        await sink.close();
      }
      await share(file);
    } finally {
      if (await folder.exists()) await folder.delete(recursive: true);
    }
  }
}
