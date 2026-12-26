import { ancestors } from '../../shared/groups'
import { memo, useMemo, useState, type RefObject, type MouseEvent, type KeyboardEvent } from 'react'
import { ArrowUpRight, ChevronRight, CornerDownRight, Folder, Plus, Search, Star, X } from 'lucide-react'
import type { Host } from '../../shared/schema'
import { useListMotion } from '../motion'
import type { ContextMenuAnchor } from './ContextMenu'
import { IconButton } from './ui'
import type { View } from '../types'
import { Navigation, type NavigationCounts } from './Navigation'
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
  counts?: NavigationCounts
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

export function HostSidebar({ open, view, navigate, counts, ...directory }: HostSidebarProps) {
  function openSidebarMenu(event: MouseEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('a, nav, button, input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.sidebar-add')!
    directory.onMenu({ hostId: null, x: event.clientX, y: event.clientY, trigger })
  }

  return <div id="host-sidebar" className={`sidebar-slot ${open ? 'expanded' : 'collapsed'}`} inert={!open} aria-hidden={!open || undefined}>
    <aside className="sidebar" aria-label="主机侧栏" onContextMenu={openSidebarMenu}>
      <Navigation view={view} navigate={navigate} counts={counts ?? { hosts: directory.hosts.length }} />
      <HostDirectory {...directory} />
    </aside>
  </div>
}

const HostDirectory = memo(function HostDirectory({
  hosts, platform, searchRef, selected, connectedHostIds, menuHostId, onSelect, onConnect, onAdd, onMenu
}: Omit<HostSidebarProps, 'open' | 'view' | 'navigate' | 'counts'>) {
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const groups = useMemo(() => groupHosts(hosts), [hosts])
  const query = search.trim().toLowerCase()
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
  const onlineCount = useMemo(() => hosts.filter(host => connectedHostIds.has(host.id)).length, [hosts, connectedHostIds])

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

  const mac = platform === 'darwin'
  return <>
      <div className="sidebar-heading">
        <h2>主机目录</h2>
        <span className="sidebar-meta">
          {onlineCount > 0 && <span className="sidebar-online" title={`${onlineCount} 台已连接`}><i className="status-dot online" aria-hidden="true" />{onlineCount}</span>}
          <span className="sidebar-count" title={`${hosts.length} 台主机`}>{hosts.length}</span>
        </span>
      </div>
      <div className="sidebar-search">
        <Search size={14} aria-hidden="true" />
        <input ref={searchRef} aria-label="查找主机" placeholder="查找主机…" value={search}
          onChange={event => setSearch(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && search) { event.preventDefault(); event.stopPropagation(); setSearch('') } }} />
        {search
          ? <IconButton label="清除查找" className="sidebar-search-clear" onClick={() => { setSearch(''); searchRef.current?.focus() }}><X size={13} /></IconButton>
          : <kbd aria-hidden="true">{mac ? '⌘K' : 'Ctrl⇧K'}</kbd>}
      </div>
      <div className="host-tree" ref={hostsRef}>
        {visibleGroups.map(({ name, members }) => {
          const parents = ancestors(name).slice(0, -1)
          if (!query && parents.some(path => collapsed.has(path))) return null
          const isCollapsed = collapsed.has(name) && !query
          const online = members.filter(host => connectedHostIds.has(host.id)).length
          return <section className="host-group" key={name} style={parents.length ? { paddingLeft: Math.min(4, parents.length) * 12 } : undefined}>
            <button className="host-group-label" aria-expanded={!isCollapsed} onClick={() => toggleGroup(name)}>
              <ChevronRight size={13} className="group-chevron" aria-hidden="true" />
              <Folder size={14} className="group-folder" aria-hidden="true" />
              <span className="host-group-name" title={name}>{query ? name : name.split('/').at(-1) || name}</span>
              {online > 0 && <i className="group-online" aria-hidden="true" />}
              <span className="host-group-count">{members.length}</span>
            </button>
            <div className={`host-group-content ${isCollapsed ? 'collapsed' : 'expanded'}`} inert={isCollapsed} aria-hidden={isCollapsed || undefined}>
              <div className="host-group-items">{members.map(host => {
                const connected = connectedHostIds.has(host.id)
                return <div key={host.id} data-motion-key={host.id}
                  className={`tree-host ${selected === host.id ? 'selected' : ''} ${connected ? 'online' : ''} ${menuHostId === host.id ? 'menu-open' : ''}`}
                  onContextMenu={event => openHostMenu(event, host)}
                  onKeyDown={event => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openHostMenu(event, host)
                  }}>
                  <button className="tree-host-main" aria-haspopup="menu" aria-expanded={menuHostId === host.id}
                    aria-current={selected === host.id || undefined}
                    title="双击连接 · 右键查看操作" onClick={() => onSelect(host.id)} onDoubleClick={() => onConnect(host)}>
                    <span className={`status-dot ${connected ? 'online' : ''}`} role="img" aria-label={connected ? '已连接' : '未连接'} />
                    <span className="tree-host-copy">
                      <strong>{host.name}</strong>
                      <small>{host.username}@{host.address}</small>
                    </span>
                    <span className="tree-host-marks">
                      {host.proxyJumpId && <CornerDownRight size={12} className="jump-mark" aria-label="通过跳板机连接" />}
                      {host.favorite && <Star className="star-filled" size={11} aria-label="已收藏" />}
                    </span>
                  </button>
                  <IconButton label={`连接 ${host.name}`} className="tree-host-connect" onClick={() => onConnect(host)}><ArrowUpRight size={14} /></IconButton>
                </div>
              })}</div>
            </div>
          </section>
        })}
        {!visibleGroups.length && <div className="sidebar-empty">
          <Search size={15} aria-hidden="true" />
          <span>{hosts.length ? '没有匹配的主机' : '还没有保存的主机'}</span>
        </div>}
      </div>
      <div className="sidebar-bottom">
        <button className="sidebar-add" onClick={onAdd}>
          <span className="sidebar-add-icon" aria-hidden="true"><Plus size={14} /></span>
          <span>添加主机</span>
          <kbd aria-hidden="true">{mac ? '⌘N' : 'Ctrl⇧N'}</kbd>
        </button>
      </div>
  </>
})
