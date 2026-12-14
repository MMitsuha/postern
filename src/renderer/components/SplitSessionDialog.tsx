import { Columns2 } from 'lucide-react'
import type { Session } from '../types'
import { Button, Field, Modal } from './ui'

export type SplitPair = [string, string]

const statusLabel: Record<Session['status'], string> = {
  restored: '待连接',
  connected: '已连接',
  connecting: '连接中',
  closed: '已断开',
  error: '连接失败'
}

export function SplitSessionDialog({ sessions, pair, onChange, onConfirm, onClose }: {
  sessions: Session[]
  pair: SplitPair
  onChange: (pair: SplitPair) => void
  onConfirm: () => void
  onClose: () => void
}) {
  const selected = pair.map(id => sessions.find(session => session.id === id))
  const ready = selected.every(Boolean) && pair[0] !== pair[1]

  function choose(pane: 0 | 1, id: string) {
    const other = pane === 0 ? 1 : 0
    const next: SplitPair = [...pair]
    if (id && id === pair[other]) next[other] = pair[pane]
    next[pane] = id
    onChange(next)
  }

  return <Modal title="选择分屏会话" subtitle={sessions.length < 2
    ? '分屏需要两个会话。请先打开另一个 SSH 会话。'
    : '从已打开的 SSH 会话中，为两个窗格分别选择终端。'} wide onClose={onClose}>
    <form className="form-body" onSubmit={event => { event.preventDefault(); if (ready) onConfirm() }}>
      <div className="form-grid split-picker">
        {([0, 1] as const).map(pane => {
          const session = selected[pane]
          return <Field key={pane} label={`窗格 ${pane + 1}`}
            hint={session && `${session.host.username}@${session.host.address}:${session.host.port}`}>
            <select value={session?.id ?? ''} autoFocus={pane === (pair[1] ? 0 : 1)}
              onChange={event => choose(pane, event.target.value)}>
              <option value="">选择会话…</option>
              {sessions.map((item, index) => <option key={item.id} value={item.id}>
                {String(index + 1).padStart(2, '0')} · {item.host.name} · {statusLabel[item.status]}
              </option>)}
            </select>
          </Field>
        })}
      </div>
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={!ready}><Columns2 size={15} />开始分屏</Button>
      </div>
    </form>
  </Modal>
}
