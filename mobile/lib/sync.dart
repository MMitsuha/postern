import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:crypto/crypto.dart' as hash;
import 'package:uuid/uuid.dart';

import 'hosts.dart';
import 'sync_continuity.dart';
import 'workspace.dart';

const _limit = 20 * 1024 * 1024;

// Keep the salt, AAD and iv | ciphertext | tag layout in sync with electron/crypto.ts.
final _context = utf8.encode('postern-sync:1:scrypt:aes-256-gcm');

Uint8List _derive(String phrase, String workspaceId) {
  final salt = Uint8List.fromList([..._context, ...decodeHex(workspaceId, 16)]);
  final kdf = Scrypt()..init(ScryptParameters(32768, 8, 1, 32, salt));
  return kdf.process(utf8.encode(phrase));
}

Uint8List _crypt(bool encrypt, Uint8List key, Uint8List iv, Uint8List data) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(encrypt, AEADParameters(KeyParameter(key), 128, iv, _context));
  return cipher.process(data);
}

String _seal(Json document, Uint8List key) {
  final iv = randomBytes(12);
  final bytes = _crypt(true, key, iv, utf8.encode(jsonEncode(document)));
  return base64Encode(
    (BytesBuilder()
          ..add(iv)
          ..add(bytes))
        .takeBytes(),
  );
}

Workspace _open(String vault, Uint8List key) {
  try {
    final bytes = base64Decode(vault);
    final data = _crypt(false, key, bytes.sublist(0, 12), bytes.sublist(12));
    return Workspace(jsonDecode(utf8.decode(data)));
  } catch (_) {
    throw const SyncError('同步口令错误，或加密工作区已损坏。');
  }
}

String syncEndpoint(String text) {
  final url = Uri.tryParse(text.trim());
  if (url == null ||
      url.host.isEmpty ||
      url.userInfo.isNotEmpty ||
      url.authority.contains('@') ||
      url.hasQuery ||
      url.hasFragment ||
      text.length > 2000 ||
      text.contains(r'\') ||
      url.port > 65535) {
    throw const SyncError('请输入有效的同步服务器地址，不含账号、密码、参数或片段。');
  }
  if (url.scheme != 'https' &&
      !(url.scheme == 'http' &&
          ['localhost', '127.0.0.1', '::1'].contains(url.host))) {
    throw const SyncError('非本机同步服务器必须使用 HTTPS。');
  }
  return url.toString().replaceFirst(RegExp(r'/+$'), '');
}

class _Conflict implements Exception {}

Future<dynamic> _request(
  String endpoint,
  String path,
  Json body, {
  String? token,
  String? device,
}) async {
  final client = HttpClient();
  Future<dynamic> run() async {
    final bytes = utf8.encode(jsonEncode(body));
    if (bytes.length > _limit) throw const SyncError('同步配置超过 20 MB。');
    final request = await client.postUrl(
      Uri.parse(syncEndpoint(endpoint) + path),
    );
    request.followRedirects = false;
    request.headers.contentType = ContentType.json;
    if (token != null) request.headers.set('Authorization', 'Bearer $token');
    if (device != null) request.headers.set('X-Postern-Device', device);
    request.add(bytes);
    final response = await request.close();
    switch (response.statusCode) {
      case 201:
      case 200:
        break;
      case 204:
        if (path == '/v2/pull' || path == '/v2/logout') return null;
        throw const SyncError('同步服务器响应为空。');
      case 401:
        if (token == null) throw const SyncError('账号或密码不正确，或账号已停用。');
        throw const Revoked();
      case 403:
        throw SyncError(path == '/v1/register' ? '服务器未开放注册。' : '无权执行此操作。');
      case 404:
        if (path == '/v2/handoffs' || path == '/v2/projects') {
          throw const SyncError('请升级同步服务以使用跨设备接力与项目同步。');
        }
        if (path == '/v2/previews') throw const SyncError('请先升级同步服务以接收电脑预览。');
        if (path == '/v2/team') throw const SyncError('团队条目或版本已失效，请刷新。');
        throw const SyncError('找不到同步服务接口。');
      case 409:
        if (path == '/v2/projects') throw const SyncError('另一台设备已更新项目，请重新加载。');
        if (path == '/v1/register') throw const SyncError('账号已存在，请直接登录。');
        if (path == '/v2/push') throw _Conflict();
        throw const SyncError('同步版本冲突，请刷新后重试。');
      case 429:
        throw const SyncError('请求过于频繁，请稍后再试。');
      default:
        throw SyncError('同步请求失败（HTTP ${response.statusCode}）。');
    }
    final data = BytesBuilder();
    final limit = switch (path) {
      '/v2/handoffs' => 550000,
      '/v2/projects' => 2 * 1024 * 1024 + 200,
      _ => token == null ? 8192 : _limit,
    };
    await for (final chunk in response) {
      if (data.length + chunk.length > limit) {
        throw const SyncError('服务器响应超过大小限制。');
      }
      data.add(chunk);
    }
    return jsonDecode(utf8.decode(data.takeBytes()));
  }

  try {
    return await run().timeout(const Duration(seconds: 30));
  } on SyncError {
    rethrow;
  } on _Conflict {
    rethrow;
  } catch (_) {
    throw const SyncError('无法连接同步服务或响应无效，请检查地址、证书和网络。');
  } finally {
    client.close(force: true);
  }
}

typedef SyncResult = ({SyncAccount account, int conflicts});

class PreviewInvite {
  final String id, hostId, address, username, host, protocol;
  final int sshPort, port;
  final DateTime expiresAt;

  const PreviewInvite({
    required this.id,
    required this.hostId,
    required this.address,
    required this.username,
    required this.sshPort,
    required this.host,
    required this.port,
    required this.protocol,
    required this.expiresAt,
  });

  bool matches(Host target) =>
      target.id == hostId &&
      target.address == address &&
      target.port == sshPort &&
      target.username == username &&
      target.proxyJumpId.isEmpty &&
      target.proxy == null &&
      !target.mosh;

  static PreviewInvite? _read(Json envelope, Uint8List key, DateTime now) {
    final payload = envelope['box'];
    if (payload is! String || payload.length > 4096) return null;
    final bytes = base64Decode(payload);
    final data = _crypt(false, key, bytes.sublist(0, 12), bytes.sublist(12));
    final doc = jsonDecode(utf8.decode(data)) as Json;
    if (doc['version'] != 1 ||
        doc['id'] != envelope['id'] ||
        doc['expiresAt'] != envelope['expiresAt'] ||
        !['127.0.0.1', '::1'].contains(doc['host']) ||
        !['http', 'https'].contains(doc['protocol'])) {
      return null;
    }
    final invite = PreviewInvite(
      id: doc['id'],
      hostId: doc['hostId'],
      address: doc['address'],
      username: doc['username'],
      sshPort: doc['sshPort'],
      host: doc['host'],
      port: doc['port'],
      protocol: doc['protocol'],
      expiresAt: DateTime.fromMillisecondsSinceEpoch(
        doc['expiresAt'],
        isUtc: true,
      ),
    );
    if (invite.port < 1 ||
        invite.port > 65535 ||
        !invite.expiresAt.isAfter(now) ||
        invite.expiresAt.isAfter(now.add(const Duration(minutes: 31)))) {
      return null;
    }
    return invite;
  }
}

class SyncAccount {
  final String endpoint, username, device, _token;
  final Uint8List _key;
  final int revision;
  final Workspace base;
  final String workspaceId;

  SyncAccount._(
    this.endpoint,
    this.username,
    this.device,
    this._token,
    this._key,
    this.revision,
    this.base,
    this.workspaceId,
  );

  factory SyncAccount.restore(Json data) => SyncAccount._(
    syncEndpoint(data['endpoint']),
    data['username'],
    data['device'],
    data['token'],
    base64Decode(data['key']),
    data['revision'],
    Workspace(data['base']),
    data['workspaceId'] ?? '',
  );

  Json toMap() => {
    'endpoint': endpoint,
    'username': username,
    'device': device,
    'token': _token,
    'key': base64Encode(_key),
    'revision': revision,
    'base': base.document,
    'workspaceId': workspaceId,
  };

  static Future<SyncAccount> login({
    required String server,
    required String username,
    required String password,
    required String phrase,
    required String device,
    bool register = false,
  }) async {
    final endpoint = syncEndpoint(server);
    if (username.trim().isEmpty ||
        username.length > 100 ||
        password.isEmpty ||
        password.length > 1024) {
      throw const SyncError('请输入账号和密码。');
    }
    if (phrase.length < 12 || phrase.length > 1024 || phrase == password) {
      throw const SyncError('同步口令需为 12 至 1024 个字符，且不能与账号密码相同。');
    }
    if (!RegExp(r'^[ -~]{1,100}$').hasMatch(device.trim())) {
      throw const SyncError('设备名称需为 1 至 100 个英文字符、数字或符号。');
    }
    if (register && password.length < 12) {
      throw const SyncError('新账号密码至少 12 个字符。');
    }
    final session = await _request(
      endpoint,
      register ? '/v1/register' : '/v1/login',
      {'username': username.trim(), 'password': password},
      device: device.trim(),
    );
    final token = session?['token'];
    final workspaceId = session?['workspaceId'];
    if (session?['protocol'] != 2 ||
        session?['vault'] != true ||
        token is! String ||
        !RegExp(r'^[0-9a-f]{64}$').hasMatch(token) ||
        workspaceId is! String ||
        !RegExp(r'^[0-9a-f]{32}$').hasMatch(workspaceId)) {
      throw const SyncError('请升级到支持加密工作区的 Postern v2 同步服务。');
    }
    final key = await Isolate.run(() => _derive(phrase, workspaceId));
    return SyncAccount._(
      endpoint,
      username.trim(),
      device.trim(),
      token,
      key,
      0,
      Workspace(emptyWorkspace),
      workspaceId,
    );
  }

  Uint8List get _draftKey => SHA256Digest().process(
    Uint8List.fromList([..._key, ...utf8.encode('postern-host-drafts-v1')]),
  );
  String get recoveryId =>
      'postern.pending.${base64Url.encode(SHA256Digest().process(_draftKey))}';
  String encryptDraft(List<Json> changes) =>
      _seal({'version': 1, 'changes': changes}, _draftKey);
  List<Json> decryptDraft(String content) {
    try {
      final bytes = base64Decode(content);
      final data = jsonDecode(
        utf8.decode(
          _crypt(false, _draftKey, bytes.sublist(0, 12), bytes.sublist(12)),
        ),
      );
      if (data['version'] != 1) throw const FormatException();
      return List<Json>.from(data['changes']);
    } catch (_) {
      throw const SyncError('离线文件损坏或属于其他账号。');
    }
  }

  T _withKey<T>(String domain, T Function(Uint8List) action) {
    if (workspaceId.isEmpty) throw const SyncError('请先登录加密工作区。');
    final key = Uint8List.fromList(
      hash.Hmac(
        hash.sha256,
        _key,
      ).convert(utf8.encode('postern/$domain/v1/$workspaceId')).bytes,
    );
    try {
      return action(key);
    } finally {
      key.fillRange(0, key.length, 0);
    }
  }

  Json _unseal(String box, Uint8List key) {
    final bytes = base64Decode(box);
    final data = _crypt(false, key, bytes.sublist(0, 12), bytes.sublist(12));
    return jsonDecode(utf8.decode(data)) as Json;
  }

  Future<List<Json>> deviceNotes() async {
    if (workspaceId.isEmpty) throw const SyncError('请先登录加密工作区。');
    final response = await _request(endpoint, '/v2/handoffs', {
      'op': 'list',
    }, token: _token);
    if (response is! Json ||
        response['items'] is! List ||
        response['items'].length > 16) {
      throw const SyncError('同步服务返回的接力列表无效。');
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    return _withKey('handoff', (key) {
      final items = <Json>[];
      for (final row in response['items']) {
        try {
          if (row is! Json ||
              row['box'] is! String ||
              row['box'].length > 32768) {
            continue;
          }
          final note = readDeviceNote(_unseal(row['box'], key), row, now);
          if (note != null) items.add(note);
        } catch (_) {
          // Discard malformed or obsolete messages individually.
        }
      }
      return items;
    });
  }

  Future<void> sendDeviceNote(Host host, Json item) async {
    final saved = base.hosts[host.id];
    if (saved == null ||
        saved.endpoint != host.endpoint ||
        saved.mosh ||
        saved.proxy != null ||
        saved.proxyJumpId.isNotEmpty ||
        host.mosh ||
        host.proxy != null ||
        host.proxyJumpId.isNotEmpty) {
      throw const SyncError('请连接已同步的个人直连主机。');
    }
    if (!validDeviceItem(item)) throw const SyncError('请检查接力内容。命令草稿只支持单行。');
    final id = const Uuid().v4();
    final expiresAt = DateTime.now()
        .add(const Duration(minutes: 15))
        .millisecondsSinceEpoch;
    final box = _withKey(
      'handoff',
      (key) => _seal({
        'version': 1,
        'id': id,
        'expiresAt': expiresAt,
        'hostId': host.id,
        'address': host.address,
        'sshPort': host.port,
        'username': host.username,
        'item': item,
      }, key),
    );
    final result = await _request(endpoint, '/v2/handoffs', {
      'op': 'send',
      'id': id,
      'expiresAt': expiresAt,
      'box': box,
    }, token: _token);
    if (result is! Json || result['id'] != id) {
      throw const SyncError('同步服务未确认接力内容。');
    }
  }

  Future<({int revision, List<Json> items})> loadProjects() async {
    if (workspaceId.isEmpty) throw const SyncError('请先登录加密工作区。');
    final result = await _request(endpoint, '/v2/projects', {
      'op': 'load',
    }, token: _token);
    if (result is Json && result.length == 1 && result['revision'] == 0) {
      return (revision: 0, items: <Json>[]);
    }
    try {
      final revision = result['revision'] as int;
      final doc = _withKey('projects', (key) => _unseal(result['box'], key));
      final items = List<Json>.from(doc['items']);
      if (revision > 0 &&
          revision == doc['revision'] &&
          doc.length == 2 &&
          validProjects(items)) {
        return (revision: revision, items: items);
      }
    } catch (_) {
      // Do not surface decrypted project data in diagnostics.
    }
    throw const SyncError('同步口令有误或项目数据已损坏。未替换任何项目。');
  }

  Future<int> saveProjects(int revision, List<Json> items) async {
    if (revision < 0 || !validProjects(items)) {
      throw const SyncError('请检查项目内容和数量。');
    }
    final box = _withKey(
      'projects',
      (key) => _seal({'revision': revision + 1, 'items': items}, key),
    );
    if (box.length > 2 * 1024 * 1024) throw const SyncError('项目数据过大，请精简后重试。');
    final result = await _request(endpoint, '/v2/projects', {
      'op': 'save',
      'revision': revision,
      'box': box,
    }, token: _token);
    if (result is! Json || result['revision'] != revision + 1) {
      throw const SyncError('项目同步未确认，请重新加载。');
    }
    return revision + 1;
  }

  Future<List<PreviewInvite>> previewInvites() async {
    if (workspaceId.isEmpty) throw const SyncError('请先登录加密工作区。');
    final response = await _request(endpoint, '/v2/previews', {
      'op': 'list',
    }, token: _token);
    if (response is! Json ||
        response['items'] is! List ||
        response['items'].length > 16) {
      throw const SyncError('无法读取预览邀请，请升级同步服务。');
    }
    final key = Uint8List.fromList(
      hash.Hmac(
        hash.sha256,
        _key,
      ).convert(utf8.encode('postern/preview/v1/$workspaceId')).bytes,
    );
    final result = <PreviewInvite>[];
    final now = DateTime.now().toUtc();
    try {
      for (final entry in response['items']) {
        try {
          final invite = PreviewInvite._read(entry, key, now);
          if (invite != null) result.add(invite);
        } catch (_) {
          // A damaged or superseded invitation must not obscure other valid ones.
        }
      }
    } finally {
      key.fillRange(0, key.length, 0);
    }
    return result;
  }

  Future<void> logout() async {
    try {
      await _request(endpoint, '/v2/logout', {}, token: _token);
    } on Revoked {
      // Already gone on the server.
    }
  }

  Uint8List get teamSeed {
    if (workspaceId.isEmpty) throw const SyncError('请重新登录以登记团队公钥。');
    return Uint8List.fromList(
      hash.Hmac(
        hash.sha256,
        _key,
      ).convert(utf8.encode('postern/team/x25519/v1/$workspaceId')).bytes,
    );
  }

  Future<dynamic> team(Json body) =>
      _request(endpoint, '/v2/team', body, token: _token);
  Future<WebSocket> live() async {
    final url = Uri.parse('$endpoint/v2/live');
    return WebSocket.connect(
      url.replace(scheme: url.scheme == 'https' ? 'wss' : 'ws').toString(),
      headers: {'Authorization': 'Bearer $_token'},
      compression: CompressionOptions.compressionOff,
    ).timeout(const Duration(seconds: 10));
  }

  Future<SyncResult> sync(
    List<Host> local, {
    List<Json> edits = const [],
  }) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      final result = await _request(endpoint, '/v2/pull', {
        'revision': revision,
      }, token: _token);
      var remote = base;
      var head = revision;
      if (result != null) {
        final next = result['revision'];
        final doc = result['document'];
        if (next is! int ||
            next <= revision ||
            doc is! Json ||
            doc['vault'] is! String) {
          throw const SyncError('未收到有效的加密工作区。旧版数据请先在桌面端升级。');
        }
        head = next;
        final vault = doc['vault'] as String;
        remote = await Isolate.run(() => _open(vault, _key));
      }
      final hosts = mergeHosts(base, local, remote);
      final extra = applyEdits(hosts.workspace, edits);
      final merged = (
        workspace: extra.workspace,
        conflicts: hosts.conflicts + extra.conflicts,
        changed: hosts.changed || extra.changed,
      );
      if (merged.changed || head == 0) {
        final payload = await Isolate.run(
          () => _seal(merged.workspace.document, _key),
        );
        try {
          final ack = await _request(endpoint, '/v2/push', {
            'baseRevision': head == 0 ? null : head,
            'document': {...emptyWorkspace, 'vault': payload},
            'requestId': randomId(32),
          }, token: _token);
          final doc = ack?['document'];
          if (ack?['revision'] != head + 1 ||
              doc is! Json ||
              doc['vault'] != payload) {
            throw const SyncError('服务器未确认加密工作区，请重新同步。');
          }
          head++;
        } on _Conflict {
          continue;
        }
      }
      return (
        account: SyncAccount._(
          endpoint,
          username,
          device,
          _token,
          _key,
          head,
          merged.workspace,
          workspaceId,
        ),
        conflicts: merged.conflicts,
      );
    }
    throw const SyncError('其他设备正在更新工作区，请稍后重试。');
  }
}
