import 'dart:async';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:postern/connection.dart';
import 'package:postern/hosts.dart';
import 'package:postern/preview_inbox.dart';
import 'package:postern/preview_session.dart';
import 'package:postern/session_tools.dart';
import 'package:postern/sync.dart';
import 'package:postern/vault.dart';
import 'package:postern/workspace.dart';

final _host = Host.fromMap({
  'id': 'saved',
  'address': 'demo.test',
  'username': 'ops',
});

PreviewInvite _invite({
  String id = 'web',
  int port = 5173,
  String hostId = 'saved',
  bool expired = false,
}) => PreviewInvite(
  id: id,
  hostId: hostId,
  address: _host.address,
  username: _host.username,
  sshPort: _host.port,
  host: '127.0.0.1',
  port: port,
  protocol: 'http',
  expiresAt: DateTime.now().add(Duration(minutes: expired ? -1 : 5)),
);

class _Account extends Fake implements SyncAccount {
  @override
  String get endpoint => 'https://sync.test';
  @override
  String get username => 'tester';
  @override
  String get workspaceId => 'workspace';
  @override
  final base = Workspace({
    ...emptyWorkspace,
    'hosts': [
      {..._host.toMap(), 'identityId': ''},
    ],
  });
  var calls = 0;
  List<PreviewInvite> items = [_invite()];
  @override
  Future<List<PreviewInvite>> previewInvites() async {
    calls++;
    return items;
  }
}

class _Session extends Fake implements PreviewSession {
  @override
  final Uri service;
  @override
  final DateTime expiresAt;
  final _closed = Completer<void>();
  _Session(this.service, this.expiresAt);
  @override
  Future<void> get done => _closed.future;
  @override
  bool get active => !_closed.isCompleted;
  @override
  void stop() {
    if (active) _closed.complete();
  }
}

class _Connection extends Connection {
  bool connected = true;
  _Session? session;
  @override
  bool directSession(Host host) => connected && host == _host;
  @override
  Future<PreviewSession> startPreview(
    Host host,
    Uri service,
    DateTime expiresAt,
    bool Function() current,
  ) async {
    expect(current(), isTrue);
    expect(host, _host);
    return session = _Session(service, expiresAt);
  }
}

void main() {
  late Vault vault;
  late _Account account;
  late _Connection connection;
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    account = _Account();
    vault = Vault()
      ..account = account
      ..hosts = [_host];
    connection = _Connection();
  });

  Future<void> tap(WidgetTester tester, String label) async {
    await tester.tap(find.text(label));
    await tester.pumpAndSettle();
  }

  Future<void> openTools(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(home: SessionTools(connection, vault, _host, personal: true)),
    );
    await tester.pumpAndSettle();
    await tap(tester, '端口转发');
    expect(account.calls, 0);
    await tap(tester, '接收电脑预览');
  }

  test(
    'requires the saved personal host and unchanged synced direct route',
    () {
      PreviewInbox? inbox({bool personal = true}) =>
          PreviewInbox.forSession(vault, _host, connection, personal: personal);
      expect(inbox(), isNotNull);
      expect(inbox(personal: false), isNull);
      connection.connected = false;
      expect(inbox(), isNull);
      connection.connected = true;
      vault.hosts = [];
      expect(inbox(), isNull);
      vault.hosts = [
        Host.fromMap({..._host.toMap(), 'proxyJumpId': 'jump'}),
      ];
      expect(inbox(), isNull);
      vault.hosts = [_host];
      account.base.hosts[_host.id] = Host.fromMap({
        ..._host.toMap(),
        'port': 2222,
      });
      expect(inbox(), isNull);
      vault.account = null;
      expect(inbox(), isNull);
    },
  );

  testWidgets('cancel, lock and withdrawn invitations never start forwarding', (
    tester,
  ) async {
    account.items = [
      _invite(),
      _invite(hostId: 'another'),
      _invite(expired: true),
    ];
    await openTools(tester);
    expect(find.textContaining('ops@demo.test:22'), findsOneWidget);
    expect(find.textContaining('http://127.0.0.1:5173'), findsOneWidget);
    await tap(tester, '取消');
    expect(account.calls, 1);
    expect(connection.session, isNull);
    await tap(tester, '接收电脑预览');
    PreviewSession.stopAll();
    await tap(tester, '打开预览');
    expect(account.calls, 2);
    expect(connection.session, isNull);
    await tap(tester, '接收电脑预览');
    account.items.clear();
    await tap(tester, '打开预览');
    expect(account.calls, 4);
    expect(connection.session, isNull);
    expect(find.textContaining('请重新接收'), findsOneWidget);
  });

  testWidgets('switching accounts during confirmation invalidates the action', (
    tester,
  ) async {
    await openTools(tester);
    vault.account = _Account();
    await tap(tester, '打开预览');
    expect(account.calls, 1);
    expect(connection.session, isNull);
  });

  testWidgets(
    'selecting a port confirms and refreshes it, missing WebView stops forwarding',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      account.items.add(_invite(id: 'second', port: 8080));
      await openTools(tester);
      await tester.tap(find.textContaining('127.0.0.1:8080'));
      await tester.pumpAndSettle();
      expect(connection.session, isNull);
      await tap(tester, '打开预览');
      expect(account.calls, 2);
      expect(connection.session?.service.port, 8080);
      expect(connection.session?.active, isFalse);
      expect(find.textContaining('无法打开系统网页组件'), findsOneWidget);
    },
  );
}
