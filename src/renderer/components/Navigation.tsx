import { ArrowLeftRight, FolderOpen, HardDrive, KeyRound, ScrollText, Server, Settings2 } from 'lucide-react'
import type { View } from '../types'
import { routeHref } from '../navigation'

const pages = [
  { id: 'workspace', label: '主机', icon: Server },
  { id: 'identities', label: '身份管理', icon: KeyRound },
  { id: 'snippets', label: '命令片段', icon: ScrollText },
  { id: 'files', label: 'SFTP 文件', icon: FolderOpen },
  { id: 'forwards', label: '端口转发', icon: ArrowLeftRight },
  { id: 'backup', label: '加密备份', icon: HardDrive },
  { id: 'settings', label: '偏好设置', icon: Settings2 }
] as const

export function Navigation({ view, navigate }: { view: View; navigate: (view: View) => void }) {
  return <nav className="sidebar-navigation" aria-label="页面导航">
    {pages.map(({ id, label, icon: Icon }) =>
      <a key={id} href={routeHref(id)} className={`nav-link ${view === id ? 'active' : ''}`}
        aria-current={view === id ? 'page' : undefined}
        onClick={event => { event.preventDefault(); navigate(id) }}>
        <Icon size={15} strokeWidth={1.6} /><span>{label}</span>
      </a>
    )}
  </nav>
}
