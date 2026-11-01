import { ArrowLeft, ArrowRight, ArrowLeftRight, FolderOpen, HardDrive, KeyRound, PanelLeftClose, PanelLeftOpen, ScrollText, Server, Settings2 } from 'lucide-react'
import type { View } from '../types'
import { routeHref } from '../navigation'
import { IconButton } from './ui'

const primary = [
  { id: 'workspace', label: '主机', icon: Server },
  { id: 'identities', label: '身份管理', icon: KeyRound },
  { id: 'snippets', label: '命令片段', icon: ScrollText },
  { id: 'files', label: 'SFTP 文件', icon: FolderOpen },
  { id: 'forwards', label: '端口转发', icon: ArrowLeftRight }
] as const
const secondary = [
  { id: 'backup', label: '加密备份', icon: HardDrive },
  { id: 'settings', label: '偏好设置', icon: Settings2 }
] as const

export function Navigation({ view, navigate, back, forward, canBack, canForward, sidebarOpen, toggleSidebar }: {
  view: View; navigate: (view: View) => void; back: () => void; forward: () => void
  canBack: boolean; canForward: boolean; sidebarOpen: boolean; toggleSidebar: () => void
}) {
  const link = ({ id, label, icon: Icon }: (typeof primary)[number] | (typeof secondary)[number]) =>
    <a key={id} href={routeHref(id)} className={`nav-link ${view === id ? 'active' : ''}`} aria-current={view === id ? 'page' : undefined}
      onClick={event => { event.preventDefault(); navigate(id) }}><Icon size={18} strokeWidth={1.5} /><span>{label}</span></a>
  return <nav className="tool-rail" aria-label="页面导航">
    <div className="rail-main">
      <div className="navigation-history"><IconButton label="后退" disabled={!canBack} onClick={back}><ArrowLeft size={16} /></IconButton><IconButton label="前进" disabled={!canForward} onClick={forward}><ArrowRight size={16} /></IconButton></div>
      {primary.map(link)}
    </div>
    <div className="rail-bottom">{secondary.map(link)}<div className="rail-rule" /><button className="nav-link sidebar-toggle" aria-controls="host-sidebar" aria-expanded={sidebarOpen} onClick={toggleSidebar}>{sidebarOpen ? <PanelLeftClose size={18} strokeWidth={1.5} /> : <PanelLeftOpen size={18} strokeWidth={1.5} />}<span>{sidebarOpen ? '收起侧栏' : '展开侧栏'}</span></button></div>
  </nav>
}
