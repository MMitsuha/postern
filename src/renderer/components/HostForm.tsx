import { useState, type FormEvent } from 'react'
import { ArrowUpRight, Network, ShieldCheck } from 'lucide-react'
import { hostSchema, type Host, type Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'

export function HostForm({ host, workspace, onSave, onClose }: { host?: Host; workspace: Workspace; onSave: (workspace: Workspace) => void; onClose: () => void }) {
  const [form, setForm] = useState<Host>(host ? { ...host } : {
    id: crypto.randomUUID(), name: '', address: '', port: 22, username: 'root', group: '', identityId: '', note: '', favorite: false,
    proxyJumpId: '', startupCommand: '', agentForward: false
  })
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [usernameEdited, setUsernameEdited] = useState(Boolean(host))
  function update<K extends keyof Host>(key: K, value: Host[K]) { setForm(current => ({ ...current, [key]: value })) }
  // A host cannot be its own jump host, directly or through a chain.
  function wouldLoop(candidateId: string): boolean {
    const byId = new Map(workspace.hosts.map(entry => [entry.id, entry]))
    byId.set(form.id, form)
    const seen = new Set<string>()
    let cursor: Host | undefined = byId.get(candidateId)
    while (cursor) {
      if (cursor.id === form.id || seen.has(cursor.id)) return cursor.id === form.id
      seen.add(cursor.id)
      cursor = cursor.proxyJumpId ? byId.get(cursor.proxyJumpId) : undefined
    }
    return false
  }
  const jumpHosts = workspace.hosts.filter(candidate => candidate.id !== form.id && !wouldLoop(candidate.id))
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { const parsed = hostSchema.parse(form); onSave(await api.saveHost(parsed)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={host ? '编辑主机' : '添加一台主机'} subtitle="保存后即可通过 SSH 连接。" onClose={onClose} wide>
    <form onSubmit={save} className="form-body">
      <Field label="主机名称"><input autoFocus required maxLength={100} value={form.name} onChange={e => update('name', e.target.value)} /></Field>
      <div className="form-grid address-grid"><Field label="主机地址"><input required placeholder="域名或 IP 地址" value={form.address} onChange={e => update('address', e.target.value)} /></Field><Field label="端口"><input type="number" min={1} max={65535} required value={form.port} onChange={e => update('port', Number(e.target.value))} /></Field></div>
      <div className="form-grid"><Field label="用户名"><input required value={form.username} onChange={e => { setUsernameEdited(true); update('username', e.target.value) }} /></Field><Field label="分组"><input list="host-groups" value={form.group} onChange={e => update('group', e.target.value)} /><datalist id="host-groups">{[...new Set(workspace.hosts.map(entry => entry.group))].filter(Boolean).map(group => <option key={group} value={group} />)}</datalist></Field></div>
      <Field label="身份凭据"><select value={form.identityId} onChange={e => { const identityId = e.target.value, identity = workspace.identities.find(item => item.id === identityId); setForm(current => ({ ...current, identityId, username: !usernameEdited && identity?.username ? identity.username : current.username })) }}><option value="">连接时输入密码（不保存）</option>{workspace.identities.map(identity => <option value={identity.id} key={identity.id}>{identity.name} · {identity.kind === 'key' ? 'SSH 密钥' : identity.kind === 'agent' ? 'SSH Agent' : '密码'}</option>)}</select></Field>
      <section className="form-subsection">
        <div className="section-caption"><span><Network size={13} />跳板与启动</span></div>
        <div className="form-grid">
          <Field label="跳板机" hint={jumpHosts.length ? '先连接跳板机，再建立到主机的 SSH 通道。' : '暂无其他主机可用作跳板。'}>
            <select value={form.proxyJumpId} onChange={e => update('proxyJumpId', e.target.value)} disabled={!jumpHosts.length}>
              <option value="">直接连接</option>
              {jumpHosts.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.username}@{candidate.address}:{candidate.port}</option>)}
            </select>
          </Field>
          <Field label="Agent 转发" hint="把本机 SSH Agent 转发到远端；仅在本机使用安全 agent 时开启。">
            <label className="inline-check"><input type="checkbox" aria-label="启用 Agent 转发" checked={form.agentForward} onChange={e => update('agentForward', e.target.checked)} /><ShieldCheck size={14} />启用</label>
          </Field>
        </div>
        <Field label="启动命令（可选）" hint="登录成功后发送一次。命令会以明文保存在本机工作区，请勿写入密码。"><textarea rows={2} className="mono" placeholder="例如：cd /srv/app && exec bash -l" value={form.startupCommand} onChange={e => update('startupCommand', e.target.value)} /></Field>
      </section>
      <Field label="备注（可选）"><textarea rows={2} maxLength={2000} value={form.note} onChange={e => update('note', e.target.value)} /></Field>
      <label className="check-label"><input type="checkbox" checked={form.favorite} onChange={e => update('favorite', e.target.checked)} />加入收藏</label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>保存主机<ArrowUpRight size={15} /></Button></div>
    </form>
  </Modal>
}
