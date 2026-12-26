import { useEffect, useState, useSyncExternalStore } from 'react'
import { maxWatchPattern, onOutputLock, type OutputWatcher, type WatchKind } from '../output-watch'
import { Button, Field, Modal } from './ui'
import './output-watch.css'

type Props = { watcher: OutputWatcher; running: boolean; onClose: () => void; initialText?: string }

export function OutputWatch({ watcher, running, onClose, initialText }: Props) {
  const state = useSyncExternalStore(watcher.subscribe, () => watcher.snapshot)
  const { rule } = state
  // A terminal selection is always a literal draft. It never inherits an
  // existing rule's regex mode or starts monitoring by itself.
  const selected = initialText?.slice(0, maxWatchPattern).split(/[\r\n\u2028\u2029]/, 1)[0]
    .replace(/[\p{Cc}\p{Cf}]|[\uD800-\uDBFF]$/gu, '').trim()
  const [kind, setKind] = useState<WatchKind>(selected ? 'keyword' : rule?.kind ?? 'keyword')
  const [pattern, setPattern] = useState(selected || (rule && 'pattern' in rule ? rule.pattern : ''))
  const [seconds, setSeconds] = useState(rule && 'seconds' in rule ? String(rule.seconds) : '30')
  const [currentOnly, setCurrentOnly] = useState(rule ? !!rule.currentOnly : running)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState(state.error)
  const expired = currentOnly && !running
  const message = expired ? '当前命令已结束。取消勾选后可监视本次会话。' : error

  useEffect(() => onOutputLock(onClose), [onClose])
  useEffect(() => setError(state.error), [state.error])
  useEffect(() => {
    if (!waiting || state.checking) return
    setWaiting(false)
    if (state.rule) onClose()
  }, [waiting, state, onClose])

  function close() {
    if (waiting) {
      setWaiting(false)
      watcher.clear()
    }
    onClose()
  }

  function start() {
    if (expired || waiting) return
    const problem = watcher.start(kind === 'keyword' || kind === 'regex'
      ? { kind, pattern, currentOnly } : { kind, seconds: Number(seconds), currentOnly })
    setError(problem)
    if (problem) return
    if (kind === 'regex') setWaiting(true)
    else onClose()
  }

  return <Modal title="输出提醒" subtitle="仅在本次会话提醒一次。清屏、断开连接或锁定后取消。" onClose={close}>
    <form className="form-body output-watch" noValidate onChange={() => setError(undefined)}
      onSubmit={event => { event.preventDefault(); start() }}>
      <Field label="提醒条件">
        <select value={kind} disabled={waiting} onChange={e => setKind(e.target.value as WatchKind)}>
          <option value="keyword">出现关键词</option>
          <option value="regex">匹配正则表达式</option>
          <option value="quiet">持续无输出</option>
          <option value="resume">静默后恢复输出</option>
        </select>
      </Field>
      {kind === 'keyword' || kind === 'regex'
        ? <Field label={kind === 'keyword' ? '关键词' : '正则表达式'}
            hint={kind === 'keyword' ? '区分大小写，最多 128 个字符。' : '区分大小写，无需加斜杠。匹配超时或输出过快时自动停止。'}>
            <input className="watch-pattern" autoFocus autoComplete="off" spellCheck={false} value={pattern}
              maxLength={maxWatchPattern} disabled={waiting} onChange={e => setPattern(e.target.value)} />
          </Field>
        : <Field label="静默时长（秒）" hint={kind === 'quiet' ? '连续这段时间没有输出时提醒。' : '静默达到设定时长后，首次收到输出时提醒。'}>
            <input type="number" min={1} max={86400} step={1} value={seconds} onChange={e => setSeconds(e.target.value)} />
          </Field>}
      {(running || currentOnly) && <label className="check-label">
        <input type="checkbox" checked={currentOnly} disabled={waiting} onChange={e => setCurrentOnly(e.target.checked)} />
        仅监视当前命令
      </label>}
      {message && <div role="alert" className="form-error">{message}</div>}
      <div className="modal-actions">
        {rule && !waiting && <Button className="watch-stop" type="button" variant="ghost"
          onClick={() => { watcher.clear(); onClose() }}>停止提醒</Button>}
        <Button type="button" onClick={close}>取消</Button>
        <Button type="submit" variant="primary" busy={waiting} disabled={expired}>
          {waiting ? '检查中' : rule ? '替换提醒' : '开启提醒'}
        </Button>
      </div>
    </form>
  </Modal>
}
