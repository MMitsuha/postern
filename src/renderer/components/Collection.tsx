import { Fragment, useId, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ArrowDown, ArrowDownUp, ArrowUpRight, Cable, ChevronDown, Copy, FileInput, Folder, Pencil, Plus, Search, Server, Star, Terminal, TerminalSquare, Trash2 } from 'lucide-react'
import type { Host, Workspace } from '../../shared/schema'
import type { LocalProfile } from '../../shared/local-terminal'
import { ContextMenu, type ContextMenuAnchor } from './ContextMenu'
import { formatSshCommand, type CommandShell } from '../../shared/ssh-command'
import { useListMotion } from '../motion'
import type { Notify } from '../types'
import type { HostMenuAnchor } from './HostSidebar'
import { Button, Empty, IconButton } from './ui'
import './collection.css'

interface CollectionProps {
  workspace: Workspace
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
}

function groupName(host: Host) {
  return host.group || '未分组'
}

function visibleHosts(hosts: Host[], favoritesOnly: boolean, group: string, query: string, sortByName: boolean) {
  const search = query.trim().toLowerCase()
  if (!favoritesOnly && !group && !search && !sortByName) return hosts

  const matches = hosts.filter(host => {
    const matchesFilter = (!favoritesOnly || host.favorite) && (!group || groupName(host) === group)
    if (!matchesFilter || !search) return matchesFilter
    return `${host.name} ${host.address} ${host.username} ${host.group}`.toLowerCase().includes(search)
  })
  return sortByName ? matches.sort((a, b) => a.name.localeCompare(b.name)) : matches
}

export function Collection({ workspace, shell, selected, select, connect, quickConnect, local, add, importConfig, edit, remove, favorite, connectedHostIds, notify, onMenu }: CollectionProps) {
  const [profileMenu, setProfileMenu] = useState<ContextMenuAnchor | null>(null)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [group, setGroup] = useState('')
  const [query, setQuery] = useState('')
  const [sortByName, setSortByName] = useState(false)
  const groups = useMemo(() => new Set(workspace.hosts.map(groupName)), [workspace.hosts])
  const activeGroup = groups.has(group) ? group : ''
  const hosts = useMemo(() => visibleHosts(workspace.hosts, favoritesOnly, activeGroup, query, sortByName), [workspace.hosts, favoritesOnly, activeGroup, query, sortByName])
  const rowKeys = useMemo(() => hosts.map(host => host.id).join('|'), [hosts])
  const listRef = useListMotion<HTMLTableSectionElement>(rowKeys)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const detailId = useId()
  const filtering = Boolean(query.trim()) || favoritesOnly || Boolean(activeGroup)
  const connectedCount = workspace.hosts.filter(host => connectedHostIds.has(host.id)).length
  const groupCount = new Set(workspace.hosts.map(host => host.group).filter(Boolean)).size

  function showAllHosts() {
    setFavoritesOnly(false)
    setGroup('')
  }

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
      <header className="collection-heading">
        <div>
          <h1>主机</h1>
          <div className="collection-summary">
            <span><Server size={14} />{workspace.hosts.length} 台主机</span>
            <span><Folder size={14} />{groupCount} 个分组</span>
            <span><Cable size={14} />{connectedCount} 台已连接</span>
          </div>
        </div>
        <div className="header-actions">
          {local && local.profiles.length > 0 && <div className="local-launcher">
            <Button title={local.profiles[0].label} onClick={() => local.open(local.profiles[0])}><Terminal size={16} />本地终端</Button>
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
          {quickConnect && <Button onClick={quickConnect}><TerminalSquare size={16} />快速连接</Button>}
          {(workspace.hosts.length > 0 || filtering) && <Button variant="primary" onClick={add}><Plus size={16} />添加主机</Button>}
        </div>
      </header>
      <div className="host-inventory">
        <div className="collection-tools">
          <div className="host-filters">
            <button aria-pressed={!favoritesOnly} onClick={showAllHosts}>全部主机</button>
            <button aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(true)}><Star size={14} />收藏</button>
          </div>
          <div className="collection-query">
            <div className="collection-group-filter">
              <select aria-label="按分组筛选" value={activeGroup} onChange={e => setGroup(e.target.value)}>
                <option value="">所有分组</option>
                {Array.from(groups, group => <option key={group} value={group}>{group}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </div>
            <div className="collection-search">
              <Search size={14} />
              <input type="search" id="collection-search" aria-label="搜索工作区主机" placeholder="搜索名称或地址" value={query} onChange={e => setQuery(e.target.value)} />
              <kbd>/</kbd>
            </div>
          </div>
        </div>
        <div className="host-table-wrapper">
          {hosts.length > 0 && <table className="host-table" aria-label="主机列表">
            <thead><tr>
              <th scope="col" aria-sort={sortByName ? 'ascending' : 'none'}><button onClick={() => setSortByName(previous => !previous)}>主机名称{sortByName ? <ArrowDown size={12} /> : <ArrowDownUp size={12} />}</button></th>
              <th scope="col" className="endpoint-cell">连接地址</th><th scope="col" className="group-cell">分组</th><th scope="col" className="state-cell">会话状态</th><th scope="col">操作</th>
            </tr></thead>
            <tbody ref={listRef}>
              {hosts.map(host => {
                const expanded = host.id === expandedId
                const online = connectedHostIds.has(host.id)
                return <Fragment key={host.id}>
                  <tr data-motion-key={host.id} data-menu-host={host.id} title="双击连接 · 右键查看操作" className={selected === host.id ? 'selected' : ''}
                    onClick={() => select(host.id)} onDoubleClick={() => connect(host)}>
                    <td>
                      <div className="host-identity">
                        <button className="host-name" aria-haspopup="menu" aria-description={online ? '已连接' : '未连接'} onClick={() => select(host.id)}>
                          <span className="host-symbol" aria-hidden="true"><Server size={17} /><i className={`status-dot ${online ? 'online' : ''}`} /></span>
                          <strong>{host.name}</strong>
                          {host.favorite && <Star size={10} className="star-filled" />}
                        </button>
                        {host.note && <span className="host-table-note">{host.note}</span>}
                        <span className="host-mobile-address">{host.username}@{host.address}:{host.port}</span>
                      </div>
                    </td>
                    <td className="endpoint-cell">
                      <span className="mono address">{host.address}</span>
                      <span className="host-user">{host.username} · {host.port}</span>
                    </td>
                    <td className="group-cell"><span className="group-tag">{groupName(host)}</span></td>
                    <td className="state-cell"><span className={`host-state ${online ? 'connected' : ''}`}>{online ? '已连接' : '未连接'}</span></td>
                    <td><div className="host-row-actions">
                      <button className="host-connect" aria-label={`连接 ${host.name}`} onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); connect(host) }}>
                        连接<ArrowUpRight size={14} />
                      </button>
                      <IconButton label={`${expanded ? '收起' : '展开'} ${host.name} 的详情`} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
                        onDoubleClick={event => event.stopPropagation()}
                        onClick={event => {
                          event.stopPropagation()
                          select(host.id)
                          setExpandedId(expanded ? null : host.id)
                        }}>
                        <ChevronDown size={15} />
                      </IconButton>
                    </div></td>
                  </tr>
                  {expanded && <tr className="host-detail-row" data-menu-host={host.id}>
                    <td colSpan={5}>
                      <HostDetails host={host} id={detailId} online={online} workspace={workspace} shell={shell} connect={connect} edit={edit}
                        favorite={favorite} remove={remove} notify={notify} />
                    </td>
                  </tr>}
                </Fragment>
              })}
            </tbody>
          </table>}
          {!hosts.length && (filtering ? <Empty icon={<Search size={24} />} title="没有找到主机" description="试试其他名称、地址或分组。"
            action={<Button onClick={() => { showAllHosts(); setQuery('') }}>清除筛选</Button>} /> :
            <div className="host-welcome">
              <div className="host-blueprint" aria-hidden="true">
                <div className="network-sketch">
                  <div className="network-terminal"><span /><Terminal size={32} strokeWidth={1.75} /></div>
                  <i className="network-line" />
                  <div className="network-server"><i /><i /><i /></div>
                </div>
              </div>
              <div className="host-welcome-copy">
                <h2>暂无主机</h2>
                <p>保存服务器地址和登录信息，即可从这里发起 SSH 连接。</p>
                <div className="welcome-actions">
                  <Button variant="primary" onClick={add}><Plus size={15} />添加第一台主机</Button>
                  {importConfig && <Button onClick={importConfig}><FileInput size={15} />导入 SSH 配置</Button>}
                </div>
              </div>
            </div>)}
        </div>
      </div>
    </div>
  </div>
}

type HostDetailsProps = Pick<CollectionProps, 'workspace' | 'shell' | 'connect' | 'edit' | 'remove' | 'favorite' | 'notify'> & {
  host: Host
  id: string
  online: boolean
}

function HostDetails({ host, id, online, workspace, shell, connect, edit, remove, favorite, notify }: HostDetailsProps) {
  function copyCommand() {
    void navigator.clipboard.writeText(formatSshCommand(host, shell))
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
