import { ancestors } from '../../shared/groups'
import { useMemo, useState, type RefObject, type MouseEvent, type KeyboardEvent } from 'react'
import { ArrowUpRight, ChevronRight, Folder, Plus, Search, Star } from 'lucide-react'
import type { Host } from '../../shared/schema'
import { useListMotion } from '../motion'
import type { ContextMenuAnchor } from './ContextMenu'
import { IconButton } from './ui'
import type { View } from '../types'
import { Navigation } from './Navigation'
import './shell.css'

export type HostMenuAnchor = ContextMenuAnchor & { hostId: string | null }

type HostSidebarProps = {
  open: boolean
  view: View
  navigate: (view: View) => void
  hosts: Host[]
  platform: string
  searchRef: RefObject<HTMLInputElement | null>
  selected: string
  connectedHostIds: ReadonlySet<string>
  menuHostId?: string | null
  onSelect: (id: string) => void
  onConnect: (host: Host) => void
  onAdd: () => void
  onMenu: (menu: HostMenuAnchor) => void
}

function groupHosts(hosts: Host[]) {
  const groups = new Map<string, Host[]>()
  for (const host of hosts) {
    const name = host.group || '未分组'
    for (const path of ancestors(name)) if (!groups.has(path)) groups.set(path, [])
    const members = groups.get(name)
    if (members) members.push(host)
    else groups.set(name, [host])
  }
  return Array.from(groups, ([name, members]) => ({ name, members })).sort((a,b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export function HostSidebar({
  open, view, navigate, hosts, platform, searchRef, selected, connectedHostIds, menuHostId, onSelect, onConnect, onAdd, onMenu
}: HostSidebarProps) {
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const groups = useMemo(() => groupHosts(hosts), [hosts])
  const query = search.toLowerCase()
  const visibleGroups = useMemo(() => {
    if (!query) return groups
    return groups.map(({ name, members }) => ({
      name,
      members: members.filter(host => `${host.name} ${host.address} ${host.username} ${host.group} ${host.tags?.join(' ') ?? ''}`.toLowerCase().includes(query))
    })).filter(group => group.members.length > 0)
  }, [groups, query])
  const motionKeys = useMemo(() => visibleGroups.map(({ name, members }) =>
    `${name}/${members.map(host => host.id).join('|')}`
  ).join('|'), [visibleGroups])
  const hostsRef = useListMotion<HTMLDivElement>(motionKeys)

  function toggleGroup(name: string) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  function openHostMenu(event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>, host: Host) {
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.tree-host-main')!
    const bounds = trigger.getBoundingClientRect()
    onMenu({
      hostId: host.id, trigger,
      x: ('clientX' in event && event.clientX) || bounds.left + 16,
      y: ('clientY' in event && event.clientY) || bounds.bottom - 4
    })
  }

  function openSidebarMenu(event: MouseEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('a, nav, button, input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.sidebar-add')!
    onMenu({ hostId: null, x: event.clientX, y: event.clientY, trigger })
  }

  const mac = platform === 'darwin'
  return <div id="host-sidebar" className={`sidebar-slot ${open ? 'expanded' : 'collapsed'}`} inert={!open} aria-hidden={!open || undefined}>
    <aside className="sidebar" aria-label="主机侧栏" onContextMenu={openSidebarMenu}>
      <Navigation view={view} navigate={navigate} />
      <div className="sidebar-heading"><h2>主机目录</h2><span className="sidebar-count">{hosts.length}</span></div>
      <div className="sidebar-search">
        <Search size={14} />
        <input ref={searchRef} aria-label="查找主机" placeholder="查找主机…" value={search} onChange={event => setSearch(event.target.value)} />
        <kbd aria-hidden="true">{mac ? '⌘ K' : 'Ctrl ⇧ K'}</kbd>
      </div>
      <div className="host-tree" ref={hostsRef}>
        {visibleGroups.map(({ name, members }) => {
          const parents = ancestors(name).slice(0,-1)
          if (!query && parents.some(path => collapsed.has(path))) return null
          const isCollapsed = collapsed.has(name)
          return <section className="host-group" key={name} style={{ paddingLeft: Math.min(4, parents.length) * 12 }}>
            <button className="host-group-label" aria-expanded={!isCollapsed} onClick={() => toggleGroup(name)}>
              <ChevronRight size={13} className="group-chevron" /><Folder size={14} /><span className="host-group-name" title={name}>{query ? name : name.split('/').at(-1) || name}</span><span>{members.length}</span>
            </button>
            <div className={`host-group-content ${isCollapsed ? 'collapsed' : 'expanded'}`} inert={isCollapsed} aria-hidden={isCollapsed || undefined}>
              <div className="host-group-items">{members.map(host =>
                <div key={host.id} data-motion-key={host.id} className={`tree-host ${selected === host.id ? 'selected' : ''}`}
                  onContextMenu={event => openHostMenu(event, host)}
                  onKeyDown={event => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openHostMenu(event, host)
                  }}>
                  <button className="tree-host-main" aria-haspopup="menu" aria-expanded={menuHostId === host.id}
                    title="双击连接 · 右键查看操作" onClick={() => onSelect(host.id)} onDoubleClick={() => onConnect(host)}>
                    <span className={`status-dot ${connectedHostIds.has(host.id) ? 'online' : ''}`} role="img" aria-label={connectedHostIds.has(host.id) ? '已连接' : '未连接'} />
                    <span><strong>{host.name}</strong><small>{host.username}@{host.address}</small></span>
                    {host.favorite && <Star className="star-filled" size={10} />}
                    {host.proxyJumpId && <span className="jump-mark" title="通过跳板机连接">↳</span>}
                  </button>
                  <IconButton label={`连接 ${host.name}`} onClick={() => onConnect(host)}><ArrowUpRight size={13} /></IconButton>
                </div>
              )}</div>
            </div>
          </section>
        })}
        {!visibleGroups.length && <div className="sidebar-empty">{hosts.length ? '没有匹配的主机' : '还没有保存的主机'}</div>}
      </div>
      <div className="sidebar-bottom">
        <button className="sidebar-add" onClick={onAdd}><Plus size={16} /><span>添加主机</span><kbd aria-hidden="true">{mac ? '⌘ N' : 'Ctrl ⇧ N'}</kbd></button>
      </div>
    </aside>
  </div>
}
