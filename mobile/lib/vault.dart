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
  List<Host> hosts = [];
  Map<String, String> pins = {};
  bool pending = false;

  Future<void> load() async {
    final synced = await storage.read(key: _syncKey);
    final text = synced ?? await storage.read(key: _key);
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
  }) async {
    await storage.write(
      key: session == null ? _key : _syncKey,
      value: jsonEncode({
        if (session != null) 'account': session.toMap(),
        if (dirty) 'pending': true,
        'hosts': next.map((h) => h.toMap()).toList(),
        'pins': nextPins,
      }),
    );
    account = session;
    pending = dirty;
    hosts = next;
    pins = nextPins;
  }

  Future<int> sync({SyncAccount? login, bool mergeLocal = false}) async {
    final session = login ?? account!;
    try {
      final result = await session.sync(
        login == null || mergeLocal ? hosts : [],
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
      await _write(result.account, base.hosts.values.toList(), trust);
      return result.conflicts;
    } on Revoked {
      if (login == null) await _forget();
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
    }
  }

  Future<void> _forget() async {
    await storage.write(key: _syncKey, value: null);
    account = null;
    hosts = [];
    pins = {};
    await load();
  }

  Future<void> logout() async {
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
    final base = account?.base;
    if (base == null) return null;
    final before = base.hosts[host.id];
    if (before == null ||
        before.endpoint != host.endpoint ||
        before.proxyJumpId != host.proxyJumpId) {
      return null;
    }
    final identity = base.identities[base.rows[host.id]?['identityId']];
    if (identity == null) return null;
    final secret = identity['secret'];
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
