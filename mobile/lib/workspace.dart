import 'dart:convert';

import 'hosts.dart';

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
    'uiFontFamily': 'system',
    'terminalTheme': 'paper',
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

typedef Merged = ({Workspace workspace, int conflicts, bool changed});

bool _sameTarget(Host a, Host b) =>
    a.address == b.address && a.port == b.port && a.username == b.username;

// Only the projection in base.hosts was ever editable on this device. Always
// patch the latest full document, never rebuild it from the visible list.
Merged mergeHosts(Workspace base, List<Host> local, Workspace remote) {
  final edits = {for (final h in local) h.id: h};
  final rows = {...remote.rows};
  var conflicts = 0;
  var changed = false;
  for (final before in base.hosts.values) {
    final id = before.id;
    final left = edits.remove(id);
    final right = remote.hosts[id];
    if (right == null) {
      if (left != null &&
          jsonEncode(left.toMap()) != jsonEncode(before.toMap())) {
        conflicts++;
      }
      continue;
    }
    final row = rows[id]!;
    if (left == null) {
      if (remote.referenced.contains(id) ||
          jsonEncode(row) != jsonEncode(base.rows[id])) {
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
