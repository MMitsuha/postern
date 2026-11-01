import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Search, X, Eraser, RotateCw, FolderOpen, LockKeyhole } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { api, errorMessage } from '../api'
import type { Session } from '../types'
import type { Settings } from '../../shared/schema'
import { Button, IconButton, Presence } from './ui'

import { MotionSurface } from '../motion'

const themes = {
  paper: { background: '#f3f2f2', foreground: '#444141', cursor: '#b68235', cursorAccent: '#f3f2f2', selectionBackground: '#b6823535', black: '#444141', red: '#a64d45', green: '#55704e', yellow: '#986d2e', blue: '#56788e', magenta: '#856881', cyan: '#50857d', white: '#d7d3d3', brightBlack: '#7d7979', brightRed: '#b45e55', brightGreen: '#68875b', brightYellow: '#b68235', brightBlue: '#6b8fa6', brightMagenta: '#a2829d', brightCyan: '#699d94', brightWhite: '#f8f4f4' },
  ink: { background: '#242321', foreground: '#d7d3ce', cursor: '#c59b5d', selectionBackground: '#c59b5d44', black: '#242321', red: '#dc8980', green: '#a7b992', yellow: '#d8b575', blue: '#97b8c8', magenta: '#c6a6bd', cyan: '#8fbeb3', white: '#e0dcd5', brightBlack: '#8d8982' }
}
export function TerminalPane({ session, active, settings, onStatus, onReconnect, onFiles, registerPaste }: { session: Session; active: boolean; settings: Settings; onStatus: (id: string, status: Session['status'], error?: string) => void; onReconnect: (session: Session) => void; onFiles: () => void; registerPaste: (id: string, fn: ((text: string) => void) | null) => void }) {
  const container = useRef<HTMLDivElement>(null), terminal = useRef<Terminal | null>(null), fit = useRef<FitAddon | null>(null), searchAddon = useRef<SearchAddon | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState('')
  const initial = useRef({ session, settings })
  useEffect(() => {
    const { session: s, settings: prefs } = initial.current
    const term = new Terminal({ theme: themes[prefs.terminalTheme], fontFamily: '"IBM Plex Mono", "Microsoft YaHei", monospace', fontSize: prefs.fontSize, lineHeight: 1.65, cursorStyle: prefs.cursorStyle, cursorBlink: true, scrollback: 10000, allowProposedApi: false })
    const addon = new FitAddon(), search = new SearchAddon()
    terminal.current = term; fit.current = addon; searchAddon.current = search
    term.loadAddon(addon); term.loadAddon(search)
    term.open(container.current!); addon.fit()
    registerPaste(s.id, text => { term.paste(text); term.focus() })
    const resize = new ResizeObserver(() => { if (container.current?.offsetWidth) { addon.fit(); api.resize(s.id, term.cols, term.rows) } })
    resize.observe(container.current!)
    let alive = true
    const off = api.onSession(event => {
      if (event.sessionId !== s.id) return
      if (event.type === 'data') term.write(event.data ?? '')
      else if (event.type === 'ready') { onStatus(s.id, 'connected'); addon.fit(); api.resize(s.id, term.cols, term.rows) }
      else if (event.type === 'error') { term.writeln(`\r\n\x1b[31m${event.data}\x1b[0m`); onStatus(s.id, 'error', event.data) }
      else if (event.type === 'closed') { term.writeln('\r\n\x1b[90m连接已关闭。\x1b[0m'); onStatus(s.id, 'closed') }
    })
    const input = term.onData(data => api.write(s.id, data))
    term.writeln(`正在连接 ${s.host.username}@${s.host.address}:${s.host.port} …\r\n`)
    void api.connect({ sessionId: s.id, hostId: s.host.id, password: s.password, cols: term.cols, rows: term.rows }).catch(error => { if (alive) { const message = errorMessage(error); term.writeln(`\r\n\x1b[31m${message}\x1b[0m`); onStatus(s.id, 'error', message) } })
    term.attachCustomKeyEventHandler(event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'f' && event.type === 'keydown') { setSearchOpen(true); return false }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') { if (event.type === 'keydown') void navigator.clipboard.writeText(term.getSelection()); return false }
      return true
    })
    return () => { alive = false; off(); resize.disconnect(); input.dispose(); registerPaste(s.id, null); term.dispose(); terminal.current = null; void api.disconnect(s.id) }
  }, [onStatus, registerPaste])
  useEffect(() => { if (active && terminal.current) { requestAnimationFrame(() => { fit.current?.fit(); terminal.current?.focus() }) } }, [active])
  useEffect(() => { if (terminal.current) { terminal.current.options.theme = themes[settings.terminalTheme]; terminal.current.options.fontSize = settings.fontSize; terminal.current.options.cursorStyle = settings.cursorStyle; fit.current?.fit() } }, [settings])
  useEffect(() => {
    if (!active || !searchOpen) return
    const frame = requestAnimationFrame(() => searchInput.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [active, searchOpen])
  function closeSearch() { setSearchOpen(false); terminal.current?.focus() }
  const connected = session.status === 'connected'
  return <section className={`terminal-pane theme-${settings.terminalTheme}`} hidden={!active} aria-label={`${session.host.name} 终端`}>
    <div className="terminal-toolbar"><div className="connection-crumb"><span className={`status-dot ${connected ? 'online' : session.status === 'connecting' ? 'connecting' : ''}`} /><strong>{session.host.name}</strong><span className="crumb-divider">/</span><span>{session.host.username}@{session.host.address}</span><span className="tag">{connected ? 'SSH' : session.status === 'connecting' ? '连接中' : '已断开'}</span></div><div className="toolbar-actions"><IconButton label="搜索终端 (Ctrl+F)" onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true) }}><Search size={15} /></IconButton><IconButton label="清空终端" onClick={() => terminal.current?.clear()}><Eraser size={15} /></IconButton><IconButton label="浏览远程文件" onClick={onFiles}><FolderOpen size={16} /></IconButton></div></div>
    <Presence>{searchOpen && <MotionSurface className="terminal-search"><Search size={15} /><input ref={searchInput} autoFocus aria-label="搜索终端内容" placeholder="查找终端内容…" value={query} onChange={e => { setQuery(e.target.value); searchAddon.current?.findNext(e.target.value) }} onKeyDown={e => { if (e.key === 'Enter') { if (e.shiftKey) searchAddon.current?.findPrevious(query); else searchAddon.current?.findNext(query) } if (e.key === 'Escape') { e.preventDefault(); closeSearch() } }} /><IconButton label="关闭搜索" onClick={closeSearch}><X size={14} /></IconButton></MotionSurface>}</Presence>
    <div ref={container} className="terminal-container" />
    {(session.status === 'error' || session.status === 'closed') && <div className="reconnect-bar"><span>{session.error || '会话已结束。'}</span><Button onClick={() => onReconnect(session)}><RotateCw size={14} />重新连接</Button></div>}
    <div className="terminal-footer"><span><LockKeyhole size={12} />{connected ? 'SSH 加密连接' : '等待连接'}</span><span>UTF-8 <i /> xterm-256color <i /> {settings.fontSize}px</span></div>
  </section>
}
