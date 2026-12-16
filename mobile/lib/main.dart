import 'dart:isolate';

import 'package:flutter/services.dart';
import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'console.dart';
import 'connection.dart';
import 'dialogs.dart';
import 'hosts.dart';
import 'identities.dart';
import 'team_page.dart';
import 'transfer.dart';
import 'transfer_cache.dart';
import 'team.dart';
import 'sync_page.dart';
import 'session_tools.dart';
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
    ThemeData theme(Brightness brightness) {
      final colors = ColorScheme.fromSeed(
        seedColor: const Color(0xff4b50ba),
        brightness: brightness,
      );
      return ThemeData(
        colorScheme: colors,
        inputDecorationTheme: const InputDecorationTheme(
          border: OutlineInputBorder(
            borderRadius: BorderRadius.all(Radius.circular(8)),
          ),
        ),
      );
    }

    return MaterialApp(
      title: 'Postern',
      debugShowCheckedModeBanner: false,
      theme: theme(Brightness.light),
      darkTheme: theme(Brightness.dark),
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
    if (!await confirm(context, '关闭会话？', route.last.host.endpoint, '断开连接') ||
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
    if (before?.username != vault.account?.username ||
        before?.endpoint != vault.account?.endpoint) {
      closeAll();
    }
    search.clear();
    setState(() {
      favorites = false;
      query = '';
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
      search.clear();
      setState(() {
        query = '';
        favorites = false;
      });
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
        search.clear();
        setState(() {
          favorites = false;
          query = '';
        });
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
            ) &&
            mounted) {
          await save(vault.hosts, {...vault.pins}..remove(h.pinKey));
        }
    }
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
            : SafeArea(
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
                        icon: const Icon(Icons.dns_outlined),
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
                          ),
                        ),
                      for (final (index, route) in sessions.indexed)
                        Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: InputChip(
                            selected: active == index + 1,
                            showCheckmark: false,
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
                    ],
                  ),
                ),
              ),
      ),
    );
  }

  Widget inventory(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final filtered =
        vault.hosts
            .where(
              (h) =>
                  (!favorites || h.favorite) &&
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
        title: const Text(
          'Postern',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
        centerTitle: false,
        actions: [
          PopupMenuButton<String>(
            tooltip: '工作区工具',
            enabled: !busy && !failed,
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
                const PopupMenuItem(value: 'team', child: Text('团队工作区')),
              const PopupMenuItem(value: 'identities', child: Text('身份与密钥')),
              const PopupMenuItem(value: 'cache', child: Text('清理传输缓存')),
            ],
          ),
          if (AppLock.of(context) case final lock?)
            IconButton(
              tooltip: '应用锁',
              onPressed: () => lock.settings(context),
              icon: Icon(lock.enabled ? Icons.lock : Icons.lock_open),
            ),
          IconButton(
            tooltip: '加密同步',
            icon: Icon(
              vault.account == null
                  ? Icons.cloud_outlined
                  : vault.pending
                  ? Icons.cloud_upload_outlined
                  : Icons.cloud_done_outlined,
            ),
            onPressed: busy || failed ? null : syncSettings,
          ),
          IconButton(
            tooltip: '导入加密备份',
            icon: const Icon(Icons.file_open_outlined),
            onPressed: busy || failed ? null : import,
          ),
          IconButton(
            tooltip: '新建主机',
            icon: const Icon(Icons.add),
            onPressed: busy || failed ? null : () => edit(),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: failed
                ? TextButton(onPressed: load, child: const Text('安全存储不可用，点击重试'))
                : AbsorbPointer(
                    absorbing: busy,
                    child: Column(
                      children: [
                        if (busy) const LinearProgressIndicator(),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                          child: TextField(
                            controller: search,
                            decoration: InputDecoration(
                              hintText: '搜索主机、分组或地址',
                              prefixIcon: const Icon(Icons.search),
                              suffixIcon: query.isEmpty
                                  ? null
                                  : IconButton(
                                      icon: const Icon(Icons.clear),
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
                        Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 16,
                            vertical: 6,
                          ),
                          child: Row(
                            children: [
                              Expanded(
                                child: Text(
                                  '主机  ${filtered.length}',
                                  style: Theme.of(context)
                                      .textTheme
                                      .titleMedium,
                                ),
                              ),
                              FilterChip(
                                label: const Text('收藏'),
                                selected: favorites,
                                avatar: const Icon(
                                  Icons.star_outline,
                                  size: 17,
                                ),
                                onSelected: (v) =>
                                    setState(() => favorites = v),
                              ),
                            ],
                          ),
                        ),
                        Expanded(
                          child: filtered.isEmpty
                              ? Center(
                                  child: SingleChildScrollView(
                                    child: Column(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          Icons.dns_outlined,
                                          size: 40,
                                          color: colors.primary,
                                        ),
                                        const SizedBox(height: 12),
                                        Text(
                                          vault.hosts.isEmpty
                                              ? '暂无主机'
                                              : '没有匹配的主机',
                                        ),
                                        if (vault.hosts.isEmpty)
                                          TextButton(
                                            onPressed: () => edit(),
                                            child: const Text('添加第一台主机'),
                                          ),
                                      ],
                                    ),
                                  ),
                                )
                              : RefreshIndicator(
                                  onRefresh: refresh,
                                  child: ListView.separated(
                                    physics:
                                        const AlwaysScrollableScrollPhysics(),
                                    itemCount: filtered.length,
                                    separatorBuilder: (_, _) =>
                                        const Divider(height: 1, indent: 68),
                                    itemBuilder: (_, i) {
                                      final h = filtered[i];
                                      return ListTile(
                                        leading: Icon(
                                          h.favorite
                                              ? Icons.star
                                              : Icons.dns_outlined,
                                          color: h.favorite
                                              ? Colors.amber.shade700
                                              : colors.primary,
                                        ),
                                        title: Text(
                                          h.name,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                        subtitle: Text(
                                          [
                                            h.endpoint,
                                            if (h.proxyJumpId.isNotEmpty)
                                              '经跳板机',
                                            if (h.group.isNotEmpty) h.group,
                                          ].join(' · '),
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                        onTap: () => login(h),
                                        trailing: PopupMenuButton<String>(
                                          tooltip: '主机操作',
                                          onSelected: (v) => action(v, h),
                                          itemBuilder: (_) => [
                                            PopupMenuItem(
                                              value: 'favorite',
                                              child: Text(
                                                h.favorite ? '取消收藏' : '加入收藏',
                                              ),
                                            ),
                                            const PopupMenuItem(
                                              value: 'edit',
                                              child: Text('编辑'),
                                            ),
                                            const PopupMenuItem(
                                              value: 'tools',
                                              child: Text('片段与转发'),
                                            ),
                                            if (vault.pins.containsKey(
                                              h.pinKey,
                                            ))
                                              const PopupMenuItem(
                                                value: 'pin',
                                                child: Text('移除信任指纹'),
                                              ),
                                            const PopupMenuItem(
                                              value: 'delete',
                                              child: Text('移除主机'),
                                            ),
                                          ],
                                        ),
                                      );
                                    },
                                  ),
                                ),
                        ),
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: SizedBox(
                            width: double.infinity,
                            height: 48,
                            child: FilledButton.icon(
                              icon: const Icon(Icons.terminal),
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
