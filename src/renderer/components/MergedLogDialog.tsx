import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, Trash2 } from 'lucide-react'
import { api } from '../api'
import { maxLogLines, MergedLog, type LogLine, type LogSource } from '../merged-log'
import { onOutputLock } from '../output-watch'
import { navigationLocked } from '../terminal-navigation'
import { sessionEndpoint, sessionLabel, type Session } from '../types'
import { Button, IconButton, Modal } from './ui'
import './merged-log.css'

type Source = LogSource & { attempt?: number; hostId: string }
const clock = new Intl.DateTimeFormat('zh-CN', {
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3
})

const Line = memo(function Line({ line }: { line: LogLine }) {
  const date = new Date(line.at)
  return <li>
    <time dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>{clock.format(date)}</time>
    <span title={`${line.source.label} · ${line.source.endpoint}`}>{line.source.label}</span>
    <code>{line.text}{line.truncated && <small>（此行已截断）</small>}</code>
  </li>
})

function choices(sessions: Session[], numbers: Map<string, number>): Source[] {
  return sessions.flatMap((session, index) => {
    const { id, host, status, tool, attempt } = session
    // A native PTY can report ready before its SSH subprocess authenticates.
    if (status !== 'connected' || tool || host.local || host.peripheral || host.team?.kind === 'room' || host.transport) return []
    const number = numbers.get(id) ?? numbers.size + index + 1
    return [{ id, hostId: host.id, attempt, endpoint: sessionEndpoint(session),
      label: String(number).padStart(2, '0') + ' · ' + sessionLabel(session) }]
  })
}

export function MergedLogDialog({ sessions, onClose }: { sessions: Session[]; onClose: () => void }) {
  const [numbers] = useState(() => new Map(sessions.map((s, index) => [s.id, index + 1])))
  const terminals = useMemo(() => choices(sessions, numbers), [sessions, numbers])
  const [selection, setSelection] = useState<Source[]>([])
  const [log] = useState(() => new MergedLog())
  const [lines, setLines] = useState<LogLine[]>([])
  const [query, setQuery] = useState('')
  const [paused, setPaused] = useState(false)
  const [closed, setClosed] = useState(false)
  const ended = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const output = useRef<HTMLOListElement>(null)
  const following = useRef(true)
  const active = useMemo(() => selection.filter(item => terminals.some(s =>
    s.id === item.id && s.attempt === item.attempt && s.hostId === item.hostId && s.endpoint === item.endpoint
  )), [selection, terminals])
  const visible = useMemo(() => {
    const search = query.trim().toLowerCase()
    if (!search) return lines
    return lines.filter(({ source, text }) => [source.label, source.endpoint, text].some(value => value.toLowerCase().includes(search)))
  }, [lines, query])

  const clear = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    log.clear()
    setLines([])
    following.current = true
  }, [log])
  const close = useCallback(() => {
    if (ended.current) return
    ended.current = true
    clear()
    setSelection([])
    setQuery('')
    setClosed(true)
    onClose()
  }, [clear, onClose])

  useLayoutEffect(() => {
    if (closed) return
    const off = api.onLock(state => { if (state.locked) close() })
    const unobserve = onOutputLock(close)
    return () => { off(); unobserve?.() }
  }, [closed, close])
  useLayoutEffect(() => () => {
    clearTimeout(timer.current)
    log.dispose()
  }, [log])
  useLayoutEffect(() => {
    if (active.length !== selection.length) setSelection(active)
    const sources = new Map((paused || closed ? [] : active).map(source => [source.id, source]))
    log.keep(new Set(sources.keys()))
    if (!sources.size) return
    const off = api.onSession(event => {
      const source = sources.get(event.sessionId)
      if (!source || ended.current || navigationLocked()) return
      if (event.type === 'closed' || event.type === 'error' || event.type === 'ready') {
        sources.delete(source.id)
        setSelection(items => items.filter(item => item.id !== source.id))
        return
      }
      if (event.type !== 'data' || !event.data) return
      log.append(source, event.data, Date.now())
      // Coalesce bursts without keeping a queue of raw output.
      timer.current ??= setTimeout(() => {
        timer.current = undefined
        setLines(log.lines)
      }, 80)
    })
    return () => { sources.clear(); off() }
  }, [log, active, selection.length, paused, closed])
  useLayoutEffect(() => {
    if (following.current && output.current) output.current.scrollTop = output.current.scrollHeight
  }, [visible])

  function togglePause() {
    clearTimeout(timer.current)
    timer.current = undefined
    setLines(log.lines)
    setPaused(!paused)
  }

  if (closed || navigationLocked()) return null
  return <Modal title="合并终端日志" wide onClose={close}
    subtitle={`勾选后按本机接收时间显示新输出。仅在内存中保留最近 ${maxLogLines} 行，关闭或锁定时清空。`}>
    <div className="form-body merged-log">
      {terminals.length ? <div className="merged-sources" role="group" aria-label="选择 SSH 终端">
        {terminals.map(source => <label key={source.id}>
          <input type="checkbox" checked={selection.some(item => item.id === source.id)}
            onChange={e => setSelection(e.target.checked ? [...selection, source] : selection.filter(s => s.id !== source.id))} />
          <strong>{source.label}</strong>
          <small>{source.endpoint}</small>
        </label>)}
      </div> : <p className="field-hint">暂无已连接的 SSH 终端。</p>}
      {(active.length > 0 || lines.length > 0) && <>
        <div className="merged-tools">
          <input type="search" maxLength={256} aria-label="筛选来源或内容" placeholder="筛选来源或内容" value={query}
            onChange={event => { following.current = true; setQuery(event.target.value) }} />
          <Button onClick={togglePause} disabled={!active.length}>
            {paused ? <><Play size={14} />继续接收</> : <><Pause size={14} />暂停接收</>}
          </Button>
          <IconButton label="清除日志" onClick={clear}><Trash2 size={15} /></IconButton>
        </div>
        {visible.length ? <ol aria-label="合并日志" ref={output} tabIndex={0} onScroll={event => {
          const el = event.currentTarget
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
        }}>
          {visible.map(line => <Line line={line} key={line.id} />)}
        </ol> : <p className="merged-empty">{lines.length ? '没有匹配的日志' : paused ? '已暂停接收' : '等待终端输出…'}</p>}
      </>}
      <div className="modal-actions">
        <span className="small" role="status">
          {!active.length ? '未选择终端' : paused ? '已暂停，期间的输出将跳过' : `正在接收 ${active.length} 个终端的输出`}
        </span>
        <Button onClick={close}>关闭</Button>
      </div>
    </div>
  </Modal>
}
