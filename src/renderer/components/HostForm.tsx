import { useState, type FormEvent } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { hostSchema, type Host, type Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'

export function HostForm({ host, workspace, onSave, onClose }: { host?: Host; workspace: Workspace; onSave: (workspace: Workspace) => void; onClose: () => void }) {
  const [form, setForm] = useState<Host>(host ? { ...host } : { id: crypto.randomUUID(), name: '', address: '', port: 22, username: 'root', group: '', identityId: '', note: '', favorite: false })
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [usernameEdited, setUsernameEdited] = useState(Boolean(host))
  function update<K extends keyof Host>(key: K, value: Host[K]) { setForm(f => ({ ...f, [key]: value })) }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { const parsed = hostSchema.parse(form); onSave(await api.saveHost(parsed)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={host ? '编辑主机' : '添加一台主机'} onClose={onClose}>
    <form onSubmit={save} className="form-body">
      <Field label="主机名称"><input autoFocus required maxLength={100} value={form.name} onChange={e => update('name', e.target.value)} /></Field>
      <div className="form-grid address-grid"><Field label="主机地址"><input required placeholder="域名或 IP 地址" value={form.address} onChange={e => update('address', e.target.value)} /></Field><Field label="端口"><input type="number" min={1} max={65535} required value={form.port} onChange={e => update('port', Number(e.target.value))} /></Field></div>
      <div className="form-grid"><Field label="用户名"><input required value={form.username} onChange={e => { setUsernameEdited(true); update('username', e.target.value) }} /></Field><Field label="分组"><input list="host-groups" value={form.group} onChange={e => update('group', e.target.value)} /><datalist id="host-groups">{[...new Set(workspace.hosts.map(h => h.group))].filter(Boolean).map(g => <option key={g} value={g} />)}</datalist></Field></div>
      <Field label="身份凭据"><select value={form.identityId} onChange={e => { const identityId = e.target.value, identity = workspace.identities.find(item => item.id === identityId); setForm(current => ({ ...current, identityId, username: !usernameEdited && identity?.username ? identity.username : current.username })) }}><option value="">连接时输入密码（不保存）</option>{workspace.identities.map(i => <option value={i.id} key={i.id}>{i.name} · {i.kind === 'key' ? 'SSH 密钥' : i.kind === 'agent' ? 'SSH Agent' : '密码'}</option>)}</select></Field>
      <Field label="备注（可选）"><textarea rows={2} value={form.note} onChange={e => update('note', e.target.value)} /></Field>
      <label className="check-label"><input type="checkbox" checked={form.favorite} onChange={e => update('favorite', e.target.checked)} />加入收藏</label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>保存主机<ArrowUpRight size={15} /></Button></div>
    </form>
  </Modal>
}
