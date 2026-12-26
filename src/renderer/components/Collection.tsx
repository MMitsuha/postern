import { memo, Fragment, useEffect, useId, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowDownUp, ArrowUpRight, Cable, ChartNoAxesColumn, ChevronDown, Copy, CornerDownRight, FileInput, Folder, FolderInput,
  History, KeyRound, LayoutGrid, LayoutList, Pencil, Plus, Search, Server, Star, Terminal, TerminalSquare, Trash2, X
} from 'lucide-react'
import { groupPaths } from '../../shared/groups'
import { GroupEditor } from './GroupEditor'
import type { Host, Workspace } from '../../shared/schema'
import type { HostBatchAction } from '../../shared/host-batch'
import type { LocalProfile } from '../../shared/local-terminal'
import { ContextMenu, type ContextMenuAnchor } from './ContextMenu'
import { formatSshCommand, type CommandShell } from '../../shared/ssh-command'
import { useListMotion } from '../motion'
import type { Notify } from '../types'
import type { HostMenuAnchor } from './HostSidebar'
import { HostBatchDialog, type HostBatchMode } from './HostBatchDialog'
import { Button, Empty, IconButton, Presence } from './ui'
import './collection.css'

type HostUsage = Record<string, { count: number; last: number }>
type HostFilter = 'all' | 'favorites' | 'recent' | 'frequent'
type HostView = 'table' | 'cards'
const noUsage: HostUsage = {}
const viewKey = 'postern.hosts.view'
const lastConnection = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
})

interface CollectionProps {
  workspace: Workspace
  update?: (workspace: Workspace) => void
  shell: CommandShell
  selected: string
  select: (id: string) => void
  connect: (host: Host) => void
  quickConnect?: () => void
  local?: { profiles: LocalProfile[]; open: (profile: LocalProfile) => void }
  add: () => void
  importConfig?: () => void
  edit: (host: Host) => void
  remove: (host: Host) => void
  favorite: (host: Host) => void
  onMenu: (menu: HostMenuAnchor) => void
  connectedHostIds: ReadonlySet<string>
  notify: Notify
  usage?: HostUsage
  onBatch?: (hosts: Host[], action: HostBatchAction) => Promise<void>
}

function groupName(host: Host) {
  return host.group || '未分组'
}

function readView(): HostView {
  try { return localStorage.getItem(viewKey) === 'cards' ? 'cards' : 'table' } catch { return 'table' }
}

function visibleHosts(hosts: Host[], filter: HostFilter, group: string, query: string, sortByName: boolean, usage: HostUsage) {
  const search = query.trim().toLowerCase()
  if (filter === 'all' && !group && !search && !sortByName) return hosts

  const matches = hosts.filter(host => {
    if (group && groupName(host) !== group && !host.group.startsWith(group + '/')) return false
    if (filter === 'favorites' && !host.favorite) return false
    if ((filter === 'recent' || filter === 'frequent') && !usage[host.id]?.count) return false
    return !search || `${host.name} ${host.address} ${host.username} ${host.group} ${host.tags?.join(' ') ?? ''}`.toLowerCase().includes(search)
  })
  if (sortByName) return matches.sort((a, b) => a.name.localeCompare(b.name))
  if (filter === 'recent' || filter === 'frequent') {
    return matches.sort((a, b) => {
      const left = usage[a.id], right = usage[b.id]
      return filter === 'frequent' && left.count !== right.count ? right.count - left.count : right.last - left.last
    })
  }
  return matches
}

export const Collection = memo(function Collection({ workspace, update, shell, selected, select, connect, quickConnect, local, add, importConfig, edit, remove, favorite, connectedHostIds, notify, onMenu, usage = noUsage, onBatch }: CollectionProps) {
  const [profileMenu, setProfileMenu] = useState<ContextMenuAnchor | null>(null)
  const [filter, setFilter] = useState<HostFilter>('all')
  const [group, setGroup] = useState('')
  const [query, setQuery] = useState('')
  const [sortByName, setSortByName] = useState(false)
  const [view, setView] = useState<HostView>(readView)
  const [editingGroup, setEditingGroup] = useState(false)
  const groups = useMemo(() => new Set([...groupPaths(workspace), ...workspace.hosts.map(groupName)]), [workspace])
  const activeGroup = groups.has(group) ? group : ''
  const hosts = useMemo(() => visibleHosts(workspace.hosts, filter, activeGroup, query, sortByName, usage), [workspace.hosts, filter, activeGroup, query, sortByName, usage])
  const [checked, setChecked] = useState(new Set<string>())
  const [batch, setBatch] = useState<{ mode: HostBatchMode; hosts: Host[] } | null>(null)
  const checkedHosts = useMemo(() => hosts.filter(host => checked.has(host.id)), [hosts, checked])
  useEffect(() => {
    if (checkedHosts.length !== checked.size) setChecked(new Set(checkedHosts.map(host => host.id)))
  }, [checkedHosts, checked.size])
  const rowKeys = useMemo(() => hosts.map(host => host.id).join('|'), [hosts])
  const listRef = useListMotion<HTMLTableSectionElement>(view === 'table' ? rowKeys : '')
  const cardsRef = useListMotion<HTMLDivElement>(view === 'cards' ? rowKeys : '')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const detailId = useId()
  const filtering = Boolean(query.trim()) || filter !== 'all' || Boolean(activeGroup)
  const historyEmpty = (filter === 'recent' || filter === 'frequent') && !query.trim() && !activeGroup
  const connectedCount = workspace.hosts.filter(host => connectedHostIds.has(host.id)).length
  const groupCount = groupPaths(workspace).length
  const cardGroups = useMemo(() => {
    const map = new Map<string, Host[]>()
    for (const host of hosts) {
      const name = groupName(host), members = map.get(name)
      if (members) members.push(host)
      else map.set(name, [host])
    }
    return Array.from(map, ([name, members]) => ({ name, members }))
  }, [hosts])

  function switchFilter(next: HostFilter) {
    setFilter(next)
    setSortByName(false)
    if (next === 'all') setGroup('')
  }

  function switchView(next: HostView) {
    setView(next)
    try { localStorage.setItem(viewKey, next) } catch { /* the preference is optional */ }
  }

  function toggleHost(id: string) {
    const next = new Set(checked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setChecked(next)
  }

  function toggleDetails(host: Host, expanded: boolean) {
    select(host.id)
    setExpandedId(expanded ? null : host.id)
  }

  function openMenu(event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) {
    if ('key' in event && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('dialog, input, textarea, select, [contenteditable]')) return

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

  const selectAll = onBatch && <input type="checkbox" aria-label="全选当前列表" title="全选当前列表" checked={hosts.length > 0 && checkedHosts.length === hosts.length}
    ref={input => { if (input) input.indeterminate = checkedHosts.length > 0 && checkedHosts.length < hosts.length }}
    onChange={e => setChecked(new Set(e.target.checked ? hosts.map(host => host.id) : []))} />
  const sortButton = <button type="button" className="host-sort" onClick={() => setSortByName(previous => !previous)}>
    主机名称{sortByName ? <ArrowDown size={12} /> : <ArrowDownUp size={12} />}
  </button>
  const rowState = (host: Host) => checked.size ? (checked.has(host.id) ? 'selected' : '') : selected === host.id ? 'selected' : ''

  function hostCheckbox(host: Host, className?: string) {
    return onBatch && <input type="checkbox" className={className} aria-label={`选择 ${host.name}`} title={`选择 ${host.name}`} checked={checked.has(host.id)}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onChange={() => toggleHost(host.id)} />
  }

  function hostName(host: Host, online: boolean) {
    return <button type="button" className="host-name" aria-haspopup="menu" aria-description={online ? '已连接' : '未连接'} onClick={() => select(host.id)}>
      <span className={`host-symbol ${online ? 'online' : ''}`} aria-hidden="true"><Server size={16} /><i className={`status-dot ${online ? 'online' : ''}`} /></span>
      <strong>{host.name}</strong>
      {host.favorite && <Star size={11} className="star-filled" />}
    </button>
  }

  function connectButton(host: Host) {
    const openHost = host.routeReview ? edit : connect
    return <button type="button" className={`host-connect ${host.routeReview ? 'review' : ''}`} aria-label={host.routeReview ? `核对 ${host.name} 的连接路径` : `连接 ${host.name}`}
      onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); openHost(host) }}>
      {host.routeReview ? <>待核对<Pencil size={12} /></> : <>连接<ArrowUpRight size={13} /></>}
    </button>
  }

  function detailsButton(host: Host, expanded: boolean) {
    return <IconButton className="host-expand" label={`${expanded ? '收起' : '展开'} ${host.name} 的详情`} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
      onDoubleClick={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); toggleDetails(host, expanded) }}>
      <ChevronDown size={15} />
    </IconButton>
  }

  function details(host: Host, online: boolean) {
    return <HostDetails host={host} id={detailId} online={online} workspace={workspace} shell={shell} connect={connect} edit={edit}
      favorite={favorite} remove={remove} notify={notify} usage={usage[host.id]} />
  }

  let content: ReactNode
  if (!hosts.length) {
    content = filtering ? <div className="host-empty"><Empty icon={historyEmpty ? <History size={24} /> : <Search size={24} />}
      title={historyEmpty ? '暂无成功连接记录' : '没有找到主机'} description={historyEmpty ? undefined : '试试其他名称、地址或分组。'}
      action={<Button onClick={() => { switchFilter('all'); setQuery('') }}>清除筛选</Button>} /></div> :
      <div className="host-welcome">
        <div className="host-illustration" aria-hidden="true">
          <div className="illustration-grid" />
          <div className="illustration-terminal">
            <div className="illustration-bar"><i /><i /><i /></div>
            <div className="illustration-lines">
              <span><b>$</b> ssh deploy@vault</span>
              <span className="dim">connecting…</span>
              <span><b>›</b><em className="illustration-cursor" /></span>
            </div>
          </div>
          <div className="illustration-link"><i /></div>
          <div className="illustration-server">
            <div><i /><span /></div>
            <div><i /><span /></div>
            <div><i /><span /></div>
          </div>
        </div>
        <div className="host-welcome-copy">
          <span className="welcome-eyebrow"><Server size={13} />主机仓库</span>
          <h2>暂无主机</h2>
          <p>保存服务器地址和登录信息，即可从这里发起 SSH 连接。</p>
          <div className="welcome-actions">
            <Button variant="primary" onClick={add}><Plus size={15} />添加第一台主机</Button>
            {importConfig && <Button onClick={importConfig}><FileInput size={15} />导入 SSH 配置</Button>}
          </div>
        </div>
      </div>
  } else if (view === 'cards') {
    content = <div className="host-cards" ref={cardsRef}>
      <div className="host-cards-toolbar">
        {selectAll && <label className="host-cards-select">{selectAll}<span>全选</span></label>}
        {sortButton}
        <span className="host-cards-count">{hosts.length} 台</span>
      </div>
      {cardGroups.map(({ name, members }) => <section className="host-card-group" key={name} aria-label={`${name} 分组`}>
        <h3 className="host-card-group-title"><Folder size={14} aria-hidden="true" /><span>{name}</span><small>{members.length}</small></h3>
        <div className="host-card-grid">
          {members.map(host => {
            const expanded = host.id === expandedId
            const online = connectedHostIds.has(host.id)
            const record = usage[host.id]
            const identity = workspace.identities.find(item => item.id === host.identityId)
            return <Fragment key={host.id}>
              <article data-motion-key={host.id} data-menu-host={host.id} className={`host-card ${rowState(host)} ${online ? 'online' : ''} ${expanded ? 'expanded' : ''}`}
                title={host.routeReview ? '请先编辑主机并确认连接路径' : '双击连接 · 右键查看操作'}
                onClick={() => select(host.id)} onDoubleClick={() => (host.routeReview ? edit : connect)(host)}>
                <div className="host-card-head">
                  {hostName(host, online)}
                  {hostCheckbox(host, 'host-card-check')}
                </div>
                <div className="host-card-endpoint mono">{host.username}@{host.address}:{host.port}</div>
                {host.note && <p className="host-card-note">{host.note}</p>}
                <div className="host-card-chips">
                  <span className="group-tag"><Folder size={11} aria-hidden="true" />{groupName(host)}</span>
                  {identity && <span className="host-chip"><KeyRound size={11} aria-hidden="true" />{identity.name}</span>}
                  {host.proxyJumpId && <span className="host-chip"><CornerDownRight size={11} aria-hidden="true" />跳板</span>}
                </div>
                <div className="host-card-foot">
                  <span className="host-card-usage">{record?.count ? `${lastConnection.format(record.last)} · ${record.count} 次` : '未连接过'}</span>
                  {connectButton(host)}
                  {detailsButton(host, expanded)}
                </div>
              </article>
              {expanded && <div className="host-card-detail" data-menu-host={host.id}>{details(host, online)}</div>}
            </Fragment>
          })}
        </div>
      </section>)}
    </div>
  } else {
    content = <table className="host-table" aria-label="主机列表">
      <thead><tr>
        <th scope="col" aria-sort={sortByName ? 'ascending' : 'none'}><div className="host-selection">{selectAll}{sortButton}</div></th>
        <th scope="col" className="endpoint-cell">连接地址</th><th scope="col" className="group-cell">分组</th>
        <th scope="col" className="usage-cell">最后连接</th><th scope="col" className="state-cell">会话状态</th><th scope="col" className="actions-cell">操作</th>
      </tr></thead>
      <tbody ref={listRef}>
        {hosts.map(host => {
          const expanded = host.id === expandedId
          const online = connectedHostIds.has(host.id)
          const record = usage[host.id]
          const openHost = host.routeReview ? edit : connect
          return <Fragment key={host.id}>
            <tr data-motion-key={host.id} data-menu-host={host.id} title={host.routeReview ? '请先编辑主机并确认连接路径' : '双击连接 · 右键查看操作'}
              className={`${rowState(host)} ${expanded ? 'expanded' : ''}`}
              onClick={() => select(host.id)} onDoubleClick={() => openHost(host)}>
              <td><div className="host-selection">
                {hostCheckbox(host)}
                <div className="host-identity">
                  {hostName(host, online)}
                  {host.note && <span className="host-table-note">{host.note}</span>}
                  <span className="host-mobile-address">{host.username}@{host.address}:{host.port}</span>
                </div>
              </div></td>
              <td className="endpoint-cell">
                <span className="mono address">{host.address}</span>
                <span className="host-user">{host.username} · {host.port}{host.proxyJumpId ? ' · 跳板' : ''}</span>
              </td>
              <td className="group-cell"><span className="group-tag">{groupName(host)}</span></td>
              <td className="usage-cell">
                {record?.count ? <>
                  <time dateTime={new Date(record.last).toISOString()}>{lastConnection.format(record.last)}</time>
                  <span>成功 {record.count} 次</span>
                </> : <span>尚未连接</span>}
              </td>
              <td className="state-cell"><span className={`host-state ${online ? 'connected' : ''}`}>{online ? '已连接' : '未连接'}</span></td>
              <td className="actions-cell"><div className="host-row-actions">
                {connectButton(host)}
                {detailsButton(host, expanded)}
              </div></td>
            </tr>
            {expanded && <tr className="host-detail-row" data-menu-host={host.id}>
              <td colSpan={6}>{details(host, online)}</td>
            </tr>}
          </Fragment>
        })}
      </tbody>
    </table>
  }

  return <div className="collection-page" tabIndex={-1} onContextMenu={openMenu} onKeyDown={openMenu}>
    <div className="collection-main">
      <header className="collection-heading">
        <div className="collection-title">
          <h1>主机</h1>
          <div className="collection-summary">
            <span><Server size={13} />{workspace.hosts.length} 台主机</span>
            <span><Folder size={13} />{groupCount} 个分组</span>
            <span className={connectedCount ? 'live' : ''}><Cable size={13} />{connectedCount} 台已连接</span>
          </div>
        </div>
        <div className="header-actions">
          {update && <IconButton label="分组设置" onClick={() => setEditingGroup(true)}><Folder size={16} /></IconButton>}
          {local && local.profiles.length > 0 && <div className="local-launcher">
            <Button title={local.profiles[0].label} onClick={() => local.open(local.profiles[0])}><Terminal size={15} />本地终端</Button>
            <IconButton label="选择本地 Shell" aria-haspopup="menu" aria-expanded={!!profileMenu} onClick={event => {
              const trigger = event.currentTarget, box = trigger.getBoundingClientRect()
              setProfileMenu({ trigger, x: box.left, y: box.bottom + 4 })
            }}><ChevronDown size={15} /></IconButton>
            {profileMenu && <ContextMenu anchor={profileMenu} label="选择本地 Shell" onClose={() => setProfileMenu(null)}
              items={local.profiles.map((profile, index) => ({
                id: profile.id, label: profile.label + (index === 0 ? '（默认）' : ''), icon: <Terminal size={15} />,
                onSelect: () => local.open(profile)
              }))} />}
          </div>}
          {quickConnect && <Button onClick={quickConnect}><TerminalSquare size={15} />快速连接</Button>}
          {(workspace.hosts.length > 0 || filtering) && <Button variant="primary" onClick={add}><Plus size={15} />添加主机</Button>}
        </div>
      </header>
      {editingGroup && update && <GroupEditor workspace={workspace} initial={activeGroup === '未分组' ? '' : activeGroup} update={update} close={() => setEditingGroup(false)} />}
      <div className={`host-inventory view-${view}`}>
        <div className="collection-tools">
          <div className="host-filters">
            <button type="button" aria-pressed={filter === 'all'} onClick={() => switchFilter('all')}>全部主机</button>
            <button type="button" aria-pressed={filter === 'favorites'} onClick={() => switchFilter('favorites')}><Star size={13} />收藏</button>
            <button type="button" aria-pressed={filter === 'recent'} onClick={() => switchFilter('recent')}><History size={13} />最近连接</button>
            <button type="button" aria-pressed={filter === 'frequent'} onClick={() => switchFilter('frequent')} title="按成功连接次数排序"><ChartNoAxesColumn size={13} />常用主机</button>
          </div>
          <div className="collection-query">
            <div className="collection-group-filter">
              <Folder size={13} aria-hidden="true" className="group-filter-icon" />
              <select aria-label="按分组筛选" value={activeGroup} onChange={e => setGroup(e.target.value)}>
                <option value="">所有分组</option>
                {Array.from(groups, group => <option key={group} value={group}>{group}</option>)}
              </select>
              <ChevronDown size={13} aria-hidden="true" className="group-filter-chevron" />
            </div>
            <div className="collection-search">
              <Search size={14} aria-hidden="true" />
              <input type="search" id="collection-search" aria-label="搜索工作区主机" placeholder="搜索名称、地址或标签" value={query} onChange={e => setQuery(e.target.value)} />
              <kbd aria-hidden="true">/</kbd>
            </div>
            <div className="view-toggle" role="group" aria-label="视图模式">
              <button type="button" aria-pressed={view === 'table'} aria-label="列表视图" title="列表视图" onClick={() => switchView('table')}><LayoutList size={15} /></button>
              <button type="button" aria-pressed={view === 'cards'} aria-label="卡片视图" title="卡片视图" onClick={() => switchView('cards')}><LayoutGrid size={15} /></button>
            </div>
          </div>
        </div>
        {onBatch && checkedHosts.length > 0 && <div className="host-batch-tools" role="group" aria-label="批量操作">
          <span role="status">已选 {checkedHosts.length} 台</span>
          <Button variant="primary" onClick={() => setBatch({ mode: 'connect', hosts: checkedHosts })}><TerminalSquare size={14} />批量连接</Button>
          <Button onClick={() => setBatch({ mode: 'edit', hosts: checkedHosts })}><Pencil size={14} />批量编辑</Button>
          <Button onClick={() => setBatch({ mode: 'move', hosts: checkedHosts })}><FolderInput size={14} />移动分组</Button>
          <Button variant="danger" onClick={() => setBatch({ mode: 'delete', hosts: checkedHosts })}><Trash2 size={14} />批量删除</Button>
          <IconButton label="取消选择" onClick={() => setChecked(new Set())}><X size={15} /></IconButton>
        </div>}
        <div className="host-table-wrapper">{content}</div>
      </div>
    </div>
    <Presence>{batch && onBatch && <HostBatchDialog {...batch} workspace={workspace} onBatch={onBatch}
      onClose={() => setBatch(null)} onDone={() => { setBatch(null); setChecked(new Set()) }} />}</Presence>
  </div>
})

type HostDetailsProps = Pick<CollectionProps, 'workspace' | 'shell' | 'connect' | 'edit' | 'remove' | 'favorite' | 'notify'> & {
  host: Host
  id: string
  online: boolean
  usage?: { count: number; last: number }
}

function HostDetails({ host, id, online, workspace, shell, connect, edit, remove, favorite, notify, usage }: HostDetailsProps) {
  const command = host.routeReview ? '' : formatSshCommand(host, shell)
  function copyCommand() {
    void navigator.clipboard.writeText(command)
      .then(() => notify('SSH 命令已复制'))
      .catch(() => notify('无法访问剪贴板', 'error'))
  }

  return <section className="host-detail" id={id} aria-label={`${host.name} 的详情`}>
    {host.note && <p className="detail-description">{host.note}</p>}
    <dl className="host-facts">
      <div><dt>会话状态</dt><dd><span className={`host-state ${online ? 'connected' : ''}`}>{online ? '已连接' : '未连接'}</span></dd></div>
      <div><dt>主机地址</dt><dd className="mono">{host.address}</dd></div>
      <div><dt>端口</dt><dd className="mono">{host.port}</dd></div>
      <div><dt>用户名</dt><dd>{host.username}</dd></div>
      {!!host.tags?.length && <div><dt>标签</dt><dd>{host.tags.join(' · ')}</dd></div>}
      <div><dt>分组</dt><dd>{groupName(host)}</dd></div>
      <div><dt>身份凭据</dt><dd>{workspace.identities.find(identity => identity.id === host.identityId)?.name || '连接时输入'}</dd></div>
      <div><dt>跳板机</dt><dd>{host.routeReview ? '待核对' : workspace.hosts.find(item => item.id === host.proxyJumpId)?.name || '直连'}</dd></div>
      <div><dt>启动命令</dt><dd className="mono">{host.startupCommand || '无'}</dd></div>
      {usage?.count ? <div><dt>成功连接</dt><dd className="mono">{usage.count} 次</dd></div> : null}
    </dl>
    {command && <div className="detail-command"><TerminalSquare size={13} aria-hidden="true" /><code>{command}</code></div>}
    <div className="detail-actions">
      {host.routeReview ? <span className="muted">请先单独编辑主机并核对连接路径。</span> :
        <Button variant="primary" onClick={() => connect(host)}><TerminalSquare size={14} />连接主机</Button>}
      <Button variant="ghost" onClick={() => edit(host)}><Pencil size={13} />编辑</Button>
      <span className="detail-actions-spacer" />
      <IconButton label={host.favorite ? '取消收藏' : '收藏主机'} onClick={() => favorite(host)}>
        <Star size={15} className={host.favorite ? 'star-filled' : ''} />
      </IconButton>
      {!host.routeReview && <IconButton label="复制 SSH 命令" onClick={copyCommand}><Copy size={14} /></IconButton>}
      <IconButton label="删除主机" className="detail-delete" onClick={() => remove(host)}><Trash2 size={14} /></IconButton>
    </div>
  </section>
}
