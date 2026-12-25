import 'dart:isolate';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'connection.dart';
import 'console.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'identities.dart';
import 'session_tools.dart';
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

  void split() {
    if (sessions.length < 2 || active == 0) return;
    setState(() {
      pinned = pinned == 0 ? (active == 1 ? 2 : 1) : 0;
    });
  }

  void select(int index) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      if (index == pinned) pinned = active;
      if (index == 0) pinned = 0;
      active = index;
    });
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
      pinned = 0;
      if (active > index) active--;
    });
  }

  void closeAll() {
    sessions.clear();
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
          before?.endpoint != vault.account?.endpoint) {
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

  Future<void> login(Host host) async {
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
        route.add((host: hop, secret: auth.secret, privateKey: auth.keyText));
      }
    } on SyncError catch (e) {
      message(e.message);
      return;
    }
    if (!mounted) return;
    sessions.add(route);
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

  Widget _buildSyncAction(PosternColors c) {
    final synced = vault.account != null;
    final pending = vault.pending;
    final icon = !synced
        ? Icons.cloud_outlined
        : pending
        ? Icons.cloud_upload_outlined
        : Icons.cloud_done_outlined;
    final dotColor = !synced
        ? null
        : pending
        ? c.warning
        : c.success;

    return IconButton(
      tooltip: '加密同步',
      visualDensity: VisualDensity.compact,
      onPressed: busy || failed ? null : syncSettings,
      icon: Stack(
        clipBehavior: Clip.none,
        children: [
          Icon(icon, color: synced ? c.accentText : c.textSecondary),
          if (dotColor != null)
            Positioned(
              right: -2,
              top: -2,
              child: Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: dotColor,
                  shape: BoxShape.circle,
                  border: Border.all(color: c.rail, width: 1.5),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildFilterChip({
    required PosternColors c,
    required String label,
    required bool selected,
    required VoidCallback onTap,
    IconData? icon,
  }) {
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: FilterChip(
        label: Text(label),
        selected: selected,
        showCheckmark: false,
        avatar: icon == null
            ? null
            : Icon(
                icon,
                size: 16,
                color: selected ? c.accentText : c.textMuted,
              ),
        side: BorderSide(color: selected ? c.accentBorder : c.border),
        onSelected: (_) => onTap(),
      ),
    );
  }

  Widget _buildMetaPill(
    PosternColors c,
    String text, {
    bool accent = false,
    IconData? icon,
  }) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: accent ? c.accentSoft : c.elevated,
        borderRadius: const BorderRadius.all(Radius.circular(999)),
        border: Border.all(color: accent ? c.accentBorder : c.borderSubtle),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 12, color: accent ? c.accentText : c.textMuted),
            const SizedBox(width: 4),
          ],
          Text(
            text,
            style: TextStyle(
              fontSize: 11.5,
              fontWeight: FontWeight.w500,
              color: accent ? c.accentText : c.textSecondary,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildHostCard(PosternColors c, Host h) {
    final hasPin = vault.pins.containsKey(h.pinKey);
    final hasMeta =
        h.group.isNotEmpty ||
        h.proxyJumpId.isNotEmpty ||
        h.mosh ||
        h.proxy != null ||
        h.tags.isNotEmpty;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => login(h),
        hoverColor: c.hover,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 4, 12),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: h.favorite ? c.warningSoft : c.accentSoft,
                  borderRadius: const BorderRadius.all(Radius.circular(10)),
                  border: Border.all(
                    color: h.favorite ? c.warning : c.accentBorder,
                    width: 0.9,
                  ),
                ),
                child: Icon(
                  h.favorite ? Icons.star_rounded : Icons.dns_outlined,
                  size: 20,
                  color: h.favorite ? c.warning : c.accentText,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      h.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: c.textPrimary,
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      h.endpoint,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: PosternTheme.monoStyle(
                        fontSize: 12.5,
                        color: c.textMuted,
                      ),
                    ),
                    if (hasMeta) ...[
                      const SizedBox(height: 6),
                      Wrap(
                        spacing: 6,
                        runSpacing: 4,
                        children: [
                          if (h.group.isNotEmpty)
                            _buildMetaPill(
                              c,
                              h.group,
                              icon: Icons.folder_outlined,
                            ),
                          if (h.proxyJumpId.isNotEmpty)
                            _buildMetaPill(
                              c,
                              '经跳板机',
                              accent: true,
                              icon: Icons.route_outlined,
                            ),
                          if (h.mosh)
                            _buildMetaPill(
                              c,
                              'Mosh',
                              accent: true,
                              icon: Icons.bolt_rounded,
                            ),
                          if (h.proxy != null)
                            _buildMetaPill(
                              c,
                              '${(h.proxy!['kind'] as String).toUpperCase()} 代理',
                              icon: Icons.route_outlined,
                            ),
                          for (final tag in h.tags) _buildMetaPill(c, '#$tag'),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
              PopupMenuButton<String>(
                tooltip: '主机操作',
                icon: Icon(Icons.more_vert_rounded, color: c.textMuted),
                onSelected: (v) => action(v, h),
                itemBuilder: (_) => [
                  PopupMenuItem(
                    value: 'favorite',
                    child: Row(
                      children: [
                        Icon(
                          h.favorite
                              ? Icons.star_outline_rounded
                              : Icons.star_rounded,
                          size: 18,
                          color: c.warning,
                        ),
                        const SizedBox(width: 10),
                        Text(h.favorite ? '取消收藏' : '加入收藏'),
                      ],
                    ),
                  ),
                  PopupMenuItem(
                    value: 'edit',
                    child: Row(
                      children: [
                        Icon(
                          Icons.edit_outlined,
                          size: 18,
                          color: c.textSecondary,
                        ),
                        const SizedBox(width: 10),
                        const Text('编辑'),
                      ],
                    ),
                  ),
                  PopupMenuItem(
                    value: 'tools',
                    child: Row(
                      children: [
                        Icon(
                          Icons.tune_rounded,
                          size: 18,
                          color: c.textSecondary,
                        ),
                        const SizedBox(width: 10),
                        const Text('片段与转发'),
                      ],
                    ),
                  ),
                  if (hasPin)
                    PopupMenuItem(
                      value: 'pin',
                      child: Row(
                        children: [
                          Icon(
                            Icons.fingerprint_rounded,
                            size: 18,
                            color: c.warning,
                          ),
                          const SizedBox(width: 10),
                          const Text('移除信任指纹'),
                        ],
                      ),
                    ),
                  PopupMenuItem(
                    value: 'delete',
                    child: Row(
                      children: [
                        Icon(
                          Icons.delete_outline_rounded,
                          size: 18,
                          color: c.danger,
                        ),
                        const SizedBox(width: 10),
                        Text('移除主机', style: TextStyle(color: c.danger)),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildEmptyState(PosternColors c) {
    final emptyVault = vault.hosts.isEmpty;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Card(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 28),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(
                    color: c.accentSoft,
                    borderRadius: const BorderRadius.all(Radius.circular(14)),
                    border: Border.all(color: c.accentBorder),
                  ),
                  child: Icon(
                    emptyVault ? Icons.dns_outlined : Icons.search_off_rounded,
                    size: 26,
                    color: c.accentText,
                  ),
                ),
                const SizedBox(height: 14),
                Text(
                  emptyVault ? '暂无主机' : '没有匹配的主机',
                  style: TextStyle(
                    color: c.textPrimary,
                    fontSize: 16,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  emptyVault
                      ? '添加常用 SSH 服务器，或通过加密同步从桌面端导入。'
                      : '尝试更换搜索关键词或切换分组筛选。',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: c.textMuted, fontSize: 13.5),
                ),
                const SizedBox(height: 18),
                if (emptyVault)
                  FilledButton.icon(
                    onPressed: () => edit(),
                    icon: const Icon(Icons.add_rounded, size: 18),
                    label: const Text('添加第一台主机'),
                  )
                else
                  OutlinedButton(
                    onPressed: () => setState(_resetFilters),
                    child: const Text('重置筛选'),
                  ),
              ],
            ),
          ),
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
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 8),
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
                for (final (index, route) in sessions.indexed)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: Center(
                      child: InputChip(
                        selected: active == index + 1,
                        showCheckmark: false,
                        side: BorderSide(
                          color: active == index + 1
                              ? barColors.accentBorder
                              : barColors.border,
                        ),
                        label: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 140),
                          child: Text(
                            '${index + 1} · ${route.last.host.name}',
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
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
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
                        child: inventory(context),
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

  Widget inventory(BuildContext context) {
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

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 12,
        title: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 26,
              height: 26,
              decoration: BoxDecoration(
                color: c.accentSoft,
                borderRadius: const BorderRadius.all(Radius.circular(8)),
                border: Border.all(color: c.accentBorder),
              ),
              child: Icon(
                Icons.terminal_rounded,
                size: 15,
                color: c.accentText,
              ),
            ),
            const SizedBox(width: 8),
            const Flexible(
              child: Text(
                'Postern',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
        actions: [
          PopupMenuButton<String>(
            tooltip: '工作区工具',
            enabled: !busy && !failed,
            icon: Icon(Icons.more_vert_rounded, color: c.textSecondary),
            onSelected: (value) async {
              if (value == 'cache') {
                await clearCache();
                return;
              }
              final before = vault.account;
              await Navigator.push<void>(
                context,
                MaterialPageRoute(
                  builder: (_) =>
                      value == 'team' ? TeamPage(vault) : Identities(vault),
                ),
              );
              if (mounted) {
                setState(() {
                  if (before != null && vault.account == null) closeAll();
                });
              }
            },
            itemBuilder: (_) => [
              if (vault.account != null)
                PopupMenuItem(
                  value: 'team',
                  child: Row(
                    children: [
                      Icon(
                        Icons.groups_outlined,
                        size: 18,
                        color: c.accentText,
                      ),
                      const SizedBox(width: 10),
                      const Text('团队工作区'),
                    ],
                  ),
                ),
              PopupMenuItem(
                value: 'identities',
                child: Row(
                  children: [
                    Icon(
                      Icons.key_rounded,
                      size: 18,
                      color: c.textSecondary,
                    ),
                    const SizedBox(width: 10),
                    const Text('身份与密钥'),
                  ],
                ),
              ),
              PopupMenuItem(
                value: 'cache',
                child: Row(
                  children: [
                    Icon(
                      Icons.cleaning_services_outlined,
                      size: 18,
                      color: c.textSecondary,
                    ),
                    const SizedBox(width: 10),
                    const Text('清理传输缓存'),
                  ],
                ),
              ),
            ],
          ),
          if (AppLock.of(context) case final lock?)
            IconButton(
              tooltip: '应用锁',
              visualDensity: VisualDensity.compact,
              onPressed: () => lock.settings(context),
              icon: Icon(
                lock.enabled ? Icons.lock_rounded : Icons.lock_open_rounded,
                color: lock.enabled ? c.accentText : c.textSecondary,
              ),
            ),
          _buildSyncAction(c),
          IconButton(
            tooltip: '导入加密备份',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.file_open_outlined),
            onPressed: busy || failed ? null : import,
          ),
          IconButton(
            tooltip: '新建主机',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.add_rounded),
            onPressed: busy || failed ? null : () => edit(),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: failed
                ? Padding(
                    padding: const EdgeInsets.all(20),
                    child: Card(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.lock_outline_rounded,
                              size: 32,
                              color: c.danger,
                            ),
                            const SizedBox(height: 12),
                            TextButton(
                              onPressed: load,
                              child: const Text('安全存储不可用，点击重试'),
                            ),
                          ],
                        ),
                      ),
                    ),
                  )
                : AbsorbPointer(
                    absorbing: busy,
                    child: Column(
                      children: [
                        if (busy) const LinearProgressIndicator(minHeight: 2),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 12, 16, 6),
                          child: TextField(
                            controller: search,
                            decoration: InputDecoration(
                              isDense: true,
                              hintText: '搜索主机、分组、标签或地址',
                              prefixIcon: const Icon(
                                Icons.search_rounded,
                                size: 20,
                              ),
                              suffixIcon: query.isEmpty
                                  ? null
                                  : IconButton(
                                      icon: const Icon(
                                        Icons.clear_rounded,
                                        size: 18,
                                      ),
                                      tooltip: '清除',
                                      onPressed: () {
                                        search.clear();
                                        setState(() => query = '');
                                      },
                                    ),
                            ),
                            onChanged: (text) => setState(
                              () => query = text.trim().toLowerCase(),
                            ),
                          ),
                        ),
                        SizedBox(
                          height: 44,
                          child: ListView(
                            scrollDirection: Axis.horizontal,
                            padding: const EdgeInsets.symmetric(horizontal: 16),
                            children: [
                              _buildFilterChip(
                                c: c,
                                label: '全部',
                                selected: !favorites && activeGroup == null,
                                onTap: () => setState(() {
                                  favorites = false;
                                  selectedGroup = null;
                                }),
                              ),
                              _buildFilterChip(
                                c: c,
                                label: '收藏',
                                icon: favorites
                                    ? Icons.star_rounded
                                    : Icons.star_outline_rounded,
                                selected: favorites,
                                onTap: () => setState(() {
                                  favorites = !favorites;
                                  if (favorites) selectedGroup = null;
                                }),
                              ),
                              for (final group in groups)
                                _buildFilterChip(
                                  c: c,
                                  label: group,
                                  icon: Icons.folder_outlined,
                                  selected: activeGroup == group,
                                  onTap: () => setState(() {
                                    selectedGroup = activeGroup == group
                                        ? null
                                        : group;
                                    favorites = false;
                                  }),
                                ),
                            ],
                          ),
                        ),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
                          child: Row(
                            children: [
                              Expanded(
                                child: Text(
                                  '主机  ${filtered.length}',
                                  style: TextStyle(
                                    color: c.textMuted,
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w600,
                                    letterSpacing: 0.2,
                                  ),
                                ),
                              ),
                              if (vault.account != null)
                                Text(
                                  vault.pending
                                      ? '待上传改动'
                                      : 'v${vault.account!.revision}',
                                  style: PosternTheme.monoStyle(
                                    fontSize: 12,
                                    color: vault.pending
                                        ? c.warning
                                        : c.textFaint,
                                  ),
                                ),
                            ],
                          ),
                        ),
                        Expanded(
                          child: filtered.isEmpty
                              ? _buildEmptyState(c)
                              : RefreshIndicator(
                                  color: c.accent,
                                  onRefresh: refresh,
                                  child: ListView.separated(
                                    physics:
                                        const AlwaysScrollableScrollPhysics(),
                                    padding: const EdgeInsets.fromLTRB(
                                      16,
                                      4,
                                      16,
                                      16,
                                    ),
                                    itemCount: filtered.length,
                                    separatorBuilder: (_, _) =>
                                        const SizedBox(height: 10),
                                    itemBuilder: (_, i) =>
                                        _buildHostCard(c, filtered[i]),
                                  ),
                                ),
                        ),
                        Container(
                          width: double.infinity,
                          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
                          decoration: BoxDecoration(
                            color: c.rail,
                            border: Border(
                              top: BorderSide(color: c.borderSubtle),
                            ),
                          ),
                          child: SizedBox(
                            width: double.infinity,
                            height: 46,
                            child: FilledButton.icon(
                              icon: const Icon(
                                Icons.terminal_rounded,
                                size: 19,
                              ),
                              onPressed: () => edit(quick: true),
                              label: const Text('快速连接'),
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
}
