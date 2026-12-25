import { useEffect, useMemo, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import type { IDisposable } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { Radio, Search, X, Eraser, RotateCw, FolderOpen, ScrollText, Copy, ClipboardPaste, TextSelect, ChevronUp, ChevronDown, Columns2, Zap } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { api, errorMessage } from '../api'
import { isUserInput, type Broadcast, type Paste } from '../broadcast'
import { sessionEndpoint, type Notify, type Session } from '../types'
import type { Settings, Snippet } from '../../shared/schema'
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

const urlPattern = /(?:https?:\/\/|www\.)[^\s"'<>]+/g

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

export function TerminalPane({ session, broadcast, onBroadcast, platform, active, visible, settings, snippets = [], notify, onStatus, onReconnect, onFiles, registerPaste, onFocus, onToggleSplit, splitOrder, draggedSessionId, onSplitDrop }: {
  broadcast: Broadcast | null; onBroadcast: () => void
  session: Session; platform: string; active: boolean; visible: boolean; settings: Settings; snippets?: Snippet[]; notify: Notify
  onStatus: (id: string, status: Session['status'], error?: string) => void
  onReconnect: (session: Session) => void; onFiles: () => void; registerPaste: (id: string, fn: Paste | null) => void
  onFocus: () => void; onToggleSplit: () => void; splitOrder?: number
  draggedSessionId: string | null; onSplitDrop: (edge: SplitEdge) => void
}) {
  const container = useRef<HTMLDivElement>(null), terminal = useRef<Terminal | null>(null), fit = useRef<FitAddon | null>(null), searchAddon = useRef<SearchAddon | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const input = useRef({ active, broadcast })
  input.current = { active, broadcast }
  const inserting = useRef(false)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState('')
  const [searchOptions, setSearchOptions] = useState<Record<SearchToggle, boolean>>({ caseSensitive: false, wholeWord: false, regex: false })
  const [searchMiss, setSearchMiss] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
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
    registerPaste(s.id, insert)
    const resize = new ResizeObserver(() => { if (container.current?.offsetWidth) addon.fit() })
    resize.observe(container.current!)
    let copiedTimer: ReturnType<typeof setTimeout> | null = null
    const disposables: IDisposable[] = []
    const off = api.onSession(event => {
      if (event.sessionId !== s.id) return
      if (event.type === 'data') term.write(event.data ?? '')
      else if (event.type === 'ready') { onStatus(s.id, 'connected'); addon.fit(); api.resize(s.id, term.cols, term.rows) }
      else if (event.type === 'error') { term.writeln(`\r\n\x1b[31m${event.data}\x1b[0m`); onStatus(s.id, 'error', event.data); setLogPath('') }
      else if (event.type === 'closed') { term.writeln(event.exitCode === undefined ? '\r\n\x1b[90m连接已关闭。\x1b[0m' : `\r\n本地进程已退出，退出码 ${event.exitCode}。`); onStatus(s.id, 'closed'); setLogPath('') }
    })
    let key: string | undefined
    disposables.push(term.onKey(event => { key = event.key }))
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
      setHasSelection(term.hasSelection())
      if (!settingsRef.current.copyOnSelect || !term.hasSelection()) return
      if (copiedTimer) clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => { const text = term.getSelection(); if (text) void navigator.clipboard.writeText(text).catch(() => {}) }, 150)
    }))
    const linkProvider = term.registerLinkProvider({
      provideLinks: (lineNumber, callback) => {
        const line = term.buffer.active.getLine(lineNumber - 1)
        if (!line) { callback(undefined); return }
        const text = line.translateToString(true), links: { range: { start: { x: number; y: number }; end: { x: number; y: number } }; text: string; decorations: { underline: boolean; pointerCursor: boolean }; activate: (event: MouseEvent, value: string) => void }[] = []
        for (const match of text.matchAll(urlPattern)) {
          if (match.index === undefined || !match[0]) continue
          const url = match[0].startsWith('www.') ? `https://${match[0]}` : match[0]
          links.push({
            range: { start: { x: match.index + 1, y: lineNumber }, end: { x: match.index + match[0].length, y: lineNumber } },
            text: match[0], decorations: { underline: true, pointerCursor: true },
            activate: (event, value) => { if (event.metaKey || event.ctrlKey) void api.openExternal(url).catch(e => notify(errorMessage(e), 'error')) }
          })
        }
        callback(links.length ? links : undefined)
      }
    })
    disposables.push(linkProvider)
    const containerElement = container.current!
    const onPasteCapture = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text')
      if (!text || (!input.current.broadcast && (!settingsRef.current.pasteConfirm || !/[\r\n]/.test(text)))) return
      event.preventDefault(); event.stopImmediatePropagation(); paste(text)
    }
    containerElement.addEventListener('paste', onPasteCapture, true)
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true
      const mac = platform === 'darwin'
      // Stop propagation so the window-level shortcut does not toggle the drawer a second time.
      if (isSnippetShortcut(event, platform)) { event.preventDefault(); event.stopPropagation(); toggleSnippets(); return false }
      if ((mac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey) && event.key.toLowerCase() === 'f') { setSearchOpen(true); return false }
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
      registerPaste(s.id, null)
      if (logPathRef.current) void api.stopSessionLog(s.id)
      term.dispose(); terminal.current = null
      void api.disconnect(s.id)
    }
  }, [onStatus, registerPaste])

  // The pane owns scrollback and layout; only the transport restarts on retry.
  useEffect(() => {
    const term = terminal.current!
    let alive = true
    const { host, id, password } = session
    if (session.attempt) {
      term.write('\x1b[?1049l\x1b[0m\r\n')
      setPendingPaste(null)
    }
    if (!host.local) term.writeln(`正在连接 ${host.username}@${host.address}:${host.port} …\r\n`)
    const { address, port, username, identityId } = host
    const source = host.temporary ? { quickTarget: { address, port, username, identityId } } : { hostId: host.id, expectedTarget: host, expectedRoute: session.route }
    const dimensions = { sessionId: id, cols: term.cols, rows: term.rows }
    const opening = host.local
      ? api.openLocal({ ...dimensions, profileId: host.local.id })
      : api.connect({ ...dimensions, ...source, password })
    void opening.catch(error => {
      if (alive) {
        const message = errorMessage(error)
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
    const frame = requestAnimationFrame(() => { fit.current?.fit(); if (active) terminal.current?.focus() })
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
      fit.current?.fit()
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
  useEffect(() => {
    const search = () => { if (active) setSearchOpen(true) }
    const log = () => { if (active) void toggleLog() }
    const snippets = () => { if (active) toggleSnippets() }
    window.addEventListener('postern:terminal-search', search)
    window.addEventListener('postern:toggle-session-log', log)
    window.addEventListener('postern:terminal-snippets', snippets)
    return () => {
      window.removeEventListener('postern:terminal-search', search)
      window.removeEventListener('postern:toggle-session-log', log)
      window.removeEventListener('postern:terminal-snippets', snippets)
    }
  }, [active, logPath])
  function closeSearch() { searchAddon.current?.clearDecorations(); setSearchMiss(false); setSearchOpen(false); terminal.current?.focus() }
  const connected = session.status === 'connected'
  const local = !!session.host.local
  const retryLabel = local ? '重新启动' : '重新连接'
  const statusTone = connected ? 'is-online' : session.status === 'connecting' ? 'is-connecting' : 'is-offline'
  const statusText = local ? (connected ? '运行中' : session.status === 'connecting' ? '启动中' : '已退出') : connected ? '已连接' : session.status === 'connecting' ? '连接中' : '已断开'
  const snippetShortcut = platform === 'darwin' ? '⌘⇧S' : 'Ctrl+Shift+S'
  const menuItems: ContextMenuItem[] = [
    { id: 'copy', label: '复制选区', icon: <Copy size={14} />, disabled: !hasSelection, onSelect: () => void copySelection() },
    { id: 'paste', label: '粘贴', icon: <ClipboardPaste size={14} />, onSelect: () => void pasteFromClipboard() },
    { id: 'select-all', label: '全选', icon: <TextSelect size={14} />, onSelect: () => { terminal.current?.selectAll(); terminal.current?.focus() } },
    { id: 'search', label: '查找', icon: <Search size={14} />, separatorBefore: true, onSelect: () => setSearchOpen(true) },
    { id: 'snippets', label: '快捷命令片段', icon: <Zap size={14} />, onSelect: () => setSnippetsOpen(true) },
    { id: 'clear', label: '清空终端', icon: <Eraser size={14} />, onSelect: () => { terminal.current?.clear(); terminal.current?.focus() } },
    { id: 'log', label: logPath ? '停止记录会话日志' : '记录会话日志', icon: <ScrollText size={14} />, onSelect: () => void toggleLog() },
    ...(!local ? [{ id: 'files', label: '浏览远程文件', icon: <FolderOpen size={14} />, separatorBefore: true, onSelect: onFiles }] : []),
    ...(!connected && session.status !== 'connecting' ? [{ id: 'reconnect', label: retryLabel, icon: <RotateCw size={14} />, separatorBefore: true, onSelect: () => onReconnect(session) }] : [])
  ]
  return <section className={`terminal-pane theme-${settings.terminalTheme}${visible && splitOrder ? ' split-pane' : ''}${snippetsOpen ? ' snippets-open' : ''}${searchOpen ? ' search-open' : ''}`} hidden={!visible} aria-label={`${session.host.name} 终端`} style={splitOrder ? { order: splitOrder } : undefined} onFocusCapture={onFocus} onPointerDown={onFocus}>
    <div className="terminal-toolbar">
      <div className="connection-crumb">
        <span className={`status-dot ${connected ? 'online' : session.status === 'connecting' ? 'connecting' : ''}`} />
        <strong title={session.host.name}>{session.host.name}</strong>
        <span className="crumb-divider">/</span>
        <span className="crumb-endpoint" title={sessionEndpoint(session)}>{sessionEndpoint(session)}</span>
        <span className={`tag crumb-status ${statusTone}`} role="status">{statusText}</span>
        {logPath && <span className="tag log-active" title={logPath}><ScrollText size={11} />记录中</span>}
        {broadcast && <span className="tag crumb-broadcast"><Radio size={11} />广播中</span>}
      </div>
      <div className="toolbar-actions">
        {!local && <IconButton label={broadcast ? '停止输入广播' : '广播输入'} disabled={!connected} aria-pressed={!!broadcast}
          className={broadcast ? 'broadcast-mark' : ''} onClick={onBroadcast}><Radio size={16} /></IconButton>}
        <IconButton label={splitOrder ? '继续分屏' : '分屏显示'} onClick={onToggleSplit}><Columns2 size={15} /></IconButton>
        <span className="toolbar-divider" aria-hidden="true" />
        <IconButton label={`搜索终端 (${platform === 'darwin' ? '⌘F' : 'Ctrl+Shift+F'})`} aria-pressed={searchOpen} className={searchOpen ? 'active' : ''} onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true) }}><Search size={15} /></IconButton>
        <IconButton label={`快捷命令 (${snippetShortcut})`} aria-pressed={snippetsOpen} className={snippetsOpen ? 'active' : ''} onClick={toggleSnippets}><Zap size={15} /></IconButton>
        <IconButton label={logPath ? '停止记录会话日志' : '记录会话日志'} aria-pressed={!!logPath} className={logPath ? 'active' : ''} onClick={() => void toggleLog()}><ScrollText size={15} /></IconButton>
        <IconButton label="清空终端" onClick={() => { terminal.current?.clear(); terminal.current?.focus() }}><Eraser size={15} /></IconButton>
        {!local && <IconButton label="浏览远程文件" onClick={onFiles}><FolderOpen size={16} /></IconButton>}
      </div>
    </div>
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
    <div className="terminal-body" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, backgroundColor: theme.background }}>
      <div ref={container} className="terminal-container" onContextMenu={event => {
        event.preventDefault()
        if (settings.rightClickAction === 'paste') { void pasteFromClipboard(); return }
        setMenu({ x: event.clientX, y: event.clientY, trigger: container.current! })
      }} />
      <Presence>{snippetsOpen && <TerminalSnippetsDrawer snippets={snippets} platform={platform} canInsert={connected}
        onInsert={insertSnippet} onClose={closeSnippets} />}</Presence>
    </div>
    {(session.status === 'error' || session.status === 'closed') && <div className="reconnect-bar"><span>{session.error || '会话已结束。'}</span><Button onClick={() => onReconnect(session)}><RotateCw size={14} />{retryLabel}</Button></div>}
    {visible && draggedSessionId && <SplitDropTarget key={draggedSessionId} draggedSessionId={draggedSessionId} sameSession={draggedSessionId === session.id} onDrop={onSplitDrop} />}
    <Presence>{menu && <ContextMenu anchor={menu} label="终端操作" description={sessionEndpoint(session)} items={menuItems} onClose={() => setMenu(null)} />}</Presence>
    <Presence>{confirmLog && <Modal title="开始记录会话日志？" subtitle="日志以明文保存完整终端输出，可能包含命令、路径或密码。文件只保存在本机，请妥善保管。" onClose={() => { setConfirmLog(false); terminal.current?.focus() }}><div className="modal-actions"><Button onClick={() => { setConfirmLog(false); terminal.current?.focus() }}>取消</Button><Button variant="primary" onClick={() => void startLogging()}>选择保存位置</Button></div></Modal>}</Presence>
    <Presence>{pendingPaste && <PasteDialog {...pendingPaste} source={session} onConfirm={confirmPaste}
      onClose={() => { setPendingPaste(null); terminal.current?.focus() }} />}</Presence>
  </section>
}
