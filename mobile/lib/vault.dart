import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'hosts.dart';
import 'sync.dart';
import 'workspace.dart';

typedef Login = ({String secret, String? keyText});
typedef Credential = ({String name, Login login});

class Vault {
  final FlutterSecureStorage storage;
  Vault([this.storage = const FlutterSecureStorage()]);
  static const _key = 'postern.hosts.v1';
  static const _syncKey = 'postern.sync.v2';
  SyncAccount? account;
  void Function()? onAccountClosed;
  List<Host> hosts = [];
  Map<String, String> pins = {};
  bool pending = false;
  List<Json> edits = [];
  List<Json> localIdentities = [];
  Map<String, String> localBindings = {};
  Workspace? get working =>
      account == null ? null : applyEdits(account!.base, edits).workspace;
  List<Json> items(String collection) {
    if (account == null) {
      return collection == 'identities' ? localIdentities : [];
    }
    return resources(working!, collection);
  }

  bool _syncing = false;
  Future<void> changeItem(String collection, String id, Json? next) async {
    if (_syncing) throw const SyncError('正在同步，请稍后重试。');
    if (account == null) {
      if (collection == 'binding') {
        localBindings = {...localBindings, id: next!['identityId']};
      } else if (collection == 'identities') {
        if (next == null && localBindings.containsValue(id)) {
          throw const SyncError('请先解除此身份的主机关联。');
        }
        localIdentities = [
          ...localIdentities.where((i) => i['id'] != id),
          ?next,
        ];
      } else {
        throw const SyncError('请先登录同步账号。');
      }
      await _write(null, hosts, pins);
      return;
    }
    final base = account!.base;
    final before = collection == 'binding'
        ? base.rows[id]
        : resources(
            base,
            collection,
          ).where((row) => row['id'] == id).firstOrNull;
    final changes = [
      ...edits.where((op) => op['id'] != id || op['collection'] != collection),
      if (next != null || before != null)
        <String, dynamic>{
          'collection': collection,
          'id': id,
          'before': before,
          'after': next,
        },
    ];
    if (applyEdits(base, changes).conflicts > 0) {
      throw const SyncError('条目已变化或仍被引用，无法更改。');
    }
    await _write(account, hosts, pins, dirty: true, operations: changes);
    await sync();
  }

  Future<void> load() async {
    final synced = await storage.read(key: _syncKey);
    final text = synced ?? await storage.read(key: _key);
    edits = [];
    localIdentities = [];
    localBindings = {};
    if (text == null) {
      hosts = [];
      pins = {};
      account = null;
      pending = false;
      return;
    }
    final doc = jsonDecode(text);
    final saved = [for (final data in doc['hosts']) Host.fromMap(data)];
    account = synced == null ? null : SyncAccount.restore(doc['account']);
    edits = List<Json>.from(doc['edits'] ?? []);
    localIdentities = List<Json>.from(doc['localIdentities'] ?? []);
    localBindings = Map<String, String>.from(doc['localBindings'] ?? {});
    pending = doc['pending'] == true;
    pins = Map<String, String>.from(doc['pins']);
    hosts = saved;
  }

  Future<void> save(List<Host> next, [Map<String, String>? trust]) => _write(
    account,
    next,
    trust ?? pins,
    dirty: account != null && (pending || trust == null),
  );

  Future<void> _write(
    SyncAccount? session,
    List<Host> next,
    Map<String, String> nextPins, {
    bool dirty = false,
    List<Json>? operations,
  }) async {
    final bindings = <String, String>{};
    if (session == null && localBindings.isNotEmpty) {
      final previous = {for (final h in hosts) h.id: h};
      for (final h in next) {
        final before = previous[h.id], identity = localBindings[h.id];
        if (identity != null &&
            identity.isNotEmpty &&
            before != null &&
            before.endpoint == h.endpoint &&
            before.proxyJumpId == h.proxyJumpId &&
            before.mosh == h.mosh &&
            sameJson(before.proxy, h.proxy)) {
          bindings[h.id] = identity;
        }
      }
    }
    await storage.write(
      key: session == null ? _key : _syncKey,
      value: jsonEncode({
        if (session != null) 'account': session.toMap(),
        if (session == null) 'localIdentities': localIdentities,
        if (session == null) 'localBindings': bindings,
        if (session != null && (operations ?? edits).isNotEmpty)
          'edits': operations ?? edits,
        if (dirty) 'pending': true,
        'hosts': next.map((h) => h.toMap()).toList(),
        'pins': nextPins,
      }),
    );
    if (operations != null) edits = operations;
    if (session == null) localBindings = bindings;
    account = session;
    pending = dirty;
    hosts = next;
    pins = nextPins;
  }

  Future<int> sync({SyncAccount? login, bool mergeLocal = false}) async {
    if (_syncing) throw const SyncError('同步正在进行。');
    final session = login ?? account!;
    _syncing = true;
    try {
      final result = await session.sync(
        login == null || mergeLocal ? hosts : [],
        edits: login == null ? edits : [],
      );
      final base = result.account.base;
      final trust = {...pins};
      // A desktop reset also requires a fresh verification on this phone.
      for (final key in {...session.base.pins.keys, ...base.pins.keys}) {
        if (session.base.pins[key] != base.pins[key] &&
            (base.pins[key] ?? '').isEmpty) {
          trust.remove(key.toLowerCase());
        }
      }
      if (result.conflicts > 0 && pending) await archive();
      await _write(
        result.account,
        base.hosts.values.toList(),
        trust,
        operations: [],
      );
      localIdentities = [];
      localBindings = {};
      return result.conflicts;
    } on Revoked {
      if (login == null) {
        try {
          await archive();
        } finally {
          await _forget();
        }
      }
      rethrow;
    } catch (_) {
      if (login != null) {
        try {
          await login.logout();
        } on SyncError {
          // The failed sign-in is never stored locally.
        }
      }
      rethrow;
    } finally {
      _syncing = false;
    }
  }

  List<Json> get changes {
    final base = account?.base.hosts;
    if (base == null) return [];
    final local = {for (final h in hosts) h.id: h};
    return [
      ...edits,
      for (final id in {...base.keys, ...local.keys})
        if (!sameJson(base[id]?.toMap(), local[id]?.toMap()))
          {'before': base[id]?.toMap(), 'after': local[id]?.toMap()},
    ];
  }

  String describeChanges(List<Json> rows) => rows
      .map((r) {
        final op = r['before'] == null
            ? '新增'
            : r['after'] == null
            ? '删除'
            : '修改';
        return '$op · ${r["collection"] ?? "主机"} · ${(r['after'] ?? r['before'])['name'] ?? r['id']}';
      })
      .join('\n');
  String exportDraft() => account!.encryptDraft(changes);
  Future<String?> archived() async =>
      account == null ? null : await storage.read(key: account!.recoveryId);
  Future<void> archive() async {
    if (!pending || account == null || changes.isEmpty) return;
    final key = account!.recoveryId;
    final old = await storage.read(key: key);
    final list = old == null ? <String>[] : List<String>.from(jsonDecode(old));
    list.add(exportDraft());
    await storage.write(key: key, value: jsonEncode(list));
  }

  Future<void> restoreDraft(String content) async {
    if (pending) throw const SyncError('请先同步当前待上传修改。');
    final rows = account!.decryptDraft(content);
    final result = {for (final h in hosts) h.id: h};
    final operations = rows.where((r) => r.containsKey('collection')).toList();
    if (applyEdits(account!.base, operations).conflicts > 0) {
      throw const SyncError('离线条目存在冲突，已保留副本。');
    }
    for (final row in rows.where((r) => !r.containsKey('collection'))) {
      final before = row['before'], after = row['after'];
      final id = (before ?? after)['id'] as String;
      final current = result[id]?.toMap();
      if (sameJson(current, after)) continue;
      if (!sameJson(current, before) ||
          (before == null && account!.base.rows.containsKey(id))) {
        throw const SyncError('远端内容已经改变，未覆盖任何主机。离线副本仍可保留。');
      }
      if (after == null) {
        if (account!.base.referenced.contains(id)) {
          throw const SyncError('此主机仍被引用，无法删除。');
        }
        result.remove(id);
      } else {
        final next = Host.fromMap(after);
        if (next.id != id ||
            (next.proxyJumpId != (result[id]?.proxyJumpId ?? '')) ||
            (account!.base.locksTarget(id) &&
                next.endpoint != result[id]?.endpoint)) {
          throw const SyncError('主机连接配置已锁定，请在桌面端检查。');
        }
        result[id] = next;
      }
    }
    await _write(
      account,
      result.values.toList(),
      pins,
      dirty: true,
      operations: operations,
    );
    final existing = await archived();
    if (existing != null) {
      final list = List<String>.from(jsonDecode(existing))..remove(content);
      await storage.write(
        key: account!.recoveryId,
        value: list.isEmpty ? null : jsonEncode(list),
      );
    }
  }

  Future<void> revoke() async {
    try {
      await archive();
    } finally {
      await _forget();
    }
  }

  Future<void> _forget() async {
    await storage.write(key: _syncKey, value: null);
    account = null;
    hosts = [];
    pins = {};
    edits = [];
    pending = false;
    onAccountClosed?.call();
    await load();
  }

  Future<void> logout({bool discard = false}) async {
    if (!discard) await archive();
    try {
      await account?.logout();
    } finally {
      await _forget();
    }
  }

  List<Host> route(Host host) {
    final chain = [host];
    final saved = {for (final h in hosts) h.id: h};
    while (chain.first.proxyJumpId.isNotEmpty) {
      final hop = saved[chain.first.proxyJumpId];
      if (hop == null || chain.length >= 6 || chain.contains(hop)) {
        throw const SyncError('无法解析跳板链，请在桌面端检查路线。');
      }
      chain.insert(0, hop);
    }
    return chain;
  }

  Credential? credential(Host host) {
    final base = working;
    if (base == null) {
      return loginFor(
        localIdentities
            .where((i) => i['id'] == localBindings[host.id])
            .firstOrNull,
      );
    }
    final before = base.hosts[host.id];
    if (before == null ||
        before.endpoint != host.endpoint ||
        before.mosh != host.mosh ||
        !sameJson(before.proxy, host.proxy) ||
        before.proxyJumpId != host.proxyJumpId) {
      return null;
    }
    return loginFor(base.identities[base.rows[host.id]?['identityId']]);
  }

  Credential? loginFor(Json? identity) {
    if (identity == null ||
        identity['syncMode'] == 'metadata' ||
        identity['kind'] == 'agent') {
      return null;
    }
    final secret = identity['secret'];
    if (secret is! Json ||
        (identity['kind'] == 'password' && secret['password'] is! String) ||
        (identity['kind'] == 'key' && secret['privateKey'] is! String)) {
      return null;
    }
    final Login? login = switch (identity['kind']) {
      'password' => (secret: secret['password'] as String, keyText: null),
      'key' => (
        secret: (secret['passphrase'] ?? '') as String,
        keyText: secret['privateKey'] as String,
      ),
      _ => null,
    };
    return login == null
        ? null
        : (name: identity['name'] as String, login: login);
  }

  bool allowsPin(Host host, String actual) {
    final trusted = account?.base.pins;
    if (trusted == null) return true;
    return trusted.entries
        .where((e) => e.key.toLowerCase() == host.pinKey)
        .every((e) => e.value.isEmpty || e.value.split('\n').contains(actual));
  }
}
