import 'dart:convert';

import 'package:collection/collection.dart';

import 'hosts.dart';

const _deep = DeepCollectionEquality();
bool sameJson(Object? a, Object? b) => _deep.equals(a, b);

typedef Json = Map<String, dynamic>;

class SyncError implements Exception {
  final String message;
  const SyncError(this.message);
}

class Revoked extends SyncError {
  const Revoked() : super('登录已失效或设备已被撤销，请重新登录。');
}

// This is also the neutral outer document expected by syncDocumentSchema.
const emptyWorkspace = <String, dynamic>{
  'hosts': [],
  'identities': [],
  'snippets': [],
  'knownHosts': <String, String>{},
  'cloud': {'endpoint': '', 'username': '', 'password': '', 'lastBackup': ''},
  'settings': {
    'appearance': 'system',
    'uiFontFamily': 'system',
    'terminalTheme': 'obsidian',
    'terminalColors': null,
    'fontSize': 14,
    'cursorStyle': 'bar',
    'keepaliveInterval': 30,
    'confirmClose': true,
    'fontFamily': 'plex',
    'lineHeight': 1.65,
    'scrollback': 10000,
    'copyOnSelect': false,
    'pasteConfirm': true,
    'terminalBell': false,
    'rightClickAction': 'menu',
  },
};

class Workspace {
  final Json document;
  late final Map<String, Json> rows, identities;
  final Map<String, Host> hosts = {};
  final Set<String> referenced = {};
  late final Map<String, String> pins;

  Workspace(this.document) {
    Map<String, Json> index(String name, int limit) {
      final list = document[name] as List;
      if (list.length > limit) throw const FormatException();
      final map = <String, Json>{};
      for (final row in list.cast<Json>()) {
        final id = row['id'] as String;
        if (id.isEmpty || id.length > 100 || map.containsKey(id)) {
          throw const FormatException();
        }
        map[id] = row;
      }
      return map;
    }

    if (document.containsKey('vault') ||
        document['settings'] is! Json ||
        document['cloud'] is! Json ||
        document['snippets'] is! List) {
      throw const FormatException();
    }
    pins = Map<String, String>.from(document['knownHosts']);
    rows = index('hosts', 5000);
    identities = index('identities', 1000);
    for (final group in document['groups'] ?? []) {
      if ((group['proxyJumpId'] ?? '') != '') {
        referenced.add(group['proxyJumpId']);
      }
    }
    for (final rule in document['tunnels'] ?? []) {
      referenced.add(rule['hostId']);
    }
    for (final row in rows.values) {
      final jump = row['proxyJumpId'] ?? '';
      if (jump != '') referenced.add(jump);
      if (row['identityId'] != '' &&
          !identities.containsKey(row['identityId'])) {
        throw const FormatException();
      }
      try {
        final host = Host.fromMap(row);
        hosts[host.id] = host;
      } on FormatException {
        // Unsupported and review-blocked rows remain only in the full document.
      }
    }
    if (!rows.keys.toSet().containsAll(referenced)) {
      throw const FormatException();
    }
    hosts.removeWhere((_, h) {
      var current = h;
      for (var depth = 1; current.proxyJumpId.isNotEmpty; depth++) {
        final hop = hosts[current.proxyJumpId];
        if (depth >= 6 || hop == null) return true;
        current = hop;
      }
      return false;
    });
  }

  bool locksTarget(String id) {
    final row = rows[id];
    return referenced.contains(id) ||
        (row != null &&
            (row['inherit'] != null ||
                row['identityId'] != '' ||
                (row['proxyJumpId'] ?? '') != '' ||
                (row['startupCommand'] ?? '') != '' ||
                row['agentForward'] == true));
  }
}

// Resource edits carry their original value. Rebase on a fresh server document
// after every conflict, retaining fields only the desktop client understands.
List<Json> resources(Workspace workspace, String collection) =>
    List<Json>.from(workspace.document[collection] ?? const []);

Merged applyEdits(Workspace remote, List<Json> edits) {
  if (edits.isEmpty) return (workspace: remote, conflicts: 0, changed: false);
  final doc = {...remote.document};
  var conflicts = 0, changed = false;
  for (final e in edits) {
    final String key = e['collection'], id = e['id'];
    final Json? before = e['before'], after = e['after'];
    if (!['snippets', 'tunnels', 'identities', 'binding'].contains(key)) {
      throw const SyncError('工作区操作无效。');
    }
    if (key == 'binding') {
      final hosts = List<Json>.from(doc['hosts']);
      final index = hosts.indexWhere((h) => h['id'] == id);
      if (index < 0) {
        conflicts++;
        continue;
      }
      final h = hosts[index];
      if (h['identityId'] == after?['identityId']) continue;
      if (h['identityId'] != before?['identityId'] ||
          h['address'] != before?['address'] ||
          h['port'] != before?['port'] ||
          h['username'] != before?['username'] ||
          h['proxyJumpId'] != before?['proxyJumpId'] ||
          !sameJson(h['proxy'], before?['proxy']) ||
          h['transport'] != before?['transport'] ||
          (h['inherit'] as List? ?? []).contains('identityId') ||
          (after?['identityId'] != '' &&
              !(doc['identities'] as List).any(
                (i) => i['id'] == after?['identityId'],
              ))) {
        conflicts++;
        continue;
      }
      hosts[index] = {...h, 'identityId': after!['identityId']};
      doc['hosts'] = hosts;
      changed = true;
      continue;
    }
    final list = List<Json>.from(doc[key] ?? const []);
    final index = list.indexWhere((i) => i['id'] == id);
    final current = index < 0 ? null : list[index];
    if (sameJson(current, after)) continue;
    if (!sameJson(current, before)) {
      conflicts++;
      continue;
    }
    if (after == null) {
      if (key == 'identities' &&
          [
            ...doc['hosts'],
            ...?doc['groups'],
          ].any((h) => h['identityId'] == id)) {
        conflicts++;
        continue;
      }
      if (index >= 0) list.removeAt(index);
    } else {
      if (key == 'tunnels' &&
          !(doc['hosts'] as List).any((h) => h['id'] == after['hostId'])) {
        conflicts++;
        continue;
      }
      if (after['id'] != id ||
          (after['name'] as String).trim().isEmpty ||
          after['name'].length > 100) {
        throw const SyncError('名称须为 1 至 100 个字符。');
      }
      if (key == 'snippets' &&
          (after['group'].length > 60 ||
              after['command'].isEmpty ||
              after['command'].length > 100000)) {
        throw const SyncError('分组限 60 个字符，命令须为 1 至 100000 个字符。');
      }
      if (key == 'identities') {
        final secret = after['secret'];
        if (after['syncMode'] == 'local' ||
            after['username'].length > 100 ||
            after['publicKey'].length > 20000 ||
            secret is! Json ||
            (after['kind'] == 'password'
                ? (secret['password'] ?? '').isEmpty
                : (secret['privateKey'] ?? '').isEmpty) ||
            (secret['password'] ?? '').length > 10000 ||
            (secret['privateKey'] ?? '').length > 100000 ||
            (secret['passphrase'] ?? '').length > 10000) {
          throw const SyncError('身份信息或凭据无效，请检查长度和类型。');
        }
      }
      if (index < 0) {
        list.add(after);
      } else {
        list[index] = after;
      }
    }
    if (list.length > (key == 'identities' ? 1000 : 2000)) {
      throw const SyncError('已达到工作区条目数量限制。');
    }
    doc[key] = list;
    changed = true;
  }
  return (workspace: Workspace(doc), conflicts: conflicts, changed: changed);
}

typedef Merged = ({Workspace workspace, int conflicts, bool changed});

bool _sameTarget(Host a, Host b) =>
    a.address == b.address &&
    a.port == b.port &&
    a.username == b.username &&
    a.mosh == b.mosh &&
    sameJson(a.proxy, b.proxy);

// Only the projection in base.hosts was ever editable on this device. Always
// patch the latest full document, never rebuild it from the visible list.
Merged mergeHosts(Workspace base, List<Host> local, Workspace remote) {
  final edits = {for (final h in local) h.id: h};
  final rows = {
    for (final r in remote.rows.entries) r.key: {...r.value},
  };
  var conflicts = 0;
  var changed = false;
  for (final before in base.hosts.values) {
    final id = before.id;
    final left = edits.remove(id);
    final right = remote.hosts[id];
    if (right == null) {
      if (left != null && !sameJson(left.toMap(), before.toMap())) {
        conflicts++;
      }
      continue;
    }
    final row = rows[id]!;
    if (left == null) {
      if (remote.referenced.contains(id) || !sameJson(row, base.rows[id])) {
        conflicts++;
      } else {
        rows.remove(id);
        changed = true;
      }
      continue;
    }
    final patch = <String, dynamic>{};
    final prior = before.toMap(), mine = left.toMap(), theirs = right.toMap();
    for (final field in ['name', 'group', 'favorite']) {
      if (mine[field] == prior[field] || mine[field] == theirs[field]) continue;
      if ((field == 'group' && row['inherit'] != null) ||
          theirs[field] != prior[field]) {
        conflicts++;
      } else {
        patch[field] = mine[field];
      }
    }
    if (jsonEncode(left.tags) != jsonEncode(before.tags) &&
        jsonEncode(left.tags) != jsonEncode(right.tags)) {
      if (jsonEncode(right.tags) != jsonEncode(before.tags)) {
        conflicts++;
      } else {
        patch['tags'] = left.tags;
      }
    }
    if (!_sameTarget(before, left) && !_sameTarget(left, right)) {
      if (base.locksTarget(id) ||
          remote.locksTarget(id) ||
          !_sameTarget(before, right)) {
        conflicts++;
      } else {
        for (final field in ['transport', 'proxy']) {
          if (mine[field] != null) {
            patch[field] = mine[field];
          } else {
            row.remove(field);
          }
        }
        for (final field in ['address', 'port', 'username']) {
          patch[field] = mine[field];
        }
      }
    }
    if (patch.isNotEmpty) {
      rows[id] = {...row, ...patch};
      changed = true;
    }
  }
  final existing = {
    for (final row in remote.rows.values)
      jsonEncode([
        row['address'].toString().toLowerCase(),
        row['port'],
        row['username'],
      ]),
  };
  for (final host in edits.values) {
    if (host.proxyJumpId.isNotEmpty ||
        base.rows.containsKey(host.id) ||
        rows.containsKey(host.id) ||
        !existing.add(host.key)) {
      conflicts++;
      continue;
    }
    rows[host.id] = {
      ...host.toMap(),
      'identityId': '',
      'note': '',
      'startupCommand': '',
      'agentForward': false,
    };
    changed = true;
  }
  if (rows.length > 5000) throw const SyncError('合并后超过 5000 台主机，请减少主机数量。');
  if (rows.values.any((row) => (row['name'] as String).length > 100)) {
    throw const SyncError('请将主机名称缩短到 100 个字符以内。');
  }
  return (
    workspace: changed
        ? Workspace({...remote.document, 'hosts': rows.values.toList()})
        : remote,
    conflicts: conflicts,
    changed: changed,
  );
}
