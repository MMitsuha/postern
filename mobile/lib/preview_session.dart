import 'dart:async';
import 'dart:io';

import 'package:dartssh2/dartssh2.dart';

import 'hosts.dart';
import 'tunnels.dart';

bool samePreviewOrigin(Uri origin, String url) {
  final uri = Uri.tryParse(url);
  return uri != null &&
      uri.scheme == origin.scheme &&
      uri.authority == origin.authority &&
      uri.userInfo.isEmpty &&
      !url.contains(r'\');
}

// Navigation delegates do not cover all subresources. Serve each response
// with a restrictive policy and never give WebView access to the raw tunnel.
const _policy =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; "
    "object-src 'none'; worker-src 'none'; frame-src 'none'; "
    "frame-ancestors 'none'; form-action 'none'; base-uri 'self'; "
    "sandbox allow-same-origin allow-scripts";

class PreviewSession {
  static final _running = <PreviewSession>{};
  static int _generation = 0;
  // Also invalidate confirmations and inbox requests that are still pending.
  static int get generation => _generation;
  final HttpServer _server;
  final _client = HttpClient();
  final PreviewTunnel _tunnel;
  final Uri service;
  final DateTime expiresAt;
  final bool Function() _current;
  final _done = Completer<void>();
  late final Timer _expiry;
  late final Uri origin = Uri.http('127.0.0.1:${_server.port}', '/');
  // Only this WebView should be able to fetch content from the local listener.
  // The marker is per-preview and is never forwarded to the remote service.
  final userAgent = 'PosternPreview/${randomId(24)}';

  bool get active =>
      !_done.isCompleted && expiresAt.isAfter(DateTime.now()) && _current();
  Future<void> get done => _done.future;

  PreviewSession._(
    this._server,
    this._tunnel,
    this.service,
    this.expiresAt,
    this._current,
  ) {
    _running.add(this);
    _client.findProxy = (_) => 'DIRECT';
    _client
      ..autoUncompress = false
      ..connectionTimeout = const Duration(seconds: 10)
      ..maxConnectionsPerHost = 8
      ..connectionFactory = (url, _, _) async {
        if (!active || url.origin != service.origin) {
          throw StateError('预览已失效');
        }
        final socket = await _tunnel.connect();
        if (!active) {
          socket.destroy();
          throw StateError('预览已失效');
        }
        // With a custom connectionFactory we must explicitly negotiate TLS.
        final connection = service.scheme == 'https'
            ? SecureSocket.secure(socket, host: service.host)
            : Future.value(socket);
        return ConnectionTask.fromSocket(connection, socket.destroy);
      };
    _expiry = Timer(expiresAt.difference(DateTime.now()), stop);
    _server.listen(_serve, onError: (_) => stop());
  }

  static Future<PreviewSession> start(
    SSHClient client,
    Uri service,
    DateTime expiresAt,
    bool Function() current,
  ) async {
    if (!['http', 'https'].contains(service.scheme) ||
        service.userInfo.isNotEmpty ||
        service.hasQuery ||
        service.hasFragment ||
        (service.path.isNotEmpty && service.path != '/')) {
      throw const FormatException('预览只支持 HTTP 或 HTTPS 服务。');
    }
    final generation = _generation;
    if (!expiresAt.isAfter(DateTime.now())) {
      throw const FormatException('预览已到期，请重新接收。');
    }
    final tunnel = PreviewTunnel(client, service.host, service.port);
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    if (generation != _generation ||
        !current() ||
        !expiresAt.isAfter(DateTime.now())) {
      await server.close(force: true);
      throw const FormatException('预览已失效，请重新接收。');
    }
    return PreviewSession._(server, tunnel, service, expiresAt, current);
  }

  static void stopAll() {
    _generation++;
    for (final session in _running.toList()) {
      session.stop();
    }
  }

  void stop() {
    if (_done.isCompleted) return;
    _done.complete();
    _running.remove(this);
    _expiry.cancel();
    _client.close(force: true);
    _tunnel.stop();
    unawaited(_server.close(force: true));
  }

  Future<void> _serve(HttpRequest request) async {
    final response = request.response;
    var streaming = false;
    try {
      final headers = request.headers;
      if (!active ||
          headers.value(HttpHeaders.hostHeader) != origin.authority ||
          headers.value(HttpHeaders.userAgentHeader) != userAgent ||
          !samePreviewOrigin(origin, request.requestedUri.toString()) ||
          !['GET', 'HEAD'].contains(request.method)) {
        response.statusCode = HttpStatus.forbidden;
        return;
      }
      final target = request.requestedUri.replace(
        scheme: service.scheme,
        host: service.host,
        port: service.port,
      );
      final upstream = await _client.openUrl(request.method, target);
      upstream.followRedirects = false;
      upstream.headers.set(HttpHeaders.acceptEncodingHeader, 'identity');
      for (final name in [HttpHeaders.acceptHeader, HttpHeaders.rangeHeader]) {
        if (headers[name] case final values?) {
          upstream.headers.set(name, values);
        }
      }
      final result = await upstream.close().timeout(
        const Duration(seconds: 15),
        onTimeout: () {
          upstream.abort();
          throw const SocketException('预览响应超时');
        },
      );
      if (!active) return;
      response.headers
        ..set('Content-Security-Policy', _policy)
        ..set('Referrer-Policy', 'no-referrer')
        ..set('X-DNS-Prefetch-Control', 'off')
        ..set(HttpHeaders.cacheControlHeader, 'no-store');
      final redirect = result.headers.value(HttpHeaders.locationHeader);
      if (result.isRedirect && redirect != null) {
        final next = target.resolve(redirect);
        if (!samePreviewOrigin(service, next.toString())) {
          response.statusCode = HttpStatus.forbidden;
          response.headers.contentType = ContentType.text;
          response.write('已阻止跳转到当前预览之外的服务。');
          await result.drain<void>();
          return;
        }
        response.headers.set(
          HttpHeaders.locationHeader,
          next.replace(
            scheme: origin.scheme,
            host: origin.host,
            port: origin.port,
          ),
        );
      }
      response.statusCode = result.statusCode;
      for (final name in [
        HttpHeaders.contentTypeHeader,
        HttpHeaders.contentEncodingHeader,
        HttpHeaders.contentRangeHeader,
        HttpHeaders.acceptRangesHeader,
      ]) {
        if (result.headers[name] case final values?) {
          response.headers.set(name, values);
        }
      }
      streaming = true;
      await response.addStream(result);
    } catch (_) {
      if (!streaming && active) {
        response.statusCode = HttpStatus.badGateway;
        response.headers.contentType = ContentType.text;
        response.write('无法打开预览，请检查远端服务、SSH 转发权限和 HTTPS 证书。');
      }
    } finally {
      try {
        await response.close();
      } catch (_) {
        // The browser may cancel a request while navigating or stopping.
      }
    }
  }
}
