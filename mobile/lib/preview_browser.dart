import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'preview_session.dart';

String previewTime(DateTime expiry) =>
    expiry.toLocal().toIso8601String().substring(11, 19);

class PreviewBrowser extends StatefulWidget {
  final PreviewSession session;
  const PreviewBrowser(this.session, {super.key});

  @override
  State<PreviewBrowser> createState() => _PreviewBrowserState();
}

class _PreviewBrowserState extends State<PreviewBrowser> {
  WebViewController? controller;
  String? message;
  int progress = 0;
  bool ready = false;
  PreviewSession get session => widget.session;
  bool get active => mounted && session.active;

  @override
  void initState() {
    super.initState();
    session.done.then((_) {
      if (!mounted || message != null) return;
      finish(
        session.expiresAt.isAfter(DateTime.now())
            ? '预览已停止。'
            : '预览已到期，请在电脑上重新发送。',
      );
    });
    unawaited(open());
  }

  Future<void> open() async {
    try {
      if (!active) return;
      final view = WebViewController(
        onPermissionRequest: (request) => request.deny(),
      );
      controller = view;
      await WebViewCookieManager().clearCookies();
      await view.clearCache();
      await view.clearLocalStorage();
      if (!active) return;
      await view.setUserAgent(session.userAgent);
      await view.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (request) {
            if (!active) {
              return request.url == 'about:blank'
                  ? NavigationDecision.navigate
                  : NavigationDecision.prevent;
            }
            if (request.isMainFrame &&
                samePreviewOrigin(session.origin, request.url)) {
              return NavigationDecision.navigate;
            }
            ScaffoldMessenger.of(context)
                .showSnackBar(const SnackBar(content: Text('预览仅允许访问当前服务。')));
            return NavigationDecision.prevent;
          },
          onHttpAuthRequest: (request) => request.onCancel(),
          onSslAuthError: (error) => error.cancel(),
          onUrlChange: (change) {
            final url = change.url;
            if (active &&
                url != null &&
                url != 'about:blank' &&
                !samePreviewOrigin(session.origin, url)) {
              finish('网页离开了当前服务，预览已停止。');
            }
          },
          onProgress: (value) {
            if (active) setState(() => progress = value);
          },
          onWebResourceError: (error) {
            if (active && error.isForMainFrame == true) {
              finish('网页加载失败，预览已停止。请检查连接或系统网页组件。');
            }
          },
        ),
      );
      if (!active) return;
      await view.setJavaScriptMode(JavaScriptMode.unrestricted);
      if (!active) return;
      await view.loadRequest(session.origin);
      if (active) setState(() => ready = true);
    } catch (_) {
      if (mounted) finish('无法打开系统网页组件，预览已停止。请更新系统或 WebView 后重试。');
    }
  }

  void finish(String reason) {
    stop();
    setState(() => message = reason);
  }

  Future<void> clear(WebViewController view) async {
    try {
      await view.setJavaScriptMode(JavaScriptMode.disabled);
      await view.loadRequest(Uri.parse('about:blank'));
      await view.clearCache();
      await view.clearLocalStorage();
      await WebViewCookieManager().clearCookies();
    } catch (_) {
      // Native view teardown can race a route pop or an unavailable WebView.
    }
  }

  void stop() {
    session.stop();
    final view = controller;
    controller = null;
    if (view != null) unawaited(clear(view));
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final view = controller;
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('电脑预览'),
            Text(
              '${session.service.port} · ${previewTime(session.expiresAt)} 到期',
              style: Theme.of(context).textTheme.bodySmall,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
        ),
        actions: [
          if (message == null) ...[
            IconButton(
              tooltip: '刷新',
              onPressed: !ready || view == null
                  ? null
                  : () async {
                      try {
                        if (active) await view.reload();
                      } catch (_) {
                        if (mounted) finish('刷新失败，预览已停止。');
                      }
                    },
              icon: const Icon(Icons.refresh),
            ),
            TextButton(
              onPressed: () {
                stop();
                Navigator.pop(context);
              },
              child: const Text('停止'),
            ),
          ],
        ],
      ),
      body: SafeArea(
        child: message != null
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text(message!),
                ),
              )
            : !ready || view == null
            ? const Center(child: CircularProgressIndicator())
            : Column(
                children: [
                  if (progress < 100)
                    LinearProgressIndicator(value: progress / 100),
                  Expanded(child: WebViewWidget(controller: view)),
                ],
              ),
      ),
    );
  }
}
