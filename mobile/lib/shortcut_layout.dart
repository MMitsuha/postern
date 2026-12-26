import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:xterm/xterm.dart';

import 'hosts.dart';
import 'vault.dart';

// Only these actions can be restored. A layout contains no user-defined input.
enum ShortcutKey {
  ctrl('Ctrl'),
  alt('Alt'),
  escape('Esc', TerminalKey.escape),
  tab('Tab', TerminalKey.tab),
  interrupt('Ctrl+C', TerminalKey.keyC),
  up('↑', TerminalKey.arrowUp),
  down('↓', TerminalKey.arrowDown),
  left('←', TerminalKey.arrowLeft),
  right('→', TerminalKey.arrowRight),
  enter('Enter', TerminalKey.enter),
  pipe('|'),
  tilde('~'),
  slash('/'),
  minus('-'),
  underscore('_'),
  ampersand('&'),
  greater('>'),
  less('<'),
  dollar(r'$'),
  star('*'),
  quote("'"),
  doubleQuote('"'),
  prefix('Ctrl+B', TerminalKey.keyB),
  pageUp('PgUp', TerminalKey.pageUp),
  pageDown('PgDn', TerminalKey.pageDown),
  home('Home', TerminalKey.home),
  end('End', TerminalKey.end),
  colon(':'),
  percent('%'),
  openBracket('['),
  closeBracket(']'),
  caret('^'),
  question('?'),
  mark('!'),
  next('n'),
  previous('N'),
  quit('q'),
  bottom('G');

  const ShortcutKey(this.label, [this.key]);
  final String label;
  final TerminalKey? key;
  bool get isArrow => switch (this) {
    up || down || left || right => true,
    _ => false,
  };
  bool get control => this == interrupt || this == prefix;
  bool get isText => key == null && this != ctrl && this != alt;
}

enum ShortcutPreset {
  shell(
    'Shell',
    [
      ShortcutKey.ctrl,
      ShortcutKey.alt,
      ShortcutKey.escape,
      ShortcutKey.tab,
      ShortcutKey.interrupt,
      ShortcutKey.up,
      ShortcutKey.down,
      ShortcutKey.left,
      ShortcutKey.right,
      ShortcutKey.enter,
    ],
    [
      ShortcutKey.pipe,
      ShortcutKey.tilde,
      ShortcutKey.slash,
      ShortcutKey.minus,
      ShortcutKey.underscore,
      ShortcutKey.ampersand,
      ShortcutKey.greater,
      ShortcutKey.less,
      ShortcutKey.dollar,
      ShortcutKey.star,
      ShortcutKey.quote,
      ShortcutKey.doubleQuote,
    ],
  ),
  vim(
    'Vim',
    [
      ShortcutKey.escape,
      ShortcutKey.ctrl,
      ShortcutKey.enter,
      ShortcutKey.left,
      ShortcutKey.down,
      ShortcutKey.up,
      ShortcutKey.right,
      ShortcutKey.tab,
      ShortcutKey.interrupt,
    ],
    [
      ShortcutKey.colon,
      ShortcutKey.slash,
      ShortcutKey.question,
      ShortcutKey.mark,
      ShortcutKey.caret,
      ShortcutKey.dollar,
      ShortcutKey.percent,
      ShortcutKey.star,
      ShortcutKey.quote,
      ShortcutKey.doubleQuote,
    ],
  ),
  tmux(
    'tmux',
    [
      ShortcutKey.prefix,
      ShortcutKey.ctrl,
      ShortcutKey.alt,
      ShortcutKey.left,
      ShortcutKey.right,
      ShortcutKey.up,
      ShortcutKey.down,
      ShortcutKey.escape,
      ShortcutKey.enter,
      ShortcutKey.interrupt,
    ],
    [
      ShortcutKey.percent,
      ShortcutKey.doubleQuote,
      ShortcutKey.openBracket,
      ShortcutKey.closeBracket,
      ShortcutKey.colon,
      ShortcutKey.question,
      ShortcutKey.next,
      ShortcutKey.pipe,
      ShortcutKey.minus,
      ShortcutKey.slash,
    ],
  ),
  logs(
    '日志',
    [
      ShortcutKey.interrupt,
      ShortcutKey.pageUp,
      ShortcutKey.pageDown,
      ShortcutKey.up,
      ShortcutKey.down,
      ShortcutKey.home,
      ShortcutKey.end,
      ShortcutKey.escape,
      ShortcutKey.enter,
    ],
    [
      ShortcutKey.slash,
      ShortcutKey.next,
      ShortcutKey.previous,
      ShortcutKey.bottom,
      ShortcutKey.quit,
      ShortcutKey.question,
      ShortcutKey.pipe,
      ShortcutKey.minus,
      ShortcutKey.star,
      ShortcutKey.dollar,
    ],
  );

  const ShortcutPreset(this.label, this.top, this.bottom);
  final String label;
  final List<ShortcutKey> top, bottom;
  List<List<ShortcutKey>> defaults() => [
    [...top],
    [...bottom],
  ];
}

class ShortcutLayouts {
  ShortcutPreset selected = ShortcutPreset.shell;
  final _layouts = {for (final p in ShortcutPreset.values) p: p.defaults()};
  List<List<ShortcutKey>> get rows => _layouts[selected]!;

  void reset() => _layouts[selected] = selected.defaults();

  Iterable<ShortcutKey> get hidden =>
      ShortcutKey.values.where((key) => !rows.any((row) => row.contains(key)));

  void move(ShortcutKey key, int row, [int? index]) {
    for (final keys in rows) {
      keys.remove(key);
    }
    rows[row].insert(index ?? rows[row].length, key);
  }

  String encode() => jsonEncode({
    'selected': selected.name,
    for (final entry in _layouts.entries)
      entry.key.name: [
        for (final row in entry.value) [for (final key in row) key.name],
      ],
  });

  ShortcutLayouts();

  ShortcutLayouts.copy(ShortcutLayouts source) {
    selected = source.selected;
    for (final entry in source._layouts.entries) {
      _layouts[entry.key] = [
        for (final row in entry.value) [...row],
      ];
    }
  }

  factory ShortcutLayouts.decode(String source) {
    final result = ShortcutLayouts();
    try {
      final data = jsonDecode(source);
      if (data is! Map) return result;
      final allowed = ShortcutKey.values.asNameMap();
      for (final preset in ShortcutPreset.values) {
        if (data['selected'] == preset.name) result.selected = preset;
        final rows = data[preset.name];
        if (rows is! List || rows.length != 2) continue;
        final parsed = <List<ShortcutKey>>[];
        final seen = <ShortcutKey>{};
        for (final row in rows) {
          if (row is! List || row.length > ShortcutKey.values.length) break;
          final keys = <ShortcutKey>[];
          for (final id in row) {
            final key = allowed[id];
            if (key == null || !seen.add(key)) break;
            keys.add(key);
          }
          if (keys.length != row.length) break;
          parsed.add(keys);
        }
        if (parsed.length == 2) result._layouts[preset] = parsed;
      }
    } on FormatException {
      // A damaged local setting must not prevent the terminal from opening.
    }
    return result;
  }
}

// All open sessions for the same account and target share this device setting.
class ShortcutPreferences extends ValueNotifier<ShortcutLayouts> {
  final Vault vault;
  final String storageKey;
  ShortcutPreferences(this.vault, this.storageKey) : super(ShortcutLayouts());

  static String keyFor(Vault vault, Host host, {bool team = false}) {
    final account = vault.account;
    final identity = jsonEncode([
      account?.endpoint,
      account?.username,
      account?.workspaceId,
      team,
      host.key,
    ]);
    return 'postern.shortcuts.v1.${sha256.convert(utf8.encode(identity))}';
  }

  Future<void>? _loading;
  bool _disposed = false;
  Future<void> load() => _loading ??= _read();

  Future<void> _read() async {
    try {
      final data = await vault.storage.read(key: storageKey);
      if (!_disposed && data != null) value = ShortcutLayouts.decode(data);
    } catch (_) {
      _loading = null;
      rethrow;
    }
  }

  Future<void> save(ShortcutLayouts next) async {
    if (_disposed) throw StateError('已切换工作区');
    await vault.storage.write(key: storageKey, value: next.encode());
    if (!_disposed) value = next;
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
