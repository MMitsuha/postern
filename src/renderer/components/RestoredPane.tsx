import { ArrowLeftRight, FolderOpen, RotateCw, SquareTerminal } from 'lucide-react'
import type { Session } from '../types'
import { Button } from './ui'
import { SplitDropTarget } from './SplitDropTarget'
import type { SplitEdge } from '../split-drop'
import './operations.css'

type Props = {
  session: Session; visible: boolean; order?: number; onFocus?: () => void; onReconnect: () => void
  draggedSessionId?: string | null; onSplitDrop?: (edge: SplitEdge) => void
}

export function RestoredPane({ session: { id, host, tool }, visible, order, onFocus, onReconnect, draggedSessionId, onSplitDrop }: Props) {
  const Icon = tool === 'files' ? FolderOpen : tool === 'forwards' ? ArrowLeftRight : SquareTerminal
  const mode = host.local ? '本地终端' : tool === 'files' ? 'SFTP' : tool === 'forwards' ? '端口转发' : 'SSH'
  const endpoint = host.local ? host.local.label : `${host.username}@${host.address.includes(':') ? '[' + host.address + ']' : host.address}:${host.port}`
  return <section className="terminal-pane restored-pane" hidden={!visible} aria-label={`${host.name} 待连接`}
    style={{ order }} onPointerDown={onFocus} onFocusCapture={onFocus}>
    <div className="restore-content">
      <div className="restore-card">
        <div className="restore-icon"><Icon size={24} strokeWidth={1.7} /></div>
        <div className="restore-meta">
          <span className="restore-mode">{mode}</span>
          <span className="restore-state"><span className="status-dot" />待连接</span>
        </div>
        <h3>{host.name}</h3>
        <p className="mono restore-endpoint">{host.local ? '本地终端' : `${mode} · ${endpoint}`}</p>
        {!tool && host.startupCommand.trim() && <p className="restore-warning">连接后将执行启动命令：<code>{host.startupCommand}</code></p>}
        <Button variant="primary" onClick={onReconnect}><RotateCw size={15} />{host.local ? '启动终端' : '重新连接'}</Button>
        <p className="restore-hint">已恢复上次的会话布局，尚未建立连接。</p>
      </div>
    </div>
    {visible && draggedSessionId && onSplitDrop && <SplitDropTarget draggedSessionId={draggedSessionId} sameSession={draggedSessionId === id} onDrop={onSplitDrop} />}
  </section>
}
