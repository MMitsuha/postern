import { RotateCw } from 'lucide-react'
import { sessionEndpoint, sessionLabel, type Session } from '../types'
import { Button } from './ui'
import { SplitDropTarget } from './SplitDropTarget'
import type { SplitEdge } from '../split-drop'
import './operations.css'

type Props = {
  session: Session; visible: boolean; order?: number; onFocus?: () => void; onReconnect: () => void
  draggedSessionId?: string | null; onSplitDrop?: (edge: SplitEdge) => void
}

export function RestoredPane({ session, visible, order, onFocus, onReconnect, draggedSessionId, onSplitDrop }: Props) {
  const { id, host, tool } = session
  const mode = tool === 'files' ? 'SFTP' : tool === 'forwards' ? '端口转发' : 'SSH'
  const endpoint = host.local ? '本地终端' : `${mode} · ${sessionEndpoint(session)}`
  return <section className="terminal-pane restored-pane" hidden={!visible} aria-label={`${sessionLabel(session)} 待连接`}
    style={{ order }} onPointerDown={onFocus} onFocusCapture={onFocus}>
    <div className="restore-content">
      <h3>{sessionLabel(session)}</h3>
      <p className="mono">{endpoint}</p>
      {!tool && host.startupCommand.trim() && <p className="restore-warning">连接后将执行启动命令 <code>{host.startupCommand}</code></p>}
      <Button variant="primary" onClick={onReconnect}><RotateCw size={15} />{host.local ? '启动终端' : '重新连接'}</Button>
    </div>
    {visible && draggedSessionId && onSplitDrop && <SplitDropTarget draggedSessionId={draggedSessionId} sameSession={draggedSessionId === id} onDrop={onSplitDrop} />}
  </section>
}
