import { useEffect, useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Copy, ListChecks, Pause, Play, RotateCcw, X } from 'lucide-react'
import type { TransferEvent } from '../../shared/api'
import type { Notify } from '../types'
import { api, errorMessage } from '../api'
import { IconButton, formatBytes } from '../components/ui'

const verbs = { upload: '上传', download: '下载', copy: '复制' }
const icons = { upload: ArrowUpFromLine, download: ArrowDownToLine, copy: Copy }

function active({ state }: TransferEvent) {
  return state === 'start' || state === 'progress' || state === 'paused'
}

function status(event: TransferEvent) {
  if (event.state === 'error') return event.error || '传输失败'
  if (event.state === 'cancelled') return '已取消'
  if (event.state === 'done') return '完成'
  return (event.state === 'paused' ? '已暂停 · ' : '') + formatBytes(event.transferred) + ' / ' + (event.total ? formatBytes(event.total) : '—')
}

export function TransferQueue({ sessionId, notify, onRetry }: { sessionId: string; notify: Notify; onRetry: (direction: TransferEvent['direction']) => void }) {
  const [transfers, setTransfers] = useState<TransferEvent[]>([])
  useEffect(() => {
    let mounted = true
    const unsubscribe = api.onTransfer(event => {
      if (event.sessionId !== sessionId) return
      setTransfers(current => {
        const index = current.findIndex(item => item.id === event.id)
        if (index < 0) return [event, ...current.filter((item, i) => i < 49 || active(item))]
        const next = [...current]
        next[index] = event
        return next
      })
    })
    void api.listTransfers(sessionId).then(history => {
      if (!mounted || !history.length) return
      // Live events can arrive before the snapshot; never roll their progress back.
      setTransfers(current => [...current, ...history.filter(item => !current.some(live => live.id === item.id))])
    }).catch(e => { if (mounted) notify(errorMessage(e), 'error') })
    return () => { mounted = false; unsubscribe() }
  }, [sessionId])

  function dismiss(id: string) { setTransfers(current => current.filter(item => item.id !== id)) }
  function discard(event: TransferEvent) {
    if (event.state === 'error') void api.cancelTransfer(event.id).catch(report)
    dismiss(event.id)
  }
  async function retry(event: TransferEvent) {
    // A retry consumes the previous ID, even when its replacement fails.
    try { await api.retryTransfer(event.id); onRetry(event.direction) }
    finally { dismiss(event.id) }
  }
  function report(e: unknown) { notify(errorMessage(e), 'error') }

  if (!transfers.length) return null
  const running = transfers.filter(active).length
  return <section className="transfer-list" aria-label="传输队列">
    <div className="file-queue-title">
      <ListChecks size={15} /><strong>传输队列</strong>
      <span className={`queue-counter ${running ? 'running' : ''}`}>{running} 项进行中</span>
      {transfers.some(item => !active(item)) && <button type="button" className="queue-clear" onClick={() => transfers.filter(item => !active(item)).forEach(discard)}>清除已结束</button>}
    </div>
    <div className="transfer-rows">{transfers.map(event => {
      const paused = event.state === 'paused'
      const percent = event.state === 'done' ? 100 : event.total ? Math.min(100, Math.round(event.transferred / event.total * 100)) : 0
      const Icon = icons[event.direction]
      return <div className={`transfer-row state-${event.state}`} key={event.id}>
        <span className="transfer-icon" aria-hidden="true"><Icon size={14} /></span>
        <div className="transfer-name"><strong title={event.name}>{verbs[event.direction]} {event.name}</strong><span>{status(event)}</span></div>
        <div className="transfer-meter">
          <div className="transfer-progress"><span style={{ width: percent + '%' }} className={event.state} /></div>
          <span className="transfer-percent">{percent}%</span>
        </div>
        <div className="file-queue-actions">
          {active(event) ? <>
            <IconButton label={(paused ? '继续 ' : '暂停 ') + event.name} onClick={() => void api.pauseTransfer(event.id, !paused).catch(report)}>
              {paused ? <Play size={14} /> : <Pause size={14} />}
            </IconButton>
            <IconButton label={'取消 ' + event.name} onClick={() => void api.cancelTransfer(event.id).catch(report)}><X size={14} /></IconButton>
          </> : <>
            {event.state === 'error' && <IconButton label={'重试 ' + event.name} onClick={() => void retry(event).catch(report)}><RotateCcw size={14} /></IconButton>}
            <IconButton label="从列表移除" onClick={() => discard(event)}><X size={14} /></IconButton>
          </>}
        </div>
      </div>
    })}</div>
  </section>
}
