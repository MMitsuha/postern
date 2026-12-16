import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart' show mapEquals;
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
  Future<Json> view(String team) async {
    final Json data = await account.team({'op': 'view', 'team': team});
    for (final row in data['items']) {
      row['asset'] = read(row['data'], '$team/${row["id"]}/asset');
    }
    return data;
  }

  Future<Json?> resolve(String team, Json item) async {
    final id = item['id'];
    final data = await view(team);
    final row = (data['items'] as List).where((i) => i['id'] == id).firstOrNull;
    if (row == null ||
        !mapEquals<String, dynamic>(item['asset'], row['asset'])) {
      throw const SyncError('团队主机发生变化，请刷新。');
    }
    if (row['secret'] == null) return null;
    final value = read(row['secret'], '$team/$id/secret');
    if (!mapEquals<String, dynamic>(value['asset'], row['asset'])) {
      throw const SyncError('主机与凭据不匹配。');
    }
    return value['secret'];
  }

  Future<void> publish(Json team, Json asset) async {
    final id = const Uuid().v4();
    final items = <String, String>{
      for (final m in team['members'])
        m['key']: wrap(m['key'], '${team["id"]}/$id/asset', asset),
    };
    await account.team({
      'op': 'put',
      'team': team['id'],
      'revision': team['revision'],
      'id': id,
      'kind': asset['kind'],
      'data': items,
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
