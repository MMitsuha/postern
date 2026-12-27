import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react'
import { OutputWatcher } from '../output-watch'
import { OutputWatch } from './OutputWatch'
import { Tmux, type TmuxHandle } from './Tmux'
import { DeviceHandoff } from './DeviceHandoff'
import type { DeviceItem } from '../../shared/continuity'
import { allowsMobilePreview } from '../../shared/preview-invite'
import { navigationLocked, TerminalNavigator, type NavigationRequest } from '../terminal-navigation'
import { Terminal } from '@xterm/xterm'
import type { IDisposable } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { ShellTracker } from '../shell-tracker'
import { directoryCommand, argumentHints, pathRequest, pathHints, shellHooks, type ShellName, type ShellStatus } from '../../shared/shell'
import { echoedCommand, safeCommand, suggestions } from '../../shared/commands'
import {
  Bell, Bookmark, SearchCode, TerminalSquare, Ellipsis, History, Radio, Search, X, Eraser, RotateCw, FolderOpen,
  ScrollText, Copy, ClipboardPaste, TextSelect, ChevronUp, ChevronDown, Columns2, Zap, Maximize2, Minimize2, MessageSquare,
  Activity, Smartphone, ListTree
} from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { api, errorMessage } from '../api'
import { isUserInput, type Broadcast, type Paste } from '../broadcast'
import { sessionEndpoint, sessionLabel, type Notify, type Session } from '../types'
import type { Settings, Workspace } from '../../shared/schema'
import { outputAlerts, type Forward } from '../../shared/api'
import { terminalFonts } from '../../shared/terminal-fonts'
import { isLightTerminalTheme, resolveTerminalTheme } from '../../shared/terminal-theme'
import { normalizeSnippet } from '../snippet'
import { Button, IconButton, Modal, Presence } from './ui'
import { PasteDialog } from './OperationsDialog'
import { TerminalSnippetsDrawer, isSnippetShortcut } from './TerminalSnippetsDrawer'
import { ContextMenu, type ContextMenuAnchor, type ContextMenuItem } from './ContextMenu'
import { MotionSurface } from '../motion'
import { SplitDropTarget } from './SplitDropTarget'
import type { SplitEdge } from '../split-drop'
import { PreviewPorts, type PreviewPortsHandle } from './PreviewPorts'
import { CommandBlocks } from './CommandBlocks'
import { SnippetForm } from '../pages/Snippets'
import { linkProvider, resolveFileTarget, watchPreviewUrls } from '../terminal-links'
import type { FileTarget } from '../terminal-files'

export type TerminalActions = {
  paste: Paste
  shell: ShellName
  writable: boolean
  openPorts: () => void
  openBlocks: () => void
  openWatch: () => void
  openTmux: () => void
  openHandoff: () => void
  getNavigator: () => TerminalNavigator | undefined
  tracker: ShellTracker
  search: () => void
  toggleSnippets: () => void
  toggleLog: () => void
}

type SearchToggle = 'caseSensitive' | 'wholeWord' | 'regex'
const searchToggles: ReadonlyArray<[SearchToggle, string, string]> = [
  ['caseSensitive', 'Aa', '区分大小写'], ['wholeWord', 'Ab', '全词匹配'], ['regex', '.*', '正则表达式']
]

function beep(): void {
  try {
    const context = new AudioContext(), oscillator = context.createOscillator(), gain = context.createGain()
    oscillator.frequency.value = 660; gain.gain.value = 0.03
    oscillator.connect(gain); gain.connect(context.destination)
    oscillator.start(); oscillator.stop(context.currentTime + 0.06)
    oscillator.onended = () => { void context.close() }
  } catch { /* audio is optional */ }
}

export function TerminalPane({ onShell, onAI, session, broadcast, onBroadcast, platform, active, visible, settings,
  workspace, update, forwards, setForwards, notify, onStatus, onReconnect, onFiles, registerActions, onFocus, onNavigate, peers,
  onToggleSplit, splitOrder, zoomed, onToggleZoom, draggedSessionId, onSplitDrop, onDiagnostics, onMergedLogs }: {
  onShell: (id: string, status: ShellStatus) => void
  onAI: (selection?: string) => void
  broadcast: Broadcast | null; onBroadcast: () => void
  session: Session; platform: string; active: boolean; visible: boolean; settings: Settings; notify: Notify
  workspace: Workspace; update: (workspace: Workspace) => void
  forwards: Forward[]; setForwards: Dispatch<SetStateAction<Forward[]>>
  onStatus: (id: string, status: Session['status'], error?: string) => void
  onReconnect: (session: Session) => void; onFiles: (target?: FileTarget) => void
  registerActions: (id: string, actions: TerminalActions | null) => void
  onNavigate: (request: NavigationRequest) => void
  onDiagnostics: () => void
  onMergedLogs: () => void
  peers: () => Array<{id: string; label: string; tracker: ShellTracker}>
  onFocus: () => void; onToggleSplit: () => void; splitOrder?: number
  zoomed: boolean; onToggleZoom?: () => void
  draggedSessionId: string | null; onSplitDrop: (edge: SplitEdge) => void
}) {
  const { snippets } = workspace
  const ports = useRef<PreviewPortsHandle>(null)
  const tmux = useRef<TmuxHandle>(null)
  const [handoff, setHandoff] = useState<{ initial?: DeviceItem }>()
  const [pendingTmux, setPendingTmux] = useState<string>()
  const navigation = useRef<TerminalNavigator | undefined>(undefined)
  const blocks = useRef<{ open(): void }>(null)
  const remote = !session.host.local && !session.host.transport && !session.host.peripheral && session.host.team?.kind !== 'room'
  const linkContext = useRef({ session, onFiles, remote })
  linkContext.current = { session, onFiles, remote }
  const container = useRef<HTMLDivElement>(null), terminal = useRef<Terminal | null>(null), fit = useRef<FitAddon | null>(null), searchAddon = useRef<SearchAddon | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const input = useRef({ active, broadcast })
  input.current = { active, broadcast }
  const inserting = useRef(false)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const historyHost = JSON.stringify([session.host.id, sessionEndpoint(session)])
  const [history, setHistory] = useState<string[]>([])
  const [historyOpen, showHistory] = useState(false), [filter, setFilter] = useState('')
  const [prefix, setPrefix] = useState(''), [choice, setChoice] = useState(0)
  const [launch,setLaunch]=useState(session.launch)
  const [hookDialog,showHooks]=useState(false)
  const [shellKind,chooseShell]=useState<ShellName>(session.launch?.shell ?? (session.host.local?.id==='fish'?'Fish':session.host.local?.label==='bash'?'Bash':platform==='win32'&&session.host.local?'PowerShell':platform==='darwin'?'Zsh':'Bash'))
  const [sendNotifications,setNotifications]=useState(true)
  const shellCallback=useRef({onShell,onAI,sendNotifications})
  shellCallback.current={onShell,onAI,sendNotifications}
  const [watchDraft, setWatchDraft] = useState<string>()
  const [watcher] = useState(() => new OutputWatcher(kind => {
    if (navigationLocked()) return
    notify(sessionLabel(linkContext.current.session) + ' · ' + outputAlerts[kind])
    if (!document.hasFocus() || !input.current.active) void api.outputAlert(session.id, kind).catch(() => {})
  }))
  const watchState = useSyncExternalStore(watcher.subscribe, () => watcher.snapshot)
  useEffect(() => {
    if (watchState.error && watchDraft === undefined && !navigationLocked()) notify(watchState.error, 'error')
  }, [watchState.error, watchDraft, notify])
  const [tracker]=useState(()=>new ShellTracker((state,completed)=>{
    shellCallback.current.onShell(session.id,state)
    if (completed) watcher.completed()
    if(completed && shellCallback.current.sendNotifications && (state.elapsed??0)>=5000){
      const label=state.exit===undefined?'任务已完成':'任务结束，退出码 '+state.exit
      if(!document.body.classList.contains('device-locked'))notify(sessionLabel(linkContext.current.session)+' · '+label)
      if(!document.hasFocus()||!input.current.active)void api.taskDone(session.id,state.exit).catch(()=>{})
    }
  }))
  const [paths,setPaths]=useState<string[]>([])
  useEffect(()=>{
    setPaths([])
    const h=session.host
    if(!active||!visible||session.status!=='connected'||session.shell?.running||h.transport||h.local||h.peripheral||h.team?.kind==='room'||broadcast)return
    const request=pathRequest(prefix,session.shell?.cwd)
    if(!request)return
    let live=true
    const timer=setTimeout(()=>void (async()=>{
      const path=request.path.startsWith('~/')?(await api.homeDirectory(session.id)).replace(/\/$/,'')+request.path.slice(1):request.path
      if(!live||document.body.classList.contains('device-locked'))return
      const files=await api.listFiles(session.id,path)
      if(live)setPaths(pathHints(request,files))
    })().catch(()=>{}),200)
    return()=>{live=false;clearTimeout(timer)}
  },[prefix,session.shell?.cwd,session.shell?.running,session.status,session.id,active,visible,!!broadcast])
  const snippetCommands = useMemo(() => snippets.map(item => item.command), [snippets])
  const hints=[...new Set([...paths.filter(s=>s.startsWith(prefix)&&s!==prefix),...suggestions(prefix,history,snippetCommands),...argumentHints(prefix)])].slice(0,7)
  const completion = useRef({ hints, choice, prefix, enabled: false })
  Object.assign(completion.current, { hints, choice, prefix })
  useEffect(() => {
    let disposed = false
    const refresh = () => void api.history({ host: historyHost }).then(result => {
      if (disposed) return
      completion.current.enabled = result.enabled
      setHistory(result.commands)
    }).catch(() => {})
    refresh()
    window.addEventListener('postern:history', refresh)
    return () => { disposed = true; window.removeEventListener('postern:history', refresh) }
  }, [historyHost])
  function shellLine(term: Terminal) {
    const buffer = term.buffer.active
    if (buffer.type !== 'normal' || !input.current.active || input.current.broadcast) return ''
    const line = buffer.getLine(buffer.baseY + buffer.cursorY)
    if (!line || line.isWrapped || line.translateToString(true, buffer.cursorX)) return ''
    const start=tracker.column(buffer.baseY+buffer.cursorY)
    if(start!==undefined){
      const text=line.translateToString(false,start,buffer.cursorX)
      return safeCommand(text)?text:''
    }
    return echoedCommand(line.translateToString(false, 0, buffer.cursorX))
  }
  function complete(value: string) {
    const term = terminal.current
    const text = term && shellLine(term)
    if (!text || !value.startsWith(text)) return
    setPrefix(''); paste(value.slice(text.length))
  }
  const retries = useRef(0)
  const [retrying, setRetrying] = useState(0)
  const retryAction = useRef(() => onReconnect(session))
  retryAction.current = () => onReconnect(session)
  useEffect(() => {
    if (!retrying || !['closed','error'].includes(session.status)) return
    const timer = setTimeout(() => {
      setRetrying(0)
      if (!document.body.classList.contains('device-locked')) retryAction.current()
    }, 2000 * (2 ** (retrying-1)))
    return () => clearTimeout(timer)
  }, [retrying, session.status])
  function queueRetry() {
    const h = session.host
    if (h.retryNetwork && !h.temporary && !h.transport && h.identityId && !h.agentForward && !h.startupCommand.trim() &&
      !h.proxyJumpId && !h.proxy?.user && retries.current < 3) setRetrying(++retries.current)
  }
  const [access,setAccess]=useState<{sharing:boolean;writable:boolean}|null>(null)
  const guest=session.host.team?.kind==='room'
  const personal = remote && !session.host.team && !session.host.sharedCredential
  const blocked = !!broadcast || !!access?.sharing || access?.writable === false
  const canHandoff = personal && allowsMobilePreview(session.host) && !blocked
  useEffect(() => {
    if (session.status !== 'connected' || !active || !canHandoff) {
      setHandoff(undefined)
      setPendingTmux(undefined)
    }
  }, [session.status, active, canHandoff])
  const [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState('')
  const [searchOptions, setSearchOptions] = useState<Record<SearchToggle, boolean>>({ caseSensitive: false, wholeWord: false, regex: false })
  const [searchMiss, setSearchMiss] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [snippetDraft, setSnippetDraft] = useState('')
  const snippetsOpenRef = useRef(snippetsOpen)
  snippetsOpenRef.current = snippetsOpen
  const [menu, setMenu] = useState<ContextMenuAnchor | null>(null)
  const [pendingPaste, setPendingPaste] = useState<{ text: string; targets?: Session[] } | null>(null)
  const [logPath, setLogPath] = useState(''), [hasSelection, setHasSelection] = useState(false), [confirmLog, setConfirmLog] = useState(false)
  const initial = useRef({ id: session.id, settings })
  const theme = useMemo(() => resolveTerminalTheme(settings), [settings.terminalTheme, settings.terminalColors])

  function paste(text: string) {
    const term = terminal.current
    if (!term || !text) return
    const targets = input.current.broadcast?.targets
    if (targets || (settingsRef.current.pasteConfirm && /[\r\n]/.test(text))) {
      setPendingPaste({ text, targets })
      return
    }
    insert(text)
  }
  function insert(text: string, focus = true) {
    inserting.current = true
    try { terminal.current?.paste(text) } finally { inserting.current = false }
    if (focus) terminal.current?.focus()
  }
  useLayoutEffect(() => {
    registerActions(session.id, {
      paste: insert, shell: shellKind, writable: session.status === 'connected' && access?.writable !== false,
      openPorts: () => ports.current?.open(), openBlocks: () => blocks.current?.open(),
      openTmux: () => blocked ? notify('请先停止广播或共享。', 'error') : tmux.current?.open(),
      openHandoff: () => canHandoff ? setHandoff({}) : notify('请先停止广播或共享。', 'error'),
      getNavigator: () => navigation.current, openWatch: () => setWatchDraft(''), tracker,
      search: () => setSearchOpen(true), toggleSnippets, toggleLog
    })
    return () => registerActions(session.id, null)
  }, [registerActions, session.id, session.status, shellKind, access?.writable, logPath, blocked, canHandoff, notify])
  function clearScreen() {
    navigation.current?.clear()
    watcher.clear()
    terminal.current?.clear()
    tracker.blocks.clear()
    terminal.current?.focus()
  }
  async function openLink(value: string | FileTarget) {
    const current = linkContext.current
    if (document.body.classList.contains('device-locked')) return
    try {
      if (typeof value === 'string') {
        if (current.remote && ports.current) ports.current.activate(value)
        else await api.openExternal(value)
        return
      }
      const source = current.session
      if (!current.remote || source.status !== 'connected') return
      const home = value.path.startsWith('~/') ? await api.homeDirectory(source.id) : undefined
      const latest = linkContext.current
      if (!terminal.current || !input.current.active || latest.session.attempt !== source.attempt ||
        latest.session.status !== 'connected' || document.body.classList.contains('device-locked')) return
      const target = resolveFileTarget(value, source.shell?.cwd, home)
      if (target) latest.onFiles(target)
      else notify('无法定位该路径。相对路径需要 Shell 集成提供远程工作目录。', 'error')
    } catch (error) { notify(errorMessage(error), 'error') }
  }
  function confirmPaste() {
    const group = input.current.broadcast
    if (pendingPaste && pendingPaste.targets === group?.targets) {
      if (group) group.paste(pendingPaste.text, session.id)
      else insert(pendingPaste.text)
    } else notify('接收终端已变化，已取消粘贴。', 'error')
    setPendingPaste(null)
  }
  function closeSnippets() { setSnippetsOpen(false); terminal.current?.focus() }
  function toggleSnippets() { if (snippetsOpenRef.current) closeSnippets(); else setSnippetsOpen(true) }
  function insertSnippet(command: string) {
    setSnippetsOpen(false)
    const payload = normalizeSnippet(command)
    if (!payload) { terminal.current?.focus(); return }
    paste(payload)
  }
  function find(direction: 'next' | 'previous', term = query, options: ISearchOptions = searchOptions) {
    const addon = searchAddon.current
    if (!addon) return
    if (!term) { addon.clearDecorations(); terminal.current?.clearSelection(); setSearchMiss(false); return }
    let found = false
    try { found = direction === 'next' ? addon.findNext(term, options) : addon.findPrevious(term, options) }
    catch { found = false }
    setSearchMiss(!found)
  }
  function toggleSearchOption(key: SearchToggle) {
    const next = { ...searchOptions, [key]: !searchOptions[key] }
    setSearchOptions(next)
    find('next', query, next)
  }
  async function pasteFromClipboard() {
    try { paste(await api.readClipboard()) }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function copySelection() {
    const term = terminal.current
    if (!term?.hasSelection()) return
    try { await navigator.clipboard.writeText(term.getSelection()); notify('已复制终端选区') }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function toggleLog() {
    const term = terminal.current
    try {
      if (logPath) { await api.stopSessionLog(session.id); setLogPath(''); notify('会话日志已停止') }
      else setConfirmLog(true)
    } catch (e) { notify(errorMessage(e), 'error') }
    term?.focus()
  }
  async function startLogging() {
    try {
      const path = await api.startSessionLog(session.id)
      if (path) { setLogPath(path); notify('正在记录会话日志') }
    } catch (e) { notify(errorMessage(e), 'error') } finally { setConfirmLog(false); terminal.current?.focus() }
  }

  useEffect(() => {
    const s = initial.current, prefs = s.settings
    const family = terminalFonts[prefs.fontFamily].stack
    const term = new Terminal({
      theme: resolveTerminalTheme(prefs), minimumContrastRatio: isLightTerminalTheme(prefs) ? 4.5 : 1,
      fontFamily: document.fonts.check(`${prefs.fontSize}px ${family}`, 'W') ? family : 'monospace', fontSize: prefs.fontSize,
      lineHeight: prefs.lineHeight, cursorStyle: prefs.cursorStyle, cursorBlink: true, scrollback: prefs.scrollback,
      allowProposedApi: false, macOptionIsMeta: true, rightClickSelectsWord: false
    })
    const addon = new FitAddon(), search = new SearchAddon()
    terminal.current = term; fit.current = addon; searchAddon.current = search
    term.loadAddon(addon); term.loadAddon(search)
    term.open(container.current!); addon.fit()
    const nav = new TerminalNavigator(term)
    navigation.current = nav
    const resize = new ResizeObserver(() => { if (container.current?.offsetWidth&&!guest) addon.fit() })
    resize.observe(container.current!)
    let copiedTimer: ReturnType<typeof setTimeout> | null = null
    const disposables: IDisposable[] = !guest && !session.host.peripheral ? tracker.attach(term) : []
    const previews = remote ? watchPreviewUrls(term, urls => ports.current?.observe(urls)) : undefined
    if (previews) disposables.push(previews)
    const off = api.onSession(event => {
      if (event.sessionId !== s.id) return
      if(event.type==='access'){
        setAccess(event)
        term.options.disableStdin=!event.writable
        if(guest&&event.cols&&event.rows)term.resize(event.cols,event.rows)
        return
      }
      if ((event.type === 'closed' || event.type === 'error') && event.interrupted) queueRetry()
      if (event.type === 'ready') { if (event.logPath) setLogPath(event.logPath); retries.current = 0; setRetrying(0) }
      if (event.type === 'closed' || event.type === 'error') {
        nav.clear()
        watcher.clear()
        setWatchDraft(undefined)
        previews?.reset()
        tracker.reset()
        ports.current?.reset()
        setPrefix('')
      }
      if (event.type === 'data') {
        watcher.feed(event.data ?? '')
        previews?.mark()
        term.write(event.data ?? '')
      }
      else if (event.type === 'ready') { onStatus(s.id, 'connected'); addon.fit(); api.resize(s.id, term.cols, term.rows) }
      else if (event.type === 'error') { term.writeln(`\r\n\x1b[31m${event.data}\x1b[0m`); onStatus(s.id, 'error', event.data); setLogPath('') }
      else if (event.type === 'closed') { term.writeln(event.exitCode === undefined ? '\r\n\x1b[90m连接已关闭。\x1b[0m' : `\r\n本地进程已退出，退出码 ${event.exitCode}。`); onStatus(s.id, 'closed'); setLogPath('') }
    })
    let key: string | undefined
    let typed = false
    disposables.push(term.onKey(event => {
      key = event.key
      typed = event.key.length === 1 && event.key !== '\r'
    }))
    disposables.push(term.onWriteParsed(() => {
      if (!typed) return
      setChoice(0); setPrefix(shellLine(term))
    }))
    disposables.push(term.onData(data => {
      const pressed = key
      key = undefined
      api.write(s.id, data)
      const { active, broadcast } = input.current
      if (!active || !broadcast || inserting.current || !isUserInput(data, pressed)) return
      for (const peer of broadcast.targets) if (peer.id !== s.id) api.write(peer.id, data)
    }))
    disposables.push(term.onResize(({ cols, rows }) => api.resize(s.id, cols, rows)))
    disposables.push(term.onBell(() => { if (settingsRef.current.terminalBell) beep() }))
    disposables.push(term.onSelectionChange(() => {
      if (copiedTimer) clearTimeout(copiedTimer)
      setHasSelection(term.hasSelection())
      if (nav.selecting || navigationLocked() || !settingsRef.current.copyOnSelect || !term.hasSelection()) return
      copiedTimer = setTimeout(() => {
        if (nav.selecting || navigationLocked() || !settingsRef.current.copyOnSelect) return
        const text = term.getSelection()
        if (text) void navigator.clipboard.writeText(text).catch(() => {})
      }, 150)
    }))
    disposables.push(term.registerLinkProvider(linkProvider(term,
      () => linkContext.current.remote && linkContext.current.session.status === 'connected' && term.buffer.active.type === 'normal',
      value => void openLink(value))))
    const containerElement = container.current!
    const onPasteCapture = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text')
      if (!text || (!input.current.broadcast && (!settingsRef.current.pasteConfirm || !/[\r\n]/.test(text)))) return
      event.preventDefault(); event.stopImmediatePropagation(); paste(text)
    }
    containerElement.addEventListener('paste', onPasteCapture, true)
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true
      if((event.ctrlKey||event.metaKey)&&event.shiftKey&&!event.altKey&&event.code==='KeyI'){
        event.preventDefault();event.stopPropagation();shellCallback.current.onAI(term.getSelection()||undefined);return false
      }
      const state = completion.current
      if (event.key === 'Enter' && !event.isComposing) {
        const command = shellLine(term)
        if(term.buffer.active.type==='normal')tracker.entered(command)
        if (command && state.enabled && (!session.host.temporary || session.host.local)) {
          void api.history({ host: historyHost, command }).then(() => window.dispatchEvent(new Event('postern:history'))).catch(() => {})
        }
      }
      if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing &&
        state.hints.length && state.prefix === shellLine(term) && ['ArrowUp', 'ArrowDown', 'Tab', 'Escape'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'Tab') complete(state.hints[state.choice] ?? state.hints[0])
        else if (event.key === 'Escape') setPrefix('')
        else setChoice(n => (n + (event.key === 'ArrowDown' ? 1 : -1) + state.hints.length) % state.hints.length)
        return false
      }
      setPrefix('')
      const mac = platform === 'darwin'
      if (isSnippetShortcut(event, platform)) {
        if (!event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); if (!event.repeat) toggleSnippets() }
        return false
      }
      if (event.metaKey && !event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'c') { if (terminal.current?.hasSelection()) { void copySelection(); return false } return true }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'c') { void copySelection(); return false }
      if ((mac ? event.metaKey : event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v') { void pasteFromClipboard(); return false }
      if (event.ctrlKey && event.key === 'Insert') { void copySelection(); return false }
      if (event.shiftKey && event.key === 'Insert') { void pasteFromClipboard(); return false }
      return true
    })
    return () => {
      off(); addon && resize.disconnect(); disposables.forEach(disposable => disposable.dispose())
      containerElement.removeEventListener('paste', onPasteCapture, true)
      if (copiedTimer) clearTimeout(copiedTimer)
      if (logPathRef.current) void api.stopSessionLog(s.id)
      nav.dispose()
      navigation.current = undefined
      watcher.dispose()
      term.dispose(); terminal.current = null
      void api.disconnect(s.id)
    }
  }, [onStatus])

  // The pane owns scrollback and layout; only the transport restarts on retry.
  useEffect(() => {
    const term = terminal.current!
    let alive = true
    const { host, id, password } = session
    setRetrying(0)
    tracker.reset()
    navigation.current?.clear()
    watcher.clear()
    setWatchDraft(undefined)
    if (session.attempt) {
      term.write('\x1b[?1049l\x1b[0m\r\n')
      setPendingPaste(null)
    }
    if(host.peripheral || host.team?.kind==='room')term.writeln(sessionEndpoint(session))
    else if (!host.local) term.writeln(`正在连接 ${host.username}@${host.address}:${host.port} …\r\n`)
    const { address, port, username, identityId } = host
    const source = host.temporary ? { quickTarget: { address, port, username, identityId } } : { hostId: host.id, expectedTarget: host, expectedRoute: session.route }
    const dimensions = { sessionId: id, cols: term.cols, rows: term.rows }
    const opening = host.peripheral ? api.openPeripheral(id,host.peripheral,term.cols,term.rows)
      :host.team ? api.openTeam({...dimensions,target:host.team,password})
      :host.local
      ? api.openLocal({ ...dimensions, profileId: host.local.id })
      : api.connect({ ...dimensions, ...source, password })
    void opening.catch(error => {
      if (alive) {
        const message = errorMessage(error)
        if (retries.current && /ECONN|ETIMEDOUT|ENET|EHOST|EAI_AGAIN|timeout|超时/i.test(message)) queueRetry()
        term.writeln(`\r\n\x1b[31m${message}\x1b[0m`)
        onStatus(id, 'error', message)
      }
    })
    return () => { alive = false }
  }, [session.id, session.attempt, onStatus])

  const logPathRef = useRef(logPath)
  logPathRef.current = logPath

  useEffect(() => {
    if (!visible || !terminal.current) return
    const frame = requestAnimationFrame(() => {
      if (!guest) fit.current?.fit()
      if (active && !document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"]), .tab-rename:focus')) {
        terminal.current?.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [active, visible, splitOrder, broadcast?.targets])
  useEffect(() => {
    const term = terminal.current
    if (!term) return
    term.options.theme = theme
    term.options.minimumContrastRatio = isLightTerminalTheme(settings) ? 4.5 : 1
  }, [theme, settings.terminalTheme, settings.terminalColors])
  useEffect(() => {
    const term = terminal.current
    if (!term) return
    const family = terminalFonts[settings.fontFamily].stack
    let cancelled = false
    // xterm pauses its renderer while hidden. Resize after it resumes so its
    // viewport and scrollback both use the new row height.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || cancelled || term !== terminal.current) return
      observer.disconnect()
      term.options.fontSize = settings.fontSize
      term.options.fontFamily = family
      term.options.lineHeight = settings.lineHeight
      if(!guest) fit.current?.fit()
    })
    const observe = () => {
      if (!cancelled && term.element) observer.observe(term.element)
    }
    // xterm measures W synchronously when the family changes and caches those dimensions.
    const font = `${settings.fontSize}px ${family}`
    if (document.fonts.check(font, 'W')) observe()
    else void document.fonts.load(font, 'W').then(observe, observe)
    return () => { cancelled = true; observer.disconnect() }
  }, [settings.fontSize, settings.fontFamily, settings.lineHeight])
  useEffect(() => {
    const term = terminal.current
    if (!term) return
    term.options.cursorStyle = settings.cursorStyle
    term.options.scrollback = settings.scrollback
  }, [settings.cursorStyle, settings.scrollback])
  useEffect(() => {
    if (!active || !searchOpen) return
    const frame = requestAnimationFrame(() => searchInput.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [active, searchOpen])
  function closeSearch() { searchAddon.current?.clearDecorations(); setSearchMiss(false); setSearchOpen(false); terminal.current?.focus() }
  const connected = session.status === 'connected'
  const local = !!session.host.local
  const retryLabel = local ? '重新启动' : '重新连接'
  const statusTone = connected ? 'is-online' : session.status === 'connecting' ? 'is-connecting' : 'is-offline'
  const statusText = local ? (connected ? '运行中' : session.status === 'connecting' ? '启动中' : '已退出') : connected ? '已连接' : session.status === 'connecting' ? '连接中' : '已断开'
  const zoomLabel = zoomed ? '还原分屏' : '放大窗格'
  const toolbarMenu = menu?.placement === 'bottom-end'
  const menuItems: ContextMenuItem[] = !menu ? [] : [
    ...(toolbarMenu ? [] : [
      { id: 'copy', label: '复制选区', icon: <Copy size={14} />, disabled: !hasSelection, onSelect: () => void copySelection() },
      { id: 'paste', label: '粘贴', icon: <ClipboardPaste size={14} />, onSelect: () => void pasteFromClipboard() },
      { id: 'select-all', label: '全选', icon: <TextSelect size={14} />, onSelect: () => { terminal.current?.selectAll(); terminal.current?.focus() } }
    ]),
    { id: 'search', label: '查找', icon: <Search size={14} />, separatorBefore: !toolbarMenu, onSelect: () => setSearchOpen(true) },
    { id: 'search-all', label: hasSelection && !toolbarMenu ? '在所有终端中搜索选区' : '搜索所有终端', icon: <SearchCode size={14} />,
      onSelect: () => onNavigate({ mode: 'search', sessionId: session.id, query: toolbarMenu ? undefined : terminal.current?.getSelection() }) },
    { id: 'marks', label: '终端标记', icon: <Bookmark size={14} />, disabled: !connected || !navigation.current?.available,
      onSelect: () => onNavigate({ mode: 'marks', sessionId: session.id }) },
    { id: 'watch', label: watchState.rule ? '管理输出提醒' : '输出提醒', icon: <Bell size={14} />, disabled: !connected,
      onSelect: () => setWatchDraft(toolbarMenu ? '' : terminal.current?.getSelection() ?? '') },
    ...(toolbarMenu && remote && !guest ? [
      { id: 'merged-logs', label: '合并终端日志', icon: <ListTree size={14} />, disabled: !connected, onSelect: onMergedLogs }
    ] : []),
    ...(toolbarMenu && personal ? [
      { id: 'tmux', label: 'tmux 会话', icon: <TerminalSquare size={14} />, disabled: !connected || blocked, onSelect: () => tmux.current?.open() }
    ] : []),
    ...(toolbarMenu && personal && allowsMobilePreview(session.host) ? [
      { id: 'handoff', label: '跨设备接力', icon: <Smartphone size={14} />, disabled: !connected || blocked, onSelect: () => setHandoff({}) }
    ] : []),
    ...(toolbarMenu && !guest && !local && !session.host.peripheral ? [
      { id: 'connection', label: '连接诊断', icon: <Activity size={14} />, onSelect: onDiagnostics }
    ] : []),
    { id: 'snippets', label: '快捷命令片段', icon: <Zap size={14} />, separatorBefore: true, onSelect: toggleSnippets },
    { id: 'history', label: '命令历史与补全', icon: <History size={14} />, disabled: !connected, onSelect: () => { setFilter(''); showHistory(true) } },
    ...(!guest && !session.host.peripheral ? [
      { id: 'shell', label: 'Shell 集成', icon: <TerminalSquare size={14} />, onSelect: () => showHooks(true) }
    ] : []),
    { id: 'ai', label: 'AI 生成命令', icon: <MessageSquare size={14} />, onSelect: () => onAI() },
    ...(hasSelection ? [{ id: 'explain', label: 'AI 分析选区', icon: <TextSelect size={14} />, onSelect: () => onAI(terminal.current?.getSelection()) }] : []),
    ...(!local && !guest && !session.host.peripheral ? [
      { id: 'broadcast', label: broadcast ? '停止输入广播' : '广播输入', icon: <Radio size={14} />, disabled: !connected, separatorBefore: true, onSelect: onBroadcast }
    ] : []),
    { id: 'log', label: logPath ? '停止记录会话日志' : '记录会话日志', icon: <ScrollText size={14} />, onSelect: () => void toggleLog() },
    { id: 'clear', label: '清空终端', icon: <Eraser size={14} />, onSelect: clearScreen },
    ...(remote && !toolbarMenu ? [{ id: 'files', label: '浏览远程文件', icon: <FolderOpen size={14} />, separatorBefore: true, onSelect: () => onFiles() }] : []),
    ...(!connected && session.status !== 'connecting' ? [{ id: 'reconnect', label: retryLabel, icon: <RotateCw size={14} />, separatorBefore: true, onSelect: () => onReconnect(session) }] : [])
  ]
  const historyMatches = historyOpen ? suggestions(filter, history, snippetCommands, true) : []
  return <section className={`terminal-pane theme-${settings.terminalTheme}${visible && splitOrder ? ' split-pane' : ''}${snippetsOpen ? ' snippets-open' : ''}${searchOpen ? ' search-open' : ''}`}
    hidden={!visible} data-tone={isLightTerminalTheme(settings) ? 'light' : 'dark'} aria-label={`${sessionLabel(session)} 终端`} style={{ order: splitOrder, backgroundColor: theme.background }}
    onFocusCapture={onFocus} onPointerDown={onFocus}>
    {(access?.sharing || guest) && connected && <div className="live-strip">
      <strong>{guest ? '协作终端' : '正在共享终端输出'}</strong>
      <span>{access?.writable ? '可输入' : guest ? '只读' : '输入权已交给成员'}</span>
      <Button onClick={() => void api.stopSharing(session.id)}>{guest ? '离开' : '停止共享'}</Button>
    </div>}
    <div className="terminal-toolbar">
      <div className="connection-crumb" onDoubleClick={onToggleZoom}
        title={`${sessionLabel(session)} · ${sessionEndpoint(session)}${onToggleZoom ? ' · 双击' + zoomLabel : ''}`}>
        <span className={`status-dot ${connected ? 'online' : session.status === 'connecting' ? 'connecting' : ''}`} />
        <strong>{session.tabName ?? session.host.name}</strong>
        <span className="crumb-endpoint">{session.tabName ? session.host.name + ' · ' : ''}{sessionEndpoint(session)}</span>
        <span className={`crumb-status ${statusTone}`} role="status">{statusText}</span>
      </div>
      <div className="toolbar-actions">
        {logPath && <IconButton label="停止记录会话日志" className="log-active" onClick={() => void toggleLog()}>
          <ScrollText size={15} /><span>记录中</span>
        </IconButton>}
        {broadcast && <IconButton label="停止输入广播" className="broadcast-mark" onClick={onBroadcast}><Radio size={15} /></IconButton>}
        {remote && <IconButton label="浏览远程文件" onClick={() => onFiles()}><FolderOpen size={16} /></IconButton>}
        {remote && <PreviewPorts ref={ports} session={session} workspace={workspace} update={update}
          forwards={forwards} setForwards={setForwards} notify={notify} />}
        {!guest && !session.host.peripheral && <CommandBlocks ref={blocks} tracker={tracker}
          sessionId={session.id} peers={peers} onWatch={setWatchDraft}
          onAI={onAI} onSnippet={setSnippetDraft} notify={notify} disabled={!connected}
          onInsert={text => {
            if (!connected || access?.writable === false || broadcast) {
              notify('请先连接可输入的终端并停止广播。', 'error')
              return
            }
            paste(text)
          }} />}
        <IconButton label={`搜索终端 (${platform === 'darwin' ? '⌘F' : 'Ctrl+Shift+F'})`} aria-pressed={searchOpen} className="terminal-search-toggle" onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true) }}><Search size={15} /></IconButton>
        <span className="toolbar-divider" aria-hidden="true" />
        <IconButton label={splitOrder || zoomed ? '继续分屏' : '分屏显示'} onClick={onToggleSplit}><Columns2 size={15} /></IconButton>
        {onToggleZoom && <IconButton label={zoomLabel} onClick={onToggleZoom} aria-pressed={zoomed}>
          {zoomed ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </IconButton>}
        <IconButton label="更多终端操作" aria-haspopup="menu" aria-expanded={toolbarMenu} onClick={event => {
          const trigger = event.currentTarget, box = trigger.getBoundingClientRect()
          setMenu(toolbarMenu ? null : { trigger, placement: 'bottom-end', x: box.right, y: box.bottom + 4 })
        }}><Ellipsis size={16} /></IconButton>
      </div>
    </div>
    {launch && connected && <div className="tool-section launch-review">
      <strong>{launch.command ? '模板启动配置' : '切换工作目录'} · 请确认已进入空白 Shell 提示符</strong>
      <code>{launch.cwd && directoryCommand(launch.cwd, launch.shell)} {launch.command}</code>
      <div className="tool-row">
        <Button onClick={() => setLaunch(undefined)}>跳过</Button>
        <Button disabled={!!broadcast || access?.writable === false} onClick={() => {
          const dir = launch.cwd ? directoryCommand(launch.cwd, launch.shell) : ''
          const command = !dir ? launch.command : !launch.command ? dir : launch.shell === 'PowerShell' ? dir + '; if ($?) { ' + launch.command + ' }' : dir + (launch.shell === 'Fish' ? '; and ' : ' && ') + launch.command
          api.write(session.id, command + '\r')
          setLaunch(undefined)
          terminal.current?.focus()
        }}>执行启动配置</Button>
      </div>
    </div>}
    {(session.shell?.cwd || session.shell?.integrated) && connected && <div className="shell-info">
      {remote && session.shell.cwd?.startsWith('/')
        ? <button type="button" className="shell-directory" title={`在 SFTP 中打开 ${session.shell.cwd}`}
            onClick={() => onFiles({ path: session.shell!.cwd! })}><FolderOpen size={13} /><span>{session.shell.cwd}</span></button>
        : <span title={session.shell.cwd}>{session.shell.cwd || 'Shell 已集成'}</span>}
      {session.shell.running ? <strong>运行中…</strong> : session.shell.elapsed !== undefined && <strong className={session.shell.exit ? 'exit-error' : ''}>{session.shell.exit === undefined ? '完成' : '退出码 ' + session.shell.exit} · {(session.shell.elapsed / 1000).toFixed(2)} s</strong>}
    </div>}
    {snippetDraft && <SnippetForm initialCommand={snippetDraft}
      groups={[...new Set(snippets.map(item => item.group.trim()).filter(Boolean))]}
      onClose={() => setSnippetDraft('')} onSave={next => { update(next); notify('命令片段已保存') }} />}
    {hookDialog && <Modal title="Shell 集成" subtitle="请先确认终端位于所选 Shell 的空白提示符。启用时只向当前会话发送下方临时钩子，无需修改配置文件。" onClose={() => showHooks(false)}>
      <div className="form-body">
        <select aria-label="当前 Shell" value={shellKind} onChange={e => chooseShell(e.target.value as ShellName)}>{Object.keys(shellHooks).map(k => <option key={k}>{k}</option>)}</select>
        <pre className="code-block">{shellHooks[shellKind]}</pre>
        <label className="check-label"><input type="checkbox" checked={sendNotifications} onChange={e => setNotifications(e.target.checked)} />命令运行超过 5 秒时通知我</label>
        <div className="modal-actions">
          <Button onClick={() => showHooks(false)}>关闭</Button>
          <Button variant="primary" disabled={!connected || !!broadcast || access?.writable === false} onClick={() => { api.write(session.id, shellHooks[shellKind] + '\r'); showHooks(false); terminal.current?.focus() }}>在本次会话启用</Button>
        </div>
      </div>
    </Modal>}
    <Presence>{searchOpen && <MotionSurface className={`terminal-search${searchMiss ? ' no-match' : ''}`}>
      <Search size={15} />
      <input ref={searchInput} autoFocus aria-label="搜索终端内容" placeholder="查找终端内容…" value={query} spellCheck={false} aria-invalid={searchMiss || undefined}
        onChange={e => { setQuery(e.target.value); find('next', e.target.value, { ...searchOptions, incremental: true }) }}
        onKeyDown={e => {
          if (e.key === 'Enter') find(e.shiftKey ? 'previous' : 'next')
          if (e.key === 'Escape') { e.preventDefault(); closeSearch() }
        }} />
      <div className="terminal-search-options" role="group" aria-label="搜索选项">
        {searchToggles.map(([key, text, label]) => <button key={key} type="button" className="search-toggle" aria-pressed={searchOptions[key]}
          aria-label={label} title={label} onMouseDown={e => e.preventDefault()} onClick={() => toggleSearchOption(key)}>{text}</button>)}
      </div>
      <span className="terminal-search-divider" aria-hidden="true" />
      <IconButton label="上一个结果" onClick={() => find('previous')}><ChevronUp size={14} /></IconButton>
      <IconButton label="下一个结果" onClick={() => find('next')}><ChevronDown size={14} /></IconButton>
      <IconButton label="关闭搜索" onClick={closeSearch}><X size={14} /></IconButton>
    </MotionSurface>}</Presence>
    <div className="terminal-body">
      <div ref={container} className="terminal-container" onContextMenu={event => {
        event.preventDefault()
        if (settings.rightClickAction === 'paste') { void pasteFromClipboard(); return }
        setMenu({ x: event.clientX, y: event.clientY, trigger: container.current! })
      }} />
      <Presence>{snippetsOpen && <TerminalSnippetsDrawer snippets={snippets} projectSnippetIds={session.projectSnippetIds} platform={platform} canInsert={connected && access?.writable !== false}
        onInsert={insertSnippet} onClose={closeSnippets} />}</Presence>
    </div>
    {active && !!prefix && !broadcast && !!hints.length && <div className="command-hints" role="listbox" aria-label="Tab 补全">
      {hints.map((item, i) => <button key={item} role="option" aria-selected={choice === i} onMouseDown={e => e.preventDefault()} onClick={() => complete(item)}>{item}</button>)}
    </div>}
    {historyOpen && <Modal title="命令历史与片段" subtitle="选择后插入终端，不自动执行。在偏好设置中开启或清除本机历史。" onClose={() => showHistory(false)}>
      <input autoFocus aria-label="搜索命令" placeholder="搜索命令或片段" value={filter} onChange={e => setFilter(e.target.value)} />
      <div className="command-hints" style={{ maxHeight: 340 }}>
        {historyMatches.map(item => <button key={item} title={item} onClick={() => { showHistory(false); paste(item) }}>{item}</button>)}
        {!historyMatches.length && <p className="field-hint">没有匹配的命令</p>}
      </div>
    </Modal>}
    {(session.status === 'error' || session.status === 'closed') && <div className="reconnect-bar"><span>{session.error || '会话已结束。'}</span>{!!retrying && <Button onClick={() => { retries.current = 0; setRetrying(0) }}>取消自动重连（{retrying}/3）</Button>}<Button onClick={() => onReconnect(session)}><RotateCw size={14} />{retryLabel}</Button></div>}
    {visible && draggedSessionId && <SplitDropTarget key={draggedSessionId} draggedSessionId={draggedSessionId} sameSession={draggedSessionId === session.id} onDrop={onSplitDrop} />}
    <Presence>{menu && <ContextMenu anchor={menu} label="终端操作" description={sessionEndpoint(session)} items={menuItems} onClose={() => setMenu(null)} />}</Presence>
    {personal && <Tmux ref={tmux} session={session} settings={settings} active={active} disabled={blocked}
      pendingName={pendingTmux} onConsumed={() => setPendingTmux(undefined)} onReturn={() => terminal.current?.focus()}
      notify={notify} onSend={canHandoff ? name => setHandoff({ initial: { kind: 'tmux', name } }) : undefined} />}
    {active && connected && canHandoff && handoff && <DeviceHandoff key={session.attempt} session={session}
      notify={notify} initial={handoff.initial} onClose={() => setHandoff(undefined)} onReceive={item => {
        if (item.kind === 'file') onFiles({ path: item.path, line: item.line })
        else if (item.kind === 'tmux') setPendingTmux(item.name)
        else insert(item.text)
      }} />}
    {connected && watchDraft !== undefined && <OutputWatch watcher={watcher} running={!!session.shell?.running}
      initialText={watchDraft} onClose={() => setWatchDraft(undefined)} />}
    <Presence>{confirmLog && <Modal title="开始记录会话日志？" subtitle="日志以明文保存完整终端输出，可能包含命令、路径或密码。文件只保存在本机，请妥善保管。" onClose={() => { setConfirmLog(false); terminal.current?.focus() }}><div className="modal-actions"><Button onClick={() => { setConfirmLog(false); terminal.current?.focus() }}>取消</Button><Button variant="primary" onClick={() => void startLogging()}>选择保存位置</Button></div></Modal>}</Presence>
    <Presence>{pendingPaste && <PasteDialog {...pendingPaste} source={session} onConfirm={confirmPaste}
      onClose={() => { setPendingPaste(null); terminal.current?.focus() }} />}</Presence>
  </section>
}
