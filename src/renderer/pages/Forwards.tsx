import { useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { ArrowLeftRight, ArrowRight, Globe2, Plus, Radio, Square, Waypoints } from 'lucide-react'
import type { Forward } from '../../shared/api'
import type { ForwardInput } from '../../shared/schema'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Presence, Empty, Field, Modal, PageHeader } from '../components/ui'

const kinds = [
  { id: 'local' as const, label: '本地转发', hint: '把本机端口映射到服务器可访问的服务。' },
  { id: 'remote' as const, label: '远程转发', hint: '让服务器上的端口映射回本机服务。' },
  { id: 'dynamic' as const, label: '动态 SOCKS5', hint: '在本机建立 SOCKS5 代理，流量经 SSH 发出。' }
]
function route(forward: Forward): string {
  if (forward.kind === 'local') return `127.0.0.1:${forward.localPort} → ${forward.remoteHost}:${forward.remotePort}`
  if (forward.kind === 'remote') return `服务器 ${forward.bindAddress}:${forward.bindPort} → ${forward.targetHost}:${forward.targetPort}`
  return `127.0.0.1:${forward.localPort} → SOCKS5`
}
function kindLabel(forward: Forward): string {
  return forward.kind === 'local' ? '本地' : forward.kind === 'remote' ? '远程' : 'SOCKS5'
}

export function ForwardsPage({ session, sessions, forwards, setForwards, notify }: { session?: Session; sessions: Session[]; forwards: Forward[]; setForwards: Dispatch<SetStateAction<Forward[]>>; notify: Notify }) {
  const [adding, setAdding] = useState(false)
  const listRef = useListMotion<HTMLDivElement>(forwards.map(forward => forward.id).join('|'))
  return <div className="page forwards-page">
    <PageHeader title="端口转发" action={<Button variant="primary" onClick={() => setAdding(true)} disabled={session?.status !== 'connected'}><Plus size={15} />新建隧道</Button>} />
    {forwards.length ? <div className="forward-list" ref={listRef}>{forwards.map(forward => {
      const owner = sessions.find(item => item.id === forward.sessionId)
      return <div className="forward-row" key={forward.id} data-motion-key={forward.id}>
        <div className="forward-symbol">{forward.kind === 'dynamic' ? <Globe2 size={23} strokeWidth={1.2} /> : forward.kind === 'remote' ? <Radio size={23} strokeWidth={1.2} /> : <ArrowLeftRight size={23} strokeWidth={1.2} />}</div>
        <div>
          <div className="section-caption"><span className="live-indicator"><span className="status-dot online" />运行中 · {kindLabel(forward)}</span></div>
          <div className="forward-route"><code>{route(forward)}</code></div>
          <span className="muted small">{owner ? owner.host.name : '会话已关闭'}</span>
        </div>
        <Button onClick={async () => { try { await api.stopForward(forward.id); setForwards(current => current.filter(item => item.id !== forward.id)); notify('隧道已关闭') } catch (e) { notify(errorMessage(e), 'error') } }}><Square size={12} />停止</Button>
      </div>
    })}</div> : <Empty icon={<Waypoints size={35} strokeWidth={1} />} title="暂无端口转发" description={session?.status === 'connected' ? '为当前会话建立本地、远程或动态隧道。' : '连接主机后可创建隧道。'} />}
    <Presence>{adding && session && <ForwardForm session={session} onClose={() => setAdding(false)} onSave={forward => { setForwards(current => [...current, forward]); setAdding(false); notify('隧道已建立') }} />}</Presence>
  </div>
}

function ForwardForm({ session, onClose, onSave }: { session: Session; onClose: () => void; onSave: (forward: Forward) => void }) {
  const [kind, setKind] = useState<'local' | 'remote' | 'dynamic'>('local')
  const [localPort, setLocalPort] = useState(''), [remoteHost, setRemoteHost] = useState('127.0.0.1'), [remotePort, setRemotePort] = useState('')
  const [bindAddress, setBindAddress] = useState('127.0.0.1'), [bindPort, setBindPort] = useState(''), [targetHost, setTargetHost] = useState('127.0.0.1'), [targetPort, setTargetPort] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    const input: ForwardInput = kind === 'local'
      ? { kind: 'local', sessionId: session.id, localPort: Number(localPort), remoteHost, remotePort: Number(remotePort) }
      : kind === 'remote'
        ? { kind: 'remote', sessionId: session.id, bindAddress, bindPort: Number(bindPort), targetHost, targetPort: Number(targetPort) }
        : { kind: 'dynamic', sessionId: session.id, localPort: Number(localPort) }
    try { onSave(await api.startForward(input)) } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  const active = kinds.find(item => item.id === kind)!
  return <Modal title="新建隧道" subtitle={`使用 ${session.host.name}。${active.hint}关闭会话后隧道自动停止。`} onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      <div className="segmented forward-kinds">{kinds.map(item => <button type="button" key={item.id} aria-pressed={kind === item.id} className={kind === item.id ? 'active' : ''} onClick={() => setKind(item.id)}>{item.label}</button>)}</div>
      {kind === 'local' && <>
        <Field label="本机监听端口" hint="1024–65535，仅监听 127.0.0.1。"><input autoFocus type="number" required min={1024} max={65535} value={localPort} onChange={e => setLocalPort(e.target.value)} /></Field>
        <div className="form-grid">
          <Field label="目标地址" hint="从服务器视角可访问的地址。"><input required value={remoteHost} onChange={e => setRemoteHost(e.target.value)} /></Field>
          <Field label="目标端口"><input type="number" required min={1} max={65535} value={remotePort} onChange={e => setRemotePort(e.target.value)} /></Field>
        </div>
      </>}
      {kind === 'remote' && <>
        <div className="form-grid">
          <Field label="远端监听地址" hint="服务器上监听的地址；0.0.0.0 会暴露给服务器可访问的网络。"><input required value={bindAddress} onChange={e => setBindAddress(e.target.value)} /></Field>
          <Field label="远端监听端口"><input autoFocus type="number" required min={1} max={65535} value={bindPort} onChange={e => setBindPort(e.target.value)} /></Field>
        </div>
        <div className="form-grid">
          <Field label="本机目标地址" hint="本机可访问的服务地址。"><input required value={targetHost} onChange={e => setTargetHost(e.target.value)} /></Field>
          <Field label="本机目标端口"><input type="number" required min={1} max={65535} value={targetPort} onChange={e => setTargetPort(e.target.value)} /></Field>
        </div>
      </>}
      {kind === 'dynamic' && <Field label="本机 SOCKS5 端口" hint="1024–65535，仅监听 127.0.0.1。应用连接此端口后，流量经 SSH 服务器转发。"><input autoFocus type="number" required min={1024} max={65535} value={localPort} onChange={e => setLocalPort(e.target.value)} /></Field>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>建立隧道<ArrowRight size={14} /></Button></div>
    </form>
  </Modal>
}
