import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowUpRight, BookOpen, ChevronRight, Columns2, Command, Copy, Download, HardDrive, KeyRound, Maximize2, Minus, Pencil, Plus,
  Search, Server, Settings2, SquareTerminal, Star, Trash2, X, FolderOpen, ArrowLeftRight, ScrollText, RotateCw, FileKey
} from 'lucide-react'
import type { Workspace, Host } from '../shared/schema'
import type { Forward, SessionEvent } from '../shared/api'
import { api, errorMessage, isDesktop } from './api'
import type { Session, View } from './types'
import { Button, Field, IconButton, Modal, Presence, Toast } from './components/ui'
import { HostForm } from './components/HostForm'
import { Collection } from './components/Collection'
import { TerminalPane } from './components/TerminalPane'
import { Navigation } from './components/Navigation'
import { PagePanel } from './components/PagePanel'
import { useListMotion } from './motion'
import { useNavigation } from './navigation'
import { normalizeSnippet, requiresMultilineConfirmation } from './snippet'
import { formatSshCommand } from '../shared/ssh-command'
import { ContextMenu, type ContextMenuAnchor, type ContextMenuItem } from './components/ContextMenu'
import { CommandPalette, type PaletteItem } from './components/CommandPalette'
import { Identities } from './pages/Identities'
import { BackupPage } from './pages/Backup'
import { SnippetsPage } from './pages/Snippets'
import { SettingsPage } from './pages/Settings'
import { FilesPage } from './pages/Files'
import { ForwardsPage } from './pages/Forwards'

type PromptRequest = Extract<SessionEvent, { type: 'prompt' }>
type Notice = { title: string; lines: string[] }

export function App() {
  const [workspaceRevision, setWorkspaceRevision] = useState(0)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [platform, setPlatform] = useState(''), [secureStorage, setSecureStorage] = useState(false), [version, setVersion] = useState(''), [loadError, setLoadError] = useState('')
  const { route, navigate, back, forward, canBack, canForward } = useNavigation()
  const view = route.view, active = route.sessionId ?? 'home'
  const [toolSessionId, setToolSessionId] = useState(''), [selected, setSelected] = useState('')
  const [sessions, setSessions] = useState<Session[]>([]), [forwards, setForwards] = useState<Forward[]>([])
  const [splitIds, setSplitIds] = useState<[string, string] | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true), [search, setSearch] = useState(''), [collapsed, setCollapsed] = useState<string[]>([])
  const [hostForm, setHostForm] = useState<Host | 'new' | null>(null), [deleteHost, setDeleteHost] = useState<Host | null>(null), [passwordHost, setPasswordHost] = useState<Host | null>(null), [closeSession, setCloseSession] = useState<Session | null>(null)
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null)
  const [multilineSnippet, setMultilineSnippet] = useState<string | null>(null)
  const [hostMenu, setHostMenu] = useState<(ContextMenuAnchor & { hostId: string | null }) | null>(null)
  const [tabMenu, setTabMenu] = useState<(ContextMenuAnchor & { session: Session }) | null>(null)
  const [bulkClose, setBulkClose] = useState<Session[] | null>(null)
  const [prompts, setPrompts] = useState<PromptRequest[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false), [notice, setNotice] = useState<Notice | null>(null)
  const searchRef = useRef<HTMLInputElement>(null), toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null), pastes = useRef(new Map<string, (text: string) => void>()), drag = useRef('')
  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => { setToast({ message, type }); if (toastTimer.current) clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), type === 'error' ? 9000 : 4000) }, [])
  useEffect(() => {
    void api.initialize().then(result => {
      setWorkspace(result.workspace); setPlatform(result.platform); setSecureStorage(result.secureStorage); setVersion(result.version); setSelected(result.workspace.hosts[0]?.id ?? '')
    }).catch(error => setLoadError(errorMessage(error)))
    return () => { if (toastTimer.current) clearTimeout(toastTimer.current) }
  }, [])
  useEffect(() => api.onSession(event => {
    if (event.type === 'prompt') { setPaletteOpen(false); setPrompts(current => [...current.filter(item => item.requestId !== event.requestId), event]) }
    else if (event.type === 'prompt-end') setPrompts(current => current.filter(item => item.requestId !== event.requestId))
  }), [])
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"])')) return
      const mac = platform === 'darwin'
      if ((mac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); setHostForm('new') }
      if ((mac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSidebarOpen(true); requestAnimationFrame(() => searchRef.current?.focus()) }
      if ((mac ? event.metaKey : event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') { event.preventDefault(); setPaletteOpen(true) }
      const target = event.target
      if (event.key === '/' && target instanceof HTMLElement && !target.matches('input,textarea,select,[contenteditable]')) { const field = document.getElementById('collection-search'); if (field && !field.closest('[hidden]')) { event.preventDefault(); field.focus() } }
    }
    window.addEventListener('keydown', keys); return () => window.removeEventListener('keydown', keys)
  }, [platform])
  const onStatus = useCallback((id: string, status: Session['status'], error?: string) => {
    setSessions(list => list.map(session => session.id === id ? { ...session, status: session.status === 'error' && status === 'closed' ? 'error' : status, error: error ?? session.error, password: undefined } : session))
    if (status === 'closed' || status === 'error') setForwards(list => list.filter(tunnel => tunnel.sessionId !== id))
  }, [])
  const registerPaste = useCallback((id: string, fn: ((text: string) => void) | null) => { if (fn) pastes.current.set(id, fn); else pastes.current.delete(id) }, [])
  const prompt = prompts[0] ?? null
  const currentSession = sessions.find(session => session.id === (route.sessionId ?? toolSessionId))
  const focusedSession = view === 'workspace' ? sessions.find(session => session.id === active) : undefined
  const splitActive = view === 'workspace' && !!splitIds && splitIds.includes(active) && splitIds.every(id => sessions.some(session => session.id === id))
  const show = (next: View) => navigate(next)
  useEffect(() => {
    if (route.sessionId && sessions.some(session => session.id === route.sessionId)) setToolSessionId(route.sessionId)
    else if (route.sessionId && workspace) navigate('workspace', undefined, true)
  }, [route.sessionId, sessions, workspace, navigate])
  useEffect(() => {
    function historyKeys(event: KeyboardEvent) {
      if (document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"])')) return
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.matches('input, textarea, select, [contenteditable]') || target.closest('.xterm')) return
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault(); event.stopPropagation(); if (event.key === 'ArrowLeft') back(); else forward()
      }
    }
    window.addEventListener('keydown', historyKeys, true)
    return () => window.removeEventListener('keydown', historyKeys, true)
  }, [back, forward])
  useEffect(() => {
    const session = sessions.find(item => item.id === active)
    document.title = view === 'workspace' && session ? `${session.host.name} — Postern` : 'Postern'
  }, [active, sessions, view])
  useEffect(() => {
    if (splitIds && splitIds.some(id => !sessions.some(session => session.id === id))) setSplitIds(null)
  }, [sessions, splitIds])
  function pasteSnippet(command: string) {
    if (!currentSession) return
    const payload = normalizeSnippet(command)
    navigate('workspace', currentSession.id)
    requestAnimationFrame(() => pastes.current.get(currentSession.id)?.(payload))
    notify('命令已插入终端')
    setMultilineSnippet(null)
  }
  function createSession(host: Host, password?: string) {
    if (sessions.length >= 20) { notify('最多打开 20 个会话，请先关闭一个会话。', 'error'); return }
    const id = crypto.randomUUID()
    setSessions(list => [...list, { id, host, password, status: 'connecting' }]); setToolSessionId(id); navigate('workspace', id); setSelected(host.id)
  }
  function connect(host: Host) {
    if (!isDesktop) { notify('请在桌面应用中连接 SSH 主机。', 'error'); return }
    if (!host.identityId) setPasswordHost(host); else createSession(host)
  }
  function focusSession(id: string) {
    if (splitIds && !splitIds.includes(id)) setSplitIds(null)
    if (view !== 'workspace' || active !== id) navigate('workspace', id)
  }
  function toggleSplit() {
    if (splitIds) { setSplitIds(null); notify('已退出分屏'); return }
    const primary = focusedSession
    if (!primary) { notify('请先打开一个 SSH 会话。', 'error'); return }
    const partner = sessions.find(session => session.id !== primary.id && session.status === 'connected') ?? sessions.find(session => session.id !== primary.id)
    if (!partner) { notify('请先打开另一个会话，再进行分屏。', 'error'); return }
    if (window.innerWidth < 1200) setSidebarOpen(false)
    setSplitIds([primary.id, partner.id]); notify(`已与 ${partner.host.name} 分屏`)
  }
  function openSplit(id: string) {
    const primary = focusedSession
    if (!primary || primary.id === id) return
    if (window.innerWidth < 1200) setSidebarOpen(false)
    setSplitIds([primary.id, id])
  }
  function removeSession(session: Session, navigateAway = true) {
    const partner = splitIds?.find(id => id !== session.id)
    const wasSplit = !!splitIds?.includes(session.id)
    if (wasSplit) setSplitIds(null)
    void api.disconnect(session.id).catch(e => notify(errorMessage(e), 'error'))
    setSessions(list => list.filter(item => item.id !== session.id)); setForwards(list => list.filter(tunnel => tunnel.sessionId !== session.id))
    if (navigateAway && active === session.id) {
      const fallback = wasSplit ? sessions.find(item => item.id === partner) : undefined
      if (fallback) navigate('workspace', fallback.id, true)
      else navigate('workspace', undefined, true)
    }
    if (toolSessionId === session.id) setToolSessionId('')
    setCloseSession(null)
  }
  function requestClose(session: Session) {
    if ((session.status === 'connected' || session.status === 'connecting') && workspace?.settings.confirmClose) setCloseSession(session)
    else removeSession(session)
  }
  function closeMany(list: Session[]) {
    for (const session of list) removeSession(session, false)
    if (list.some(session => session.id === active)) navigate('workspace', undefined, true)
    setBulkClose(null)
  }
  function reconnect(session: Session) {
    removeSession(session)
    connect(session.host)
  }
  async function favorite(host: Host) { try { setWorkspace(await api.saveHost({ ...host, favorite: !host.favorite })) } catch (e) { notify(errorMessage(e), 'error') } }
  async function duplicateHost(host: Host) {
    const copy: Host = { ...host, id: crypto.randomUUID(), name: `${host.name} 副本`.slice(0, 100), favorite: false }
    try { setWorkspace(await api.saveHost(copy)); setSelected(copy.id); notify('主机副本已创建') }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function copyHostText(text: string, message: string) { try { await navigator.clipboard.writeText(text); notify(message) } catch (e) { notify(errorMessage(e), 'error') } }
  async function importConfig() {
    try {
      const result = await api.importSshConfig()
      if (!result) return
      if (result.imported) setWorkspace(result.workspace)
      notify(result.imported ? `已导入 ${result.imported} 台主机${result.skipped ? `，跳过 ${result.skipped} 台重复主机` : ''}` : result.skipped ? `没有新主机；${result.skipped} 台已存在。` : '配置文件中没有可导入的主机。')
      if (result.warnings.length) setNotice({ title: '导入完成，有几项需要留意', lines: result.warnings })
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  async function importKnownHosts() {
    try {
      const result = await api.importKnownHosts()
      if (!result) return
      window.dispatchEvent(new Event('postern:known-hosts-changed'))
      notify(`已导入 ${result.imported} 个指纹${result.skipped ? `，跳过 ${result.skipped} 项` : ''}`)
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  function cycleSession(direction: number) {
    if (!sessions.length) return
    const index = sessions.findIndex(session => session.id === active)
    const next = index < 0 ? 0 : (index + direction + sessions.length) % sessions.length
    navigate('workspace', sessions[next].id)
  }
  const commandRef = useRef<(command: string) => void>(() => {})
  commandRef.current = (command: string) => {
    if (document.querySelector('dialog[open]')) return
    const current = sessions.find(session => session.id === active)
    switch (command) {
      case 'new-host': setHostForm('new'); break
      case 'open-settings': navigate('settings'); break
      case 'command-palette': setPaletteOpen(true); break
      case 'close-session': if (current) requestClose(current); break
      case 'reconnect-session': if (current && (current.status === 'error' || current.status === 'closed')) reconnect(current); break
      case 'search-terminal': if (view === 'workspace' && current) window.dispatchEvent(new Event('postern:terminal-search')); break
      case 'toggle-session-log': if (view === 'workspace' && current) window.dispatchEvent(new Event('postern:toggle-session-log')); break
      case 'next-session': cycleSession(1); break
      case 'previous-session': cycleSession(-1); break
      case 'toggle-split': toggleSplit(); break
      case 'import-ssh-config': void importConfig(); break
      case 'import-known-hosts': void importKnownHosts(); break
    }
  }
  useEffect(() => window.posternCommands?.onCommand(command => commandRef.current(command)), [])
  const tabsRef = useListMotion<HTMLDivElement>(sessions.map(session => session.id).join('|'))
  const hostGroups = workspace ? [...new Set(workspace.hosts.map(host => host.group || '未分组'))] : []
  const visibleHosts = workspace?.hosts.filter(host => `${host.name} ${host.address} ${host.username}`.toLowerCase().includes(search.toLowerCase())) ?? []
  const hostsRef = useListMotion<HTMLDivElement>(visibleHosts.map(host => `${host.group}/${host.id}`).join('|'))
  if (!workspace) return <div className="boot-screen"><span className="brand">Postern</span><p>{loadError || '正在打开你的工作区…'}</p>{loadError && <Button onClick={() => window.location.reload()}>重新加载</Button>}</div>
  const menuHost = workspace.hosts.find(host => host.id === hostMenu?.hostId)
  const hostMenuItems: ContextMenuItem[] = menuHost ? [
    { id: 'connect', label: '连接主机', icon: <SquareTerminal size={15} />, onSelect: () => connect(menuHost) },
    { id: 'edit', label: '编辑主机', icon: <Pencil size={14} />, onSelect: () => setHostForm(menuHost) },
    { id: 'duplicate', label: '复制主机', icon: <Copy size={14} />, onSelect: () => void duplicateHost(menuHost) },
    { id: 'favorite', label: menuHost.favorite ? '取消收藏' : '加入收藏', icon: <Star size={14} className={menuHost.favorite ? 'star-filled' : ''} />, onSelect: () => void favorite(menuHost) },
    { id: 'copy-address', label: '复制主机地址', icon: <Copy size={14} />, separatorBefore: true, onSelect: () => void copyHostText(menuHost.address, '主机地址已复制') },
    { id: 'copy-command', label: '复制 SSH 命令', icon: <SquareTerminal size={14} />, onSelect: () => void copyHostText(formatSshCommand(menuHost, platform === 'win32' ? 'powershell' : 'posix'), 'SSH 命令已复制') },
    { id: 'delete', label: '删除主机', icon: <Trash2 size={14} />, separatorBefore: true, danger: true, onSelect: () => setDeleteHost(menuHost) }
  ] : [{ id: 'add', label: '添加主机', icon: <Plus size={15} />, onSelect: () => setHostForm('new') }]
  const tabMenuItems: ContextMenuItem[] = tabMenu ? [
    ...(tabMenu.session.status === 'error' || tabMenu.session.status === 'closed' ? [{ id: 'reconnect', label: '重新连接', icon: <RotateCw size={14} />, onSelect: () => reconnect(tabMenu.session) }] : []),
    { id: 'duplicate', label: '在此主机上新开会话', icon: <Plus size={14} />, onSelect: () => connect(tabMenu.session.host) },
    ...(focusedSession && focusedSession.id !== tabMenu.session.id ? [{ id: 'split-with', label: '在分屏中打开', icon: <Columns2 size={14} />, onSelect: () => openSplit(tabMenu.session.id) }] : []),
    ...(splitIds ? [{ id: 'exit-split', label: '退出分屏', icon: <Columns2 size={14} />, onSelect: () => setSplitIds(null) }] : []),
    { id: 'close', label: '关闭会话', icon: <X size={14} />, separatorBefore: true, onSelect: () => requestClose(tabMenu.session) },
    ...(sessions.length > 1 ? [{ id: 'close-others', label: '关闭其他会话', icon: <X size={14} />, onSelect: () => setBulkClose(sessions.filter(session => session.id !== tabMenu.session.id)) }] : []),
    { id: 'close-all', label: '关闭全部会话', icon: <X size={14} />, danger: true, onSelect: () => setBulkClose([...sessions]) }
  ] : []
  const paletteItems: PaletteItem[] = paletteOpen ? [
    ...workspace.hosts.map(host => ({ id: `host-${host.id}`, label: host.name, hint: `${host.username}@${host.address}:${host.port}`, group: '主机', icon: <Server size={15} />, run: () => connect(host) })),
    { id: 'page-hosts', label: '主机', group: '页面', icon: <Server size={15} />, run: () => show('workspace') },
    { id: 'page-identities', label: '身份管理', group: '页面', icon: <KeyRound size={15} />, run: () => show('identities') },
    { id: 'page-snippets', label: '命令片段', group: '页面', icon: <ScrollText size={15} />, run: () => show('snippets') },
    { id: 'page-files', label: 'SFTP 文件', group: '页面', icon: <FolderOpen size={15} />, run: () => show('files') },
    { id: 'page-forwards', label: '端口转发', group: '页面', icon: <ArrowLeftRight size={15} />, run: () => show('forwards') },
    { id: 'page-backup', label: '加密备份', group: '页面', icon: <HardDrive size={15} />, run: () => show('backup') },
    { id: 'page-settings', label: '偏好设置', group: '页面', icon: <Settings2 size={15} />, run: () => show('settings') },
    { id: 'action-new-host', label: '添加主机', group: '操作', icon: <Plus size={15} />, run: () => setHostForm('new') },
    { id: 'action-import-config', label: '导入 OpenSSH 配置', group: '操作', icon: <Download size={15} />, run: () => void importConfig() },
    { id: 'action-import-hosts', label: '导入 known_hosts', group: '操作', icon: <FileKey size={15} />, run: () => void importKnownHosts() },
    ...(focusedSession ? [{ id: 'action-split', label: splitIds ? '退出分屏' : '分屏显示', group: '当前会话', icon: <Columns2 size={15} />, run: toggleSplit }] : []),
    ...(currentSession ? [
      { id: 'action-search', label: '搜索当前终端', group: '当前会话', icon: <Search size={15} />, run: () => { show('workspace'); setTimeout(() => window.dispatchEvent(new Event('postern:terminal-search')), 80) } },
      { id: 'action-log', label: '记录会话日志', group: '当前会话', icon: <ScrollText size={15} />, run: () => { show('workspace'); setTimeout(() => window.dispatchEvent(new Event('postern:toggle-session-log')), 80) } }
    ] : [])
  ] : []
  return <div className={`app-shell platform-${platform}`}>
    <header className="titlebar">
      <button className="brand titlebar-brand" onClick={() => { show('workspace') }} aria-label="返回工作区">Postern<span className="brand-dot">.</span></button>
      <div className="session-tabs" ref={tabsRef} role="tablist" aria-label="工作区与会话">
        <button role="tab" aria-selected={view === 'workspace' && active === 'home'} className={`workspace-tab ${view === 'workspace' && active === 'home' ? 'active' : ''}`} onClick={() => { show('workspace') }}><BookOpen size={14} /><span>主机</span></button>
        {sessions.map((session, index) => <div key={session.id} data-motion-key={session.id} role="tab" aria-selected={view === 'workspace' && active === session.id} tabIndex={0} className={`session-tab ${view === 'workspace' && active === session.id ? 'active' : ''} ${splitIds?.includes(session.id) ? 'split-tab' : ''}`} draggable
          onContextMenu={event => { event.preventDefault(); setTabMenu({ session, x: event.clientX, y: event.clientY, trigger: event.currentTarget }) }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); requestClose(session) } }}
          onDragStart={event => { drag.current = session.id; event.dataTransfer.setData('text/plain', session.id); event.dataTransfer.effectAllowed = 'move'; event.currentTarget.classList.add('dragging') }}
          onDragEnd={event => event.currentTarget.classList.remove('dragging')}
          onDragOver={event => event.preventDefault()}
          onDrop={event => { event.preventDefault(); const from = sessions.findIndex(item => item.id === drag.current); if (from >= 0 && from !== index) { const next = [...sessions]; const [moved] = next.splice(from, 1); next.splice(index, 0, moved); setSessions(next) } }}
          onClick={() => { focusSession(session.id) }}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') focusSession(session.id); if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); setTabMenu({ session, x: bounds.left + 20, y: bounds.bottom, trigger: event.currentTarget }) } }}>
          <span className="tab-number">{String(index + 1).padStart(2, '0')}</span>
          <span className="tab-name">{session.host.name}</span>
          {splitIds?.includes(session.id) && <Columns2 size={11} className="split-mark" role="img" aria-label="分屏中" />}
          {(session.status === 'connected' || session.status === 'connecting') && <span className={`status-dot ${session.status === 'connected' ? 'online' : 'connecting'}`} />}
          <IconButton label={`关闭 ${session.host.name} 会话`} onClick={event => { event.stopPropagation(); requestClose(session) }}><X size={12} /></IconButton>
        </div>)}
        <IconButton label="添加主机 / 新会话" className="new-tab-button" onClick={() => setHostForm('new')}><Plus size={15} /></IconButton>
        <IconButton label="命令面板 (Ctrl+Shift+P)" className="new-tab-button" onClick={() => setPaletteOpen(true)}><Command size={15} /></IconButton>
        <div className="titlebar-drag" />
      </div>
      {isDesktop && platform !== 'darwin' && <div className="window-controls"><button aria-label="最小化" onClick={() => api.window('minimize')}><Minus size={13} /></button><button aria-label="最大化或还原" onClick={() => api.window('maximize')}><Maximize2 size={11} /></button><button className="window-close" aria-label="关闭应用" onClick={() => api.window('close')}><X size={14} /></button></div>}
    </header>
    <div className="app-body">
      <Navigation view={view} navigate={show} back={back} forward={forward} canBack={canBack} canForward={canForward} sidebarOpen={sidebarOpen} toggleSidebar={() => setSidebarOpen(!sidebarOpen)} />
      <div id="host-sidebar" className={`sidebar-slot ${sidebarOpen ? 'expanded' : 'collapsed'}`} inert={!sidebarOpen} aria-hidden={!sidebarOpen || undefined}>
        <aside className="sidebar" aria-label="主机侧栏" onContextMenu={event => {
          if ((event.target as HTMLElement).closest('button, input, textarea, select, [contenteditable]')) return
          event.preventDefault()
          const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.sidebar-add')!
          setHostMenu({ hostId: null, x: event.clientX, y: event.clientY, trigger })
        }}>
          <div className="sidebar-heading"><h2>主机<span className="sidebar-count">{workspace.hosts.length}</span></h2></div>
          <div className="sidebar-search"><Search size={14} /><input ref={searchRef} aria-label="查找主机" placeholder="查找主机…" value={search} onChange={event => setSearch(event.target.value)} /><kbd>{platform === 'darwin' ? '⌘ K' : '⌃ K'}</kbd></div>
          <div className="host-tree" ref={hostsRef}>{hostGroups.map(group => {
            const members = visibleHosts.filter(host => (host.group || '未分组') === group)
            if (!members.length) return null
            return <section className="host-group" key={group}>
              <button className="host-group-label" aria-expanded={!collapsed.includes(group)} onClick={() => setCollapsed(old => old.includes(group) ? old.filter(item => item !== group) : [...old, group])}><ChevronRight size={12} className="group-chevron" /><span>{group}</span><span>{members.length}</span></button>
              <div className={`host-group-content ${collapsed.includes(group) ? 'collapsed' : 'expanded'}`} inert={collapsed.includes(group)} aria-hidden={collapsed.includes(group) || undefined}>
                <div className="host-group-items">{members.map(host => <div key={host.id} data-motion-key={host.id} className={`tree-host ${selected === host.id ? 'selected' : ''}`}
                  onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openHostMenu(host, event.currentTarget, event.clientX || undefined, event.clientY || undefined) }}
                  onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); openHostMenu(host, event.currentTarget) } }}>
                  <button className="tree-host-main" aria-haspopup="menu" aria-expanded={hostMenu?.hostId === host.id} title="双击连接 · 右键查看操作" onClick={() => { setSelected(host.id); show('workspace') }} onDoubleClick={() => connect(host)}><span className={`status-dot ${sessions.some(session => session.host.id === host.id && session.status === 'connected') ? 'online' : ''}`} /><span><strong>{host.name}</strong><small>{host.username}@{host.address}</small></span>{host.favorite && <Star className="star-filled" size={10} />}{host.proxyJumpId && <span className="jump-mark" title="通过跳板机连接">↳</span>}</button>
                  <IconButton label={`连接 ${host.name}`} onClick={() => connect(host)}><ArrowUpRight size={13} /></IconButton>
                </div>)}</div>
              </div>
            </section>
          })}{!visibleHosts.length && <div className="sidebar-empty">{workspace.hosts.length ? '没有找到主机' : '暂无主机'}</div>}</div>
          <div className="sidebar-bottom"><button className="sidebar-add" onClick={() => setHostForm('new')}><Plus size={13} /><span>添加主机</span><kbd>{platform === 'darwin' ? '⌘ N' : '⇧ Ctrl N'}</kbd></button></div>
        </aside>
      </div>
      <main className="main-content">
        <PagePanel key={`workspace-${workspaceRevision}`} active={view === 'workspace' && active === 'home'}><Collection workspace={workspace} shell={platform === 'win32' ? 'powershell' : 'posix'} selected={selected} select={setSelected} connect={connect} add={() => setHostForm('new')} edit={setHostForm} remove={setDeleteHost} favorite={host => void favorite(host)} sessions={sessions} notify={notify} /></PagePanel>
        <div className={`terminals ${splitActive ? 'split' : ''} theme-${workspace.settings.terminalTheme}`} hidden={view !== 'workspace' || active === 'home'}>{sessions.map(session => <TerminalPane key={session.id} session={session} platform={platform} active={view === 'workspace' && active === session.id} visible={splitActive ? !!splitIds?.includes(session.id) : view === 'workspace' && active === session.id} splitOrder={splitActive && splitIds ? splitIds.indexOf(session.id) + 1 : undefined} settings={workspace.settings} notify={notify} onStatus={onStatus} registerPaste={registerPaste} onFocus={() => focusSession(session.id)} onToggleSplit={toggleSplit} onReconnect={session => reconnect(session)} onFiles={() => show('files')} />)}</div>
        <PagePanel key={`identities-${workspaceRevision}`} active={view === 'identities'}><Identities workspace={workspace} update={setWorkspace} notify={notify} /></PagePanel>
        <PagePanel key={`backup-${workspaceRevision}`} active={view === 'backup'}><BackupPage workspace={workspace} update={setWorkspace} notify={notify} onRestored={() => { setSessions([]); setForwards([]); setSplitIds(null); setToolSessionId(''); setWorkspaceRevision(value => value + 1) }} /></PagePanel>
        <PagePanel key={`snippets-${workspaceRevision}`} active={view === 'snippets'}><SnippetsPage workspace={workspace} update={setWorkspace} notify={notify} hasSession={!!currentSession && currentSession.status === 'connected'} onInsert={command => { if (requiresMultilineConfirmation(command)) setMultilineSnippet(normalizeSnippet(command)); else pasteSnippet(command) }} /></PagePanel>
        <PagePanel key={`settings-${workspaceRevision}`} active={view === 'settings'}><SettingsPage workspace={workspace} update={setWorkspace} notify={notify} secureStorage={secureStorage} version={version} platform={platform} active={view === 'settings'} /></PagePanel>
        {(['files', 'forwards'] as const).map(tool => <PagePanel key={`${tool}-${workspaceRevision}`} active={view === tool}>
          {sessions.length > 0 && <div className="context-session"><span>当前会话</span><select aria-label="选择工具使用的会话" value={currentSession?.id || ''} onChange={event => setToolSessionId(event.target.value)}><option value="" disabled>选择一个 SSH 会话</option>{sessions.map(session => <option key={session.id} value={session.id}>{session.host.name} · {session.status === 'connected' ? '已连接' : '未连接'}</option>)}</select></div>}
          {tool === 'files' ? <FilesPage session={currentSession} notify={notify} onConnect={() => show('workspace')} /> : <ForwardsPage session={currentSession} sessions={sessions} forwards={forwards} setForwards={setForwards} notify={notify} />}
        </PagePanel>)}
      </main>
    </div>
    <footer className="statusbar"><span><span className={`status-dot ${sessions.some(session => session.status === 'connected') ? 'online' : ''}`} />{sessions.filter(session => session.status === 'connected').length} 个活动连接</span>{splitActive && <span className="statusbar-split"><Columns2 size={10} />分屏 <button onClick={() => setSplitIds(null)}>退出</button></span>}<button className="statusbar-hint" onClick={() => setPaletteOpen(true)}>命令面板 · {platform === 'darwin' ? '⌘⇧P' : 'Ctrl+Shift+P'}</button>{!isDesktop && <span className="statusbar-preview">浏览器预览</span>}</footer>
    <Presence>{hostMenu && (hostMenu.hostId === null || menuHost) && <ContextMenu key={hostMenu.hostId ?? 'background'} anchor={hostMenu} label={menuHost?.name ?? '主机操作'} description={menuHost ? `${menuHost.username}@${menuHost.address}:${menuHost.port}` : undefined} items={hostMenuItems} onClose={() => setHostMenu(null)} />}</Presence>
    <Presence>{tabMenu && <ContextMenu key={tabMenu.session.id} anchor={tabMenu} label={tabMenu.session.host.name} description={`${tabMenu.session.host.username}@${tabMenu.session.host.address}:${tabMenu.session.host.port}`} items={tabMenuItems} onClose={() => setTabMenu(null)} />}</Presence>
    <Presence>{toast && <Toast key={toast.message} message={toast.message} type={toast.type} onClose={() => setToast(null)} />}</Presence>
    <Presence>{hostForm && <HostForm host={hostForm === 'new' ? undefined : hostForm} workspace={workspace} onSave={next => { setWorkspace(next); if (hostForm === 'new') setSelected(next.hosts.at(-1)?.id ?? ''); notify('主机已保存') }} onClose={() => setHostForm(null)} />}</Presence>
    <Presence>{deleteHost && <Modal title="移除此主机？" subtitle={`“${deleteHost.name}”将从工作区移除，服务器上的内容不会受到影响。`} onClose={() => setDeleteHost(null)}><div className="modal-actions"><Button onClick={() => setDeleteHost(null)}>取消</Button><Button variant="danger" onClick={async () => { try { setWorkspace(await api.deleteHost(deleteHost.id)); setDeleteHost(null); notify('主机已移除') } catch (e) { notify(errorMessage(e), 'error') } }}>移除主机</Button></div></Modal>}</Presence>
    <Presence>{passwordHost && <PasswordDialog host={passwordHost} onClose={() => setPasswordHost(null)} onConnect={password => { createSession(passwordHost, password); setPasswordHost(null) }} />}</Presence>
    <Presence>{closeSession && <Modal title="关闭此连接？" subtitle={`${closeSession.host.name} 上的会话及关联隧道将断开。`} onClose={() => setCloseSession(null)}><div className="modal-actions"><Button onClick={() => setCloseSession(null)}>继续工作</Button><Button variant="danger" onClick={() => removeSession(closeSession)}>关闭连接</Button></div></Modal>}</Presence>
    <Presence>{bulkClose && bulkClose.length > 0 && <Modal title="关闭这些会话？" subtitle={`${bulkClose.length} 个会话及关联隧道将断开。`} onClose={() => setBulkClose(null)}><div className="modal-actions"><Button onClick={() => setBulkClose(null)}>继续工作</Button><Button variant="danger" onClick={() => closeMany(bulkClose)}>关闭 {bulkClose.length} 个会话</Button></div></Modal>}</Presence>
    <Presence>{multilineSnippet && <Modal title="插入多行命令？" subtitle="多行命令在粘贴时可能立即执行，请先检查内容。" onClose={() => setMultilineSnippet(null)}><div className="form-body command-preview"><pre className="code-block">{multilineSnippet}</pre></div><div className="modal-actions"><Button onClick={() => setMultilineSnippet(null)}>取消</Button><Button variant="primary" onClick={() => pasteSnippet(multilineSnippet)}>插入这些命令</Button></div></Modal>}</Presence>
    <Presence>{prompt && <KeyboardPromptDialog key={prompt.requestId} request={prompt} onClose={() => setPrompts(current => current.filter(item => item.requestId !== prompt.requestId))} />}</Presence>
    <Presence>{paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}</Presence>
    <Presence>{notice && <Modal title={notice.title} subtitle="以下几项没有自动导入。" onClose={() => setNotice(null)} wide><div className="form-body"><ul className="report-list">{notice.lines.map((line, index) => <li key={index}>{line}</li>)}</ul><div className="modal-actions"><Button variant="primary" onClick={() => setNotice(null)}>知道了</Button></div></div></Modal>}</Presence>
  </div>
  function openHostMenu(host: Host, row: HTMLElement, x?: number, y?: number) {
    const trigger = row.querySelector<HTMLButtonElement>('.tree-host-main')!
    const bounds = trigger.getBoundingClientRect()
    setSelected(host.id)
    setHostMenu({ hostId: host.id, x: x ?? bounds.left + 16, y: y ?? bounds.bottom - 4, trigger })
  }
}

function PasswordDialog({ host, onClose, onConnect }: { host: Host; onClose: () => void; onConnect: (password: string) => void }) {
  const [password, setPassword] = useState('')
  function submit(event: FormEvent) { event.preventDefault(); onConnect(password); setPassword('') }
  return <Modal title={`连接 ${host.name}`} subtitle={`${host.username}@${host.address}:${host.port}`} onClose={onClose}><form className="form-body" onSubmit={submit}><Field label="本次连接密码" hint="此密码仅用于本次连接，不写入磁盘或备份。"><input autoFocus type="password" autoComplete="off" required value={password} onChange={event => setPassword(event.target.value)} /></Field><div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary">连接主机<ArrowUpRight size={15} /></Button></div></form></Modal>
}

function KeyboardPromptDialog({ request, onClose }: { request: PromptRequest; onClose: () => void }) {
  const [values, setValues] = useState(() => request.prompts.map(() => '')), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { await api.answerKeyboardPrompt(request.sessionId, request.requestId, values); onClose() }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  async function cancel() {
    try { await api.cancelKeyboardPrompt(request.sessionId, request.requestId) } catch { /* the request may already be gone */ }
    onClose()
  }
  return <Modal title="服务器身份验证" subtitle={`${request.host}${request.name ? ` · ${request.name}` : ''}`} onClose={() => void cancel()}>
    <form className="form-body" onSubmit={submit}>
      {request.instructions && <p className="inline-note">{request.instructions}</p>}
      {request.prompts.map((item, index) => <Field key={index} label={item.prompt || `输入 ${index + 1}`}>
        <input autoFocus={index === 0} required={false} type={item.echo ? 'text' : 'password'} autoComplete={/code|otp|verification/i.test(item.prompt) ? 'one-time-code' : 'off'} value={values[index]} onChange={event => setValues(current => current.map((value, position) => position === index ? event.target.value : value))} />
      </Field>)}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" disabled={busy} onClick={() => void cancel()}>取消连接</Button><Button type="submit" variant="primary" busy={busy}>提交验证</Button></div>
    </form>
  </Modal>
}
