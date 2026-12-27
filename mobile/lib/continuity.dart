import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'connection.dart';
import 'hosts.dart';
import 'sync.dart';
import 'vault.dart';
import 'workspace.dart';

Json hostRef(Host host) => {
  'hostId': host.id,
  'address': host.address,
  'sshPort': host.port,
  'username': host.username,
};

bool matchesHost(Host host, Json ref) =>
    host.id == ref['hostId'] &&
    host.address == ref['address'] &&
    host.port == ref['sshPort'] &&
    host.username == ref['username'] &&
    !host.mosh &&
    host.proxy == null &&
    host.proxyJumpId.isEmpty;

bool syncedDirectHost(SyncAccount account, Host local) {
  final row = account.base.rows[local.id];
  final synced = account.base.hosts[local.id];
  return row != null &&
      !row.containsKey('temporary') &&
      !row.containsKey('team') &&
      synced != null &&
      matchesHost(synced, hostRef(local)) &&
      matchesHost(local, hostRef(synced));
}

// The local projection may include offline edits. Match both it and the
// last synced workspace, never just the display name or address.
Host? savedHost(Vault vault, SyncAccount account, Json ref) {
  if (!identical(vault.account, account) || account.workspaceId.isEmpty) {
    return null;
  }
  final host = vault.hosts.where((h) => h.id == ref['hostId']).firstOrNull;
  return host != null &&
          matchesHost(host, ref) &&
          syncedDirectHost(account, host)
      ? host
      : null;
}

class SessionAccess {
  final Vault vault;
  final Host host;
  final Connection connection;
  final SyncAccount account;
  final bool Function() _personal;

  SessionAccess._(
    this.vault,
    this.host,
    this.connection,
    this.account,
    this._personal,
  );

  static SessionAccess? forSession(
    Vault vault,
    Host host,
    Connection? connection,
    bool Function() personal,
  ) {
    final account = vault.account;
    if (account == null || connection == null) return null;
    final session = SessionAccess._(vault, host, connection, account, personal);
    return session.available ? session : null;
  }

  bool get available =>
      _personal() &&
      connection.directSession(host) &&
      savedHost(vault, account, hostRef(host)) != null;
}

// A lock or a trip to the background invalidates existing confirmations,
// even after the foreground route becomes visible again.
class AccountAction {
  final BuildContext _context;
  final Vault _vault;
  final SyncAccount _account;
  final SessionAccess? session;
  final ForegroundAction foreground;
  final ModalRoute<Object?>? _route;

  AccountAction(
    BuildContext context,
    this._vault,
    this._account, {
    this.session,
  }) : _context = context,
       foreground = ForegroundAction(context),
       _route = ModalRoute.of(context);

  bool get active =>
      _context.mounted &&
      foreground.active &&
      identical(_vault.account, _account) &&
      (session?.available ?? true);

  void check() {
    if (!active || _route?.isCurrent != true) {
      throw const SyncError('账号、主机或连接已变化，请重新打开。');
    }
  }
}

String entryEndpoint(Json entry) {
  final address = entry['address'] as String;
  return '${entry["username"]}@${address.contains(":") ? "[$address]" : address}:${entry["sshPort"]}';
}

String portLabel(Json port) =>
    '${port["protocol"]}://${port["host"] == "::1" ? "[::1]" : port["host"]}:${port["port"]}';

Map<String, Json> projectSnippets(Vault vault) {
  final account = vault.account;
  if (account == null) return {};
  final synced = {
    for (final item in resources(account.base, 'snippets')) item['id']: item,
  };
  return {
    for (final item in vault.items('snippets'))
      if (sameJson(item, synced[item['id']])) item['id']: item,
  };
}
