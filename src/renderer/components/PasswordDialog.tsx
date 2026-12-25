import { useState, type FormEvent } from 'react'
import { ArrowUpRight, Server, ShieldCheck } from 'lucide-react'
import type { Host } from '../../shared/schema'
import { Button, Field, Modal } from './ui'
import './collection.css'

export function PasswordDialog({ host, onClose, onConnect }: { host: Host; onClose: () => void; onConnect: (password: string) => void }) {
  const [password, setPassword] = useState('')
  function submit(event: FormEvent) { event.preventDefault(); onConnect(password); setPassword('') }
  return <Modal title={`连接 ${host.name}`} subtitle={`${host.username}@${host.address}:${host.port}`} onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      <div className="dialog-endpoint">
        <span className="dialog-endpoint-icon" aria-hidden="true"><Server size={16} /></span>
        <div><strong>{host.name}</strong><span>{host.username}@{host.address}:{host.port}</span></div>
      </div>
      <Field label="本次连接密码" hint="此密码仅用于本次连接，不写入磁盘或备份。">
        <input autoFocus type="password" autoComplete="off" required value={password} onChange={event => setPassword(event.target.value)} />
      </Field>
      <p className="dialog-note"><ShieldCheck size={13} aria-hidden="true" />如需免密登录，可在“身份管理”中保存 SSH 密钥并关联到此主机。</p>
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary">连接主机<ArrowUpRight size={15} /></Button>
      </div>
    </form>
  </Modal>
}
