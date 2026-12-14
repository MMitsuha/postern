import { useState, type FormEvent } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { parseQuickAddress } from '../../shared/quick-connect'
import { quickTargetSchema, type Identity, type QuickTarget } from '../../shared/schema'
import { Button, Field, Modal } from './ui'

type Props = {
  identities: Identity[]
  onConnect: (target: QuickTarget, password?: string) => void
  onClose: () => void
}

export function QuickConnect({ identities, onConnect, onClose }: Props) {
  const [address, setAddress] = useState('')
  const [username, setUsername] = useState<string>()
  const [port, setPort] = useState('22')
  const [identityId, setIdentityId] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const identity = identities.find(item => item.id === identityId)
  let parsed: ReturnType<typeof parseQuickAddress> | undefined
  let addressError = ''
  try { parsed = parseQuickAddress(address) }
  catch (e) { addressError = e instanceof Error ? e.message : '连接地址无效。' }
  const user = parsed?.username ?? username ?? (identity?.username || 'root')

  function unpack() {
    if (!parsed) { setError(addressError); return }
    setAddress(parsed.address)
    if (parsed.username) setUsername(parsed.username)
    if (parsed.port) setPort(String(parsed.port))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!parsed) { setError(addressError); return }
    if (identityId && !identity) { setError('身份凭据已移除，请重新选择。'); return }
    const target = quickTargetSchema.safeParse({
      address: parsed.address, username: user, port: parsed.port ?? Number(port), identityId
    })
    if (!target.success) { setError('请检查用户名和端口。'); return }
    onConnect(target.data, identityId ? undefined : password)
    setPassword('')
  }

  return <Modal title="快速连接" subtitle="临时 SSH 会话，不保存主机和本次密码。" onClose={onClose}>
    <form className="form-body" onSubmit={submit} onChange={() => setError('')}>
      <Field label="连接地址">
        <input autoFocus required className="mono" placeholder="user@host:22" value={address}
          maxLength={512} autoComplete="off" spellCheck={false}
          onChange={event => setAddress(event.target.value)} onBlur={() => { if (address.trim()) unpack() }} />
      </Field>
      <div className="form-grid address-grid">
        <Field label="用户名"><input required maxLength={100} autoComplete="off" value={user} onChange={event => setUsername(event.target.value)} /></Field>
        <Field label="端口"><input className="mono" type="number" required min={1} max={65535} value={parsed?.port ?? port} onChange={event => setPort(event.target.value)} /></Field>
      </div>
      {!!identities.length && <Field label="身份凭据">
        <select value={identityId} onChange={event => { setIdentityId(event.target.value); setPassword('') }}>
          <option value="">临时密码</option>
          {identities.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind === 'key' ? 'SSH 密钥' : item.kind === 'agent' ? 'SSH Agent' : '密码'}</option>)}
        </select>
      </Field>}
      {!identityId && <Field label="本次连接密码">
        <input type="password" required maxLength={10000} autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} />
      </Field>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary">连接<ArrowUpRight size={15} /></Button>
      </div>
    </form>
  </Modal>
}
