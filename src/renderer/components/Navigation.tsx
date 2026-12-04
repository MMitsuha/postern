import { ArrowLeftRight, FolderOpen, HardDrive, KeyRound, ScrollText, Server, Settings2 } from 'lucide-react'
import type { View } from '../types'
import { routeHref } from '../navigation'

const groups = [
  { label: '工作区', pages: [
    { id: 'workspace', label: '主机', icon: Server },
    { id: 'identities', label: '身份管理', icon: KeyRound },
    { id: 'snippets', label: '命令片段', icon: ScrollText },
    { id: 'files', label: 'SFTP 文件', icon: FolderOpen },
    { id: 'forwards', label: '端口转发', icon: ArrowLeftRight }
  ] },
  { label: '应用管理', pages: [
    { id: 'backup', label: '加密备份', icon: HardDrive },
    { id: 'settings', label: '偏好设置', icon: Settings2 }
  ] }
] as const

export function Navigation({ view, navigate }: { view: View; navigate: (view: View) => void }) {
  return <nav className="sidebar-navigation" aria-label="页面导航">
    {groups.map(group =>
      <div className="nav-group" role="group" aria-label={group.label} key={group.label}>
        <div className="nav-group-label" aria-hidden="true">{group.label}</div>
        {group.pages.map(({ id, label, icon: Icon }) =>
          <a key={id} href={routeHref(id)} className={`nav-link ${view === id ? 'active' : ''}`}
            aria-current={view === id ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate(id) }}>
            <Icon size={17} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span>
          </a>
        )}
      </div>
    )}
  </nav>
}
