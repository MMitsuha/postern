import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';

Uint8List randomBytes(int length) {
  final random = Random.secure();
  return Uint8List.fromList(List.generate(length, (_) => random.nextInt(256)));
}

String randomId(int bytes) =>
    randomBytes(bytes).map((b) => b.toRadixString(16).padLeft(2, '0')).join();

class Host {
  final String id, name, address, username, group, proxyJumpId;
  final Map<String, dynamic>? proxy;
  final bool mosh;
  final List<String> tags;
  final int port;
  final bool favorite;
  const Host._(
    this.id,
    this.name,
    this.address,
    this.port,
    this.username,
    this.group,
    this.favorite,
    this.proxyJumpId,
    this.tags,
    this.proxy,
    this.mosh,
  );
  String get key => jsonEncode([address.toLowerCase(), port, username]);
  String get pinKey => '[${address.toLowerCase()}]:$port';
  String get endpoint =>
      '$username@${address.contains(':') ? '[$address]' : address}:$port';

  factory Host.fromMap(Map<String, dynamic> map) {
    final proxy = map['proxy'], mosh = map['transport'] == 'mosh';
    final jump = (map['proxyJumpId'] ?? '') != '';
    if (proxy != null) {
      if (jump ||
          mosh ||
          proxy is! Map<String, dynamic> ||
          !['socks5', 'http'].contains(proxy['kind']) ||
          proxy['address'] is! String ||
          !RegExp(r'^[a-zA-Z0-9.:%_\-]{1,253}$').hasMatch(proxy['address']) ||
          proxy['port'] is! int ||
          proxy['port'] < 1 ||
          proxy['port'] > 65535 ||
          proxy['user'] is! String ||
          proxy['user'].length > 255 ||
          RegExp(r'[:\r\n]').hasMatch(proxy['user'])) {
        throw const FormatException('代理只支持第一跳，请检查代理地址和端口。');
      }
    }
    if (mosh && jump || (map['transport'] != null && !mosh)) {
      throw const FormatException('此连接方式需要在桌面使用');
    }
    if ((map['routeReview'] ?? false) != false) {
      throw const FormatException('请在桌面端复核跳板机配置');
    }
    String field(String k, int limit) {
      final text = (map[k] as String? ?? '').trim();
      if (text.length > limit ||
          RegExp(r'[\x00-\x1f\x7f-\x9f]').hasMatch(text)) {
        throw const FormatException('主机字段无效');
      }
      return text;
    }

    final address = field('address', 253);
    final port = map['port'] ?? 22;
    final username = field('username', 100);
    if (port is! int ||
        port < 1 ||
        port > 65535 ||
        username.isEmpty ||
        address.isEmpty ||
        (InternetAddress.tryParse(address) == null &&
            !RegExp(r'^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.?$')
                .hasMatch(address))) {
      throw const FormatException('请检查主机地址、用户名和端口');
    }
    final name = field('name', map['name'] == address ? 253 : 100);
    final tags = List<String>.from(map['tags'] ?? const []);
    if (tags.length > 24 || tags.any((tag) => tag.isEmpty || tag.length > 32)) {
      throw const FormatException('最多 24 个标签，每个标签限 32 个字符。');
    }
    return Host._(
      map['id'] ?? randomId(16),
      name.isEmpty ? address : name,
      address,
      port,
      username,
      field('group', 60),
      map['favorite'] == true,
      map['proxyJumpId'] ?? '',
      tags,
      proxy,
      mosh,
    );
  }
  Map<String, dynamic> toMap() => {
    'id': id,
    'proxyJumpId': proxyJumpId,
    'name': name,
    'address': address,
    'port': port,
    'username': username,
    'group': group,
    if (proxy != null) 'proxy': proxy,
    if (mosh) 'transport': 'mosh',
    if (tags.isNotEmpty) 'tags': tags,
    'favorite': favorite,
  };
}

typedef Imported = ({List<Host> hosts, int skipped});

Uint8List decodeHex(String value, int length) {
  if (value.length != length * 2 || !RegExp(r'^[a-f0-9]+$').hasMatch(value)) {
    throw const FormatException();
  }
  return Uint8List.fromList([
    for (int i = 0; i < value.length; i += 2)
      int.parse(value.substring(i, i + 2), radix: 16),
  ]);
}

// Keep the KDF, associated data and authentication tag compatible with electron/crypto.ts.
Imported importBackup(String text, String phrase) {
  try {
    if (text.length > 20 * 1024 * 1024 ||
        phrase.isEmpty ||
        phrase.length > 1024) {
      throw const FormatException();
    }
    final box = jsonDecode(text) as Map<String, dynamic>;
    if (box['format'] != 'postern-encrypted' ||
        box['version'] != 1 ||
        box['kdf'] != 'scrypt') {
      throw const FormatException();
    }
    final salt = decodeHex(box['salt'], 16),
        iv = decodeHex(box['iv'], 12),
        tag = decodeHex(box['tag'], 16);
    final data = base64Decode(box['data']);
    final kdf = Scrypt()..init(ScryptParameters(32768, 8, 1, 32, salt));
    final key = kdf.process(utf8.encode(phrase));
    try {
      final cipher = GCMBlockCipher(AESEngine())
        ..init(
          false,
          AEADParameters(
            KeyParameter(key),
            128,
            iv,
            utf8.encode('postern-vault:1:scrypt:aes-256-gcm'),
          ),
        );
      final bytes = Uint8List(data.length + tag.length)
        ..setAll(0, data)
        ..setAll(data.length, tag);
      final doc = jsonDecode(utf8.decode(cipher.process(bytes)));
      if (doc['format'] != 'postern-vault' || doc['version'] != 1) {
        throw const FormatException();
      }
      final rows = doc['workspace']['hosts'] as List;
      if (rows.length > 5000) throw const FormatException();
      final hosts = <String, Host>{};
      for (final row in rows) {
        if (row is! Map<String, dynamic> ||
            (row['proxyJumpId'] ?? '') != '' ||
            (row['routeReview'] ?? false) != false) {
          continue;
        }
        final host = Host.fromMap({...row}..remove('id'));
        hosts.putIfAbsent(host.key, () => host);
      }
      return (
        hosts: hosts.values.toList(),
        skipped: rows.length - hosts.length,
      );
    } finally {
      key.fillRange(0, key.length, 0);
    }
  } catch (_) {
    throw const FormatException('无法解密，请检查备份文件和口令。');
  }
}
