import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
import 'package:postern/hosts.dart';
import 'package:postern/sync.dart';
import 'package:postern/workspace.dart';

final saved = Host.fromMap({
  'id': 'saved',
  'address': 'dev.example',
  'username': 'ops',
});
const target = <String, dynamic>{
  'hostId': 'saved',
  'address': 'dev.example',
  'username': 'ops',
  'sshPort': 22,
};
Json note(Json item, {bool expired = false}) => {
  ...target,
  'id': '00000000-0000-4000-8000-000000000001',
  'expiresAt':
      DateTime.now().millisecondsSinceEpoch + (expired ? -100 : 650000),
  ...item,
};

class TestAccount extends Fake implements SyncAccount {
  @override
  String get endpoint => 'https://sync.example';
  @override
  String get username => 'test';
  @override
  String get workspaceId => 'workspace';
  @override
  late final Workspace base;
  TestAccount([Host? host]) {
    base = Workspace({
      ...emptyWorkspace,
      'hosts': [
        {...(host ?? saved).toMap(), 'identityId': ''},
      ],
      'snippets': [
        {'id': 's1', 'name': '查看日志', 'command': 'tail service.log'},
      ],
    });
  }
  List<Json> notes = [];
  final sent = <Json>[];
  bool revoked = false;
  @override
  Future<List<Json>> deviceNotes() async {
    if (revoked) throw const Revoked();
    return notes;
  }

  @override
  Future<void> sendDeviceNote(Host host, Json item) async {
    if (revoked) throw const Revoked();
    sent.add(item);
  }

  @override
  int revision = 5;
  List<Json> projects = [];
  @override
  Future<({int revision, List<Json> items})> loadProjects() async {
    if (revoked) throw const Revoked();
    return (revision: revision, items: projects);
  }

  @override
  Future<int> saveProjects(int revision, List<Json> items) async {
    if (revoked) throw const Revoked();
    if (revision != this.revision) throw const SyncError('同步版本冲突，请刷新后重试。');
    projects = items;
    return ++this.revision;
  }
}

class TestConnection extends Connection {
  bool active = true;
  @override
  bool directSession(Host host) => active && host.id == saved.id;
}
