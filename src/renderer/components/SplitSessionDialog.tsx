import { useState } from 'react'
import { Columns2, Rows2 } from 'lucide-react'
import type { SplitEdge } from '../split-drop'
import { sessionEndpoint, sessionLabel, type Session } from '../types'
import { Button, Field, Modal } from './ui'
import './operations.css'

export type SplitPair = [string, string]
export const duplicatePane = 'new-session'

const statusLabel: Record<Session['status'], string> = {
  restored: '待连接',
  connected: '已连接',
  connecting: '连接中',
  closed: '已断开',
  error: '连接失败'
}
const edgeLabel: Record<SplitEdge, string> = { left: '左侧', right: '右侧', top: '上方', bottom: '下方' }

export function SplitSessionDialog({ sessions, anchors, pair, onChange, onConfirm, onClose }: {
  sessions: Session[]
  anchors?: string[]
  pair: SplitPair
  onChange: (pair: SplitPair) => void
  onConfirm: (edge: SplitEdge) => void
  onClose: () => void
}) {
  const selected = pair.map(id => sessions.find(session => session.id === id))
  const [edge, setEdge] = useState<SplitEdge>('right')
  const ready = selected[0] && (selected[1] || pair[1] === duplicatePane) && pair[0] !== pair[1]
  const names = [selected[0] ? sessionLabel(selected[0]) : '窗格 1', pair[1] === duplicatePane ? '新会话' : selected[1] ? sessionLabel(selected[1]) : '窗格 2']

  function choose(pane: 0 | 1, id: string) {
    const other = pane === 0 ? 1 : 0
    const next: SplitPair = [...pair]
    if (id && id === pair[other]) next[other] = pair[pane] === duplicatePane || (other === 0 && anchors && !anchors.includes(pair[pane])) ? '' : pair[pane]
    next[pane] = id
    onChange(next)
  }

  return <Modal title="选择分屏会话" subtitle="选择两个终端会话，并指定窗格 2 相对窗格 1 的位置。" wide onClose={onClose}>
    <form className="form-body split-dialog" onSubmit={event => { event.preventDefault(); if (ready) onConfirm(edge) }}>
      <div className="form-grid split-picker">
        {([0, 1] as const).map(pane => {
          const session = selected[pane]
          return <Field key={pane} label={`窗格 ${pane + 1}`}
            hint={session && sessionEndpoint(session)}>
            <select value={pair[pane]} autoFocus={pane === (pair[1] ? 0 : 1)}
              onChange={event => choose(pane, event.target.value)}>
              <option value="">选择会话…</option>
              {pane === 1 && <option value={duplicatePane}>{selected[0]?.host.local ? '新开相同的本地终端' : '在同一主机新开会话'}</option>}
              {sessions.map((item, index) => <option key={item.id} value={item.id} disabled={pane === 0 && anchors && !anchors.includes(item.id)}>
                {String(index + 1).padStart(2, '0')} · {sessionLabel(item)} · {statusLabel[item.status]}
              </option>)}
            </select>
          </Field>
        })}
      </div>
      <div className="field"><span className="field-label">窗格 2 的位置</span>
        <div className="split-edge-row">
          <div className="split-edges" role="group" aria-label="窗格 2 的位置">
            {(['left', 'right', 'top', 'bottom'] as const).map(side => <button key={side} type="button"
              aria-pressed={side === edge} onClick={() => setEdge(side)}>
              {side === 'left' || side === 'right' ? <Columns2 size={15} /> : <Rows2 size={15} />}
              {edgeLabel[side]}
            </button>)}
          </div>
          <div className="split-layout-preview" data-edge={edge} aria-hidden="true">
            <span className="split-preview-pane anchor"><b>1</b><small>{names[0]}</small></span>
            <span className="split-preview-pane incoming"><b>2</b><small>{names[1]}</small></span>
          </div>
        </div>
      </div>
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={!ready}><Columns2 size={15} />开始分屏</Button>
      </div>
    </form>
  </Modal>
}
