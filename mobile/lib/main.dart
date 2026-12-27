import 'dart:isolate';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'connection.dart';
import 'console.dart';
import 'continuity.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'identities.dart';
import 'preview_session.dart';
import 'projects.dart';
import 'session_tools.dart';
import 'shortcut_editor.dart';
import 'shortcut_layout.dart';
import 'sync_page.dart';
import 'team.dart';
import 'team_page.dart';
import 'theme.dart';
import 'transfer.dart';
import 'transfer_cache.dart';
import 'vault.dart';
import 'workspace.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await TransferCache.cleanupExports().catchError((_) {});
  runApp(Postern(vault: Vault(), useLock: true));
}

class Postern extends StatelessWidget {
  final Vault vault;
  final bool useLock;
  const Postern({super.key, required this.vault, this.useLock = false});
  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Postern',
      debugShowCheckedModeBanner: false,
      theme: PosternTheme.light(),
      darkTheme: PosternTheme.dark(),
      builder: useLock
          ? (context, child) => AppLock(storage: vault.storage, child: child!)
          : null,
      home: HostsPage(vault: vault),
    );
  }
}

class HostsPage extends StatefulWidget {
  final Vault vault;
  const HostsPage({super.key, required this.vault});
  @override
  State<HostsPage> createState() => _HostsPageState();
}

class _HostsPageState extends State<HostsPage> {
  Vault get vault => widget.vault;
  bool busy = true, failed = false, favorites = false;
  final search = TextEditingController();
  String query = '';
  String? selectedGroup;
  final sessions = <List<Hop>>[];
  int active = 0;
  int pinned = 0;
  final _aliases = <List<Hop>, String>{};
  final _projects = <List<Hop>, String>{};
  final _keyboards = <String, ShortcutPreferences>{};
  final _tabScroll = ScrollController();
  double? _barWidth;
  PointerDownEvent? _swipe;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final width = MediaQuery.sizeOf(context).width;
    if (width != _barWidth && active != 0) _revealActive();
    _barWidth = width;
  }

  ShortcutPreferences _keyboard(Host host) {
    final key = ShortcutPreferences.keyFor(vault, host);
    return _keyboards.putIfAbsent(key, () => ShortcutPreferences(vault, key));
  }

  void _revealActive() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || active == 0) return;
      final tab = GlobalObjectKey(sessions[active - 1]).currentContext;
      if (tab != null) {
        Scrollable.ensureVisible(tab, alignment: .5);
      }
    });
  }

  void _swipeEnd(PointerUpEvent event) {
    final down = _swipe;
    _swipe = null;
    if (down == null ||
        event.pointer != down.pointer ||
        sessions.isEmpty ||
        ModalRoute.isCurrentOf(context) == false) {
      return;
    }
    final delta = event.position - down.position;
    if (delta.dx.abs() < 42 || delta.dx.abs() < delta.dy.abs() * 1.5) return;
    // Leave deliberate, slow drags available to scroll through a long strip.
    if (_tabScroll.hasClients &&
        _tabScroll.position.maxScrollExtent > 0 &&
        event.timeStamp - down.timeStamp > const Duration(milliseconds: 350)) {
      return;
    }
    final direction = delta.dx < 0 ? 1 : -1;
    if (active == 0) {
      select(direction > 0 ? 1 : sessions.length);
    } else {
      select((active - 1 + direction) % sessions.length + 1);
    }
  }

  Future<void> _rename(List<Hop> route) async {
    var name = _aliases[route] ?? '';
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: const Text('重命名会话'),
        content: TextFormField(
          initialValue: name,
          autofocus: true,
          maxLength: 48,
          autocorrect: false,
          inputFormatters: [
            FilteringTextInputFormatter.deny(RegExp(r'[\x00-\x1f\x7f-\x9f]')),
          ],
          decoration: InputDecoration(
            hintText: route.last.host.name,
            helperText: '留空恢复主机名，仅本次会话有效',
            helperMaxLines: 2,
          ),
          onChanged: (value) => name = value,
          onFieldSubmitted: (value) => Navigator.pop(ctx, value.trim()),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, name.trim()),
            child: const Text('保存'),
          ),
        ],
      ),
    );
    if (result == null || !mounted || !sessions.contains(route)) return;
    setState(() {
      if (result.isEmpty) {
        _aliases.remove(route);
      } else {
        _aliases[route] = result;
      }
    });
    _revealActive();
  }

  void split() {
    if (sessions.length < 2 || active == 0) return;
    setState(() {
      pinned = pinned == 0 ? (active == 1 ? 2 : 1) : 0;
    });
  }

  void select(int index) {
    if (index == active && active != 0) {
      _revealActive();
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      if (index == pinned) pinned = active;
      if (index == 0) pinned = 0;
      active = index;
    });
    _revealActive();
  }

  Future<void> closeSession(List<Hop> route) async {
    if (!await confirm(
          context,
          '关闭会话？',
          route.last.host.endpoint,
          '断开连接',
          destructive: true,
        ) ||
        !mounted) {
      return;
    }
    setState(() {
      final index = sessions.indexOf(route);
      if (index < 0) return;
      sessions.removeAt(index);
      _aliases.remove(route);
      _projects.remove(route);
      final removed = index + 1;
      if (pinned == removed) pinned = 0;
      if (pinned > removed) pinned--;
      if (active > removed || active > sessions.length) active--;
      if (pinned == active) {
        if (sessions.length < 2 || active == 0) {
          pinned = 0;
        } else {
          active = active == 1 ? 2 : active - 1;
        }
      }
    });
    _revealActive();
  }

  void closeAll() {
    PreviewSession.stopAll();
    sessions.clear();
    _aliases.clear();
    _projects.clear();
    for (final keyboard in _keyboards.values) {
      keyboard.dispose();
    }
    _keyboards.clear();
    pinned = 0;
    active = 0;
  }

  @override
  void initState() {
    super.initState();
    vault.onAccountClosed = () {
      LiveLink.stopAll();
      if (mounted) setState(closeAll);
    };
    load();
  }

  @override
  void dispose() {
    vault.onAccountClosed = null;
    closeAll();
    _tabScroll.dispose();
    search.dispose();
    super.dispose();
  }

  void _resetFilters() {
    search.clear();
    favorites = false;
    selectedGroup = null;
    query = '';
  }

  Future<void> load() async {
    try {
      await vault.load();
      failed = false;
      if (vault.account != null) await synchronize();
    } catch (_) {
      failed = true;
    }
    if (mounted) setState(() => busy = false);
  }

  void message(String text) {
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
    }
  }

  Future<void> synchronize() async {
    try {
      final conflicts = await vault.sync();
      if (conflicts > 0) message(syncStatus(vault, conflicts));
    } on SyncError catch (e) {
      if (vault.account == null && mounted) setState(closeAll);
      message(vault.pending ? '${e.message}本机改动尚未上传。' : e.message);
    } catch (_) {
      message('同步未完成，请检查安全存储后重试。');
    }
  }

  Future<void> refresh() async {
    if (vault.account == null || busy) return;
    setState(() => busy = true);
    await synchronize();
    if (mounted) setState(() => busy = false);
  }

  Future<void> syncSettings() async {
    final before = vault.account;
    await Navigator.push(
      context,
      MaterialPageRoute<void>(builder: (_) => SyncPage(vault: vault)),
    );
    if (!mounted) return;
    setState(() {
      if (before?.username != vault.account?.username ||
          before?.endpoint != vault.account?.endpoint ||
          before?.workspaceId != vault.account?.workspaceId) {
        closeAll();
      }
      _resetFilters();
    });
  }

  Future<bool> save(List<Host> hosts, [Map<String, String>? pins]) async {
    if (busy || failed) return false;
    setState(() => busy = true);
    try {
      await vault.save(hosts, pins);
      if (vault.account != null && pins == null) await synchronize();
      return true;
    } catch (_) {
      message('无法写入本机安全存储。');
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> login(Host host, {String? projectId}) async {
    final account = vault.account;
    final action = projectId != null && account != null
        ? AccountAction(context, vault, account)
        : null;
    final route = <Hop>[];
    try {
      for (final hop in vault.route(host)) {
        if (!mounted) return;
        final auth = await showDialog<Login>(
          context: context,
          builder: (_) => LoginDialog(
            host: hop,
            credential: vault.credential(hop),
            target: hop == host ? null : host.endpoint,
          ),
        );
        if (auth == null) return;
        if (projectId != null) {
          action?.check();
          if (account == null ||
              savedHost(vault, account, hostRef(host)) == null) {
            throw const SyncError('项目主机已变化，请重新选择。');
          }
        }
        route.add((host: hop, secret: auth.secret, privateKey: auth.keyText));
      }
    } on SyncError catch (e) {
      message(e.message);
      return;
    }
    if (!mounted) return;
    sessions.add(route);
    if (projectId != null) _projects[route] = projectId;
    select(sessions.length);
  }

  Future<void> edit({Host? original, bool quick = false}) async {
    final next = await Navigator.push<Host>(
      context,
      MaterialPageRoute(
        builder: (_) => HostEditor(
          original: original,
          quick: quick,
          lockGroup: vault.account?.base.rows[original?.id]?['inherit'] != null,
          lockTarget:
              original != null &&
              (vault.account?.base.locksTarget(original.id) ?? false),
        ),
      ),
    );
    if (next == null || !mounted) return;
    if (quick) {
      await login(next);
      return;
    }
    if (original?.key != next.key &&
        vault.hosts.any((h) => h.key == next.key)) {
      message('相同登录地址已存在。');
      return;
    }
    final items = [...vault.hosts];
    if (original == null) {
      items.add(next);
    } else {
      items[items.indexOf(original)] = next;
    }
    if (await save(items) && mounted) {
      setState(_resetFilters);
    }
  }

  Future<void> import() async {
    try {
      final file = await openFile();
      if (file == null || !mounted) return;
      if (await file.length() > 20 * 1024 * 1024) {
        throw const FormatException('备份超过 20 MB。');
      }
      if (!mounted) return;
      final auth = await showDialog<Login>(
        context: context,
        builder: (_) => const LoginDialog(),
      );
      if (!mounted || auth == null) return;
      setState(() => busy = true);
      final text = await file.readAsString();
      final phrase = auth.secret;
      final result = await Isolate.run(() => importBackup(text, phrase));
      if (!mounted) return;
      final existing = vault.hosts.map((h) => h.key).toSet();
      final extra = result.hosts
          .where((h) => !existing.contains(h.key))
          .toList();
      final skipped = result.skipped + result.hosts.length - extra.length;
      setState(() => busy = false);
      if (extra.isEmpty) {
        message('没有新主机，已跳过 $skipped 项。');
        return;
      }
      if (!await confirm(
            context,
            '导入 ${extra.length} 台主机？',
            '已跳过 $skipped 个重复或需跳板的条目。仅导入主机资料，不导入登录凭据、指纹或启动命令。',
            '导入',
          ) ||
          !mounted) {
        return;
      }
      if (await save([...vault.hosts, ...extra]) && mounted) {
        setState(_resetFilters);
        message('已导入 ${extra.length} 台主机');
      }
    } on FormatException catch (e) {
      message(e.message);
    } catch (_) {
      message('无法读取备份文件。');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> clearCache() async {
    try {
      final bytes = await TransferCache.size();
      if (!mounted ||
          !await confirm(
            context,
            '清理本机传输缓存？',
            '将删除所有账号的本机断点（${(bytes / 1048576).toStringAsFixed(2)} MiB）及分享临时文件。中断的传输需要重新开始，远端临时文件不会删除。',
            '清理',
            destructive: true,
          )) {
        return;
      }
      await MobileTransfer.clear();
      if (mounted) message('已清理传输缓存。');
    } on FormatException catch (e) {
      if (mounted) message(e.message);
    } catch (_) {
      if (mounted) message('无法清理缓存，请稍后重试。');
    }
  }

  Future<void> action(String action, Host h) async {
    switch (action) {
      case 'shortcuts':
        await Navigator.push<void>(
          context,
          MaterialPageRoute(
            builder: (_) => ShortcutEditor(_keyboard(h), h.name),
          ),
        );
      case 'tools':
        await Navigator.push<void>(
          context,
          MaterialPageRoute(builder: (_) => SessionTools(null, vault, h)),
        );
        if (mounted) setState(() {});
      case 'edit':
        await edit(original: h);
      case 'favorite':
        await save([
          for (final item in vault.hosts)
            if (item == h)
              Host.fromMap({...h.toMap(), 'favorite': !h.favorite})
            else
              item,
        ]);
      case 'delete':
        if (vault.account?.base.referenced.contains(h.id) ?? false) {
          message('此主机仍被跳板链或隧道引用，请先在桌面端解除关联。');
          return;
        }
        if (await confirm(
              context,
              '移除主机？',
              vault.account == null
                  ? h.endpoint
                  : '${h.endpoint}\n同步后也会从其他设备移除。',
              '移除',
              destructive: true,
            ) &&
            mounted) {
          await save([...vault.hosts]..remove(h));
        }
      case 'pin':
        if (await confirm(
              context,
              '移除信任指纹？',
              '${h.pinKey}\n${vault.pins[h.pinKey]}\n下次连接需要重新核对。',
              '移除',
              destructive: true,
            ) &&
            mounted) {
          await save(vault.hosts, {...vault.pins}..remove(h.pinKey));
        }
    }
  }

  Future<void> _workspaceAction(String action) async {
    switch (action) {
      case 'projects':
        final account = vault.account;
        if (account == null) return;
        final choice = await Navigator.push<ProjectChoice>(
          context,
          MaterialPageRoute(builder: (_) => ProjectsPage(vault, account)),
        );
        if (!mounted ||
            choice == null ||
            !choice.foreground.active ||
            !identical(account, vault.account)) {
          return;
        }
        final host = savedHost(vault, account, hostRef(choice.host));
        if (host != null) await login(host, projectId: choice.projectId);
      case 'import':
        return import();
      case 'cache':
        return clearCache();
      case 'team':
      case 'identities':
        final before = vault.account;
        await Navigator.push<void>(
          context,
          MaterialPageRoute(
            builder: (_) =>
                action == 'team' ? TeamPage(vault) : Identities(vault),
          ),
        );
        if (!mounted) return;
        setState(() {
          if (before != null && vault.account == null) closeAll();
        });
    }
  }

  Widget _buildHostRow(PosternColors c, Host h) {
    final meta = [
      if (h.proxyJumpId.isNotEmpty) '经跳板机',
      if (h.mosh) 'Mosh',
      if (h.proxy case final proxy?)
        '${(proxy['kind'] as String).toUpperCase()} 代理',
      if (h.group.isNotEmpty) h.group,
      for (final tag in h.tags) '#$tag',
    ].join(' · ');

    return ListTile(
      onTap: () => login(h),
      contentPadding: const EdgeInsets.only(left: 16, right: 4),
      title: Row(
        children: [
          if (h.favorite) ...[
            Icon(
              Icons.star_rounded,
              size: 16,
              color: c.warning,
              semanticLabel: '已收藏',
            ),
            const SizedBox(width: 6),
          ],
          Flexible(
            child: Text(
              h.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: c.textPrimary,
                fontSize: 15,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            h.endpoint,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: PosternTheme.monoStyle(
              fontSize: 12.5,
              color: c.textSecondary,
            ),
          ),
          if (meta.isNotEmpty)
            Text(
              meta,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: c.textMuted),
            ),
        ],
      ),
      trailing: PopupMenuButton<String>(
        tooltip: '主机操作',
        onSelected: (value) => action(value, h),
        itemBuilder: (_) => [
          PopupMenuItem(
            value: 'favorite',
            child: Text(h.favorite ? '取消收藏' : '加入收藏'),
          ),
          const PopupMenuItem(value: 'edit', child: Text('编辑')),
          const PopupMenuItem(value: 'tools', child: Text('片段与转发')),
          const PopupMenuItem(value: 'shortcuts', child: Text('快捷键布局')),
          if (vault.pins.containsKey(h.pinKey))
            const PopupMenuItem(value: 'pin', child: Text('移除信任指纹')),
          PopupMenuItem(
            value: 'delete',
            child: Text('移除主机', style: TextStyle(color: c.danger)),
          ),
        ],
      ),
    );
  }

  Widget _buildFilters(
    PosternColors c,
    List<String> groups,
    String? activeGroup,
  ) {
    Widget option(String label, bool selected, VoidCallback onTap) {
      return Semantics(
        selected: selected,
        child: TextButton(
          onPressed: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 160),
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 13.5,
                color: selected ? c.accentText : c.textMuted,
                fontWeight: selected ? FontWeight.w700 : FontWeight.w400,
              ),
            ),
          ),
        ),
      );
    }

    return SizedBox(
      height: 46,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 4),
        children: [
          option(
            '全部',
            !favorites && activeGroup == null,
            () => setState(() {
              favorites = false;
              selectedGroup = null;
            }),
          ),
          option(
            '收藏',
            favorites,
            () => setState(() {
              favorites = !favorites;
              selectedGroup = null;
            }),
          ),
          for (final group in groups)
            option(
              group,
              activeGroup == group,
              () => setState(() {
                selectedGroup = activeGroup == group ? null : group;
                favorites = false;
              }),
            ),
        ],
      ),
    );
  }

  Widget _buildSearch(
    PosternColors c,
    List<String> groups,
    String? activeGroup,
  ) {
    return LayoutBuilder(
      builder: (context, size) {
        final wide = size.maxWidth >= 520;
        final filters = _buildFilters(c, groups, activeGroup);
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 8, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: search,
                      textInputAction: TextInputAction.search,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: '搜索主机',
                        prefixIcon: const Icon(Icons.search_rounded, size: 20),
                        suffixIcon: search.text.isEmpty
                            ? null
                            : IconButton(
                                icon: const Icon(Icons.clear_rounded, size: 18),
                                tooltip: '清除',
                                onPressed: () => setState(() {
                                  search.clear();
                                  query = '';
                                }),
                              ),
                      ),
                      onChanged: (text) =>
                          setState(() => query = text.trim().toLowerCase()),
                    ),
                  ),
                  if (wide) Expanded(child: filters),
                  TextButton(
                    onPressed: () => edit(quick: true),
                    child: const Text('快速连接'),
                  ),
                ],
              ),
              if (!wide) filters,
            ],
          ),
        );
      },
    );
  }

  Widget _emptyInventory(PosternColors c) {
    final empty = vault.hosts.isEmpty;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              empty ? '暂无主机' : '没有匹配的主机',
              style: TextStyle(
                color: c.textSecondary,
                fontSize: 16,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 16),
            if (empty) ...[
              FilledButton.icon(
                onPressed: () => edit(),
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('添加第一台主机'),
              ),
              TextButton(
                onPressed: () => edit(quick: true),
                child: const Text('快速连接'),
              ),
            ] else
              TextButton(
                onPressed: () => setState(_resetFilters),
                child: const Text('重置筛选'),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildSessionBar(BuildContext context) {
    final onTerminal = active > 0;
    final barColors = onTerminal
        ? PosternColors.dark
        : PosternColors.of(context);
    final barTheme = onTerminal ? PosternTheme.dark() : Theme.of(context);
    return Theme(
      data: barTheme,
      child: Container(
        decoration: BoxDecoration(
          color: barColors.rail,
          border: Border(top: BorderSide(color: barColors.borderSubtle)),
        ),
        child: SafeArea(
          top: false,
          child: SizedBox(
            height: 54,
            child: Listener(
              behavior: HitTestBehavior.opaque,
              onPointerDown: (event) => _swipe = _swipe == null ? event : null,
              onPointerCancel: (_) => _swipe = null,
              onPointerUp: _swipeEnd,
              child: Row(
                children: [
                  IconButton(
                    tooltip: '主机列表',
                    onPressed: () => select(0),
                    icon: Icon(
                      Icons.dns_outlined,
                      color: active == 0
                          ? barColors.accentText
                          : barColors.textSecondary,
                    ),
                  ),
                  if (MediaQuery.sizeOf(context).width >= 800 &&
                      sessions.length >= 2 &&
                      active > 0)
                    IconButton(
                      tooltip: pinned == 0 ? '左右分屏' : '结束分屏',
                      onPressed: split,
                      icon: Icon(
                        pinned == 0
                            ? Icons.vertical_split
                            : Icons.close_fullscreen,
                        color: pinned != 0
                            ? barColors.accentText
                            : barColors.textSecondary,
                      ),
                    ),
                  Expanded(
                    child: SingleChildScrollView(
                      controller: _tabScroll,
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      child: Row(
                        children: [
                          for (final (index, route) in sessions.indexed)
                            Padding(
                              key: GlobalObjectKey(route),
                              padding: const EdgeInsets.only(right: 6),
                              child: GestureDetector(
                                onLongPress: () => _rename(route),
                                child: InputChip(
                                  selected: active == index + 1,
                                  showCheckmark: false,
                                  side: BorderSide(
                                    color: active == index + 1
                                        ? barColors.accentBorder
                                        : barColors.border,
                                  ),
                                  label: ConstrainedBox(
                                    constraints: const BoxConstraints(
                                      maxWidth: 140,
                                    ),
                                    child: Text(
                                      '${index + 1} · ${_aliases[route] ?? route.last.host.name}',
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                  onSelected: (_) => select(index + 1),
                                  onDeleted: () => closeSession(route),
                                  deleteButtonTooltipMessage: '关闭会话',
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    // The outer scaffold consumes keyboard insets before laying out the panes.
    final keyboardOpen = MediaQuery.viewInsetsOf(context).bottom > 0;
    return PopScope(
      canPop: active == 0,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && active != 0) select(0);
      },
      child: Scaffold(
        body: CallbackShortcuts(
          bindings: {
            const SingleActivator(LogicalKeyboardKey.tab, control: true): () =>
                select(sessions.isEmpty ? 0 : active % sessions.length + 1),
            const SingleActivator(
              LogicalKeyboardKey.keyD,
              control: true,
              shift: true,
            ): split,
            const SingleActivator(
              LogicalKeyboardKey.keyW,
              control: true,
              shift: true,
            ): () {
              if (active > 0) closeSession(sessions[active - 1]);
            },
            const SingleActivator(
              LogicalKeyboardKey.keyH,
              control: true,
              shift: true,
            ): () =>
                select(0),
          },
          child: LayoutBuilder(
            builder: (context, size) {
              final dual =
                  size.maxWidth >= 800 &&
                  pinned > 0 &&
                  pinned != active &&
                  active > 0;
              final width = dual ? (size.maxWidth - 2) / 2 : size.maxWidth;
              return Stack(
                children: [
                  Positioned.fill(
                    child: Offstage(
                      offstage: active != 0,
                      child: ExcludeFocus(
                        excluding: active != 0,
                        child: inventory(
                          context,
                          compact: keyboardOpen && size.maxHeight < 260,
                        ),
                      ),
                    ),
                  ),
                  if (dual)
                    Positioned(
                      top: 0,
                      bottom: 0,
                      left: width,
                      width: 2,
                      child: const ColoredBox(color: Color(0xFF273145)),
                    ),
                  for (final (index, route) in sessions.indexed)
                    Positioned(
                      key: ObjectKey(route),
                      top: 0,
                      bottom: 0,
                      width: width,
                      left: dual && index + 1 == active ? width + 2 : 0,
                      child: Offstage(
                        offstage:
                            active != index + 1 &&
                            (!dual || pinned != index + 1),
                        child: Listener(
                          onPointerDown: (_) {
                            if (dual && pinned == index + 1) {
                              FocusManager.instance.primaryFocus?.unfocus();
                            }
                          },
                          child: ExcludeFocus(
                            excluding:
                                active != index + 1 &&
                                (!dual || pinned != index + 1),
                            child: Console(
                              route,
                              vault,
                              active: active == index + 1,
                              visible:
                                  active == index + 1 ||
                                  dual && pinned == index + 1,
                              alias: _aliases[route],
                              initialProjectId: _projects[route],
                              shortcuts: _keyboard(route.last.host),
                              home: () => select(0),
                              close: () => closeSession(route),
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              );
            },
          ),
        ),
        bottomNavigationBar: sessions.isEmpty
            ? null
            : _buildSessionBar(context),
      ),
    );
  }

  Widget inventory(BuildContext context, {required bool compact}) {
    final c = PosternColors.of(context);
    final groups =
        vault.hosts
            .map((h) => h.group)
            .where((g) => g.isNotEmpty)
            .toSet()
            .toList()
          ..sort();
    final activeGroup = selectedGroup != null && groups.contains(selectedGroup)
        ? selectedGroup
        : null;
    final filtered =
        vault.hosts
            .where(
              (h) =>
                  (!favorites || h.favorite) &&
                  (activeGroup == null || h.group == activeGroup) &&
                  '${h.name} ${h.endpoint} ${h.group} ${h.tags.join(' ')}'
                      .toLowerCase()
                      .contains(query),
            )
            .toList()
          ..sort(
            (a, b) => a.favorite == b.favorite
                ? a.name.compareTo(b.name)
                : a.favorite
                ? -1
                : 1,
          );

    final account = vault.account;
    final hasHosts = vault.hosts.isNotEmpty;
    final syncPending = account != null && vault.pending;
    final hostList = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      slivers: [
        if (busy)
          const SliverToBoxAdapter(
            child: LinearProgressIndicator(minHeight: 2),
          ),
        if (hasHosts)
          SliverToBoxAdapter(child: _buildSearch(c, groups, activeGroup)),
        if (filtered.isEmpty)
          SliverFillRemaining(
            hasScrollBody: false,
            child: busy ? const SizedBox.shrink() : _emptyInventory(c),
          )
        else
          SliverList.separated(
            itemCount: filtered.length,
            itemBuilder: (_, i) => _buildHostRow(c, filtered[i]),
            separatorBuilder: (_, _) =>
                const Divider(indent: 16, endIndent: 16),
          ),
      ],
    );

    final toolbar = AppBar(
      titleSpacing: 16,
      title: const Text(
        'Postern',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      actions: [
        if (AppLock.of(context) case final lock?)
          IconButton(
            tooltip: '应用锁',
            onPressed: () => lock.settings(context),
            icon: Icon(
              lock.enabled ? Icons.lock_rounded : Icons.lock_open_rounded,
              color: lock.enabled ? c.accentText : c.textSecondary,
            ),
          ),
        IconButton(
          tooltip: '加密同步',
          onPressed: busy || failed ? null : syncSettings,
          icon: account == null
              ? const Icon(Icons.cloud_outlined)
              : syncPending
              ? Icon(
                  Icons.cloud_upload_outlined,
                  color: c.warning,
                  semanticLabel: '待上传改动',
                )
              : Icon(
                  Icons.cloud_done_outlined,
                  color: c.accentText,
                  semanticLabel: '已同步至版本 ${account.revision}',
                ),
        ),
        if (hasHosts)
          IconButton(
            tooltip: '新建主机',
            icon: const Icon(Icons.add_rounded),
            onPressed: busy || failed ? null : () => edit(),
          ),
        PopupMenuButton<String>(
          tooltip: '工作区工具',
          enabled: !busy && !failed,
          icon: const Icon(Icons.more_vert_rounded),
          onSelected: _workspaceAction,
          itemBuilder: (_) => [
            if (account != null)
              const PopupMenuItem(value: 'team', child: Text('团队工作区')),
            if (account != null)
              const PopupMenuItem(value: 'projects', child: Text('同步项目')),
            const PopupMenuItem(value: 'identities', child: Text('身份与密钥')),
            const PopupMenuItem(value: 'import', child: Text('导入加密备份')),
            const PopupMenuItem(value: 'cache', child: Text('清理传输缓存')),
          ],
        ),
      ],
    );
    return Scaffold(
      appBar: compact && hasHosts ? null : toolbar,
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: failed
                ? TextButton(onPressed: load, child: const Text('安全存储不可用，点击重试'))
                : AbsorbPointer(
                    absorbing: busy,
                    child: account == null
                        ? hostList
                        : RefreshIndicator(
                            color: c.accent,
                            onRefresh: refresh,
                            child: hostList,
                          ),
                  ),
          ),
        ),
      ),
    );
  }
}
