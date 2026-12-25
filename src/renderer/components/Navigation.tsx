import { ArrowLeftRight, FolderOpen, HardDrive, KeyRound, ScrollText, Server, Settings2 } from 'lucide-react'
import type { View } from '../types'
import { routeHref } from '../navigation'

export type NavigationCounts = Partial<Record<'hosts' | 'identities' | 'snippets' | 'forwards', number>>

const groups = [
  { label: '工作区', pages: [
    { id: 'workspace', label: '主机', icon: Server, count: 'hosts' },
    { id: 'identities', label: '身份管理', icon: KeyRound, count: 'identities' },
    { id: 'snippets', label: '命令片段', icon: ScrollText, count: 'snippets' },
    { id: 'files', label: 'SFTP 文件', icon: FolderOpen },
    { id: 'forwards', label: '端口转发', icon: ArrowLeftRight, count: 'forwards' }
  ] },
  { label: '应用管理', pages: [
    { id: 'backup', label: '加密备份', icon: HardDrive },
    { id: 'settings', label: '偏好设置', icon: Settings2 }
  ] }
] as const

export function Navigation({ view, navigate, counts }: { view: View; navigate: (view: View) => void; counts?: NavigationCounts }) {
  return <nav className="sidebar-navigation" aria-label="页面导航">
    {groups.map(group =>
      <div className="nav-group" role="group" aria-label={group.label} key={group.label}>
        <div className="nav-group-label" aria-hidden="true">{group.label}</div>
        {group.pages.map(page => {
          const { id, label, icon: Icon } = page
          const count = 'count' in page ? counts?.[page.count] : undefined
          const live = id === 'forwards' && !!count
          return <a key={id} href={routeHref(id)} className={`nav-link ${view === id ? 'active' : ''}`}
            aria-current={view === id ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate(id) }}>
            <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">{label}</span>
            {count !== undefined && count > 0 && <span className={`nav-count ${live ? 'live' : ''}`} aria-hidden="true">
              {live && <i className="nav-count-dot" />}{count > 999 ? '999+' : count}
            </span>}
          </a>
        })}
      </div>
    )}
  </nav>
}
