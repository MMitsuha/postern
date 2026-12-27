import { useEffect, useMemo, useRef, useState } from 'react'
import { Play, Radio, Square } from 'lucide-react'
import type { Snippet } from '../../shared/schema'
import type { SnippetResult } from '../../shared/api'
import { api, errorMessage } from '../api'
import { distinctTargets } from '../broadcast'
import { sessionEndpoint, sessionLabel, type Session } from '../types'
import { Button, Modal } from './ui'
import './operations.css'

type Props = { sessions: Session[]; onClose: () => void } & (
  { snippet: Snippet; sourceId?: never; onBroadcast?: never } |
  { snippet?: never; sourceId: string; onBroadcast: (ids: string[]) => void }
)
type Run = { requestId: string; session: Session; index: number; result?: SnippetResult; error?: string }

function resultLabel({ result, error }: Run) {
  if (error) return '失败'
  if (!result) return '执行中'
  if (result.cancelled) return '已取消'
  if (result.timedOut) return '已超时'
  return result.code === null ? '未返回退出码' : result.code === 0 ? '成功' : '退出码 ' + result.code
}

function resultTone({ result, error }: Run) {
  if (error) return 'ops-fail'
  if (!result) return 'ops-pending'
  if (result.code !== 0 || result.cancelled || result.timedOut) return 'ops-fail'
  return result.truncated ? 'ops-clipped' : 'ops-ok'
}

const terminalNumber = (index: number) => String(index + 1).padStart(2, '0')

function Target({ session, index }: { session: Session; index: number }) {
  const gateways = session.route?.map(host => sessionEndpoint({ host })).join(' → ') ?? session.host.proxyJumpId
  return <><span className="ops-number">{terminalNumber(index)}</span>
    <span className="ops-host"><strong>{sessionLabel(session)}</strong>
      <small>{sessionEndpoint(session)}</small>
      {gateways && <small>经由 {gateways}</small>}
    </span></>
}

function groupResults(runs: Run[]) {
  const groups: Run[][] = []
  const byCode = new Map<number, Map<string, Run[]>>()
  for (const run of runs) {
    const { result } = run
    // Matching prefixes do not establish that two incomplete outputs agree.
    if (!result || run.error || result.truncated || result.timedOut || result.cancelled || result.code === null) {
      groups.push([run])
      continue
    }
    const outputs = byCode.get(result.code) ?? new Map<string, Run[]>()
    byCode.set(result.code, outputs)
    const match = outputs.get(result.output)
    if (match) match.push(run)
    else {
      const group = [run]
      outputs.set(result.output, group)
      groups.push(group)
    }
  }
  return groups
}

function Results({ runs, busy }: { runs: Run[]; busy: boolean }) {
  const [individual, setIndividual] = useState(false)
  const groups = useMemo(() => busy ? runs.map(run => [run]) : groupResults(runs), [runs, busy])
  const visible = individual ? runs.map(run => [run]) : groups
  return <>
    {groups.length < runs.length && <div className="segmented" role="group" aria-label="结果视图">
      <button className={!individual ? 'active' : ''} aria-pressed={!individual} onClick={() => setIndividual(false)}>按结果分组 · {groups.length} 组</button>
      <button className={individual ? 'active' : ''} aria-pressed={individual} onClick={() => setIndividual(true)}>逐台查看</button>
    </div>}
    <div className="ops-results">{visible.map(group => {
      const run = group[0]
      return <div key={run.requestId} className="ops-result">
        <div className="ops-row">
          {group.length === 1 ? <Target session={run.session} index={run.index} /> :
            <span className="ops-host">
              <strong>{group.length} 个终端</strong>
              <small>{group.map(member => terminalNumber(member.index) + ' · ' + sessionLabel(member.session)).join('、')}</small>
            </span>}
          <strong className={`ops-status ${resultTone(run)}`}>{resultLabel(run)}{run.result?.truncated && ' · 已截断'}</strong>
        </div>
        {(run.error || run.result?.output) && <pre className={`code-block${run.error ? ' ops-error-output' : ''}`}>{run.error || run.result?.output}</pre>}
        {run.result && !run.result.output && <small className="ops-note">无输出</small>}
        {run.result?.truncated && <small className="ops-note">仅显示前 64 KiB 输出。</small>}
      </div>
    })}</div>
  </>
}

function pasteSize(text: string) {
  let characters = 0, lines = 1, previous = ''
  for (const character of text) {
    characters++
    if (character === '\r' || (character === '\n' && previous !== '\r')) lines++
    previous = character
  }
  return `${lines} 行 · ${characters} 个字符 · ${new TextEncoder().encode(text).length} 字节`
}

export function PasteDialog({ text, source, targets, onConfirm, onClose }: {
  text: string; source: Session; targets?: Session[]; onConfirm: () => void; onClose: () => void
}) {
  const size = useMemo(() => pasteSize(text), [text])
  const recipients = targets ?? [source]
  const count = distinctTargets(recipients).length
  return <Modal title={targets ? `广播粘贴到 ${targets.length} 个终端？` : '粘贴多行内容？'}
    subtitle="终端可能立即执行粘贴内容中的命令，请先检查。" onClose={onClose} wide>
    <div className="form-body ops-dialog paste-dialog">
      <div className="ops-summary">
        <strong>{size}</strong>
        {/[\r\n]$/.test(text) && <span className="ops-warning">末尾含换行</span>}
      </div>
      <pre className="code-block paste-preview" aria-label="粘贴内容" tabIndex={0}>{text}</pre>
      {count < recipients.length && <p className="ops-warning">{recipients.length} 个终端可能只对应 {count} 个目标，每个终端都会收到一次。</p>}
      <ol className="ops-targets" aria-label="接收终端">
        {recipients.map((s, index) => <li key={s.id} className="ops-row">
          <Target session={s} index={index} />
          {targets && s.id === source.id && <span className="badge badge-accent">当前终端</span>}
        </li>)}
      </ol>
      <div className="modal-actions">
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={onConfirm}>粘贴</Button>
      </div>
    </div>
  </Modal>
}

export function OperationsDialog({ sessions, snippet, sourceId, onBroadcast, onClose }: Props) {
  const [selection, setSelection] = useState(() => sessions.filter(s => s.id === sourceId))
  const [perTerminal, setPerTerminal] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [runs, setRuns] = useState<Run[]>([])
  const requests = useRef(new Map<string, string>())
  const terminals = sessions.filter(s => s.status === 'connected' && !s.tool && !s.host.local)
  const selected = new Set(selection.map(s => s.id))
  const valid = selection.every(item => terminals.some(s => s.id === item.id && s.attempt === item.attempt))
  const busy = runs.some(run => !run.result && !run.error)
  const targets = distinctTargets(selection)
  const multiple = selection.length > targets.length
  const execution = perTerminal ? selection : targets

  function cancel() {
    for (const [id, requestId] of requests.current) {
      void api.cancelSnippet(id, requestId).catch(() => {})
    }
  }
  useEffect(() => () => cancel(), [])

  function execute() {
    if (!snippet || !valid || !selection.length || requests.current.size) return
    const tasks = execution.map(session => ({
      session, requestId: crypto.randomUUID(), index: sessions.findIndex(item => item.id === session.id)
    }))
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
  const finished = runs.filter(r => r.result || r.error).length
  return <Modal title={title} subtitle={subtitle} onClose={() => { if (!busy) onClose() }} wide>
    <div className={`form-body ops-dialog${snippet ? '' : ' broadcast-dialog'}`}>
      {runs.length > 0 ? <>
        <div className="ops-progress-head">
          <div role="status">已完成 {finished} / {runs.length}</div>
          <div className="ops-progress" aria-hidden="true"><span style={{ width: `${Math.round(100 * finished / runs.length)}%` }} /></div>
        </div>
        <Results runs={runs} busy={busy} />
        {runs.some(r => r.result?.cancelled || r.result?.timedOut) && <p className="field-hint">已关闭命令通道，远端进程可能仍在运行。</p>}
        <div className="modal-actions">{busy ? <Button onClick={cancel}><Square size={14} />取消执行</Button>
          : <Button variant="primary" onClick={onClose}>完成</Button>}</div>
      </> : <>
        {snippet && <pre className="code-block ops-command">{snippet.command}</pre>}
        <div className="ops-summary">
          <strong>已选择 {selection.length} 个终端 · {targets.length} 个目标</strong>
          {!reviewing && <Button variant="ghost" disabled={!terminals.length} onClick={() =>
            setSelection(valid && terminals.length === selection.length ? terminals.filter(s => s.id === sourceId) : terminals)}>
            {valid && terminals.length === selection.length && selection.length > (sourceId ? 1 : 0) ? '清除选择' : '全选'}
          </Button>}
        </div>
        <div className="ops-targets">
          {(reviewing ? execution : terminals).map(s => {
            const index = sessions.findIndex(item => item.id === s.id)
            return reviewing ? <div className="ops-row" key={s.id}><Target session={s} index={index} /></div>
              : <label className={`ops-row selectable${sourceId === s.id ? ' is-source' : ''}`} key={s.id}>
                <input type="checkbox" checked={selected.has(s.id)} disabled={sourceId === s.id}
                  onChange={e => setSelection(e.target.checked ? [...selection, s] : selection.filter(item => item.id !== s.id))} />
                <Target session={s} index={index} />
                {s.id === sourceId && <span className="badge badge-accent">当前终端</span>}
              </label>
          })}
        </div>
        {terminals.length < (snippet ? 1 : 2) && <p className="field-hint">{snippet ? '暂无已连接的 SSH 终端。' : '广播需要至少两个已连接的 SSH 终端。'}</p>}
        {multiple && <div className="ops-duplicates">
          <p className="ops-warning" role="status">多个终端可能连接到同一目标。{snippet
            ? `${perTerminal ? '同一目标将重复执行' : '每个目标使用最先选中的终端'}，共执行 ${execution.length} 次。`
            : '每个终端都会收到一次。'}</p>
          {snippet && <div className="segmented" role="group" aria-label="执行方式">
            <button className={!perTerminal ? 'active' : ''} aria-pressed={!perTerminal} onClick={() => setPerTerminal(false)}>每个目标执行一次</button>
            <button className={perTerminal ? 'active' : ''} aria-pressed={perTerminal} onClick={() => setPerTerminal(true)}>每个终端执行一次</button>
          </div>}
        </div>}
        {reviewing && <p className="ops-warning">命令将在独立 SSH 通道中立即执行，不沿用终端的当前目录。每个命令限时 60 秒。</p>}
        {!valid && <p role="alert" className="form-error">所选连接已变化，请重新选择。</p>}
        <div className="modal-actions">
          {reviewing ? <>
            <Button onClick={() => { setReviewing(false); if (!valid) setSelection([]) }}>返回</Button>
            <Button variant="primary" disabled={!valid} onClick={execute}><Play size={14} />执行到 {execution.length} 个终端</Button>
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
