import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:pinenacl/tweetnacl.dart';
import 'package:pointycastle/export.dart'
    show GCMBlockCipher, AESEngine, KeyParameter, AEADParameters;
import 'package:uuid/uuid.dart';

import 'hosts.dart';
import 'sync.dart';
import 'workspace.dart';

String sealTeam(Uint8List key, String label, Object data) {
  final nonce = randomBytes(12);
  final aes = GCMBlockCipher(AESEngine())
    ..init(
      true,
      AEADParameters(KeyParameter(key), 128, nonce, utf8.encode(label)),
    );
  final output = aes.process(utf8.encode(jsonEncode(data))),
      n = output.length - 16;
  return base64Encode([
    ...nonce,
    ...output.sublist(n),
    ...output.sublist(0, n),
  ]);
}

dynamic openTeam(Uint8List key, String label, String box) {
  final bytes = base64Decode(box);
  final aes = GCMBlockCipher(AESEngine())
    ..init(
      false,
      AEADParameters(
        KeyParameter(key),
        128,
        bytes.sublist(0, 12),
        utf8.encode(label),
      ),
    );
  final data = Uint8List.fromList([
    ...bytes.sublist(28),
    ...bytes.sublist(12, 28),
  ]);
  return jsonDecode(utf8.decode(aes.process(data)));
}

// Preserve the desktop wire format and keep private host settings out of team snapshots.
Json teamAsset(Json input) {
  final name = (input['name'] as String).trim(),
      group = input['kind'] == 'snippet'
          ? input['group'] as String
          : (input['group'] as String).trim();
  if (name.isEmpty || name.length > 100 || group.length > 60) {
    throw const SyncError('名称限 1 至 100 个字符，分组限 60 个字符。');
  }
  final result = <String, dynamic>{
    'kind': input['kind'],
    'name': name,
    'group': group,
  };
  if (input['kind'] == 'snippet') {
    final command = input['command'];
    if (command is! String || command.isEmpty || command.length > 100000) {
      throw const SyncError('命令限 1 至 100000 个字符。');
    }
    return {...result, 'command': command};
  }
  final address = (input['address'] as String).trim(),
      user = (input['username'] as String).trim(),
      port = input['port'];
  if (input['kind'] != 'host' ||
      !RegExp(r'^[a-zA-Z0-9.:%_-]{1,253}$').hasMatch(address) ||
      user.isEmpty ||
      user.length > 100 ||
      RegExp(r'[\x00-\x1f\x7f-\x9f]').hasMatch(user) ||
      port is! int ||
      port < 1 ||
      port > 65535) {
    throw const SyncError('请检查主机名、端口和用户名。');
  }
  return {...result, 'address': address, 'port': port, 'username': user};
}

bool shareableIdentity(Json identity) {
  if ((identity['syncMode'] ?? 'full') != 'full') return false;
  final secret = identity['secret'];
  if (secret is! Json) return false;
  final key = switch (identity['kind']) {
    'password' => 'password',
    'key' => 'privateKey',
    _ => null,
  };
  return key != null &&
      secret[key] is String &&
      (secret[key] as String).isNotEmpty;
}

typedef TeamSnapshot = ({String team, int version, List<Json> items});

class TeamClient {
  final SyncAccount account;
  TeamClient(this.account);
  late final seed = account.teamSeed;
  late final me = TweetNaCl.crypto_scalarmult_base(
    Uint8List(32),
    seed,
  ).map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  Uint8List shared(String peer, String label) {
    final secret = TweetNaCl.crypto_scalarmult(
      Uint8List(32),
      seed,
      decodeHex(peer, 32),
    );
    if (secret.every((b) => b == 0)) throw const SyncError('团队公钥无效。');
    return Uint8List.fromList(
      Hmac(sha256, secret).convert(utf8.encode(label)).bytes,
    );
  }

  String wrap(String peer, String context, Object value) {
    final label = '$context:$me:$peer';
    return sealTeam(shared(peer, label), label, value);
  }

  dynamic read(Json envelope, String context) {
    final sender = envelope['sender'], label = '$context:$sender:$me';
    return openTeam(shared(sender, label), label, envelope['box']);
  }

  Future<List<Json>> list() async =>
      List<Json>.from(await account.team({'op': 'register', 'key': me}));
  void _decode(String team, Json row) {
    final asset = read(row['data'], '$team/${row["id"]}/asset');
    if (asset is! Json ||
        row['kind'] != asset['kind'] ||
        !sameJson(asset, teamAsset(asset))) {
      throw const SyncError('团队条目格式无效。');
    }
    row['asset'] = asset;
  }

  Future<Json> view(String team) async {
    final Json data = await account.team({'op': 'view', 'team': team});
    if (data['id'] != team) throw const SyncError('团队标识不匹配。');
    for (final row in data['items']) {
      _decode(team, row);
    }
    return data;
  }

  Json? _credential(String team, Json row) {
    if (row['secret'] == null) return null;
    final value = read(row['secret'], '$team/${row["id"]}/secret');
    if (row['kind'] != 'host' ||
        !sameJson(value['asset'], row['asset']) ||
        value['secret'] is! Json) {
      throw const SyncError('主机与凭据不匹配。');
    }
    return value['secret'];
  }

  Future<Json?> resolve(String team, Json item) async {
    final data = await view(team);
    final row = (data['items'] as List)
        .where((i) => i['id'] == item['id'])
        .firstOrNull;
    if (row == null || !sameJson(item['asset'], row['asset'])) {
      throw const SyncError('团队主机发生变化，请刷新。');
    }
    return _credential(team, row);
  }

  String _role(Json team) =>
      (team['members'] as List).singleWhere((m) => m['key'] == me)['role'];
  void _check(Json team, {bool ownerOnly = false}) {
    final role = _role(team);
    if (role != 'owner' && (ownerOnly || role != 'editor')) {
      throw const SyncError('无权执行此操作。');
    }
  }

  Json _change(Json team, String op) => {
    'op': op,
    'team': team['id'],
    'revision': team['revision'],
  };

  Json _encode(
    Json team,
    String id,
    Json input, {
    Json? previous,
    Json? identity,
    bool restoring = false,
  }) {
    final asset = teamAsset(input), prefix = '${team["id"]}/$id';
    if (previous != null && previous['kind'] != asset['kind']) {
      throw const SyncError('条目类型不匹配。');
    }
    _check(
      team,
      ownerOnly: restoring || identity != null || previous?['secret'] != null,
    );
    Json? secret = previous == null ? null : _credential(team['id'], previous);
    if (identity != null) {
      if (asset['kind'] != 'host' || !shareableIdentity(identity)) {
        throw const SyncError('请选择允许完整同步的密码或私钥。');
      }
      final source = identity['secret'];
      secret = identity['kind'] == 'password'
          ? {'password': source['password']}
          : {
              'privateKey': source['privateKey'],
              if (source['passphrase'] != null)
                'passphrase': source['passphrase'],
            };
    }
    final members = <String>{for (final m in team['members']) m['key']};
    final recipients = <String>{
      me,
      if (!restoring && previous != null)
        ...List<String>.from(previous['granted']),
    };
    if (!members.containsAll(recipients)) throw const SyncError('团队成员已变化，请刷新。');
    return {
      'id': id,
      'kind': asset['kind'],
      'data': {for (final k in members) k: wrap(k, '$prefix/asset', asset)},
      'secrets': {
        if (secret != null)
          for (final k in recipients)
            k: wrap(k, '$prefix/secret', {'asset': asset, 'secret': secret}),
      },
    };
  }

  Future<void> publish(Json team, Json asset, {Json? identity}) async {
    final row = _encode(team, const Uuid().v4(), asset, identity: identity);
    final secrets = row.remove('secrets');
    await account.team({
      ..._change(team, 'put'),
      ...row,
      if (identity != null) 'secret': secrets[me],
    });
  }

  Future<void> replace(
    Json team,
    Json item,
    Json asset, {
    Json? identity,
  }) async {
    final row = _encode(
      team,
      item['id'],
      asset,
      previous: item,
      identity: identity,
    );
    await account.team({..._change(team, 'replace'), 'row': row});
  }

  Future<void> remove(Json team, Json item) async {
    _check(team, ownerOnly: item['secret'] != null);
    await account.team({..._change(team, 'remove'), 'id': item['id']});
  }

  Future<void> grant(Json team, Json item, String member, bool enabled) async {
    _check(team, ownerOnly: true);
    final id = item['id'], prefix = '${team["id"]}/$id/secret';
    final secret = _credential(team['id'], item);
    if (secret == null ||
        member == me ||
        !(team['members'] as List).any((m) => m['key'] == member)) {
      throw const SyncError('凭据或成员不可用。');
    }
    await account.team({
      ..._change(team, 'grant'),
      'id': id,
      'key': member,
      'secret': enabled
          ? wrap(member, prefix, {'asset': item['asset'], 'secret': secret})
          : null,
    });
  }

  Future<TeamSnapshot> snapshot(Json team, int version) async {
    _check(team, ownerOnly: true);
    final String id = team['id'];
    final rows = List<Json>.from(
      await account.team({'op': 'snapshot', 'team': id, 'version': version}),
    );
    if (rows.length > 500 ||
        rows.map((r) => r['id']).toSet().length != rows.length) {
      throw const SyncError('版本内容无效。');
    }
    for (final row in rows) {
      _decode(id, row);
      _credential(id, row);
    }
    return (team: id, version: version, items: rows);
  }

  Future<void> restore(Json team, TeamSnapshot snapshot) async {
    _check(team, ownerOnly: true);
    if (team['id'] != snapshot.team) throw const SyncError('版本不属于此团队。');
    // Re-encrypt for today's members. Never reinstate previous grants.
    final rows = <Json>[];
    for (final item in snapshot.items) {
      rows.add(
        _encode(
          team,
          item['id'],
          item['asset'],
          previous: item,
          restoring: true,
        ),
      );
      if (rows.length % 10 == 0) await Future<void>.delayed(Duration.zero);
    }
    await account.team({
      ..._change(team, 'restore'),
      'version': snapshot.version,
      'items': rows,
    });
  }
}

class LiveLink {
  static final _active = <LiveLink>{};
  static int _generation = 0;
  static void stopAll() {
    _generation++;
    for (final link in _active.toList()) {
      link.stop();
    }
  }

  final int _startedIn = _generation;
  final TeamClient api;
  final String id, team, owner;
  final Uint8List key;
  final void Function(String data) receive;
  final void Function() changed;
  final void Function(String reason) ended;
  LiveLink(
    this.api,
    this.team,
    this.id,
    this.owner,
    this.key,
    this.receive,
    this.changed,
    this.ended,
  );
  bool get hosting => owner == api.me;
  bool get writable => hosting ? control == null : control == api.me;
  String? control, approved;
  WebSocket? _socket;
  Timer? _timer;
  int after = 0, failures = 0, cols = 80, rows = 24;
  int? epoch;
  bool busy = false, wake = false, stopped = false;
  String queue = '';
  Json? pending;
  int size = 0;
  final seen = <String>{};

  static Future<LiveLink> join(
    TeamClient api,
    Json room,
    void Function(String) receive,
    void Function() changed,
    void Function(String) ended,
  ) async {
    final generation = _generation;
    final id = room['id'], team = room['team'];
    final result = await api.account.team({
      'op': 'join',
      'team': team,
      'id': id,
    });
    if (generation != _generation) throw const SyncError('协作已停止。');
    final owner = result['info']['owner'];
    final key = api.read({
      'sender': owner,
      'box': result['invite'],
    }, 'room/$id');
    return LiveLink(
      api,
      team,
      id,
      owner,
      decodeHex(key, 32),
      receive,
      changed,
      ended,
    );
  }

  static Future<LiveLink> start(
    TeamClient api,
    Json team,
    List<String> guests,
    void Function(String) receive,
    void Function() changed,
    void Function(String) ended,
  ) async {
    final generation = _generation;
    final id = const Uuid().v4(), key = randomBytes(32);
    final secret = key.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
    await api.account.team({
      'op': 'start',
      'id': id,
      'team': team['id'],
      'revision': team['revision'],
      'name': '移动终端 ${id.substring(0, 6)}',
      'invites': {
        for (final guest in guests) guest: api.wrap(guest, 'room/$id', secret),
      },
      'cols': 80,
      'rows': 24,
    });
    final link = LiveLink(
      api,
      team['id'],
      id,
      api.me,
      key,
      receive,
      changed,
      ended,
    );
    if (generation != _generation) {
      link.stop();
      throw const SyncError('协作已停止。');
    }
    return link;
  }

  Future<void> handover(String? member) async {
    if (!hosting || stopped) return;
    final old = approved;
    approved = member;
    try {
      await api.account.team({
        'op': 'control',
        'team': team,
        'id': id,
        'key': member,
      });
      control = member;
      changed();
    } catch (_) {
      approved = old;
      rethrow;
    }
  }

  Future<void> connect() async {
    if (stopped) return;
    if (_startedIn != _generation) {
      stop();
      return;
    }
    _active.add(this);
    try {
      final socket = await api.account.live();
      if (stopped) {
        await socket.close();
        return;
      }
      _socket = socket;
      busy = false;
      socket.listen(
        (msg) {
          if (stopped || socket != _socket) return;
          try {
            _read(msg);
          } catch (_) {
            stop('协作消息验证失败');
          }
        },
        onError: (_) => retry(socket),
        onDone: () => retry(socket),
      );
      flush();
    } catch (_) {
      retry(null);
    }
  }

  void retry(WebSocket? socket) {
    if (stopped || socket != _socket) return;
    _socket = null;
    unawaited(socket?.close());
    _timer?.cancel();
    if (++failures > 12) {
      stop('协作连接超时，请核对原终端状态');
      return;
    }
    changed();
    _timer = Timer(
      Duration(milliseconds: (250 * (1 << failures)).clamp(500, 5000)),
      connect,
    );
  }

  void enqueue(String data) {
    if (stopped || (!hosting && !writable)) return;
    if (queue.length + data.length > 8000000) {
      stop('协作数据积压过多，请核对终端状态');
      return;
    }
    queue += data;
    flush();
  }

  void flush() {
    final socket = _socket;
    if (socket == null || stopped) return;
    if (busy) {
      wake = true;
      return;
    }
    _timer?.cancel();
    if (pending == null && queue.isNotEmpty && (hosting || epoch != null)) {
      size = queue.length.clamp(0, 16000);
      if (size < queue.length && queue.codeUnitAt(size - 1) >> 10 == 54) size--;
      final payload = {
        'id': const Uuid().v4(),
        'data': queue.substring(0, size),
      };
      pending = {
        'packet': payload['id'],
        'box': hosting
            ? sealTeam(key, 'output/$id', payload)
            : api.wrap(owner, 'input/$id', payload),
      };
    }
    busy = true;
    wake = false;
    socket.add(
      jsonEncode({
        'op': 'tick',
        'team': team,
        'id': id,
        'after': after,
        if (epoch != null) 'epoch': epoch,
        ...?pending,
        if (hosting) ...{
          'cols': cols.clamp(1, 500),
          'rows': rows.clamp(1, 300),
        },
      }),
    );
    _timer = Timer(const Duration(seconds: 8), () => retry(socket));
  }

  void _read(String data) {
    if (data == 'wake') {
      flush();
      return;
    }
    final reply = jsonDecode(data);
    _timer?.cancel();
    busy = false;
    if (reply['status'] == 429) {
      _timer = Timer(const Duration(milliseconds: 150), flush);
      return;
    }
    if (reply['status'] != null) {
      stop('会话结束或没有访问权限');
      return;
    }
    failures = 0;
    final result = reply['state'];
    if (pending != null && result['ack'] == pending!['packet']) {
      queue = queue.substring(size);
      pending = null;
    }
    if (!hosting && epoch != null && epoch != result['epoch']) {
      queue = '';
      pending = null;
    }
    epoch = result['epoch'];
    control = result['control'];
    if (!hosting) {
      cols = result['cols'];
      rows = result['rows'];
      if (result['gap'] == true) receive('\r\n[部分输出超出回放范围]\r\n');
    }
    changed();
    final List events = result['events'];
    for (final e in events) {
      if (e['seq'] <= after) continue;
      after = e['seq'];
      if (hosting && (e['from'] != approved || control != approved)) continue;
      final packet = hosting
          ? api.read({'sender': e['from'], 'box': e['box']}, 'input/$id')
          : openTeam(key, 'output/$id', e['box']);
      if (!seen.add(packet['id'])) continue;
      if (seen.length > 4096) seen.remove(seen.first);
      receive(packet['data']);
    }
    if (wake || queue.isNotEmpty || hosting && events.isNotEmpty) {
      flush();
    } else {
      _timer = Timer(const Duration(seconds: 4), flush);
    }
  }

  void stop([String reason = '协作已停止']) {
    if (stopped) return;
    stopped = true;
    _active.remove(this);
    _timer?.cancel();
    unawaited(_socket?.close());
    key.fillRange(0, key.length, 0);
    if (hosting) {
      unawaited(
        api.account.team({'op': 'stop', 'team': team, 'id': id}).catchError((
          _,
        ) {
          return null;
        }),
      );
    }
    ended(reason);
  }
}
