import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/connection.dart';
import 'package:postern/hosts.dart';
import 'package:postern/preview_session.dart';

void main() {
  test('WebView navigation stays inside one exact loopback origin', () {
    final origin = Uri.parse('http://127.0.0.1:23456/');
    expect(samePreviewOrigin(origin, '${origin}app?v=2#title'), isTrue);
    for (final url in [
      'javascript:alert(1)',
      'file:///tmp/sample',
      'https://127.0.0.1:23456/',
      'http://localhost:23456/',
      'http://127.0.0.1:23455/',
      'http://127.0.0.1:23456@example.test/',
      'http://guest@127.0.0.1:23456/',
    ]) {
      expect(samePreviewOrigin(origin, url), isFalse, reason: url);
    }
  });

  test('preview serves only the confirmed service over SSH and closes independently', () async {
    final remote = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => remote.close(force: true));
    final requests = <HttpRequest>[];
    remote.listen((request) async {
      requests.add(request);
      final response = request.response;
      if (request.uri.path == '/outside') {
        await response.redirect(Uri.parse('https://example.test/'));
      } else if (request.uri.path == '/inside') {
        await response.redirect(Uri.parse('/assets/'));
      } else {
        response.headers.contentType = ContentType.html;
        response.headers.set('Set-Cookie', 'ignored=true');
        response.write('<h1>${request.uri}</h1>');
        await response.close();
      }
    });
    final server = await Process.start(
      'node',
      ['test/fixture.mjs'],
      environment: {'TEST_PREVIEW_PORT': remote.port.toString()},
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
    final host = Host.fromMap({
      'id': 'saved',
      'address': '127.0.0.1',
      'port': port,
      'username': 'tester',
    });
    final connection = Connection();
    addTearDown(connection.close);
    final shell = await connection.open(
      host,
      'fixture-only',
      null,
      null,
      (_) async => true,
    );
    final service = Uri.http('127.0.0.1:${remote.port}');
    DateTime expiry() => DateTime.now().add(const Duration(minutes: 1));
    expect(connection.directSession(host), isTrue);
    for (final change in [
      {'id': 'different'},
      {'port': 22},
      {'transport': 'mosh'},
      {'proxyJumpId': 'other'},
      {
        'proxy': {
          'kind': 'http',
          'address': 'localhost',
          'port': 3333,
          'user': '',
        },
      },
    ]) {
      expect(
        connection.directSession(Host.fromMap({...host.toMap(), ...change})),
        isFalse,
      );
    }
    for (final invalid in [
      'http://example.test/',
      'ftp://127.0.0.1/',
      'http://127.0.0.1:0/',
      'http://127.0.0.1/a',
    ]) {
      await expectLater(
        connection.startPreview(host, Uri.parse(invalid), expiry(), () => true),
        throwsFormatException,
      );
    }
    await expectLater(
      connection.startPreview(host, service, DateTime.now(), () => true),
      throwsFormatException,
    );
    var current = true;
    final preview = await connection.startPreview(
      host,
      service,
      expiry(),
      () => current,
    );
    expect(preview.origin.host, '127.0.0.1');
    expect(preview.origin.port, isNot(anyOf(0, remote.port)));
    expect(connection.tunnels, isEmpty);
    final browser = HttpClient();
    addTearDown(() => browser.close(force: true));
    Future<HttpClientResponse> get(String path, {String method = 'GET'}) async {
      final request = await browser.openUrl(
        method,
        preview.origin.resolve(path),
      );
      request.headers.set('Authorization', 'ignored');
      request.headers.set('Cookie', 'ignored=yes');
      return request.close();
    }

    expect((await get('/')).statusCode, HttpStatus.forbidden);
    browser.userAgent = preview.userAgent;
    expect((await get('/', method: 'POST')).statusCode, HttpStatus.forbidden);
    expect(requests, isEmpty);
    final page = await get('/app?v=2');
    expect(await utf8.decodeStream(page), '<h1>/app?v=2</h1>');
    expect(
      page.headers.value('content-security-policy'),
      contains("default-src 'self'"),
    );
    expect(page.headers.value('cache-control'), 'no-store');
    expect(page.headers.value('set-cookie'), isNull);
    expect(requests.single.headers.host, '127.0.0.1');
    expect(requests.single.headers.port, remote.port);
    for (final name in ['authorization', 'cookie']) {
      expect(requests.single.headers[name], isNull);
    }
    expect(
      requests.single.headers.value('user-agent'),
      isNot(preview.userAgent),
    );
    expect(await utf8.decodeStream(await get('/inside')), '<h1>/assets/</h1>');
    expect((await get('/outside')).statusCode, HttpStatus.forbidden);
    current = false;
    expect((await get('/')).statusCode, HttpStatus.forbidden);
    preview.stop();
    await preview.done;
    expect(preview.active, isFalse);
    await expectLater(
      Socket.connect(InternetAddress.loopbackIPv4, preview.origin.port),
      throwsA(isA<SocketException>()),
    );
    // An HTTPS invitation to an HTTP-only service must fail closed.
    final tls = await connection.startPreview(
      host,
      service.replace(scheme: 'https'),
      expiry(),
      () => true,
    );
    final before = requests.length;
    browser.userAgent = tls.userAgent;
    final failed = await (await browser.getUrl(tls.origin)).close();
    expect(failed.statusCode, HttpStatus.badGateway);
    expect(await utf8.decodeStream(failed), contains('HTTPS'));
    expect(requests, hasLength(before));
    tls.stop();
    final expires = await connection.startPreview(
      host,
      service,
      DateTime.now().add(const Duration(milliseconds: 150)),
      () => true,
    );
    await expires.done.timeout(const Duration(seconds: 3));
    expect(expires.active, isFalse);
    final locked = await connection.startPreview(
      host,
      service,
      expiry(),
      () => true,
    );
    PreviewSession.stopAll();
    await locked.done;
    shell.write(utf8.encode('still open'));
    expect(utf8.decode(await shell.stdout.first), 'echo:still open');
    final last = await connection.startPreview(
      host,
      service,
      expiry(),
      () => true,
    );
    connection.close();
    await last.done.timeout(const Duration(seconds: 3));
    expect(connection.directSession(host), isFalse);
  });
}
