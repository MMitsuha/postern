import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/hosts.dart';
import 'package:postern/proxy.dart';
import 'package:postern/assistant.dart';

void main() {
  for (final kind in ['socks5', 'http']) {
    test('authenticated $kind preserves coalesced SSH greeting', () async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(server.close);
      final host = Host.fromMap({
        'username': 'me',
        'address': 'example.test',
        'proxy': {
          'kind': kind,
          'address': '127.0.0.1',
          'port': server.port,
          'user': 'ops',
        },
      });
      final accepted = server.first;
      final tunnel = ProxySocket.connect(host, 'test');
      final peer = await accepted;
      addTearDown(peer.destroy);
      final bytes = StreamIterator<int>(peer.expand((data) => data));
      Future<List<int>> read(int n) async {
        final result = <int>[];
        while (result.length < n) {
          expect(await bytes.moveNext(), true);
          result.add(bytes.current);
        }
        return result;
      }

      final banner = utf8.encode('SSH-2.0-Test\r\n');
      if (kind == 'http') {
        var header = '';
        while (!header.endsWith('\r\n\r\n')) {
          header += ascii.decode(await read(1));
        }
        expect(header, startsWith('CONNECT example.test:22 HTTP/1.1'));
        expect(
          header,
          contains('Basic ${base64Encode(utf8.encode('ops:test'))}'),
        );
        peer.add([...ascii.encode('HTTP/1.1 200 OK\r\n\r\n'), ...banner]);
      } else {
        expect(await read(3), [5, 1, 2]);
        peer.add([5, 2]);
        expect(await read(10), [
          1,
          3,
          ...ascii.encode('ops'),
          4,
          ...ascii.encode('test'),
        ]);
        peer.add([1, 0]);
        expect(await read(5), [5, 1, 0, 3, 12]);
        expect(await read(14), [...ascii.encode('example.test'), 0, 22]);
        peer.add([5, 0, 0, 1, 127, 0, 0, 1, 0, 1, ...banner]);
      }
      final socket = await tunnel;
      expect(await socket.stream.first, banner);
      socket.destroy();
      await bytes.cancel();
    });
  }
  test(
    'mobile model client accepts a single command or multiline explanation',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((req) async {
        final data = jsonDecode(await utf8.decoder.bind(req).join());
        final answer = data['messages'][1]['content'] == 'error'
            ? 'a\nb'
            : 'pwd';
        req.response.write(
          jsonEncode(
            req.uri.path == '/api/chat'
                ? {
                    'message': {'content': answer},
                  }
                : {
                    'choices': [
                      {
                        'message': {'content': answer},
                      },
                    ],
                  },
          ),
        );
        await req.response.close();
      });
      Future<String> generate(String text, bool explain) => modelReply(
        endpoint: 'http://127.0.0.1:${server.port}/api/chat',
        model: 'mock',
        key: '',
        prompt: text,
        analysis: explain,
      );
      expect(await generate('command', false), 'pwd');
      expect(
        await modelReply(
          endpoint: 'http://127.0.0.1:${server.port}/v1/chat/completions',
          model: 'mock',
          key: 'mock',
          prompt: 'command',
          analysis: false,
        ),
        'pwd',
      );
      expect(await generate('error', true), 'a\nb');
      await expectLater(generate('error', false), throwsException);
    },
  );
}
