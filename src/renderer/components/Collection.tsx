import { Fragment, useId, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ArrowDown, ArrowUpRight, ChevronDown, ChevronRight, Copy, Pencil, Plus, Search, Server, Star, TerminalSquare, Trash2 } from 'lucide-react'
import type { Host, Workspace } from '../../shared/schema'
import { formatSshCommand, type CommandShell } from '../../shared/ssh-command'
import { useListMotion } from '../motion'
import type { Notify } from '../types'
import type { HostMenuAnchor } from './HostSidebar'
import { Button, Empty, IconButton, PageHeader } from './ui'

interface CollectionProps {
  workspace: Workspace
  shell: CommandShell
  selected: string
  select: (id: string) => void
  connect: (host: Host) => void
  add: () => void
  edit: (host: Host) => void
  remove: (host: Host) => void
  favorite: (host: Host) => void
  onMenu: (menu: HostMenuAnchor) => void
  connectedHostIds: ReadonlySet<string>
  notify: Notify
}

function groupName(host: Host) {
  return host.group || '未分组'
}

function visibleHosts(hosts: Host[], filter: string, query: string, sortByName: boolean) {
  const search = query.toLowerCase()
  if (filter === 'all' && !search && !sortByName) return hosts

  const matches = hosts.filter(host => {
    const matchesFilter = filter === 'all' || (filter === 'favorites' && host.favorite) || groupName(host) === filter
    if (!matchesFilter || !search) return matchesFilter
    return `${host.name} ${host.address} ${host.username} ${host.group}`.toLowerCase().includes(search)
  })
  return sortByName ? matches.sort((a, b) => a.name.localeCompare(b.name)) : matches
}

export function Collection({ workspace, shell, selected, select, connect, add, edit, remove, favorite, connectedHostIds, notify, onMenu }: CollectionProps) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [sortByName, setSortByName] = useState(false)
  const groups = useMemo(() => new Set(workspace.hosts.map(groupName)), [workspace.hosts])
  const hosts = useMemo(() => visibleHosts(workspace.hosts, filter, query, sortByName), [workspace.hosts, filter, query, sortByName])
  const rowKeys = useMemo(() => hosts.map(host => host.id).join('|'), [hosts])
  const listRef = useListMotion<HTMLTableSectionElement>(rowKeys)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const detailId = useId()
  const filtering = Boolean(query) || filter !== 'all'

  function openMenu(event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) {
    if ('key' in event && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable]')) return

    event.preventDefault()
    event.stopPropagation()
    const hostArea = target.closest<HTMLElement>('[data-menu-host]')
    const trigger = target.closest('button') ?? hostArea?.querySelector('button') ?? event.currentTarget
    const bounds = trigger.getBoundingClientRect()
    onMenu({
      hostId: hostArea?.dataset.menuHost ?? null,
      trigger,
      x: 'clientX' in event ? event.clientX : bounds.left,
      y: 'clientY' in event ? event.clientY : bounds.bottom
    })
  }

  return <div className="collection-page" tabIndex={-1} onContextMenu={openMenu} onKeyDown={openMenu}>
    <div className="collection-main">
      <PageHeader title="主机" action={<Button variant="primary" onClick={add}><Plus size={15} />添加主机</Button>} />
      <div className="collection-tools">
        <div className="filter-tabs">
          <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>全部主机<span>{workspace.hosts.length}</span></button>
          <button className={filter === 'favorites' ? 'active' : ''} onClick={() => setFilter('favorites')}><Star size={12} />收藏</button>
          <select aria-label="按分组筛选" value={groups.has(filter) ? filter : ''} onChange={e => setFilter(e.target.value || 'all')}>
            <option value="">所有分组</option>
            {Array.from(groups, group => <option key={group} value={group}>{group}</option>)}
          </select>
        </div>
        <div className="collection-search">
          <Search size={14} />
          <input id="collection-search" aria-label="搜索工作区主机" placeholder="搜索主机…" value={query} onChange={e => setQuery(e.target.value)} />
          <kbd>/</kbd>
        </div>
      </div>
      <div className="host-table-wrapper">
        <table className="host-table">
          <thead><tr>
            <th className="host-index-heading">#</th>
            <th><button onClick={() => setSortByName(previous => !previous)}>主机名称{sortByName && <ArrowDown size={11} />}</button></th>
            <th>地址 / 用户名</th><th>分组</th><th />
          </tr></thead>
          <tbody ref={listRef}>
            {hosts.map((host, index) => {
              const expanded = host.id === expandedId
              return <Fragment key={host.id}>
                <tr data-motion-key={host.id} data-menu-host={host.id} title="双击连接 · 右键查看操作" className={selected === host.id ? 'selected' : ''}
                  onClick={() => select(host.id)} onDoubleClick={() => connect(host)}>
                  <td className="host-index">{String(index + 1).padStart(2, '0')}</td>
                  <td>
                    <button className="host-name" aria-haspopup="menu" onClick={() => select(host.id)}>
                      <span className={`status-dot ${connectedHostIds.has(host.id) ? 'online' : ''}`} />
                      <strong>{host.name}</strong>
                      {host.favorite && <Star size={10} className="star-filled" />}
                    </button>
                    {host.note && <span className="host-table-note">{host.note}</span>}
                  </td>
                  <td>
                    <span className="mono address">{host.address}</span>
                    <span className="host-user">{host.username} <span>·</span> :{host.port}</span>
                  </td>
                  <td><span className={`group-tag ${host.group.toLowerCase()}`}>{groupName(host)}</span></td>
                  <td><div className="host-row-actions">
                    <IconButton label={`${expanded ? '收起' : '展开'} ${host.name} 的详情`} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
                      onDoubleClick={event => event.stopPropagation()}
                      onClick={event => {
                        event.stopPropagation()
                        select(host.id)
                        setExpandedId(expanded ? null : host.id)
                      }}>
                      {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    </IconButton>
                    <IconButton label={`连接 ${host.name}`} onClick={event => { event.stopPropagation(); connect(host) }}>
                      <ArrowUpRight size={17} />
                    </IconButton>
                  </div></td>
                </tr>
                {expanded && <tr className="host-detail-row" data-menu-host={host.id}>
                  <td colSpan={5}>
                    <HostDetails host={host} id={detailId} workspace={workspace} shell={shell} connect={connect} edit={edit}
                      favorite={favorite} remove={remove} notify={notify} />
                  </td>
                </tr>}
              </Fragment>
            })}
          </tbody>
        </table>
        {!hosts.length && <Empty icon={<Server size={28} />} title={filtering ? '没有找到主机' : '暂无主机'} description={filtering ? '试试其他关键词或分组。' : undefined} />}
      </div>
    </div>
  </div>
}

type HostDetailsProps = Pick<CollectionProps, 'workspace' | 'shell' | 'connect' | 'edit' | 'remove' | 'favorite' | 'notify'> & {
  host: Host
  id: string
}

function HostDetails({ host, id, workspace, shell, connect, edit, remove, favorite, notify }: HostDetailsProps) {
  function copyCommand() {
    void navigator.clipboard.writeText(formatSshCommand(host, shell))
      .then(() => notify('SSH 命令已复制'))
      .catch(() => notify('无法访问剪贴板', 'error'))
  }

  return <section className="host-detail" id={id} aria-label={`${host.name} 的详情`}>
    {host.note && <p className="detail-description">{host.note}</p>}
    <dl className="host-facts">
      <div><dt>主机地址</dt><dd className="mono">{host.address}</dd></div>
      <div><dt>端口</dt><dd className="mono">{host.port}</dd></div>
      <div><dt>用户名</dt><dd>{host.username}</dd></div>
      <div><dt>分组</dt><dd>{groupName(host)}</dd></div>
      <div><dt>身份凭据</dt><dd>{workspace.identities.find(identity => identity.id === host.identityId)?.name || '连接时输入'}</dd></div>
      <div><dt>跳板机</dt><dd>{workspace.hosts.find(host => host.id === host.proxyJumpId)?.name || '直连'}</dd></div>
      <div><dt>启动命令</dt><dd className="mono">{host.startupCommand || '无'}</dd></div>
    </dl>
    <div className="detail-actions">
      <Button variant="primary" onClick={() => connect(host)}><TerminalSquare size={14} />连接主机</Button>
      <IconButton label={host.favorite ? '取消收藏' : '收藏主机'} onClick={() => favorite(host)}>
        <Star size={15} className={host.favorite ? 'star-filled' : ''} />
      </IconButton>
      <Button variant="ghost" onClick={() => edit(host)}><Pencil size={13} />编辑</Button>
      <IconButton label="复制 SSH 命令" onClick={copyCommand}><Copy size={14} /></IconButton>
      <IconButton label="删除主机" onClick={() => remove(host)}><Trash2 size={14} /></IconButton>
    </div>
  </section>
}
