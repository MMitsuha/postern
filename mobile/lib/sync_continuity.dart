import 'workspace.dart';

// These limits are shared with the desktop's src/shared/continuity.ts. Reject
// extra fields so project sync never imports credentials or device settings.
bool _only(Json row, List<String> keys) =>
    row.length == keys.length && keys.every(row.containsKey);
bool _plain(dynamic value, int max) =>
    value is String &&
    value.trim().isNotEmpty &&
    value.length <= max &&
    !RegExp(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]').hasMatch(value);
bool _port(dynamic value) => value is int && value >= 1 && value <= 65535;
bool _target(Json row) =>
    _plain(row['hostId'], 100) &&
    _plain(row['username'], 100) &&
    _plain(row['address'], 253) &&
    RegExp(r'^[a-zA-Z0-9.:%_\-]+$').hasMatch(row['address']) &&
    _port(row['sshPort']);
bool _uuid(dynamic id) =>
    id is String &&
    RegExp(
      r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      caseSensitive: false,
    ).hasMatch(id);

bool inRemoteTrash(String path) =>
    path.toLowerCase().split(RegExp(r'[\\/]')).contains('.postern-trash');

bool validProjectDirectory(String path) =>
    path.isEmpty ||
    path == '/' ||
    (path.length <= 4096 &&
        !inRemoteTrash(path) &&
        path.startsWith('/') &&
        !RegExp(r'[\\\x00-\x1f\x7f-\x9f]').hasMatch(path) &&
        path
            .substring(1)
            .split('/')
            .every((s) => s.isNotEmpty && s != '.' && s != '..'));

bool validDeviceItem(Json item) {
  switch (item['kind']) {
    case 'file':
      final path = item['path'], line = item['line'];
      return _only(item, ['kind', 'path', 'line']) &&
          path is String &&
          path.length > 1 &&
          validProjectDirectory(path) &&
          line is int &&
          line >= 1 &&
          line <= 100000000;
    case 'tmux':
      return _only(item, ['kind', 'name']) &&
          item['name'] is String &&
          RegExp(r'^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$').hasMatch(item['name']);
    case 'command':
      return _only(item, ['kind', 'text']) && _plain(item['text'], 4096);
    default:
      return false;
  }
}

Json? readDeviceNote(Json data, Json envelope, int now) {
  final item = data['item'], expires = data['expiresAt'];
  if (!_only(data, [
        'version',
        'id',
        'expiresAt',
        'hostId',
        'address',
        'sshPort',
        'username',
        'item',
      ]) ||
      data['version'] != 1 ||
      !_target(data) ||
      !_uuid(data['id']) ||
      data['id'] != envelope['id'] ||
      expires is! int ||
      expires != envelope['expiresAt'] ||
      expires <= now ||
      expires > now + 960000 ||
      item is! Json ||
      !validDeviceItem(item)) {
    return null;
  }
  return {...data, ...item}
    ..remove('item')
    ..remove('version');
}

bool validProject(Json project) {
  final snippets = project['snippetIds'], entries = project['entries'];
  if (!_only(project, ['id', 'name', 'entries', 'snippetIds']) ||
      !_uuid(project['id']) ||
      !_plain(project['name'], 64) ||
      snippets is! List ||
      snippets.length > 100 ||
      !snippets.every((s) => _plain(s, 100)) ||
      snippets.toSet().length != snippets.length ||
      entries is! List ||
      entries.isEmpty ||
      entries.length > 20) {
    return false;
  }
  for (final row in entries) {
    if (row is! Json ||
        !_only(row, [
          'hostId',
          'address',
          'sshPort',
          'username',
          'cwd',
          'ports',
        ]) ||
        !_target(row) ||
        row['cwd'] is! String ||
        !validProjectDirectory(row['cwd'])) {
      return false;
    }
    final ports = row['ports'], unique = <String>{};
    if (ports is! List || ports.length > 16) return false;
    for (final port in ports) {
      if (port is! Json ||
          !_only(port, ['name', 'host', 'port', 'protocol']) ||
          !_plain(port['name'], 100) ||
          !['127.0.0.1', '::1'].contains(port['host']) ||
          !_port(port['port']) ||
          !['http', 'https'].contains(port['protocol']) ||
          !unique.add('${port['host']}:${port['port']}')) {
        return false;
      }
    }
  }
  return true;
}

bool validProjects(List<Json> items) =>
    items.length <= 40 &&
    items.every(validProject) &&
    items.map((e) => e['id']).toSet().length == items.length;
