import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft, ArrowRight, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Columns2, Copy, Download, HardDrive, KeyRound, Maximize2, Minus, Monitor, Moon, Pencil, Plus,
  Radio, Search, Server, Settings2, SquareTerminal, Star, Sun, Trash2, X, FolderOpen, ArrowLeftRight, ScrollText, RotateCw, FileKey, Zap, Bookmark, Bell,
  Activity, Smartphone, ListTree, FolderSync
} from 'lucide-react'
import type { Workspace, Host } from '../shared/schema'
import type { Forward, SessionEvent } from '../shared/api'
import { uiFonts } from '../shared/ui-fonts'
import posternIcon from './postern.svg'
import { api, errorMessage, isDesktop } from './api'
import { localHost, sessionEndpoint, sessionLabel, type Session, type Tool, type View } from './types'
import type { LocalProfile } from '../shared/local-terminal'
import { Button, Field, IconButton, Modal, Presence, Toast } from './components/ui'
import { HostSidebar, type HostMenuAnchor } from './components/HostSidebar'
import { HostForm } from './components/HostForm'
import { PasswordDialog } from './components/PasswordDialog'
import { QuickConnect } from './components/QuickConnect'
import { useHostUsage } from './host-usage'
import { checkSelection, type HostBatchAction } from '../shared/host-batch'
import { gatewayRoute, matchesRoute } from '../shared/connection-route'
import { quickHost } from '../shared/quick-connect'
import { Collection } from './components/Collection'
import { TerminalPane, type TerminalActions } from './components/TerminalPane'
import { TerminalNavigation } from './components/TerminalNavigation'
import { MergedLogDialog } from './components/MergedLogDialog'
import { ConnectionDiagnostics } from './components/ConnectionDiagnostics'
import type { ConnectionStage } from '../shared/connection-diagnostics'
import { allowsMobilePreview } from '../shared/preview-invite'
import { useFileEditorCache } from './pages/FileDialogs'
import type { NavigationRequest } from './terminal-navigation'
import type { DirectoryPair } from '../shared/directory'
import { quoteRemotePaths, remoteDragType, takeRemoteDrag, type FileTarget } from './terminal-files'
import { duplicatePane, SplitSessionDialog, type SplitPair } from './components/SplitSessionDialog'
import { canBroadcast, type Broadcast } from './broadcast'
import { OperationsDialog } from './components/OperationsDialog'
import { SplitSurface } from './components/SplitSurface'
import { insertPane, paneIds, siblingPane, withoutPane, type SplitLayout } from './split-layout'
import { SESSION_DRAG_TYPE, type SplitEdge } from './split-drop'
import { PagePanel } from './components/PagePanel'
import { useListMotion } from './motion'
import { useNavigation } from './navigation'
import { Integrations,toolNames,type ToolPage } from './components/Integrations'
import { Templates } from './components/WorkspaceTools'
import { initialDesktop, keyChord, shortcutMap } from '../shared/desktop'
import { canResumeTogether, captureLayout, layoutKey, restoreLayout, restorePreference } from './session-layout'
import { RestoredPane } from './components/RestoredPane'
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
type SplitAnchor = { sessionId: string; edge: SplitEdge; launch?: Session['launch'] }
type FileRequest = { id: string; attempt?: number; target: FileTarget }

const compactSidebar = window.matchMedia('(max-width: 760px)')
const appearanceOrder = ['system', 'dark', 'light'] as const
const appearanceLabels: Record<Workspace['settings']['appearance'], string> = {
  system: '跟随系统',
  dark: '深色外观',
  light: '浅色外观'
}

// Keep page actions stable across navigation, but use the latest committed
// sessions and workspace when the user actually invokes an action.
function useEventCallback<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const latest = useRef(handler)
  useLayoutEffect(() => { latest.current = handler }, [handler])
  return useCallback((...args: Args) => latest.current(...args), [])
}

export function App() {
  const [aiSelection,setAiSelection]=useState('')
  const [tools,setTools]=useState<ToolPage|null>(null)
  const [templates,setTemplates]=useState(false)
  const [projects, setProjects] = useState(false)
  const [mergedLogs, setMergedLogs] = useState(false)
  const traces = useRef(new Map<string, ConnectionStage[]>())
  const [diagnostic, setDiagnostic] = useState<string>()
  const [, refreshTrace] = useState(0)
  const [options,setOptions]=useState(initialDesktop)
  useEffect(()=>{
    if (!isDesktop) return
    const receive=(event:Event)=>setOptions((event as CustomEvent).detail)
    void api.desktopOptions().then(setOptions)
    window.addEventListener('postern:options',receive)
    return ()=>window.removeEventListener('postern:options',receive)
  },[])
  const [workspaceRevision, setWorkspaceRevision] = useState(0)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const appearance = workspace?.settings.appearance ?? 'system'
  useLayoutEffect(() => {
    const root = document.documentElement
    if (appearance === 'dark' || appearance === 'light') root.dataset.theme = appearance
    else delete root.dataset.theme
    return () => { delete root.dataset.theme }
  }, [appearance])
  const uiFont = workspace?.settings.uiFontFamily ?? 'system'
  useLayoutEffect(() => {
    const style = document.documentElement.style
    style.setProperty('--ui-font', uiFonts[uiFont].stack)
    return () => { style.removeProperty('--ui-font') }
  }, [uiFont])
  const [localProfiles, setLocalProfiles] = useState<LocalProfile[]>([])
  const [platform, setPlatform] = useState(''), [secureStorage, setSecureStorage] = useState(false), [version, setVersion] = useState(''), [loadError, setLoadError] = useState('')
  const { route, navigate, back, forward, canBack, canForward } = useNavigation()
  const view = route.view, active = route.sessionId ?? 'home'
  const [toolSessionId, setToolSessionId] = useState(''), [selected, setSelected] = useState('')
  const [fileRequest, setFileRequest] = useState<FileRequest>()
  const [sessions, setSessions] = useState<Session[]>([]), [forwards, setForwards] = useState<Forward[]>([])
  const editorCache = useFileEditorCache(sessions)
  useLayoutEffect(() => {
    const active = new Set(sessions.map(s => s.id))
    for (const id of traces.current.keys()) if (!active.has(id)) traces.current.delete(id)
    if (diagnostic && !active.has(diagnostic)) setDiagnostic(undefined)
  }, [sessions, diagnostic])
  useEffect(() => { setMergedLogs(false); setProjects(false) }, [workspaceRevision])
  const usage = useHostUsage(sessions, workspace?.hosts, workspaceRevision)
  const [splitLayout, setSplitLayout] = useState<SplitLayout | null>(null)
  const [zoomedId, setZoomedId] = useState<string>()
  const [renamingId, setRenamingId] = useState<string>()
  const [rememberTabs, setRememberTabs] = useState(() => {
    try { return isDesktop && localStorage.getItem(restorePreference) !== 'off' } catch { return false }
  })
  const primary=useRef(true)
  const [layoutReady, setLayoutReady] = useState(false)
  const [resumeGroup, setResumeGroup] = useState<Session[] | null>(null)
  const splitIds = useMemo(() => splitLayout ? paneIds(splitLayout) : undefined, [splitLayout])
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null)
  const [splitDraft, setSplitDraft] = useState<SplitPair | null>(null)
  const [compact, setCompact] = useState(compactSidebar.matches)
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const sidebarOpen = compact ? drawerOpen : desktopSidebarOpen
  const setSidebarOpen = compact ? setDrawerOpen : setDesktopSidebarOpen
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const resize = () => { setCompact(compactSidebar.matches); setDrawerOpen(false) }
    compactSidebar.addEventListener('change', resize)
    return () => compactSidebar.removeEventListener('change', resize)
  }, [])
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
    sidebarToggleRef.current?.focus({ preventScroll: true })
  }, [])
  const [hostForm, setHostForm] = useState<Host | 'new' | null>(null), [deleteHost, setDeleteHost] = useState<Host | null>(null), [closeSession, setCloseSession] = useState<Session | null>(null)
  const [broadcastSource, setBroadcastSource] = useState<string | null>(null)
  const [group, setGroup] = useState<Session[]>([])
  const [quickOpen, setQuickOpen] = useState(false)
  const [passwordRequest, setPasswordRequest] = useState<{ host: Session['host']; route: Host[]; split?: SplitAnchor; tool?: Tool; retry?: string; remaining?: { host: Host; route: Host[] }[] } | null>(null)
  const passwordHost = passwordRequest?.host
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null)
  const [multilineSnippet, setMultilineSnippet] = useState<string | null>(null)
  const [hostMenu, setHostMenu] = useState<HostMenuAnchor | null>(null)
  const [tabMenu, setTabMenu] = useState<(ContextMenuAnchor & { session: Session }) | null>(null)
  const [bulkClose, setBulkClose] = useState<Session[] | null>(null)
  const [prompts, setPrompts] = useState<PromptRequest[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false), [notice, setNotice] = useState<Notice | null>(null)
  const searchRef = useRef<HTMLInputElement>(null), toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const terminals = useRef(new Map<string, TerminalActions>())
  const [navigation, setNavigation] = useState<NavigationRequest>()
  const getNavigator = useCallback((id: string) => terminals.current.get(id)?.getNavigator(), [])
  const closeNavigation = useCallback(() => setNavigation(undefined), [])
  const commandPeers = useCallback(() => sessions.flatMap(s => {
    const tracker = terminals.current.get(s.id)?.tracker
    return tracker && s.status === 'connected' && !s.host.peripheral && s.host.team?.kind !== 'room'
      ? [{ id: s.id, label: sessionLabel(s), tracker }] : []
  }), [sessions])
  useEffect(() => {
    if (navigation && !sessions.some(s => s.id === navigation.sessionId)) closeNavigation()
  }, [sessions, navigation, closeNavigation])
  const activeTerminalRef = useRef(false), savingAppearance = useRef(false)
  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => { setToast({ message, type }); if (toastTimer.current) clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), type === 'error' ? 9000 : 4000) }, [])
  useEffect(() => {
    let active = true
    let switched = false
    let latest: Workspace | undefined
    const unsubscribe = api.onSyncEvent(event => {
      if (event.type === 'error') return
      latest = event.workspace
      if (event.type === 'switched') {
        switched = true; setTemplates(false);setAiSelection('');setTools(null)
        setBroadcastSource(null); setGroup([])
        setResumeGroup(null)
        setSessions([]); setForwards([]); setSplitLayout(null); setToolSessionId('')
        setHostForm(null); setDeleteHost(null); setPasswordRequest(null); setHostMenu(null); setQuickOpen(false)
        setPrompts([]); setMultilineSnippet(null); setSelected(event.workspace.hosts[0]?.id ?? '')
        setWorkspaceRevision(value => value + 1)
      }
      setWorkspace(event.workspace)
      window.dispatchEvent(new Event('postern:known-hosts-changed'))
    })
    const offWorkspace=api.onWorkspace(({workspace,reset})=>{
      latest=workspace
      if(reset){
        switched=true;setSessions([]);setSplitLayout(null);setForwards([]);setPrompts([]);setPasswordRequest(null);setHostForm(null);setAiSelection('');setTools(null);setTemplates(false);setWorkspaceRevision(n=>n+1)
      }
      setWorkspace(workspace)
    })
    void api.initialize().then(async result => {
      if (!active) return
      setLocalProfiles(result.localProfiles)
      primary.current=result.primary!==false
      if (primary.current&&rememberTabs && !switched) {
        try {
          const saved = await restoreLayout(localStorage.getItem(layoutKey), (latest ?? result.workspace).hosts, result.localProfiles)
          if (!active) return
          if (!switched && saved.sessions.length) {
            setSessions(saved.sessions)
            setSplitLayout(saved.split)
            if (saved.split && window.innerWidth < 1200) setSidebarOpen(false)
            const current = saved.sessions.find(s => s.id === saved.active)
            if (current) {
              if (!current.host.local) setSelected(current.host.id)
              setToolSessionId(current.id)
              navigate(current.tool ?? 'workspace', current.tool ? undefined : current.id, true)
            }
          }
        } catch { notify('无法读取上次的会话布局。', 'error') }
      }
      if (!active) return
      setWorkspace(current => current ?? result.workspace); setPlatform(result.platform); setSecureStorage(result.secureStorage); setVersion(result.version)
      setSelected(current => current || (latest ?? result.workspace).hosts[0]?.id || '')
      setLayoutReady(true)
    }).catch(error => { if (active) setLoadError(errorMessage(error)) })
    return () => { active = false; offWorkspace();unsubscribe(); if (toastTimer.current) clearTimeout(toastTimer.current) }
  }, [])
  const layoutFocus = view === 'files' || view === 'forwards' ? toolSessionId : active
  useLayoutEffect(() => {
    if (!primary.current||!layoutReady || !workspace || !isDesktop) return
    let cancelled = false
    async function save() {
      const snapshot = rememberTabs && sessions.length
        ? await captureLayout(sessions, workspace!.hosts, layoutFocus, splitLayout) : null
      if (cancelled) return
      if (snapshot) localStorage.setItem(layoutKey, snapshot)
      else localStorage.removeItem(layoutKey)
    }
    void save().catch(() => { if (!cancelled) notify('无法保存本机会话布局。', 'error') })
    return () => { cancelled = true }
  }, [layoutReady, rememberTabs, sessions, workspace, layoutFocus, splitLayout, notify])
  const toggleRestore = useCallback((enabled: boolean) => {
    try {
      localStorage.setItem(restorePreference, enabled ? 'on' : 'off')
      setRememberTabs(enabled)
    } catch { notify('无法保存本机恢复偏好。', 'error') }
  }, [notify])
  useEffect(() => {
    if (!passwordHost || passwordHost.temporary) return
    if (matchesRoute(passwordHost, passwordRequest?.route, workspace?.hosts ?? [])) return
    setPasswordRequest(null)
    notify('主机连接配置已更改，请重新选择主机。', 'error')
  }, [workspace, passwordHost, passwordRequest, notify])
  const acceptTrace = useEventCallback((id: string, stages: ConnectionStage[]) => {
    traces.current.set(id, stages)
    if (id === diagnostic) refreshTrace(v => v + 1)
  })
  useEffect(() => api.onSession(event => {
    if (event.type === 'diagnostics') { acceptTrace(event.sessionId, event.stages); return }
    if (event.type === 'prompt') { setPaletteOpen(false); setPrompts(current => [...current.filter(item => item.requestId !== event.requestId), event]) }
    else if (event.type === 'prompt-end') setPrompts(current => current.filter(item => item.requestId !== event.requestId))
  }), [])
  useEffect(() => {
    const mac = platform === 'darwin'
    function keys(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement && event.target.classList.contains('tab-rename')) return
      if (document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"])')) return
      if (drawerOpen && event.key === 'Escape') { event.preventDefault(); closeDrawer(); return }
      if (document.querySelector('[data-recording="true"]')) return
      const chord = keyChord(event)
      if (chord) {
        const command = Object.entries(shortcutMap(options, mac)).find(([, v]) => v === chord)?.[0]
        if (command) {
          event.preventDefault(); event.stopPropagation()
          if (!event.repeat) commandRef.current(command)
          return
        }
      }
      if (!event.defaultPrevented && activeTerminalRef.current && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault(); event.stopPropagation()
        if (!event.repeat) commandRef.current('terminal-snippets')
        return
      }
      const target = event.target
      if (event.key === '/' && target instanceof HTMLElement && !target.matches('input,textarea,select,[contenteditable]')) { const field = document.getElementById('collection-search'); if (field && !field.closest('[hidden]')) { event.preventDefault(); field.focus() } }
    }
    window.addEventListener('keydown', keys, true); return () => window.removeEventListener('keydown', keys, true)
  }, [platform, drawerOpen, closeDrawer, setSidebarOpen, options])
  const onShell=useCallback((id:string,shell:import('../shared/shell').ShellStatus)=>{
    setSessions(list=>list.map(s=>s.id===id?{...s,shell}:s))
  },[])
  const onStatus = useCallback((id: string, status: Session['status'], error?: string) => {
    setSessions(list => list.map(session => session.id === id ? { ...session, status: session.status === 'error' && status === 'closed' ? 'error' : status, error: error ?? session.error, password: undefined } : session))
    if (status === 'closed' || status === 'error') setForwards(list => list.filter(tunnel => tunnel.sessionId !== id))
  }, [])
  const registerActions = useCallback((id: string, actions: TerminalActions | null) => {
    if (actions) terminals.current.set(id, actions)
    else terminals.current.delete(id)
  }, [])
  const broadcasting = view === 'workspace' && canBroadcast(group, sessions, active)
  useLayoutEffect(() => {
    if (group.length && !broadcasting) {
      setGroup([])
      notify('输入广播已停止')
    }
  }, [group, broadcasting, notify])
  const broadcast: Broadcast | null = broadcasting ? {
    targets: group,
    paste: (text, sourceId) => {
      if (sourceId !== active || group.some(s => !terminals.current.has(s.id))) return
      for (const s of group) terminals.current.get(s.id)!.paste(text, s.id === sourceId)
    }
  } : null
  function toggleBroadcast(id: string) {
    if (broadcast) { setGroup([]); return }
    setBroadcastSource(id)
  }
  const prompt = prompts[0] ?? null
  const currentSession = sessions.find(session => session.id === (route.sessionId ?? toolSessionId))
  const focusedSession = view === 'workspace' ? sessions.find(session => session.id === active) : undefined
  activeTerminalRef.current = view === 'workspace' && !!focusedSession && !focusedSession.tool
  const splitActive = view === 'workspace' && !!splitIds && splitIds.includes(active) && splitIds.every(id => sessions.some(session => session.id === id))
  // Zoom changes what SplitSurface displays. Keep the saved split tree and live panes intact.
  const zoomed = splitActive && zoomedId === active && !broadcasting
  useEffect(() => {
    if (zoomedId && !zoomed) setZoomedId(undefined)
  }, [zoomedId, zoomed])
  function toggleZoom(id: string) {
    if (broadcasting || !splitIds?.includes(id)) return
    focusSession(id)
    setZoomedId(zoomedId === id ? undefined : id)
  }
  function renameTab(session: Session, input: string) {
    setRenamingId(undefined)
    const name = input.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, '').trim()
    const tabName = name && name !== session.host.name ? name : undefined
    if (tabName === session.tabName) return
    const rename = (list: Session[]) => list.map(s => s.id === session.id ? { ...s, tabName } : s)
    setSessions(rename)
    if (group.some(s => s.id === session.id)) setGroup(rename)
  }
  async function cycleAppearance() {
    if (!workspace || view === 'settings' || savingAppearance.current) return
    const next = appearanceOrder[(appearanceOrder.indexOf(appearance) + 1) % appearanceOrder.length]
    savingAppearance.current = true
    try { setWorkspace(await api.saveSettings({ ...workspace.settings, appearance: next })) }
    catch (e) { notify(errorMessage(e), 'error') }
    finally { savingAppearance.current = false }
  }
  const show = useCallback((next: View) => {
    navigate(next)
    if (drawerOpen) closeDrawer()
  }, [navigate, drawerOpen, closeDrawer])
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
    document.title = view === 'workspace' && session ? `${sessionLabel(session)} — Postern` : 'Postern'
  }, [active, sessions, view])
  function pasteSnippet(command: string) {
    if (!currentSession) return
    const payload = normalizeSnippet(command)
    navigate('workspace', currentSession.id)
    requestAnimationFrame(() => terminals.current.get(currentSession.id)?.paste(payload))
    notify('命令已插入终端')
    setMultilineSnippet(null)
  }
  function showSplit(layout: SplitLayout, focusId: string) {
    setZoomedId(undefined)
    if (window.innerWidth < 1200) setSidebarOpen(false)
    setSplitLayout(layout)
    navigate('workspace', focusId)
  }
  function placeBeside(anchor: SplitAnchor, incomingId: string, focusId = incomingId) {
    const { sessionId, edge } = anchor
    showSplit(insertPane(splitLayout, sessionId, incomingId, edge), focusId)
  }
  function openLocal(profile = localProfiles[0]) {
    if (!profile) { notify('本机没有可用的 Shell。', 'error'); return }
    if (drawerOpen) closeDrawer()
    createSession(localHost(profile))
  }
  function openQuickConnect() {
    if (!isDesktop) { notify('请在桌面应用中连接 SSH 主机。', 'error'); return }
    if (sessions.length >= 20) { notify('最多打开 20 个会话，请先关闭一个会话。', 'error'); return }
    if (drawerOpen) closeDrawer()
    setQuickOpen(true)
  }
  function createSession(host: Session['host'], password?: string, split?: SplitAnchor, tool?: Tool, retry?: string) {
    let route: Host[]
    try { route = gatewayRoute(host, workspace?.hosts ?? []) }
    catch (error) { notify(errorMessage(error), 'error'); return }
    if (retry) {
      traces.current.delete(retry)
      setSessions(list => list.map(s => s.id === retry && (s.status === 'closed' || s.status === 'error' || s.status === 'restored')
        ? { ...s, host, route, password, attempt: (s.attempt ?? 0) + 1, status: 'connecting', error: undefined } : s))
      focusSession(retry)
      return retry
    }
    if (sessions.length >= 20) { notify('最多打开 20 个会话，请先关闭一个会话。', 'error'); return }
    if (split && !sessions.some(session => session.id === split.sessionId)) { notify('分屏的原会话已关闭。', 'error'); return }
    const id = crypto.randomUUID()
    setSessions(list => [...list, { id, host, route, password, tool, launch: split?.launch, status: 'connecting' }])
    setToolSessionId(id)
    if (!host.temporary) setSelected(host.id)
    if (tool) show(tool)
    else if (split) placeBeside(split, id)
    else navigate('workspace', id)
    return id
  }
  function connectTunnel(host: Host, password?: string) {
    if (!isDesktop) { notify('请在桌面应用中建立隧道。', 'error'); return }
    const idle = sessions.find(s => s.tool === 'forwards' && s.host.id === host.id &&
      matchesRoute(s.host, s.route, workspace?.hosts ?? []) && ['restored', 'closed', 'error'].includes(s.status))
    return createSession(host, password, undefined, 'forwards', idle?.id)
  }
  function connect(host: Session['host'], split?: SplitAnchor, tool?: Tool, retry?: string) {
    if (!isDesktop) { notify('请在桌面应用中连接 SSH 主机。', 'error'); return }
    if (host.transport && tool) { notify('专用终端不支持此操作，请选择 SSH 主机。','error'); return }
    if (host.local || host.peripheral || host.team?.kind==='room' || host.sharedCredential || host.transport === 'certificate' || host.transport === 'fido2') createSession(host, undefined, split, undefined, retry)
    else if (!host.identityId) {
      try { setPasswordRequest({ host, split, tool, retry, route: gatewayRoute(host, workspace?.hosts ?? []) }) }
      catch (error) { notify(errorMessage(error), 'error') }
    }
    else createSession(host, undefined, split, tool, retry)
  }
  function dropOnTerminal(target: Session, edge: SplitEdge) {
    setDraggedSessionId(null)
    if (!draggedSessionId || !sessions.some(session => session.id === draggedSessionId && !session.tool)) return
    const anchor = { sessionId: target.id, edge }
    if (draggedSessionId !== target.id) {
      placeBeside(anchor, draggedSessionId)
      return
    }
    duplicateBeside(target, anchor)
  }
  function duplicateBeside(target: Session, anchor: SplitAnchor) {
    const host = target.host.temporary ? target.host : workspace?.hosts.find(host => host.id === target.host.id)
    if (!host || (!target.host.temporary && !matchesRoute(target.host, target.route, workspace?.hosts ?? []))) {
      notify('原会话的连接配置已更改或移除，请从主机列表重新连接。', 'error')
      return
    }
    connect(host, anchor)
  }
  function focusSession(id: string) {
    const tool = sessions.find(s => s.id === id)?.tool
    if (tool) { setToolSessionId(id); show(tool); return }
    if (view !== 'workspace' || active !== id) navigate('workspace', id)
  }
  function browseFiles(source: Session, target?: FileTarget) {
    setToolSessionId(source.id)
    setFileRequest(target ? { id: source.id, attempt: source.attempt, target } : undefined)
    show('files')
  }
  const fileHandled = useCallback((target: FileTarget) => {
    setFileRequest(request => request?.target === target ? undefined : request)
  }, [])
  const insertPaths = useEventCallback((paths: string[]) => {
    const source = currentSession
    const terminal = source && terminals.current.get(source.id)
    if (view !== 'files' || !source || !terminal?.writable || source.tool || broadcasting) {
      notify('请先选择可输入的 SSH 终端。', 'error')
      return
    }
    try {
      const text = quoteRemotePaths(paths, terminal.shell)
      focusSession(source.id)
      // Insert only into this pane, even if focus changes in the next frame.
      terminal.paste(text, false)
    } catch (error) { notify(errorMessage(error), 'error') }
  })
  const splitDirectory = useEventCallback((path: string) => {
    const source = currentSession
    const terminal = source && terminals.current.get(source.id)
    if (view !== 'files' || !source || !terminal || source.status !== 'connected' || source.tool) return
    try {
      quoteRemotePaths([path], terminal.shell)
      duplicateBeside(source, {
        sessionId: source.id, edge: 'right', launch: { cwd: path, shell: terminal.shell, command: '' }
      })
    } catch (error) { notify(errorMessage(error), 'error') }
  })
  function openSplit(target = focusedSession) {
    if (!target) { notify('请先打开一个终端。', 'error'); return }
    setSplitDraft([target.id, ''])
  }
  function confirmSplit(edge: SplitEdge) {
    if (!splitDraft) return
    const [anchorId, incoming] = splitDraft
    const target = sessions.find(s => s.id === anchorId && !s.tool)
    if (!target || anchorId === incoming) return
    setSplitDraft(null)
    const anchor = { sessionId: anchorId, edge }
    if (incoming === duplicatePane) duplicateBeside(target, anchor)
    else if (sessions.some(s => s.id === incoming && !s.tool)) placeBeside(anchor, incoming, anchorId)
  }
  function detachPane(id: string) {
    const next = splitLayout && siblingPane(splitLayout, id)
    setSplitLayout(layout => withoutPane(layout, id))
    if (id === active && next) navigate('workspace', next, true)
  }
  function removeSession(session: Session, navigateAway = true) {
    const partner = splitLayout && siblingPane(splitLayout, session.id)
    setSplitLayout(layout => withoutPane(layout, session.id))
    void api.disconnect(session.id).catch(e => notify(errorMessage(e), 'error'))
    setSessions(list => list.filter(item => item.id !== session.id)); setForwards(list => list.filter(tunnel => tunnel.sessionId !== session.id))
    if (navigateAway && active === session.id) {
      navigate('workspace', partner ?? undefined, true)
    }
    if (toolSessionId === session.id) setToolSessionId('')
    setCloseSession(null)
  }
  function requestClose(session: Session) {
    if (editorCache.isDirty(session.id) || ((session.status === 'connected' || session.status === 'connecting') && workspace?.settings.confirmClose)) setCloseSession(session)
    else removeSession(session)
  }
  function closeMany(list: Session[]) {
    for (const session of list) removeSession(session, false)
    if (list.some(session => session.id === active)) navigate('workspace', undefined, true)
    setBulkClose(null)
  }
  function reconnect(session: Session) {
    const host = session.host.temporary ? session.host : workspace?.hosts.find(item => item.id === session.host.id)
    if (!host || (!session.host.temporary && !matchesRoute(session.host, session.route, workspace?.hosts ?? []))) {
      notify('原会话的连接配置已更改或移除，请从主机列表重新连接。', 'error')
      return
    }
    connect(host, undefined, session.tool, session.id)
  }
  async function batchHosts(hosts: Host[], action: HostBatchAction) {
    if (!workspace || !hosts.length) return
    checkSelection(workspace.hosts, hosts)
    if (action.kind !== 'connect') {
      const updated = await api.batchHosts(hosts, action)
      setWorkspace(updated)
      if (!updated.hosts.some(item => item.id === selected)) setSelected(updated.hosts[0]?.id ?? '')
      notify(`已${action.kind === 'delete' ? '删除' : '更新'} ${hosts.length} 台主机`)
      return
    }
    if (!isDesktop) throw new Error('请在桌面应用中批量连接。')
    if (sessions.length + hosts.length > 20) throw new Error(`当前还可打开 ${20 - sessions.length} 个会话，请减少所选主机。`)
    const targets = hosts.map(host => ({ host, route: gatewayRoute(host, workspace.hosts) }))
    const [first, ...remaining] = targets.filter(item => !item.host.identityId && !['certificate','fido2'].includes(item.host.transport ?? ''))
    for (const target of targets) if (target.host.identityId || ['certificate','fido2'].includes(target.host.transport ?? '')) createSession(target.host)
    if (first) setPasswordRequest({ ...first, remaining })
  }
  function continueLogin(password: string) {
    if (!passwordRequest || !workspace) return
    const { host, route, split, tool, retry, remaining = [] } = passwordRequest
    if (!host.temporary && !matchesRoute(host, route, workspace.hosts)) {
      setPasswordRequest(null)
      notify('连接路径已变更，请重新核对。', 'error')
      return
    }
    const id = createSession(host, password, split, tool, retry)
    const [next, ...rest] = remaining
    setPasswordRequest(id && next ? { ...next, remaining: rest } : null)
  }
  const favorite = useCallback(async (host: Host) => {
    try { setWorkspace(await api.saveHost({ ...host, favorite: !host.favorite }, host)) }
    catch (e) { notify(errorMessage(e), 'error') }
  }, [notify])
  async function duplicateHost(host: Host) {
    const copy: Host = { ...host, id: crypto.randomUUID(), name: `${host.name} 副本`.slice(0, 100), favorite: false }
    try { setWorkspace(await api.saveHost(copy)); setSelected(copy.id); notify('主机副本已创建') }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function copyHostText(text: string, message: string) { try { await navigator.clipboard.writeText(text); notify(message) } catch (e) { notify(errorMessage(e), 'error') } }
  const importConfig = useCallback(async () => {
    try {
      const result = await api.importSshConfig()
      if (!result) return
      if (result.imported) setWorkspace(result.workspace)
      notify(result.imported ? `已导入 ${result.imported} 台主机${result.skipped ? `，跳过 ${result.skipped} 台主机` : ''}` : result.skipped ? `没有新主机；已跳过 ${result.skipped} 台主机。` : '配置文件中没有可导入的主机。')
      if (result.warnings.length) setNotice({ title: '导入完成，有几项需要留意', lines: result.warnings })
    } catch (e) { notify(errorMessage(e), 'error') }
  }, [notify])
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
    const index = sessions.findIndex(session => session.id === currentSession?.id)
    const next = index < 0 ? 0 : (index + direction + sessions.length) % sessions.length
    focusSession(sessions[next].id)
  }
  const commandRef = useRef<(command: string) => void>(() => {})
  commandRef.current = (command: string) => {
    if (document.querySelector('dialog[open], [data-recording="true"]')) return
    const current = view === 'files' || view === 'forwards' ? currentSession : focusedSession
    if(command.startsWith('focus:')&&sessions.some(s=>s.id===command.slice(6)))focusSession(command.slice(6))
    switch (command) {
      case 'find-host': setSidebarOpen(true); requestAnimationFrame(()=>searchRef.current?.focus()); break
      case 'new-host': setHostForm('new'); break
      case 'local-terminal': openLocal(); break
      case 'quick-connect': openQuickConnect(); break
      case 'open-settings': navigate('settings'); break
      case 'command-palette': setPaletteOpen(true); break
      case 'close-session': if (current) requestClose(current); break
      case 'reconnect-session': if (current && (current.status === 'error' || current.status === 'closed' || current.status === 'restored')) reconnect(current); break
      case 'search-terminal': terminals.current.get(active)?.search(); break
      case 'terminal-snippets': terminals.current.get(active)?.toggleSnippets(); break
      case 'toggle-session-log': terminals.current.get(active)?.toggleLog(); break
      case 'next-session': cycleSession(1); break
      case 'previous-session': cycleSession(-1); break
      case 'toggle-split': openSplit(); break
      case 'import-ssh-config': void importConfig(); break
      case 'import-known-hosts': void importKnownHosts(); break
    }
  }
  useEffect(() => window.posternCommands?.onCommand(command => commandRef.current(command)), [])
  const tabsRef = useListMotion<HTMLDivElement>(sessions.map(session => session.id).join('|'))
  useLayoutEffect(() => {
    const tabs = tabsRef.current
    if (!tabs || !splitActive) return
    const reveal = () => tabs.querySelector('.session-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const observer = new ResizeObserver(reveal)
    observer.observe(tabs)
    reveal()
    return () => observer.disconnect()
  }, [active, splitActive, tabsRef])
  const snippetSessions = useMemo(() => sessions.filter(s => !s.host.transport && !s.host.peripheral && s.host.team?.kind !== 'room'), [sessions])
  const remoteSessions = useMemo(() => snippetSessions.filter(s => !s.host.local), [snippetSessions])
  const remoteSession = currentSession?.host.local || currentSession?.host.transport || currentSession?.host.peripheral || currentSession?.host.team?.kind==='room' ? undefined : currentSession
  const fileTerminal = remoteSession?.status === 'connected' && !remoteSession.tool ? remoteSession : undefined
  const pairChanged = useCallback((pair: DirectoryPair | null) => {
    setSessions(list => list.map(s => s.id === remoteSession?.id && s.attempt === remoteSession.attempt
      ? { ...s, directoryPair: pair ?? undefined } : s))
  }, [remoteSession?.id, remoteSession?.attempt])
  const target = fileRequest && fileTerminal?.id === fileRequest.id && fileTerminal.attempt === fileRequest.attempt
    ? fileRequest.target : undefined
  useEffect(() => {
    if (fileRequest && (view !== 'files' || !target)) setFileRequest(undefined)
  }, [fileRequest, view, target])
  const selectedTab = (session: Session) => session.tool ? view === session.tool && currentSession?.id === session.id : view === 'workspace' && active === session.id
  const connectedSessions = useMemo(() => sessions.filter(session => session.status === 'connected'), [sessions])
  const connectedHostIds = useMemo(() => new Set(connectedSessions.map(session => session.host.id)), [connectedSessions])
  const openHostMenu = useCallback((menu: HostMenuAnchor) => {
    if (menu.hostId) setSelected(menu.hostId)
    setHostMenu(menu)
  }, [])
  const showHosts = useCallback(() => show('workspace'), [show])
  const selectHost = useCallback((id: string) => { setSelected(id); showHosts() }, [showHosts])
  const addHost = useCallback(() => setHostForm('new'), [])
  const connectHost = useEventCallback((host: Host) => {
    if (drawerOpen) closeDrawer()
    connect(host)
  })
  const onBatch = useEventCallback(batchHosts)
  const quickConnect = useEventCallback(openQuickConnect)
  const openProfile = useEventCallback(openLocal)
  const local = useMemo(() => ({ profiles: localProfiles, open: openProfile }), [localProfiles, openProfile])
  const onConnectTunnel = useEventCallback(connectTunnel)
  function runInTerminal(action: 'search' | 'toggleSnippets' | 'toggleLog') {
    if (!currentSession) return
    if (drawerOpen) closeDrawer()
    focusSession(currentSession.id)
    terminals.current.get(currentSession.id)?.[action]()
  }
  const insertSnippet = useEventCallback((command: string) => {
    if (requiresMultilineConfirmation(command)) setMultilineSnippet(normalizeSnippet(command))
    else pasteSnippet(command)
  })
  const onRestored = useCallback(() => {
    setSessions([]); setForwards([]); setSplitLayout(null); setToolSessionId('')
    setWorkspaceRevision(value => value + 1)
  }, [])
  if (!workspace) return <div className="boot-screen"><span className="brand">Postern</span><p>{loadError || '正在打开你的工作区…'}</p>{loadError && <Button onClick={() => window.location.reload()}>重新加载</Button>}</div>
  const menuHost = hostMenu?.hostId ? workspace.hosts.find(host => host.id === hostMenu.hostId) : undefined
  const resumable = sessions.filter(s => canResumeTogether(s, workspace.hosts))
  const hostMenuItems: ContextMenuItem[] = menuHost ? [
    { id: 'connect', label: '连接主机', icon: <SquareTerminal size={15} />, onSelect: () => connect(menuHost) },
    { id: 'edit', label: '编辑主机', icon: <Pencil size={14} />, onSelect: () => setHostForm(menuHost) },
    { id: 'files', label: '仅连接 SFTP', icon: <FolderOpen size={15} />, onSelect: () => connect(menuHost, undefined, 'files') },
    { id: 'forwards', label: '仅连接端口转发', icon: <ArrowLeftRight size={15} />, onSelect: () => connect(menuHost, undefined, 'forwards') },
    { id: 'duplicate', label: '复制主机', icon: <Copy size={14} />, onSelect: () => void duplicateHost(menuHost) },
    { id: 'favorite', label: menuHost.favorite ? '取消收藏' : '加入收藏', icon: <Star size={14} className={menuHost.favorite ? 'star-filled' : ''} />, onSelect: () => void favorite(menuHost) },
    { id: 'copy-address', label: '复制主机地址', icon: <Copy size={14} />, separatorBefore: true, onSelect: () => void copyHostText(menuHost.address, '主机地址已复制') },
    { id: 'copy-command', label: '复制 SSH 命令', disabled: !!menuHost.routeReview, icon: <SquareTerminal size={14} />, onSelect: () => void copyHostText(formatSshCommand(menuHost, platform === 'win32' ? 'powershell' : 'posix'), 'SSH 命令已复制') },
    { id: 'delete', label: '删除主机', icon: <Trash2 size={14} />, separatorBefore: true, danger: true, onSelect: () => setDeleteHost(menuHost) }
  ] : [{ id: 'add', label: '添加主机', icon: <Plus size={15} />, onSelect: () => setHostForm('new') }]
  const tabMenuItems: ContextMenuItem[] = tabMenu ? [
    { id: 'rename', label: '重命名标签', icon: <Pencil size={14} />, onSelect: () => setRenamingId(tabMenu.session.id) },
    ...(tabMenu.session.status === 'error' || tabMenu.session.status === 'closed' || tabMenu.session.status === 'restored' ? [{ id: 'reconnect', label: '重新连接', icon: <RotateCw size={14} />, onSelect: () => reconnect(tabMenu.session) }] : []),
    { id: 'duplicate', label: tabMenu.session.host.local ? '新开相同的本地终端' : '在此主机上新开会话', icon: <Plus size={14} />, onSelect: () => connect(tabMenu.session.host, undefined, tabMenu.session.tool) },
    ...(!tabMenu.session.tool && focusedSession && focusedSession.id !== tabMenu.session.id ? [{ id: 'split-with', label: '在分屏中打开', icon: <Columns2 size={14} />, onSelect: () => setSplitDraft([focusedSession.id, tabMenu.session.id]) }] : []),
    ...(splitIds?.includes(tabMenu.session.id) ? [
      ...(tabMenu.session.status !== 'restored' && !broadcasting ? [{ id: 'zoom', label: zoomedId === tabMenu.session.id ? '还原分屏' : '放大窗格',
        icon: <Maximize2 size={14} />, onSelect: () => toggleZoom(tabMenu.session.id) }] : []),
      { id: 'detach', label: '移出分屏', icon: <SquareTerminal size={14} />, onSelect: () => detachPane(tabMenu.session.id) },
      { id: 'exit-split', label: '退出分屏', icon: <Columns2 size={14} />, onSelect: () => setSplitLayout(null) }
    ] : []),
    { id: 'close', label: '关闭会话', icon: <X size={14} />, separatorBefore: true, onSelect: () => requestClose(tabMenu.session) },
    ...(sessions.length > 1 ? [{ id: 'close-others', label: '关闭其他会话', icon: <X size={14} />, onSelect: () => setBulkClose(sessions.filter(session => session.id !== tabMenu.session.id)) }] : []),
    { id: 'close-all', label: '关闭全部会话', icon: <X size={14} />, danger: true, onSelect: () => setBulkClose([...sessions]) }
  ] : []
  const searchable = paletteOpen && sessions.find(s => getNavigator(s.id))
  const paletteItems: PaletteItem[] = paletteOpen ? [
    {id:'new-window',label:'新建窗口',group:'操作',icon:<PanelsTopLeft size={15}/>,run:()=>void api.newWindow()},
    { id: 'templates', label: '工作区模板', hint: '项目端口与启动配置', group: '操作', icon: <Columns2 size={15} />, run: () => setTemplates(true) },
    { id: 'projects', label: '同步项目', hint: 'Projects', group: '操作', icon: <FolderSync size={15} />, run: () => setProjects(true) },
    ...(remoteSessions.some(s => !s.tool && s.status === 'connected') ? [
      { id: 'logs', label: '合并终端日志', hint: 'Logs', group: '操作', icon: <ListTree size={15} />, run: () => setMergedLogs(true) }
    ] : []),
    ...(currentSession && traces.current.has(currentSession.id) ? [
      { id: 'connection', label: '连接诊断', hint: 'SSH', group: '当前会话', icon: <Activity size={15} />, run: () => setDiagnostic(currentSession.id) }
    ] : []),
    ...(focusedSession && fileTerminal && !focusedSession.host.team && !focusedSession.host.sharedCredential && !broadcasting ? [
      { id: 'tmux', label: 'tmux 会话', group: '当前会话', icon: <SquareTerminal size={15} />, run: () => terminals.current.get(focusedSession.id)?.openTmux() },
      ...(allowsMobilePreview(focusedSession.host) ? [
        { id: 'handoff', label: '跨设备接力', hint: '发送命令草稿', group: '当前会话', icon: <Smartphone size={15} />, run: () => terminals.current.get(focusedSession.id)?.openHandoff() }
      ] : [])
    ] : []),
    ...(focusedSession ? [{ id: 'rename-tab', label: '重命名标签', group: '当前会话', icon: <Pencil size={15} />, run: () => setRenamingId(focusedSession.id) }] : []),
    ...(searchable ? [{ id: 'search-all', label: '搜索所有终端', hint: 'Search all terminals', group: '操作',
      icon: <Search size={15} />, run: () => setNavigation({ mode: 'search', sessionId: searchable.id }) }] : []),
    ...(focusedSession?.status === 'connected' && !focusedSession.tool ? [
      { id: 'marks', label: '终端标记', hint: 'Bookmarks', group: '当前会话', icon: <Bookmark size={15} />, run: () => setNavigation({ mode: 'marks', sessionId: focusedSession.id }) },
      { id: 'watch', label: '输出提醒', hint: 'Watch output', group: '当前会话', icon: <Bell size={15} />, run: () => terminals.current.get(focusedSession.id)?.openWatch() }
    ] : []),
    ...(splitActive && !broadcasting && focusedSession?.status !== 'restored' ? [
      { id: 'zoom-pane', label: zoomed ? '还原分屏' : '放大窗格', group: '当前会话', icon: <Maximize2 size={15} />, run: () => toggleZoom(active) }
    ] : []),
    ...(focusedSession && fileTerminal ? [
      { id: 'preview-ports', label: '预览端口', hint: 'Ports', group: '当前会话', icon: <ArrowLeftRight size={15} />, run: () => terminals.current.get(focusedSession.id)?.openPorts() },
      ...(focusedSession.shell?.cwd?.startsWith('/') ? [
        { id: 'files-cwd', label: '在 SFTP 中打开工作目录', hint: focusedSession.shell.cwd, group: '当前会话', icon: <FolderOpen size={15} />, run: () => browseFiles(focusedSession, { path: focusedSession.shell!.cwd! }) }
      ] : [])
    ] : []),
    ...(focusedSession?.status === 'connected' && !focusedSession.host.peripheral && focusedSession.host.team?.kind !== 'room' ? [
      { id: 'command-blocks', label: '命令块', hint: 'Command blocks', group: '当前会话', icon: <ScrollText size={15} />, run: () => terminals.current.get(focusedSession.id)?.openBlocks() }
    ] : []),
    ...(Object.keys(toolNames) as ToolPage[]).map(key=>({id:'tools-'+key,label:toolNames[key],group:'工具',icon:<PanelsTopLeft size={15}/>,run:()=>setTools(key)})),
    ...workspace.hosts.map(host => ({ id: `host-${host.id}`, label: host.name, hint: `${host.username}@${host.address}:${host.port}`, group: '主机', icon: <Server size={15} />, run: () => connect(host) })),
    { id: 'page-hosts', label: '主机', group: '页面', icon: <Server size={15} />, run: () => show('workspace') },
    { id: 'page-identities', label: '身份管理', group: '页面', icon: <KeyRound size={15} />, run: () => show('identities') },
    { id: 'page-snippets', label: '命令片段', group: '页面', icon: <ScrollText size={15} />, run: () => show('snippets') },
    { id: 'page-files', label: 'SFTP 文件', group: '页面', icon: <FolderOpen size={15} />, run: () => show('files') },
    { id: 'page-forwards', label: '端口转发', group: '页面', icon: <ArrowLeftRight size={15} />, run: () => show('forwards') },
    { id: 'page-backup', label: '加密备份', group: '页面', icon: <HardDrive size={15} />, run: () => show('backup') },
    { id: 'page-settings', label: '偏好设置', group: '页面', icon: <Settings2 size={15} />, run: () => show('settings') },
    ...localProfiles.map(profile => ({ id: 'local-' + profile.id, label: '本地终端 · ' + profile.label, group: '操作', icon: <SquareTerminal size={15} />, run: () => openLocal(profile) })),
    { id: 'quick-connect', label: '快速连接', group: '操作', icon: <SquareTerminal size={15} />, run: openQuickConnect },
    { id: 'action-new-host', label: '添加主机', group: '操作', icon: <Plus size={15} />, run: () => setHostForm('new') },
    { id: 'action-import-config', label: '导入 OpenSSH 配置', group: '操作', icon: <Download size={15} />, run: () => void importConfig() },
    { id: 'action-import-hosts', label: '导入 known_hosts', group: '操作', icon: <FileKey size={15} />, run: () => void importKnownHosts() },
    ...(focusedSession?.status === 'connected' && !focusedSession.host.local ? [{ id: 'action-broadcast', label: broadcasting ? '停止广播' : '广播输入', group: '当前会话', icon: <Radio size={15} />, run: () => toggleBroadcast(focusedSession.id) }] : []),
    ...(focusedSession ? [{ id: 'action-split', label: splitActive ? '继续分屏' : '分屏显示', group: '当前会话', icon: <Columns2 size={15} />, run: () => openSplit() }] : []),
    ...(splitActive ? [{ id: 'action-exit-split', label: '退出分屏', group: '当前会话', icon: <SquareTerminal size={15} />, run: () => setSplitLayout(null) }] : []),
    ...(currentSession && !currentSession.tool && currentSession.status !== 'restored' ? [
      { id: 'action-snippets', label: '快捷命令片段', group: '当前会话', icon: <Zap size={15} />, run: () => runInTerminal('toggleSnippets') },
      { id: 'action-search', label: '搜索当前终端', group: '当前会话', icon: <Search size={15} />, run: () => runInTerminal('search') },
      { id: 'action-log', label: '记录会话日志', group: '当前会话', icon: <ScrollText size={15} />, run: () => runInTerminal('toggleLog') }
    ] : [])
  ] : []
  return <div className={`app-shell platform-${platform}`}>
    <header className="titlebar">
      <div className="titlebar-start">
        <button className="brand titlebar-brand" onClick={() => show('workspace')} aria-label="返回工作区">
          <img className="brand-mark" src={posternIcon} alt="" /><span className="brand-word">Postern</span>
        </button>
        <button type="button" className="icon-btn sidebar-toggle" ref={sidebarToggleRef} aria-controls="host-sidebar" aria-expanded={sidebarOpen}
          aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'} title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
          onClick={() => {
            setSidebarOpen(!sidebarOpen)
            if (compact && !sidebarOpen) requestAnimationFrame(() => document.querySelector<HTMLElement>('.sidebar-navigation [aria-current]')?.focus())
          }}>
          {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
        <div className="navigation-history">
          <IconButton label="后退" disabled={!canBack} onClick={() => { back(); if (drawerOpen) closeDrawer() }}><ArrowLeft size={14} /></IconButton>
          <IconButton label="前进" disabled={!canForward} onClick={() => { forward(); if (drawerOpen) closeDrawer() }}><ArrowRight size={14} /></IconButton>
        </div>
      </div>
      <div className="session-tabs" ref={tabsRef} role="tablist" aria-label="工作区与会话">
        <button role="tab" aria-selected={view === 'workspace' && active === 'home'} className={`workspace-tab ${view === 'workspace' && active === 'home' ? 'active' : ''}`} onClick={() => { show('workspace') }}><PanelsTopLeft size={15} /><span>工作区</span></button>
        {sessions.map((session, index) => <div key={session.id} data-motion-key={session.id} role="tab"
          title={`${sessionLabel(session)} · ${sessionEndpoint(session)}\n双击改名，拖动排序或分屏`} aria-selected={selectedTab(session)}
          tabIndex={0} className={`session-tab ${selectedTab(session) ? 'active' : ''} ${splitIds?.includes(session.id) ? 'split-tab' : ''} ${draggedSessionId === session.id ? 'dragging' : ''}`}
          draggable={!session.tool && renamingId !== session.id}
          onContextMenu={event => { event.preventDefault(); setTabMenu({ session, x: event.clientX, y: event.clientY, trigger: event.currentTarget }) }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); requestClose(session) } }}
          onDragStart={event => {
            event.dataTransfer.setData(SESSION_DRAG_TYPE, session.id)
            event.dataTransfer.effectAllowed = 'move'
            setDraggedSessionId(session.id)
          }}
          onDragEnd={() => setDraggedSessionId(null)}
          onDragOver={event => {
            if (fileTerminal?.id === session.id && view === 'files' && event.dataTransfer.types.includes(remoteDragType)) {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
              return
            }
            if (draggedSessionId && event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) event.preventDefault()
          }}
          onDrop={event => {
            if (fileTerminal?.id === session.id && view === 'files' && event.dataTransfer.types.includes(remoteDragType)) {
              event.preventDefault()
              const paths = takeRemoteDrag(event.dataTransfer, session)
              if (paths) insertPaths(paths)
              return
            }
            if (!draggedSessionId || event.dataTransfer.getData(SESSION_DRAG_TYPE) !== draggedSessionId) return
            event.preventDefault()
            setDraggedSessionId(null)
            const from = sessions.findIndex(item => item.id === draggedSessionId)
            if (from < 0 || from === index) return
            const next = [...sessions]
            const [moved] = next.splice(from, 1)
            next.splice(index, 0, moved)
            setSessions(next)
          }}
          onClick={() => focusSession(session.id)}
          onDoubleClick={event => { if (!(event.target as Element).closest('button, input')) setRenamingId(session.id) }}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return
            if (event.key === 'F2') { event.preventDefault(); setRenamingId(session.id) }
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); focusSession(session.id) }
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault()
              const bounds = event.currentTarget.getBoundingClientRect()
              setTabMenu({ session, x: bounds.left + 20, y: bounds.bottom, trigger: event.currentTarget })
            }
          }}>
          <span className="tab-number">{String(index + 1).padStart(2, '0')}</span>
          {renamingId === session.id ? <input className="tab-rename" aria-label="标签名称" autoFocus maxLength={48}
            defaultValue={session.tabName ?? session.host.name} placeholder={session.host.name}
            onClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}
            onFocus={event => event.currentTarget.select()} onBlur={event => renameTab(session, event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return
              event.preventDefault()
              if (event.key === 'Escape') event.currentTarget.value = session.tabName ?? ''
              event.currentTarget.parentElement?.focus()
            }} /> : <>
          {session.host.local ? <SquareTerminal size={14} aria-label="本地终端" /> : session.tool === 'files' ? <FolderOpen size={13} /> : session.tool && <ArrowLeftRight size={13} />}
          <span className="tab-name">{session.tabName ?? session.host.name}</span>
          {session.shell?.running ? <span className="tab-running">运行中</span> : !!session.shell?.exit &&
            <span className="tab-failure" title={`上一条命令退出码 ${session.shell.exit}`}>×{session.shell.exit}</span>}
          {broadcast?.targets.some(s => s.id === session.id) && <Radio size={14} className="broadcast-mark" aria-label="正在广播" />}
          {session.status === 'restored' && <RotateCw size={12} role="img" aria-label="待连接" />}
          {splitIds?.includes(session.id) && <Columns2 size={11} className="split-mark" role="img" aria-label="分屏中" />}
          {(session.status === 'connected' || session.status === 'connecting') && <span className={`status-dot ${session.status === 'connected' ? 'online' : 'connecting'}`} />}
          <IconButton label={`关闭 ${session.tabName ?? session.host.name} 会话`} onClick={event => { event.stopPropagation(); requestClose(session) }}><X size={12} /></IconButton>
          </>}
        </div>)}
        {isDesktop&&<IconButton label="新建窗口" className="new-tab-button" onClick={()=>void api.newWindow()}><PanelsTopLeft size={15}/></IconButton>}
        <IconButton label="工作区模板" className="new-tab-button" onClick={()=>setTemplates(true)}><Columns2 size={15}/></IconButton>
        <IconButton label="添加主机 / 新会话" className="new-tab-button" onClick={() => setHostForm('new')}><Plus size={15} /></IconButton>
        <div className="titlebar-drag" />
      </div>
      <button type="button" className="palette-trigger tools-trigger" onClick={()=>setTools('ai')}><PanelsTopLeft size={15}/>工具与团队</button>
      <button type="button" className="palette-trigger" aria-label={`命令面板 (${platform === 'darwin' ? '⌘⇧P' : 'Ctrl+Shift+P'})`} onClick={() => setPaletteOpen(true)}>
        <Search size={15} /><span>命令面板</span><kbd>{options.shortcuts['command-palette'] ?? (platform === 'darwin' ? '⌘ ⇧ P' : 'Ctrl ⇧ P')}</kbd>
      </button>
      {isDesktop && platform !== 'darwin' && <div className="window-controls"><button aria-label="最小化" onClick={() => api.window('minimize')}><Minus size={13} /></button><button aria-label="最大化或还原" onClick={() => api.window('maximize')}><Maximize2 size={11} /></button><button className="window-close" aria-label="关闭应用" onClick={() => api.window('close')}><X size={14} /></button></div>}
    </header>
    <div className="app-body">
      {drawerOpen && <button className="sidebar-backdrop" aria-label="关闭侧栏" tabIndex={-1} onClick={closeDrawer} />}
      <HostSidebar
        open={sidebarOpen}
        view={view}
        navigate={show}
        hosts={workspace.hosts}
        platform={platform}
        searchRef={searchRef}
        selected={selected}
        connectedHostIds={connectedHostIds}
        menuHostId={hostMenu?.hostId}
        counts={{ hosts: workspace.hosts.length, identities: workspace.identities.length, snippets: workspace.snippets.length, forwards: forwards.length }}
        onSelect={selectHost}
        onConnect={connectHost}
        onAdd={addHost}
        onMenu={openHostMenu}
      />
      <main className="main-content" inert={drawerOpen}>
        <PagePanel key={`workspace-${workspaceRevision}`} active={view === 'workspace' && active === 'home'}>
          <Collection update={setWorkspace} usage={usage} onBatch={onBatch} local={local} quickConnect={quickConnect}
            importConfig={isDesktop ? importConfig : undefined} workspace={workspace} shell={platform === 'win32' ? 'powershell' : 'posix'}
            selected={selected} select={setSelected} connect={connectHost} add={addHost} edit={setHostForm} remove={setDeleteHost}
            favorite={favorite} onMenu={openHostMenu} connectedHostIds={connectedHostIds} notify={notify} />
        </PagePanel>
        <SplitSurface sessions={sessions} layout={splitActive && !zoomed ? splitLayout : null} onChange={setSplitLayout}
          theme={workspace.settings.terminalTheme} active={view === 'workspace' && active !== 'home' ? active : ''}>
          {(session, visible, order) => session.status === 'restored' ? (!session.tool && <RestoredPane session={session}
            visible={visible} order={order} onFocus={() => focusSession(session.id)} onReconnect={() => reconnect(session)}
            draggedSessionId={draggedSessionId} onSplitDrop={edge => dropOnTerminal(session, edge)} />)
            : session.tool ? <ToolConnection session={session} onStatus={onStatus} /> : <TerminalPane onShell={onShell} onAI={selection => { focusSession(session.id); setAiSelection(selection ?? ''); setTools('ai') }} session={session} platform={platform}
            active={view === 'workspace' && active === session.id}
            visible={visible} splitOrder={order}
            zoomed={zoomed && active === session.id}
            onToggleZoom={splitActive && !broadcasting && splitIds?.includes(session.id) ? () => toggleZoom(session.id) : undefined}
            draggedSessionId={draggedSessionId} onSplitDrop={edge => dropOnTerminal(session, edge)}
            settings={{ ...workspace.settings, ...workspace.hosts.find(h => h.id === session.host.id)?.appearance }}
            workspace={workspace} update={setWorkspace} forwards={forwards} setForwards={setForwards}
            notify={notify} onStatus={onStatus} registerActions={registerActions} peers={commandPeers} onNavigate={setNavigation}
            onDiagnostics={() => setDiagnostic(session.id)} onMergedLogs={() => setMergedLogs(true)}
            broadcast={broadcast?.targets.some(s => s.id === session.id) ? broadcast : null}
            onBroadcast={() => toggleBroadcast(session.id)}
            onFocus={() => focusSession(session.id)} onToggleSplit={() => openSplit(session)}
            onReconnect={session => reconnect(session)} onFiles={target => browseFiles(session, target)} />}
        </SplitSurface>
        <PagePanel key={`identities-${workspaceRevision}`} active={view === 'identities'}><Identities workspace={workspace} update={setWorkspace} notify={notify} /></PagePanel>
        <PagePanel key={`backup-${workspaceRevision}`} active={view === 'backup'}><BackupPage workspace={workspace} update={setWorkspace} notify={notify} onRestored={onRestored} /></PagePanel>
        <PagePanel key={`snippets-${workspaceRevision}`} active={view === 'snippets'}><SnippetsPage sessions={snippetSessions} workspace={workspace} update={setWorkspace} notify={notify} hasSession={!!currentSession && !currentSession.tool && currentSession.status === 'connected'} onInsert={insertSnippet} /></PagePanel>
        <PagePanel key={`settings-${workspaceRevision}`} active={view === 'settings'}><SettingsPage rememberTabs={rememberTabs} onRememberTabs={toggleRestore} workspace={workspace} update={setWorkspace} notify={notify} secureStorage={secureStorage} version={version} platform={platform} active={view === 'settings'} /></PagePanel>
        {(['files', 'forwards'] as const).map(tool => <PagePanel key={`${tool}-${workspaceRevision}`} active={view === tool}>
          {remoteSessions.length > 0 && <div className="context-session"><span>当前会话</span><select aria-label="选择工具使用的会话" value={remoteSession?.id || ''} onChange={event => setToolSessionId(event.target.value)}><option value="" disabled>选择一个 SSH 会话</option>{remoteSessions.map(session => <option key={session.id} value={session.id}>{sessionLabel(session)} · {session.status === 'connected' ? '已连接' : '未连接'}</option>)}</select></div>}
          {remoteSession?.tool && remoteSession.status !== 'connected' && remoteSession.status !== 'restored' && <div className="context-session">
            <Button variant="ghost" onClick={() => setDiagnostic(remoteSession.id)}>连接诊断</Button>
            {remoteSession.status === 'connecting' ? '正在连接…' : <><span>{remoteSession.error || '会话已结束。'}</span>
              <Button onClick={() => reconnect(remoteSession)}><RotateCw size={14} />重新连接</Button></>}
          </div>}
          {tool === 'files' && remoteSession?.status === 'restored' ? <RestoredPane session={remoteSession} visible onReconnect={() => reconnect(remoteSession)} />
            : tool === 'files' ? <FilesPage sessions={remoteSessions} session={remoteSession} notify={notify} onConnect={showHosts}
              editorCache={editorCache} pair={remoteSession?.directoryPair} onPairChange={pairChanged}
              target={target} onTargetHandled={fileHandled} onInsertPaths={fileTerminal ? insertPaths : undefined}
              onSplitDirectory={fileTerminal ? splitDirectory : undefined} />
              : <ForwardsPage workspace={workspace} update={setWorkspace} onConnect={onConnectTunnel} session={remoteSession} sessions={remoteSessions} forwards={forwards} setForwards={setForwards} notify={notify} />}
        </PagePanel>)}
      </main>
    </div>
    {broadcast && <div className="broadcast-bar" role="status">
      <Radio size={16} /><strong>广播中 · {group.length} 个终端</strong>
      <span title={group.map(sessionEndpoint).join('\n')}>{group.map(sessionLabel).join('、')}</span>
      <button onClick={() => setGroup([])}><X size={14} />停止广播</button>
    </div>}
    {broadcastSource && <OperationsDialog sessions={sessions} sourceId={broadcastSource}
      onClose={() => setBroadcastSource(null)} onBroadcast={ids => {
        const targets = sessions.filter(s => ids.includes(s.id))
        if (targets.length === ids.length && canBroadcast(targets, sessions, broadcastSource)) {
          focusSession(broadcastSource)
          setGroup(targets)
        }
        setBroadcastSource(null)
      }} />}
    <footer className="statusbar">
      <span><span className={`status-dot ${connectedSessions.length ? 'online' : ''}`} />{connectedSessions.length} 个活动连接</span>
      {forwards.length > 0 && <button type="button" className="statusbar-pill live" onClick={() => show('forwards')} title="查看活动端口转发"><ArrowLeftRight size={11} aria-hidden="true" />{forwards.length} 条活动隧道</button>}
      {resumable.length > 1 && <span className="statusbar-split"><button onClick={() => setResumeGroup(resumable)}>批量重连 ({resumable.length})</button></span>}
      {splitActive && <span className="statusbar-split"><Columns2 size={12} />
        {zoomed ? <button onClick={() => toggleZoom(active)}>返回 {splitIds.length} 个窗格</button>
          : <button onClick={() => setSplitLayout(null)}>退出分屏</button>}
      </span>}
      <div className="statusbar-end">
        {view === 'settings'
          ? <span className="statusbar-appearance" title="请在偏好设置中保存外观更改">{appearance === 'dark' ? <Moon size={12} aria-hidden="true" /> : appearance === 'light' ? <Sun size={12} aria-hidden="true" /> : <Monitor size={12} aria-hidden="true" />}{appearanceLabels[appearance]}</span>
          : <button type="button" className="statusbar-pill statusbar-appearance" aria-label={`切换界面外观（当前：${appearanceLabels[appearance]}）`} title={`切换界面外观（当前：${appearanceLabels[appearance]}）`} onClick={() => void cycleAppearance()}>{appearance === 'dark' ? <Moon size={12} aria-hidden="true" /> : appearance === 'light' ? <Sun size={12} aria-hidden="true" /> : <Monitor size={12} aria-hidden="true" />}{appearanceLabels[appearance]}</button>}
        {!isDesktop && <span className="statusbar-preview">浏览器预览</span>}
      </div>
    </footer>
    <Presence>{hostMenu && (hostMenu.hostId === null || menuHost) && <ContextMenu key={hostMenu.hostId ?? 'background'} anchor={hostMenu} label={menuHost?.name ?? '主机操作'} description={menuHost ? `${menuHost.username}@${menuHost.address}:${menuHost.port}` : undefined} items={hostMenuItems} onClose={() => setHostMenu(null)} />}</Presence>
    <Presence>{tabMenu && <ContextMenu key={tabMenu.session.id} anchor={tabMenu} label={sessionLabel(tabMenu.session)} description={sessionEndpoint(tabMenu.session)} items={tabMenuItems} onClose={() => setTabMenu(null)} />}</Presence>
    <Presence>{toast && <Toast key={toast.message} message={toast.message} type={toast.type} onClose={() => setToast(null)} />}</Presence>
    {tools && <Integrations initial={tools} selection={aiSelection} close={()=>{setTools(null);setAiSelection('')}} workspace={workspace} update={setWorkspace}
      active={focusedSession?.status==='connected'&&!focusedSession.tool?focusedSession:undefined}
      insert={text=>{
        if(!focusedSession||focusedSession.status!=='connected')return
        setTools(null);setAiSelection('')
        const sessionId=focusedSession.id
        requestAnimationFrame(()=>terminals.current.get(sessionId)?.paste(text))
      }}
      open={host=>{setTools(null);setAiSelection('');connect(host)}}/>}
    {(templates || projects) && <Templates workspace={workspace} sessions={sessions} active={layoutFocus} profiles={localProfiles} split={splitLayout} forwards={forwards}
      showProjects={projects} close={()=>{setTemplates(false);setProjects(false)}} apply={layout=>{
        const current=layout.sessions.find(s=>s.id===layout.active) ?? layout.sessions[0]
        setSessions(existing=>[...existing,...layout.sessions]);setSplitLayout(layout.split);setToolSessionId(current.id)
        navigate(current.tool ?? 'workspace',current.tool ? undefined : current.id)
      }}/>}
    <Presence>{hostForm && <HostForm key={hostForm === 'new' ? 'new' : `edit:${hostForm.id}`} host={hostForm === 'new' ? undefined : hostForm} workspace={workspace} onSave={next => { setWorkspace(next); if (hostForm === 'new') setSelected(next.hosts.at(-1)?.id ?? ''); notify('主机已保存') }} onClose={() => setHostForm(null)} />}</Presence>
    <Presence>{deleteHost && <Modal title="移除此主机？" subtitle={`“${deleteHost.name}”将从工作区移除。远程 SSH 主机上的文件会保留。`} onClose={() => setDeleteHost(null)}><div className="modal-actions"><Button onClick={() => setDeleteHost(null)}>取消</Button><Button variant="danger" onClick={async () => { try { setWorkspace(await api.deleteHost(deleteHost.id)); setDeleteHost(null); notify('主机已移除') } catch (e) { notify(errorMessage(e), 'error') } }}>移除主机</Button></div></Modal>}</Presence>
    <Presence>{passwordRequest && <PasswordDialog key={passwordRequest.host.id} host={passwordRequest.host} onClose={() => setPasswordRequest(null)} onConnect={continueLogin} />}</Presence>
    {splitDraft && <SplitSessionDialog sessions={sessions.filter(s => !s.tool)} anchors={splitActive ? splitIds : undefined} pair={splitDraft} onChange={setSplitDraft} onClose={() => setSplitDraft(null)} onConfirm={confirmSplit} />}
    <Presence>{closeSession && <Modal title="关闭此连接？" subtitle={closeSession.host.local ? `本地 ${sessionLabel(closeSession)} 会话将结束。` : `${sessionLabel(closeSession)} 上的会话及关联隧道将断开。`} onClose={() => setCloseSession(null)}>
      {editorCache.isDirty(closeSession.id) && <p role="alert" className="form-body form-error">关闭后将丢弃此会话未保存的远程文件草稿。</p>}
      <div className="modal-actions"><Button onClick={() => setCloseSession(null)}>继续工作</Button><Button variant="danger" onClick={() => removeSession(closeSession)}>关闭连接</Button></div>
    </Modal>}</Presence>
    <Presence>{bulkClose && bulkClose.length > 0 && <Modal title="关闭这些会话？" subtitle={`${bulkClose.length} 个会话及关联隧道将断开。`} onClose={() => setBulkClose(null)}>
      {bulkClose.some(s => editorCache.isDirty(s.id)) && <p role="alert" className="form-body form-error">关闭后将丢弃这些会话未保存的远程文件草稿。</p>}
      <div className="modal-actions"><Button onClick={() => setBulkClose(null)}>继续工作</Button><Button variant="danger" onClick={() => closeMany(bulkClose)}>关闭 {bulkClose.length} 个会话</Button></div>
    </Modal>}</Presence>
    <Presence>{multilineSnippet && <Modal title="插入多行命令？" subtitle="多行命令在粘贴时可能立即执行，请先检查内容。" onClose={() => setMultilineSnippet(null)}><div className="form-body command-preview"><pre className="code-block">{multilineSnippet}</pre></div><div className="modal-actions"><Button onClick={() => setMultilineSnippet(null)}>取消</Button><Button variant="primary" onClick={() => pasteSnippet(multilineSnippet)}>插入这些命令</Button></div></Modal>}</Presence>
    <Presence>{prompt && <KeyboardPromptDialog key={prompt.requestId} request={prompt} onClose={() => setPrompts(current => current.filter(item => item.requestId !== prompt.requestId))} />}</Presence>
    {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
    {mergedLogs && <MergedLogDialog key={workspaceRevision} sessions={sessions} onClose={() => setMergedLogs(false)} />}
    {diagnostic && <ConnectionDiagnostics stages={traces.current.get(diagnostic) ?? []} onClose={() => setDiagnostic(undefined)} />}
    {navigation && <TerminalNavigation request={navigation} sessions={sessions} getNavigator={getNavigator}
      focusSession={focusSession} notify={notify} onClose={closeNavigation} />}
    <Presence>{resumeGroup && <Modal title="批量重新连接" subtitle="仅连接已有身份、未使用跳板机、启动命令或 Agent 转发的会话。" onClose={() => setResumeGroup(null)}>
      <div className="form-body">
        <ul className="report-list">{resumeGroup.map(({ id, host }) => <li key={id}>{host.name} · {host.username}@{host.address}:{host.port}</li>)}</ul>
        <div className="modal-actions">
          <Button onClick={() => setResumeGroup(null)}>取消</Button>
          <Button variant="primary" onClick={() => {
            if (!resumeGroup.every(s => sessions.includes(s) && canResumeTogether(s, workspace.hosts))) {
              notify('会话配置已更改，请重新核对。', 'error')
            } else {
              setSessions(list => list.map(s => resumeGroup.includes(s) ? { ...s, status: 'connecting' } : s))
            }
            setResumeGroup(null)
          }}><RotateCw size={15} />连接 {resumeGroup.length} 个会话</Button>
        </div>
      </div>
    </Modal>}</Presence>
    <Presence>{quickOpen && <QuickConnect identities={workspace.identities} onClose={() => setQuickOpen(false)}
      onConnect={(target, password) => {
        setQuickOpen(false)
        createSession(quickHost(crypto.randomUUID(), target), password)
      }} />}</Presence>
    <Presence>{notice && <Modal title={notice.title} subtitle="以下几项没有自动导入。" onClose={() => setNotice(null)} wide><div className="form-body"><ul className="report-list">{notice.lines.map((line, index) => <li key={index}>{line}</li>)}</ul><div className="modal-actions"><Button variant="primary" onClick={() => setNotice(null)}>知道了</Button></div></div></Modal>}</Presence>
  </div>
}

function ToolConnection({ session, onStatus }: { session: Session; onStatus: (id: string, status: Session['status'], error?: string) => void }) {
  useEffect(() => {
    const { id, host, password } = session
    let alive = true
    const off = api.onSession(event => {
      if (event.sessionId !== id) return
      if (event.type === 'ready') onStatus(id, 'connected')
      if (event.type === 'error') onStatus(id, 'error', event.data)
      if (event.type === 'closed') onStatus(id, 'closed')
    })
    void api.connect({ sessionId: id, hostId: host.id, expectedTarget: host, expectedRoute: session.route, password, transportOnly: true, cols: 80, rows: 24 })
      .catch(error => { if (alive) onStatus(id, 'error', errorMessage(error)) })
    return () => { alive = false; off() }
  }, [session.id, session.attempt, onStatus])
  return null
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
