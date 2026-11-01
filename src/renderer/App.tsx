import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUpRight, BookOpen, ChevronRight, CircleHelp, Copy, LayoutGrid, LockKeyhole, Maximize2, Minus, Pencil, Plus, Search, SquareTerminal, Star, Trash2, X, HardDrive } from 'lucide-react'
import type { Workspace, Host } from '../shared/schema'
import type { Forward } from '../shared/api'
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
import { ContextMenu, type ContextMenuAnchor, type ContextMenuItem } from './components/ContextMenu'
import { Identities } from './pages/Identities'
import { BackupPage } from './pages/Backup'
import { SnippetsPage } from './pages/Snippets'
import { SettingsPage } from './pages/Settings'
import { FilesPage } from './pages/Files'
import { ForwardsPage } from './pages/Forwards'

export function App() {
  const [workspaceRevision, setWorkspaceRevision] = useState(0)
  const [workspace, setWorkspace] = useState<Workspace | null>(null), [platform, setPlatform] = useState(''), [secureStorage, setSecureStorage] = useState(false), [loadError, setLoadError] = useState('')
  const { route, navigate, back, forward, canBack, canForward } = useNavigation()
  const view = route.view, active = route.sessionId ?? 'home'
  const [toolSessionId, setToolSessionId] = useState(''), [selected, setSelected] = useState('')
  const [sessions, setSessions] = useState<Session[]>([]), [forwards, setForwards] = useState<Forward[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(true), [search, setSearch] = useState(''), [collapsed, setCollapsed] = useState<string[]>([])
  const [hostForm, setHostForm] = useState<Host | 'new' | null>(null), [deleteHost, setDeleteHost] = useState<Host | null>(null), [passwordHost, setPasswordHost] = useState<Host | null>(null), [closeSession, setCloseSession] = useState<Session | null>(null), [about, setAbout] = useState(false)
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null)
  const [multilineSnippet, setMultilineSnippet] = useState<string | null>(null)
  const [hostMenu, setHostMenu] = useState<(ContextMenuAnchor & { hostId: string | null }) | null>(null)
  const searchRef = useRef<HTMLInputElement>(null), toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null), pastes = useRef(new Map<string, (text: string) => void>()), drag = useRef('')
  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => { setToast({ message, type }); if (toastTimer.current) clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), type === 'error' ? 9000 : 4000) }, [])
  useEffect(() => { void api.initialize().then(result => { setWorkspace(result.workspace); setPlatform(result.platform); setSecureStorage(result.secureStorage); setSelected(result.workspace.hosts[0]?.id ?? '') }).catch(e => setLoadError(errorMessage(e))); return () => { if (toastTimer.current) clearTimeout(toastTimer.current) } }, [])
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"])')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); setHostForm('new') }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSidebarOpen(true); requestAnimationFrame(() => searchRef.current?.focus()) }
      if (event.key === '/' && !(event.target as HTMLElement).matches('input,textarea,select,[contenteditable]')) { const field = document.getElementById('collection-search'); if (field && !field.closest('[hidden]')) { event.preventDefault(); field.focus() } }
    }
    window.addEventListener('keydown', keys); return () => window.removeEventListener('keydown', keys)
  }, [])
  const onStatus = useCallback((id: string, status: Session['status'], error?: string) => {
    setSessions(list => list.map(s => s.id === id ? { ...s, status: s.status === 'error' && status === 'closed' ? 'error' : status, error: error ?? s.error, password: undefined } : s))
    if (status === 'closed' || status === 'error') setForwards(list => list.filter(f => f.sessionId !== id))
  }, [])
  const registerPaste = useCallback((id: string, fn: ((text: string) => void) | null) => { if (fn) pastes.current.set(id, fn); else pastes.current.delete(id) }, [])
  const currentSession = sessions.find(s => s.id === (route.sessionId ?? toolSessionId))
  const show = (next: View) => navigate(next)
  useEffect(() => {
    if (route.sessionId && sessions.some(s => s.id === route.sessionId)) setToolSessionId(route.sessionId)
    else if (route.sessionId && workspace) navigate('workspace', undefined, true)
  }, [route.sessionId, sessions, workspace, navigate])
  useEffect(() => {
    function historyKeys(event: KeyboardEvent) {
      if (document.querySelector('dialog[open], [role="menu"]:not([data-state="closed"])')) return
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault(); event.stopPropagation(); if (event.key === 'ArrowLeft') back(); else forward()
      }
    }
    window.addEventListener('keydown', historyKeys, true)
    return () => window.removeEventListener('keydown', historyKeys, true)
  }, [back, forward])
  function pasteSnippet(command: string) {
    if (!currentSession) return
    navigate('workspace', currentSession.id)
    requestAnimationFrame(() => pastes.current.get(currentSession.id)?.(command.replace(/[\r\n]+$/, '')))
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
  function removeSession(session: Session) {
    void api.disconnect(session.id).catch(e => notify(errorMessage(e), 'error'))
    setSessions(list => list.filter(s => s.id !== session.id)); setForwards(list => list.filter(f => f.sessionId !== session.id)); if (active === session.id) navigate('workspace', undefined, true); if (toolSessionId === session.id) setToolSessionId(''); setCloseSession(null)
  }
  async function favorite(host: Host) { try { setWorkspace(await api.saveHost({ ...host, favorite: !host.favorite })) } catch (e) { notify(errorMessage(e), 'error') } }
  async function copyHostText(text: string, message: string) { try { await navigator.clipboard.writeText(text); notify(message) } catch (e) { notify(errorMessage(e), 'error') } }
  function openHostMenu(host: Host, row: HTMLElement, x?: number, y?: number) {
    const trigger = row.querySelector<HTMLButtonElement>('.tree-host-main')!
    const bounds = trigger.getBoundingClientRect()
    setSelected(host.id)
    setHostMenu({ hostId: host.id, x: x ?? bounds.left + 16, y: y ?? bounds.bottom - 4, trigger })
  }
  const tabsRef = useListMotion<HTMLDivElement>(sessions.map(session => session.id).join('|'))
  const hostGroups = workspace ? [...new Set(workspace.hosts.map(h => h.group || '未分组'))] : []
  const visibleHosts = workspace?.hosts.filter(h => `${h.name} ${h.address} ${h.username}`.toLowerCase().includes(search.toLowerCase())) ?? []
  const hostsRef = useListMotion<HTMLDivElement>(visibleHosts.map(host => `${host.group}/${host.id}`).join('|'))
  if (!workspace) return <div className="boot-screen"><span className="brand">Postern</span><p>{loadError || '正在打开你的工作区…'}</p>{loadError && <Button onClick={() => window.location.reload()}>重新加载</Button>}</div>
  const menuHost = workspace.hosts.find(host => host.id === hostMenu?.hostId)
  const hostMenuItems: ContextMenuItem[] = menuHost ? [
    { id: 'connect', label: '连接主机', icon: <SquareTerminal size={15} />, onSelect: () => connect(menuHost) },
    { id: 'edit', label: '编辑主机', icon: <Pencil size={14} />, onSelect: () => setHostForm(menuHost) },
    { id: 'favorite', label: menuHost.favorite ? '取消收藏' : '加入收藏', icon: <Star size={14} className={menuHost.favorite ? 'star-filled' : ''} />, onSelect: () => void favorite(menuHost) },
    { id: 'copy-address', label: '复制主机地址', icon: <Copy size={14} />, separatorBefore: true, onSelect: () => void copyHostText(menuHost.address, '主机地址已复制') },
    { id: 'copy-command', label: '复制 SSH 命令', icon: <SquareTerminal size={14} />, onSelect: () => void copyHostText(`ssh -p ${menuHost.port} ${menuHost.username}@${menuHost.address}`, 'SSH 命令已复制') },
    { id: 'delete', label: '删除主机', icon: <Trash2 size={14} />, separatorBefore: true, danger: true, onSelect: () => setDeleteHost(menuHost) }
  ] : [{ id: 'add', label: '添加主机', icon: <Plus size={15} />, onSelect: () => setHostForm('new') }]
  return <div className={`app-shell platform-${platform}`}>
    <header className="titlebar"><button className="brand titlebar-brand" onClick={() => { show('workspace') }} aria-label="返回工作区">Postern<span className="brand-dot">.</span></button><div className="session-tabs" ref={tabsRef} role="tablist" aria-label="工作区与会话"><button role="tab" aria-selected={view === 'workspace' && active === 'home'} className={`workspace-tab ${view === 'workspace' && active === 'home' ? 'active' : ''}`} onClick={() => { show('workspace') }}><BookOpen size={14} /><span>主机</span></button>{sessions.map((s, index) => <div key={s.id} data-motion-key={s.id} role="tab" aria-selected={view === 'workspace' && active === s.id} tabIndex={0} className={`session-tab ${view === 'workspace' && active === s.id ? 'active' : ''}`} draggable onDragStart={e => { drag.current = s.id; e.currentTarget.classList.add('dragging') }} onDragEnd={e => e.currentTarget.classList.remove('dragging')} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const from = sessions.findIndex(t => t.id === drag.current); if (from >= 0 && from !== index) { const next = [...sessions]; const [moved] = next.splice(from, 1); next.splice(index, 0, moved); setSessions(next) } }} onClick={() => { navigate('workspace', s.id) }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { navigate('workspace', s.id) } }}><span className="tab-number">{String(index + 1).padStart(2, '0')}</span><span className="tab-name">{s.host.name}</span>{(s.status === 'connected' || s.status === 'connecting') && <span className={`status-dot ${s.status === 'connected' ? 'online' : 'connecting'}`} />}<IconButton label={`关闭 ${s.host.name} 会话`} onClick={e => { e.stopPropagation(); if ((s.status === 'connected' || s.status === 'connecting') && workspace.settings.confirmClose) setCloseSession(s); else removeSession(s) }}><X size={12} /></IconButton></div>)}<IconButton label="添加主机 / 新会话" className="new-tab-button" onClick={() => setHostForm('new')}><Plus size={15} /></IconButton><div className="titlebar-drag" /></div>{isDesktop && <div className="window-controls"><button aria-label="最小化" onClick={() => api.window('minimize')}><Minus size={13} /></button><button aria-label="最大化或还原" onClick={() => api.window('maximize')}><Maximize2 size={11} /></button><button className="window-close" aria-label="关闭应用" onClick={() => api.window('close')}><X size={14} /></button></div>}</header>
    <div className="app-body"><Navigation view={view} navigate={show} back={back} forward={forward} canBack={canBack} canForward={canForward} sidebarOpen={sidebarOpen} toggleSidebar={() => setSidebarOpen(!sidebarOpen)} />
    <div id="host-sidebar" className={`sidebar-slot ${sidebarOpen ? 'expanded' : 'collapsed'}`} inert={!sidebarOpen} aria-hidden={!sidebarOpen || undefined}><aside className="sidebar" aria-label="主机侧栏" onContextMenu={event => {
      if ((event.target as HTMLElement).closest('button, input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.sidebar-add')!
      setHostMenu({ hostId: null, x: event.clientX, y: event.clientY, trigger })
    }}><div className="sidebar-heading"><div><div className="eyebrow">THE INDEX · {String(workspace.hosts.length).padStart(2, '0')}</div><h2>主机<span>Hosts</span></h2></div><IconButton label="新建主机" onClick={() => setHostForm('new')}><Plus size={17} /></IconButton></div><div className="sidebar-search"><Search size={14} /><input ref={searchRef} aria-label="查找主机" placeholder="查找主机…" value={search} onChange={e => setSearch(e.target.value)} /><kbd>{platform === 'darwin' ? '⌘ K' : '⌃ K'}</kbd></div><button className={`all-hosts ${active === 'home' && view === 'workspace' ? 'active' : ''}`} onClick={() => { show('workspace') }}><LayoutGrid size={14} /><span>全部主机</span><span>{workspace.hosts.length}</span></button><div className="host-tree" ref={hostsRef}>{hostGroups.map(group => {
      const members = visibleHosts.filter(h => (h.group || '未分组') === group)
      if (!members.length) return null
      return <section className="host-group" key={group}><button className="host-group-label" aria-expanded={!collapsed.includes(group)} onClick={() => setCollapsed(old => old.includes(group) ? old.filter(g => g !== group) : [...old, group])}><ChevronRight size={12} className="group-chevron" /><span>{group}</span><span>{members.length}</span></button><div className={`host-group-content ${collapsed.includes(group) ? 'collapsed' : 'expanded'}`} inert={collapsed.includes(group)} aria-hidden={collapsed.includes(group) || undefined}><div className="host-group-items">{members.map(host => <div key={host.id} data-motion-key={host.id} className={`tree-host ${selected === host.id ? 'selected' : ''}`}
        onContextMenu={event => {
          event.preventDefault(); event.stopPropagation()
          openHostMenu(host, event.currentTarget, event.clientX || undefined, event.clientY || undefined)
        }}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault(); event.stopPropagation(); openHostMenu(host, event.currentTarget)
          }
        }}><button className="tree-host-main" aria-haspopup="menu" aria-expanded={hostMenu?.hostId === host.id} title="双击连接 · 右键查看操作" onClick={() => { setSelected(host.id); show('workspace') }} onDoubleClick={() => connect(host)}><span className={`status-dot ${sessions.some(s => s.host.id === host.id && s.status === 'connected') ? 'online' : ''}`} /><span><strong>{host.name}</strong><small>{host.username}@{host.address}</small></span>{host.favorite && <Star className="star-filled" size={10} />}</button><IconButton label={`连接 ${host.name}`} onClick={() => connect(host)}><ArrowUpRight size={13} /></IconButton></div>)}</div></div></section>
    })}{!visibleHosts.length && <div className="sidebar-empty">{workspace.hosts.length ? '没有找到主机。' : '还没有添加主机。'}<button onClick={() => setHostForm('new')}>添加一台主机</button></div>}</div><div className="sidebar-bottom"><button className="sidebar-add" onClick={() => setHostForm('new')}><Plus size={13} /><span>添加主机</span><kbd>⌃ N</kbd></button></div></aside></div>
    <main className="main-content">
      <PagePanel key={`workspace-${workspaceRevision}`} active={view === 'workspace' && active === 'home'}><Collection workspace={workspace} selected={selected} select={setSelected} connect={connect} add={() => setHostForm('new')} edit={setHostForm} remove={setDeleteHost} favorite={h => void favorite(h)} sessions={sessions} notify={notify} /></PagePanel>
      <div className="terminals" hidden={view !== 'workspace' || active === 'home'}>{sessions.map(session => <TerminalPane key={session.id} session={session} active={view === 'workspace' && active === session.id} settings={workspace.settings} onStatus={onStatus} registerPaste={registerPaste} onReconnect={s => { removeSession(s); connect(s.host) }} onFiles={() => show('files')} />)}</div>
      <PagePanel key={`identities-${workspaceRevision}`} active={view === 'identities'}><Identities workspace={workspace} update={setWorkspace} notify={notify} /></PagePanel>
      <PagePanel key={`backup-${workspaceRevision}`} active={view === 'backup'}><BackupPage workspace={workspace} update={setWorkspace} notify={notify} onRestored={() => { setSessions([]); setForwards([]); setToolSessionId(''); setWorkspaceRevision(value => value + 1) }} /></PagePanel>
      <PagePanel key={`snippets-${workspaceRevision}`} active={view === 'snippets'}><SnippetsPage workspace={workspace} update={setWorkspace} notify={notify} hasSession={!!currentSession && currentSession.status === 'connected'} onInsert={command => { if (/[\r\n]/.test(command.trim())) setMultilineSnippet(command); else pasteSnippet(command) }} /></PagePanel>
      <PagePanel key={`settings-${workspaceRevision}`} active={view === 'settings'}><SettingsPage workspace={workspace} update={setWorkspace} notify={notify} platform={platform} secureStorage={secureStorage} /></PagePanel>
      {(['files', 'forwards'] as const).map(tool => <PagePanel key={`${tool}-${workspaceRevision}`} active={view === tool}>
        {sessions.length > 0 && <div className="context-session"><span>当前会话</span><select aria-label="选择工具使用的会话" value={currentSession?.id || ''} onChange={e => setToolSessionId(e.target.value)}><option value="" disabled>选择一个 SSH 会话</option>{sessions.map(s => <option key={s.id} value={s.id}>{s.host.name} · {s.status === 'connected' ? '已连接' : '未连接'}</option>)}</select></div>}
        {tool === 'files' ? <FilesPage session={currentSession} notify={notify} onConnect={() => show('workspace')} /> : <ForwardsPage session={currentSession} forwards={forwards} setForwards={setForwards} notify={notify} />}
      </PagePanel>)}
    </main></div>
    <footer className="statusbar"><span className="statusbar-local"><HardDrive size={12} />{isDesktop ? '本地工作区' : '浏览器预览'}</span><span className="status-separator" /><span><span className={`status-dot ${sessions.some(s => s.status === 'connected') ? 'online' : ''}`} />{sessions.filter(s => s.status === 'connected').length} 个活动连接</span><span className="spacer" /><span className="status-security"><LockKeyhole size={11} />{secureStorage ? '系统加密已启用' : '凭据未保存'}</span><span className="status-separator" /><button onClick={() => setAbout(true)}>Postern 0.1.0<CircleHelp size={11} /></button></footer>
    <Presence>{hostMenu && (hostMenu.hostId === null || menuHost) && <ContextMenu key={hostMenu.hostId ?? 'background'} anchor={hostMenu} label={menuHost?.name ?? '主机操作'} description={menuHost ? `${menuHost.username}@${menuHost.address}:${menuHost.port}` : undefined} items={hostMenuItems} onClose={() => setHostMenu(null)} />}</Presence>
    <Presence>{toast && <Toast key={toast.message} message={toast.message} type={toast.type} onClose={() => setToast(null)} />}</Presence>
    <Presence>{hostForm && <HostForm host={hostForm === 'new' ? undefined : hostForm} workspace={workspace} onSave={w => { setWorkspace(w); if (hostForm === 'new') setSelected(w.hosts.at(-1)?.id ?? ''); notify('主机已保存') }} onClose={() => setHostForm(null)} />}</Presence>
    <Presence>{deleteHost && <Modal title="移除此主机？" subtitle={`“${deleteHost.name}”将从工作区移除，服务器上的内容不会受到影响。`} onClose={() => setDeleteHost(null)}><div className="modal-actions"><Button onClick={() => setDeleteHost(null)}>取消</Button><Button variant="danger" onClick={async () => { try { setWorkspace(await api.deleteHost(deleteHost.id)); setDeleteHost(null); notify('主机已移除') } catch (e) { notify(errorMessage(e), 'error') } }}>移除主机</Button></div></Modal>}</Presence>
    <Presence>{passwordHost && <PasswordDialog host={passwordHost} onClose={() => setPasswordHost(null)} onConnect={password => { createSession(passwordHost, password); setPasswordHost(null) }} />}</Presence>
    <Presence>{closeSession && <Modal title="关闭此连接？" subtitle={`${closeSession.host.name} 上的会话及关联隧道将断开。`} onClose={() => setCloseSession(null)}><div className="modal-actions"><Button onClick={() => setCloseSession(null)}>继续工作</Button><Button variant="danger" onClick={() => removeSession(closeSession)}>关闭连接</Button></div></Modal>}</Presence>
    <Presence>{multilineSnippet && <Modal title="插入多行命令？" subtitle="未启用括号粘贴的 shell 可能会立即执行换行前的命令。请先检查内容。" onClose={() => setMultilineSnippet(null)}><div className="about-content"><pre className="code-block">{multilineSnippet}</pre></div><div className="modal-actions"><Button onClick={() => setMultilineSnippet(null)}>取消</Button><Button variant="primary" onClick={() => pasteSnippet(multilineSnippet)}>插入这些命令</Button></div></Modal>}</Presence>
    <Presence>{about && <Modal title="关于 Postern" onClose={() => setAbout(false)}><div className="about-content"><span className="brand">Postern.</span><p>SSH · SFTP · 端口转发<br />Windows / macOS / Linux</p><div className="about-details"><span>Version 0.1.0</span></div></div><div className="modal-actions"><Button variant="primary" onClick={() => setAbout(false)}>关闭</Button></div></Modal>}</Presence>
  </div>
}
function PasswordDialog({ host, onClose, onConnect }: { host: Host; onClose: () => void; onConnect: (password: string) => void }) {
  const [password, setPassword] = useState('')
  function submit(e: FormEvent) { e.preventDefault(); onConnect(password); setPassword('') }
  return <Modal title={`连接 ${host.name}`} subtitle={`${host.username}@${host.address}:${host.port}`} onClose={onClose}><form className="form-body" onSubmit={submit}><Field label="本次连接密码" hint="此密码仅用于本次连接，不写入磁盘或备份。"><input autoFocus type="password" autoComplete="off" required value={password} onChange={e => setPassword(e.target.value)} /></Field><div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary">连接主机<ArrowUpRight size={15} /></Button></div></form></Modal>
}
