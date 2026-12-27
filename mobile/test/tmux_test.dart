import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
import 'package:postern/hosts.dart';
import 'package:postern/tmux.dart';

Future<Host> fixture({bool missing = false}) async {
  final server = await Process.start(
    'node',
    ['test/fixture.mjs'],
    environment: {'TEST_TMUX': missing ? 'missing' : 'present'},
  );
  addTearDown(() async {
    server.kill();
    await server.exitCode;
  });
  final port = int.parse(
    await server.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .first,
  );
  return Host.fromMap({
    'id': 'saved',
    'address': '127.0.0.1',
    'port': port,
    'username': 'tester',
  });
}

void main() {
  test(
    'tmux permits portable names and rejects ambiguous or unsafe targets',
    () {
      for (final name in ['work', '1', '_dev-a', 'a' * 64]) {
        expect(validTmuxName(name), isTrue);
      }
      for (final name in [
        '',
        '-x',
        'a' * 65,
        'x:y',
        '=x',
        'name.',
        "x'",
        'x\n',
        '中文',
        'a;b',
      ]) {
        expect(validTmuxName(name), isFalse);
      }
    },
  );

  test('tmux uses a separate PTY, supports exact targets and leaves the original shell open', () async {
    final host = await fixture();
    final connection = Connection();
    addTearDown(connection.close);
    var current = true;
    final shell = await connection.open(
      host,
      'fixture-only',
      null,
      null,
      (_) async => true,
    );
    final remote = connection.tmux(host, () => current);
    expect(await remote.list(), isEmpty);
    await remote.create('dev-1');
    await remote.create('dev-2');
    await expectLater(remote.create('dev-2'), throwsFormatException);
    await expectLater(remote.rename('dev-1', 'a\nb'), throwsFormatException);
    await remote.rename('dev-1', 'work');
    expect(await remote.list(), ['dev-2', 'work']);
    await expectLater(
      remote.attach('dev'),
      throwsA(
        isA<FormatException>().having(
          (e) => e.message,
          'reason',
          contains('不存在'),
        ),
      ),
    );
    final attached = await remote.attach('work');
    final output = StreamIterator(
      attached.stdout.cast<List<int>>().transform(utf8.decoder),
    );
    expect(await output.moveNext(), isTrue);
    expect(output.current, 'attached:work');
    attached.write(utf8.encode('hi'));
    expect(await output.moveNext(), isTrue);
    expect(output.current, 'tmux:hi');
    detachTmux(attached);
    await attached.done.timeout(const Duration(seconds: 3));
    await output.cancel().timeout(const Duration(seconds: 3));
    shell.write(utf8.encode('hello'));
    expect(utf8.decode(await shell.stdout.first), 'echo:hello');
    expect(await remote.list(), contains('work'));
    current = false;
    await expectLater(remote.create('no'), throwsFormatException);
    current = true;
    expect(await remote.list(), isNot(contains('no')));
    connection.close();
    await expectLater(remote.list(), throwsFormatException);
  });

  test('tmux refuses a different host, a team session or an unavailable executable', () async {
    final host = await fixture(missing: true);
    final connection = Connection();
    addTearDown(connection.close);
    await connection.open(host, 'fixture-only', null, null, (_) async => true);
    final wrong = Host.fromMap({...host.toMap(), 'id': 'same-endpoint'});
    await expectLater(
      connection.tmux(wrong, () => true).list(),
      throwsFormatException,
    );
    await expectLater(
      connection.tmux(host, () => true).list(),
      throwsA(
        isA<FormatException>().having(
          (e) => e.message,
          'reason',
          contains('安装'),
        ),
      ),
    );
    final team = Connection(personal: false);
    addTearDown(team.close);
    await team.open(host, 'fixture-only', null, null, (_) async => true);
    await expectLater(
      team.tmux(host, () => true).list(),
      throwsA(
        isA<FormatException>().having(
          (e) => e.message,
          'reason',
          contains('个人'),
        ),
      ),
    );
  });
}
