import 'dart:async';

import 'package:dartssh2/dartssh2.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

String? shellDirectory(List<String> args) {
  if (args.length != 1) return null;
  final uri = Uri.tryParse(args.single);
  if (uri == null ||
      uri.scheme != 'file' ||
      uri.hasQuery ||
      uri.hasFragment ||
      uri.userInfo.isNotEmpty ||
      !uri.path.startsWith('/')) {
    return null;
  }
  try {
    final path = Uri.decodeComponent(uri.path);
    return path.length > 2048 || RegExp(r'[\x00-\x1f\x7f]').hasMatch(path)
        ? null
        : path;
  } on FormatException {
    return null;
  }
}

final _safeSegment = RegExp(r'^[\p{L}\p{N}_.+@%-]+$', unicode: true);

class PathQuery {
  final String directory, lead, partial;
  final bool directoriesOnly;
  const PathQuery._(
    this.directory,
    this.lead,
    this.partial,
    this.directoriesOnly,
  );

  static PathQuery? parse(String text, String? cwd) {
    final pos = text.lastIndexOf(' ') + 1;
    if (pos == 0 ||
        text.length > 1024 ||
        RegExp(r'''['"\\$\x60|&;<>()[\]{}\x00-\x1f]''').hasMatch(text)) {
      return null;
    }
    final token = text.substring(pos);
    if (token.isEmpty || token.startsWith('-')) return null;
    final slash = token.lastIndexOf('/') + 1;
    final path = token.substring(0, slash), prefix = token.substring(slash);
    final home = path.startsWith('~/');
    final tail = home ? token.substring(2) : token;
    if (tail.split('/').any((s) => s.isNotEmpty && !_safeSegment.hasMatch(s))) {
      return null;
    }
    final String dir;
    if (path.startsWith('/')) {
      dir = path;
    } else if (home) {
      dir = './${path.substring(2)}';
    } else {
      if (cwd == null) return null;
      dir = '${cwd.endsWith("/") ? cwd : "$cwd/"}$path';
    }
    return PathQuery._(
      dir,
      text.substring(0, pos + slash),
      prefix,
      text.startsWith('cd '),
    );
  }

  String? match(String name, bool isDirectory) {
    if (name == '.' ||
        name == '..' ||
        name.length > 255 ||
        !_safeSegment.hasMatch(name) ||
        !name.startsWith(partial) ||
        name.startsWith('.') && !partial.startsWith('.') ||
        directoriesOnly && !isDirectory ||
        !isDirectory && name == partial ||
        name.startsWith('-') && lead.endsWith(' ')) {
      return null;
    }
    return '$lead$name${isDirectory ? "/" : ""}';
  }
}

// Each request owns a short-lived SFTP channel. Never issue shell commands.
class RemotePaths {
  Timer? _timer;
  SftpClient? _client;
  int _version = 0;
  void cancel() {
    _version++;
    _timer?.cancel();
    final old = _client;
    _client = null;
    unawaited(old?.close().catchError((_) {}));
  }

  void request(
    PathQuery? query,
    Future<SftpClient> Function() open,
    void Function(List<String>) show,
  ) {
    cancel();
    if (query == null) return;
    final version = _version;
    _timer = Timer(const Duration(milliseconds: 300), () async {
      SftpClient? channel;
      try {
        final client = await open();
        if (_version != version) {
          await client.close();
          return;
        }
        channel = _client = client;
        final results = <String>{};
        var seen = 0;
        await for (final batch
            in client
                .readdir(query.directory)
                .timeout(const Duration(seconds: 4))) {
          if (_version != version) return;
          for (final entry in batch) {
            final name = query.match(entry.filename, entry.attr.isDirectory);
            if (name != null) results.add(name);
            if (++seen >= 1024 || results.length >= 8) break;
          }
          if (seen >= 1024 || results.length >= 8) break;
        }
        if (version == _version && results.isNotEmpty) {
          show(results.toList()..sort());
        }
      } catch (_) {
        // SFTP can be disabled on an otherwise usable terminal.
      } finally {
        if (channel != null && _client == channel) {
          _client = null;
          await channel.close().catchError((_) {});
        }
      }
    });
  }
}

class OutputSearch extends StatefulWidget {
  final List<String> lines;
  const OutputSearch(this.lines, {super.key});
  @override
  State<OutputSearch> createState() => _OutputSearchState();
}

class _OutputSearchState extends State<OutputSearch> {
  final selected = <int>{};
  String query = '';
  bool exact = false;
  String get selection =>
      (selected.toList()..sort()).map((i) => widget.lines[i]).join('\n');
  @override
  Widget build(BuildContext context) {
    final needle = exact ? query : query.toLowerCase();
    final rows = [
      for (var i = widget.lines.length - 1; i >= 0; i--)
        if (widget.lines[i].isNotEmpty &&
            (exact ? widget.lines[i] : widget.lines[i].toLowerCase()).contains(
              needle,
            ))
          i,
    ];
    return Scaffold(
      appBar: AppBar(
        title: const Text('搜索终端输出'),
        actions: [
          IconButton(
            tooltip: '复制所选行',
            onPressed: selected.isEmpty
                ? null
                : () async {
                    await Clipboard.setData(ClipboardData(text: selection));
                    if (context.mounted) {
                      ScaffoldMessenger.of(
                        context,
                      ).showSnackBar(const SnackBar(content: Text('已复制所选行')));
                    }
                  },
            icon: const Icon(Icons.copy_outlined),
          ),
          IconButton(
            tooltip: '预览并分析',
            onPressed: selected.isEmpty
                ? null
                : () => Navigator.pop(context, selection),
            icon: const Icon(Icons.auto_awesome_outlined),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(12),
              child: TextField(
                autofocus: true,
                autocorrect: false,
                enableSuggestions: false,
                decoration: InputDecoration(
                  labelText: '查找打开此页时的输出',
                  prefixIcon: const Icon(Icons.search),
                  suffixIcon: IconButton(
                    tooltip: '区分大小写',
                    isSelected: exact,
                    onPressed: () => setState(() => exact = !exact),
                    icon: const Icon(Icons.text_fields),
                  ),
                ),
                onChanged: (s) => setState(() => query = s),
              ),
            ),
            Row(
              children: [
                const SizedBox(width: 16),
                Expanded(
                  child: Text(
                    '${rows.length} 行 · 最新在前 · 已选 ${selected.length} 行',
                  ),
                ),
                TextButton(
                  onPressed: selected.isEmpty
                      ? null
                      : () => setState(selected.clear),
                  child: const Text('清空选择'),
                ),
              ],
            ),
            Expanded(
              child: ListView.builder(
                key: ValueKey((query, exact)),
                itemCount: rows.length,
                itemBuilder: (context, index) {
                  final i = rows[index];
                  return CheckboxListTile(
                    dense: true,
                    value: selected.contains(i),
                    secondary: Text('${i + 1}'),
                    title: Text(
                      widget.lines[i],
                      style: const TextStyle(fontFamily: 'monospace'),
                    ),
                    onChanged: (v) => setState(() {
                      if (v == true) {
                        selected.add(i);
                      } else {
                        selected.remove(i);
                      }
                    }),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}
