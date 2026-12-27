import 'package:material_ui/material_ui.dart';

import 'app_lock.dart';
import 'continuity.dart';
import 'device_notes.dart';
import 'dialogs.dart';
import 'files.dart';
import 'hosts.dart';
import 'preview_browser.dart';
import 'project_editor.dart';
import 'snippet.dart';
import 'snippet_form.dart';
import 'sync.dart';
import 'vault.dart';
import 'workspace.dart';

typedef ProjectChoice = ({
  String projectId,
  Host host,
  String? command,
  ForegroundAction foreground,
});

class ProjectsPage extends StatefulWidget {
  final Vault vault;
  final SyncAccount account;
  final SessionAccess? session;
  final String? cwd, initialProjectId;
  final bool Function()? bracketedPaste;
  const ProjectsPage(
    this.vault,
    this.account, {
    this.session,
    this.cwd,
    this.initialProjectId,
    this.bracketedPaste,
    super.key,
  });

  @override
  State<ProjectsPage> createState() => _ProjectsPageState();
}

class _ProjectsPageState extends State<ProjectsPage> {
  int? revision;
  List<Json> projects = [];
  late String? expanded = widget.initialProjectId;
  String error = '';
  bool busy = false;
  SessionAccess? get session => widget.session;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) refresh();
    });
  }

  AccountAction startAction() =>
      AccountAction(context, widget.vault, widget.account, session: session);

  Future<void> run(Future<void> Function(AccountAction) operation) async {
    if (busy) return;
    final action = startAction();
    setState(() {
      busy = true;
      error = '';
    });
    try {
      action.check();
      await operation(action);
    } on Revoked {
      if (identical(widget.account, widget.vault.account)) {
        if (mounted) Navigator.popUntil(context, (route) => route.isFirst);
        await widget.vault.revoke();
      }
    } catch (e) {
      error = switch (e) {
        SyncError() => e.message,
        FormatException() => e.message,
        _ => '无法打开项目，请检查连接后刷新。',
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> refresh() => run((action) async {
    final doc = await widget.account.loadProjects();
    action.check();
    revision = doc.revision;
    projects = doc.items;
    if (expanded != null && !projects.any((p) => p['id'] == expanded)) {
      expanded = null;
      error = '该项目已从账号移除。';
    }
  });

  Future<void> save(
    AccountAction action,
    int? baseRevision,
    List<Json> next,
  ) async {
    action.check();
    if (baseRevision == null || revision != baseRevision) {
      throw const SyncError('账号或连接已变化，请刷新项目。');
    }
    final updated = await widget.account.saveProjects(baseRevision, next);
    action.check();
    revision = updated;
    projects = next;
  }

  Future<void> edit([Json? before]) => run((_) async {
    final baseRevision = revision;
    final saved = await Navigator.push<Json>(
      context,
      MaterialPageRoute(
        builder: (_) => ProjectEditor(
          widget.vault,
          widget.account,
          session: session,
          cwd: widget.cwd,
          original: before,
          save: (action, project) => save(action, baseRevision, [
            for (final existing in projects)
              if (existing['id'] == project['id']) project else existing,
            if (before == null) project,
          ]),
        ),
      ),
    );
    if (saved != null) expanded = saved['id'];
  });

  Future<void> remove(Json project) => run((action) async {
    if (!await confirm(
      context,
      '从账号删除项目？',
      '${project["name"]}\n不会删除主机、片段或远端文件。',
      '删除',
      destructive: true,
    )) {
      return;
    }
    action.check();
    await save(
      action,
      revision,
      projects.where((p) => p['id'] != project['id']).toList(),
    );
    expanded = null;
  });

  Future<void> files(Json entry) => run((action) async {
    final access = session!;
    final path = entry['cwd'] as String;
    if (!matchesHost(access.host, entry) ||
        !await confirm(
          context,
          '打开远端目录？',
          '${access.host.endpoint}\n${path.isEmpty ? '主目录' : path}',
          '打开',
        )) {
      return;
    }
    action.check();
    if (!mounted) return;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => RemoteFiles(
          access.connection,
          access.host.name,
          widget.vault.storage,
          initialPath: path.isEmpty ? '.' : path,
          sendLocation: DeviceNotes(access).sendLocation,
        ),
      ),
    );
  });

  Future<void> preview(Json entry, Json port) => run((action) async {
    final access = session!;
    if (!matchesHost(access.host, entry) ||
        !await confirm(
          context,
          '通过 SSH 预览？',
          '${access.host.endpoint}\n${portLabel(port)}\n\n网页可运行同源脚本，请只打开可信服务。关闭页面、锁定应用或 30 分钟后停止。',
          '打开预览',
        )) {
      return;
    }
    action.check();
    final tunnel = await access.connection.startPreview(
      access.host,
      Uri(scheme: port['protocol'], host: port['host'], port: port['port']),
      DateTime.now().add(const Duration(minutes: 30)),
      () => action.active,
    );
    try {
      action.check();
      if (!mounted) return;
      await Navigator.push<void>(
        context,
        MaterialPageRoute(builder: (_) => PreviewBrowser(tunnel)),
      );
    } finally {
      tunnel.stop();
    }
  });

  Future<void> useSnippet(Json project, Json snippet) => run((action) async {
    final access = session!;
    var confirmation = action;
    final command = snippet['command'] as String;
    final template = hasSnippetVariables(command);
    final text = template
        ? await Navigator.push<String>(
            context,
            MaterialPageRoute(
              builder: (_) => SnippetForm(
                name: snippet['name'],
                command: command,
                host: access.host,
                canInsert: true,
                bracketedPaste: widget.bracketedPaste,
                confirm: (form, text) async {
                  if (!mounted) return false;
                  final attempt = startAction();
                  if (attempt.active) {
                    if (!await confirmSnippet(form, access.host, text)) {
                      return false;
                    }
                    if (attempt.active) {
                      confirmation = attempt;
                      return true;
                    }
                  }
                  if (form.mounted) {
                    ScaffoldMessenger.of(form).showSnackBar(
                      const SnackBar(content: Text('确认已失效，请重新核对目标。')),
                    );
                  }
                  return false;
                },
              ),
            ),
          )
        : normalizeSnippet(command);
    if (text == null || !mounted) return;
    final issue = snippetIssue(
      text,
      bracketedPaste: widget.bracketedPaste?.call() ?? false,
    );
    if (issue != null) throw SyncError(issue);
    if (!template && !await confirmSnippet(context, access.host, text)) return;
    confirmation.check();
    if (!sameJson(projectSnippets(widget.vault)[snippet['id']], snippet)) {
      throw const SyncError('片段已变化，请刷新后重新选择。');
    }
    if (mounted) {
      Navigator.pop<ProjectChoice>(context, (
        projectId: project['id'] as String,
        host: access.host,
        command: text,
        foreground: confirmation.foreground,
      ));
    }
  });

  void login(Json project, Json entry) {
    final current = savedHost(widget.vault, widget.account, entry);
    if (current == null) {
      setState(() => error = '主机已失效，请同步主机列表。');
      return;
    }
    Navigator.pop<ProjectChoice>(context, (
      projectId: project['id'] as String,
      host: current,
      command: null,
      foreground: ForegroundAction(context),
    ));
  }

  Widget entryTile(Json project, Json entry) {
    final host = savedHost(widget.vault, widget.account, entry);
    final current =
        host != null && session != null && matchesHost(session!.host, entry);
    final path = entry['cwd'] as String;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ListTile(
          title: Text(host?.name ?? '主机已失效'),
          subtitle: Text(
            '${host?.endpoint ?? entryEndpoint(entry)}\n${path.isEmpty ? '主目录' : path}',
          ),
        ),
        if (host != null && (session == null || current))
          TextButton.icon(
            onPressed: busy
                ? null
                : current
                ? () => files(entry)
                : () => login(project, entry),
            icon: Icon(current ? Icons.folder_open : Icons.terminal),
            label: Text(current ? '打开远端目录' : '登录主机'),
          ),
        for (final port in List<Json>.from(entry['ports']))
          ListTile(
            leading: const Icon(Icons.language),
            title: Text(port['name']),
            subtitle: Text(portLabel(port)),
            enabled: !busy && current,
            onTap: () => preview(entry, port),
          ),
      ],
    );
  }

  Widget details(Json project) {
    final entries = List<Json>.from(project['entries']);
    final snippets = projectSnippets(widget.vault);
    final matched =
        session != null &&
        entries.any((entry) => matchesHost(session!.host, entry));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (session != null && !matched) const Text('当前主机不在此项目中，请在匹配的主机上使用。'),
        for (final entry in entries) entryTile(project, entry),
        for (final id in project['snippetIds'])
          ListTile(
            leading: const Icon(Icons.code),
            title: Text(snippets[id]?['name'] ?? '片段已失效 · $id'),
            enabled: !busy && matched && snippets.containsKey(id),
            onTap: () => useSnippet(project, snippets[id]!),
          ),
        Wrap(
          children: [
            TextButton(
              onPressed: busy ? null : () => edit(project),
              child: const Text('编辑项目'),
            ),
            TextButton(
              onPressed: busy ? null : () => remove(project),
              child: const Text('删除项目'),
            ),
          ],
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('同步项目'),
      actions: [
        IconButton(
          tooltip: '刷新项目',
          onPressed: busy ? null : refresh,
          icon: const Icon(Icons.refresh),
        ),
        IconButton(
          tooltip: '新建项目',
          onPressed: busy || revision == null || projects.length >= 40
              ? null
              : edit,
          icon: const Icon(Icons.add),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Text(session?.host.endpoint ?? '选择主机并登录后，可打开工作目录、预览端口或插入片段。'),
          if (busy && ModalRoute.isCurrentOf(context) == true)
            const LinearProgressIndicator(),
          if (error.isNotEmpty)
            Text(
              error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          if (!busy && projects.isEmpty && error.isEmpty)
            const Text('暂无项目，点右上角新建。'),
          for (final project in projects) ...[
            ListTile(
              title: Text(project['name']),
              subtitle: Text(
                '${project["entries"].length} 个工作目录 · ${project["snippetIds"].length} 个片段',
              ),
              trailing: Icon(
                expanded == project['id']
                    ? Icons.expand_less
                    : Icons.expand_more,
              ),
              onTap: busy
                  ? null
                  : () => setState(
                      () => expanded = expanded == project['id']
                          ? null
                          : project['id'],
                    ),
            ),
            if (expanded == project['id']) details(project),
            const Divider(),
          ],
        ],
      ),
    ),
  );
}
