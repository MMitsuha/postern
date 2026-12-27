import { useState, type FormEvent } from 'react'
import type { Host } from '../../shared/schema'
import { sessionEndpoint } from '../types'
import { Button, Field, Modal } from './ui'

export function PasswordDialog({ host, onClose, onConnect }: { host: Host; onClose: () => void; onConnect: (password: string) => void }) {
  const [password, setPassword] = useState('')
  function submit(event: FormEvent) { event.preventDefault(); onConnect(password); setPassword('') }
  return <Modal title={`连接 ${host.name}`} subtitle={sessionEndpoint({ host })} onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      <Field label="本次连接密码" hint="密码不写入磁盘或备份。如需免密登录，可在「身份管理」中保存 SSH 密钥并关联此主机。">
        <input autoFocus type="password" autoComplete="off" required value={password} onChange={event => setPassword(event.target.value)} />
      </Field>
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary">连接主机</Button>
      </div>
    </form>
  </Modal>
}
