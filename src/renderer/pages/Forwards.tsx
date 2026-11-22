import { useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { ArrowLeftRight, ArrowRight, Plus, Square, Waypoints } from 'lucide-react'
import type { Forward } from '../../shared/api'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Presence, Empty, Field, Modal, PageHeader } from '../components/ui'

export function ForwardsPage({ session, forwards, setForwards, notify }: { session?: Session; forwards: Forward[]; setForwards: Dispatch<SetStateAction<Forward[]>>; notify: Notify }) {
  const [adding, setAdding] = useState(false)
  const listRef = useListMotion<HTMLDivElement>(forwards.map(forward => forward.id).join('|'))
  return <div className="page"><PageHeader title="端口转发" action={<Button variant="primary" onClick={() => setAdding(true)} disabled={session?.status !== 'connected'}><Plus size={15} />新建隧道</Button>} />{forwards.length ? <div className="forward-list" ref={listRef}>{forwards.map(f => <div className="forward-row" key={f.id} data-motion-key={f.id}><div className="forward-symbol"><ArrowLeftRight size={23} strokeWidth={1.2} /></div><div><div className="section-caption"><span className="live-indicator"><span className="status-dot online" />运行中</span></div><div className="forward-route"><code>127.0.0.1:{f.localPort}</code><ArrowRight size={19} /><code>{f.remoteHost}:{f.remotePort}</code></div></div><Button onClick={async () => { try { await api.stopForward(f.id); setForwards(current => current.filter(x => x.id !== f.id)); notify('隧道已关闭') } catch (e) { notify(errorMessage(e), 'error') } }}><Square size={12} />停止</Button></div>)}</div> : <Empty icon={<Waypoints size={35} strokeWidth={1} />} title="暂无端口转发" description={session?.status === 'connected' ? undefined : '连接主机后可创建隧道。'} />}<Presence>{adding && session && <ForwardForm session={session} onClose={() => setAdding(false)} onSave={f => { setForwards(current => [...current, f]); setAdding(false); notify('隧道已建立') }} />}</Presence></div>
}
function ForwardForm({ session, onClose, onSave }: { session: Session; onClose: () => void; onSave: (f: Forward) => void }) {
  const [localPort, setLocalPort] = useState(''), [remoteHost, setRemoteHost] = useState('127.0.0.1'), [remotePort, setRemotePort] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); try { onSave(await api.startForward({ sessionId: session.id, localPort: Number(localPort), remoteHost, remotePort: Number(remotePort) })) } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) } }
  return <Modal title="新建本地隧道" subtitle={`使用 ${session.host.name}，关闭会话后隧道将停止。`} onClose={onClose}><form className="form-body" onSubmit={submit}><Field label="本机监听端口" hint="1024–65535，仅本机可访问。"><input autoFocus type="number" required min={1024} max={65535} value={localPort} onChange={e => setLocalPort(e.target.value)} /></Field><Field label="目标地址" hint="从 SSH 服务器的视角可访问的地址。"><input required value={remoteHost} onChange={e => setRemoteHost(e.target.value)} /></Field><Field label="目标端口"><input type="number" required min={1} max={65535} value={remotePort} onChange={e => setRemotePort(e.target.value)} /></Field>{error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>建立隧道<ArrowRight size={14} /></Button></div></form></Modal>
}
