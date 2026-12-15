import { useEffect, useRef, useState } from 'react'
import { Play, Radio, Square } from 'lucide-react'
import type { Snippet } from '../../shared/schema'
import type { SnippetResult } from '../../shared/api'
import { api, errorMessage } from '../api'
import type { Session } from '../types'
import { Button, Modal } from './ui'
import './operations.css'

type Props = { sessions: Session[]; onClose: () => void } & (
  { snippet: Snippet; sourceId?: never; onBroadcast?: never } |
  { snippet?: never; sourceId: string; onBroadcast: (ids: string[]) => void }
)
type Run = { requestId: string; session: Session; result?: SnippetResult; error?: string }

function resultLabel({ result, error }: Run) {
  if (error) return '失败'
  if (!result) return '执行中'
  if (result.cancelled) return '已取消'
  if (result.timedOut) return '已超时'
  return result.code === null ? '未返回退出码' : result.code === 0 ? '成功' : '退出码 ' + result.code
}

function Target({ session, index }: { session: Session; index: number }) {
  const { host } = session
  return <><span className="ops-number">{String(index + 1).padStart(2, '0')}</span>
    <span className="ops-host"><strong>{host.name}</strong>
      <small>{host.username}@{host.address.includes(':') ? '[' + host.address + ']' : host.address}:{host.port}</small>
    </span></>
}

export function OperationsDialog({ sessions, snippet, sourceId, onBroadcast, onClose }: Props) {
  const [selection, setSelection] = useState(() => sessions.filter(s => s.id === sourceId))
  const [reviewing, setReviewing] = useState(false)
  const [runs, setRuns] = useState<Run[]>([])
  const requests = useRef(new Map<string, string>())
  const terminals = sessions.filter(s => s.status === 'connected' && !s.tool && !s.host.local)
  const selected = new Set(selection.map(s => s.id))
  const valid = selection.every(item => terminals.some(s => s.id === item.id && s.attempt === item.attempt))
  const busy = runs.some(run => !run.result && !run.error)
  const multiple = selection.length > new Set(selection.map(s => s.host.id)).size

  function cancel() {
    for (const [id, requestId] of requests.current) {
      void api.cancelSnippet(id, requestId).catch(() => {})
    }
  }
  useEffect(() => () => cancel(), [])

  function execute() {
    if (!snippet || !valid || !selection.length || requests.current.size) return
    const tasks = selection.map(session => ({ session, requestId: crypto.randomUUID() }))
    setRuns(tasks)
    for (const { session, requestId } of tasks) {
      requests.current.set(session.id, requestId)
      function finish(update: Partial<Run>) {
        requests.current.delete(session.id)
        setRuns(current => current.map(run => run.requestId === requestId ? { ...run, ...update } : run))
      }
      void api.runSnippet({ sessionId: session.id, requestId, snippetId: snippet.id, command: snippet.command })
        .then(result => finish({ result }), error => finish({ error: errorMessage(error) || '执行失败。' }))
    }
  }
  const title = runs.length ? '执行结果' : snippet ? (reviewing ? '确认批量执行' : '批量执行') : '广播输入'
  const subtitle = snippet ? snippet.name : '按键将发送到所有勾选的终端。请勿在广播时输入密码或其他敏感内容。'
  return <Modal title={title} subtitle={subtitle} onClose={() => { if (!busy) onClose() }} wide>
    <div className="form-body ops-dialog">
      {runs.length > 0 ? <>
        <div role="status">已完成 {runs.filter(r => r.result || r.error).length} / {runs.length}</div>
        <div className="ops-results">{runs.map(run => <div key={run.requestId}>
          <div className="ops-row">
            <Target session={run.session} index={sessions.findIndex(s => s.id === run.session.id)} />
            <strong className={run.result?.code === 0 ? 'ops-ok' : ''}>{resultLabel(run)}</strong>
          </div>
          {(run.error || run.result?.output) && <pre className="code-block">{run.error || run.result?.output}</pre>}
          {run.result?.truncated && <small>仅显示前 64 KiB 输出。</small>}
        </div>)}</div>
        {runs.some(r => r.result?.cancelled || r.result?.timedOut) && <p className="field-hint">已关闭命令通道，远端进程可能仍在运行。</p>}
        <div className="modal-actions">{busy ? <Button onClick={cancel}><Square size={14} />取消执行</Button>
          : <Button variant="primary" onClick={onClose}>完成</Button>}</div>
      </> : <>
        {snippet && <pre className="code-block ops-command">{snippet.command}</pre>}
        <div className="ops-summary">
          <strong>已选择 {selection.length} 个终端</strong>
          {!reviewing && <Button variant="ghost" disabled={!terminals.length} onClick={() =>
            setSelection(valid && terminals.length === selection.length ? terminals.filter(s => s.id === sourceId) : terminals)}>
            {valid && terminals.length === selection.length && selection.length > (sourceId ? 1 : 0) ? '清除选择' : '全选'}
          </Button>}
        </div>
        <div className="ops-targets">
          {(reviewing ? selection : terminals).map(s => {
            const index = sessions.findIndex(item => item.id === s.id)
            return reviewing ? <div className="ops-row" key={s.id}><Target session={s} index={index} /></div>
              : <label className="ops-row" key={s.id}>
                <input type="checkbox" checked={selected.has(s.id)} disabled={sourceId === s.id}
                  onChange={e => setSelection(e.target.checked ? [...selection, s] : selection.filter(item => item.id !== s.id))} />
                <Target session={s} index={index} />
                {s.id === sourceId && <span className="tag">当前终端</span>}
              </label>
          })}
        </div>
        {terminals.length < (snippet ? 1 : 2) && <p className="field-hint">{snippet ? '暂无已连接的 SSH 终端。' : '广播需要至少两个已连接的 SSH 终端。'}</p>}
        {multiple && <p className="ops-warning">已选择同一主机的多个终端，每个终端都会收到一次。</p>}
        {reviewing && <p className="ops-warning">命令将在独立 SSH 通道中立即执行，不沿用终端的当前目录。每个命令限时 60 秒。</p>}
        {!valid && <p role="alert" className="form-error">所选连接已变化，请重新选择。</p>}
        <div className="modal-actions">
          {reviewing ? <>
            <Button onClick={() => { setReviewing(false); if (!valid) setSelection([]) }}>返回</Button>
            <Button variant="primary" disabled={!valid} onClick={execute}><Play size={14} />执行到 {selection.length} 个终端</Button>
          </> : <>
            <Button onClick={onClose}>取消</Button>
            {snippet ? <Button variant="primary" disabled={!valid || !selection.length || !snippet.command.trim()} onClick={() => setReviewing(true)}>核对目标</Button>
              : <Button variant="primary" disabled={!valid || selection.length < 2 || !selected.has(sourceId!)}
                onClick={() => onBroadcast!(selection.map(s => s.id))}><Radio size={15} />开启广播</Button>}
          </>}
        </div>
      </>}
    </div>
  </Modal>
}
