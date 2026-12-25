import { useState, type FormEvent } from 'react'
import { Check, FolderTree, Network, Server, ShieldAlert } from 'lucide-react'
import { hostSchema, type Host, type Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'
import './collection.css'

function identityKind(kind: Workspace['identities'][number]['kind']) {
  return kind === 'key' ? 'SSH 密钥' : kind === 'agent' ? 'SSH Agent' : '密码'
}

export function HostForm({ host, workspace, onSave, onClose }: { host?: Host; workspace: Workspace; onSave: (workspace: Workspace) => void; onClose: () => void }) {
  const [approved, setApproved] = useState(false)
  const [original] = useState(() => host && { ...host })
  const [form, setForm] = useState<Host>(() => original ?? {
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
    try { const parsed = hostSchema.parse(form); if (original?.routeReview && approved) delete parsed.routeReview; onSave(await api.saveHost(parsed, original)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={host ? '编辑主机' : '添加一台主机'} subtitle={original ? `${original.username}@${original.address}:${original.port}` : '保存地址与登录方式，之后可一键发起 SSH 连接。'} onClose={onClose} wide>
    <form onSubmit={save} className="form-body host-editor">
      <section className="host-editor-section host-editor-primary" aria-label="连接信息">
        <h3><Server size={15} />连接信息</h3>
        <Field label="主机名称">
          <input autoFocus required maxLength={100} placeholder="例如：生产 Web 01" value={form.name} onChange={e => update('name', e.target.value)} />
        </Field>
        <div className="form-grid address-grid">
          <Field label="主机地址"><input required className="mono" placeholder="域名或 IP 地址" spellCheck={false} value={form.address} onChange={e => update('address', e.target.value)} /></Field>
          <Field label="端口"><input type="number" className="mono" min={1} max={65535} required value={form.port} onChange={e => update('port', Number(e.target.value))} /></Field>
        </div>
        <div className="form-grid">
          <Field label="用户名"><input required spellCheck={false} value={form.username} onChange={e => { setUsernameEdited(true); update('username', e.target.value) }} /></Field>
          <Field label="身份凭据">
            <select value={form.identityId} onChange={e => {
              const identityId = e.target.value
              const identity = workspace.identities.find(item => item.id === identityId)
              setForm(current => ({ ...current, identityId, username: !usernameEdited && identity?.username ? identity.username : current.username }))
            }}>
              <option value="">连接时输入密码（不保存）</option>
              {workspace.identities.map(identity => <option value={identity.id} key={identity.id}>{identity.name} · {identityKind(identity.kind)}</option>)}
            </select>
          </Field>
        </div>
      </section>
      <section className="host-editor-section" aria-label="主机整理">
        <h3><FolderTree size={15} />主机整理</h3>
        <div className="form-grid host-group-fields">
          <Field label="分组">
            <input list="host-groups" placeholder="未分组" value={form.group} onChange={e => update('group', e.target.value)} />
            <datalist id="host-groups">{[...new Set(workspace.hosts.map(entry => entry.group))].filter(Boolean).map(group => <option key={group} value={group} />)}</datalist>
          </Field>
          <label className="check-label"><input type="checkbox" checked={form.favorite} onChange={e => update('favorite', e.target.checked)} />加入收藏</label>
        </div>
        <Field label="备注（可选）"><textarea rows={2} maxLength={2000} value={form.note} onChange={e => update('note', e.target.value)} /></Field>
      </section>
      <section className="host-editor-section" aria-label="跳板与启动">
        <h3><Network size={15} />跳板与启动</h3>
        <Field label="跳板机" hint={jumpHosts.length ? '先连接跳板机，再连接目标主机。' : '添加其他主机后，可选择其中一台作为跳板。'}>
          <select value={form.proxyJumpId} onChange={e => { setApproved(false); update('proxyJumpId', e.target.value) }} disabled={!jumpHosts.length}>
            <option value="">直接连接</option>
            {jumpHosts.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.username}@{candidate.address}:{candidate.port}</option>)}
          </select>
        </Field>
        <label className="check-label"><input type="checkbox" checked={form.agentForward} onChange={e => update('agentForward', e.target.checked)} />启用 Agent 转发</label>
        <p className="field-hint agent-hint">允许远端使用本机 SSH Agent 进行身份验证。仅对信任的服务器启用。</p>
        <Field label="启动命令（可选）" hint="登录后执行一次。命令以明文保存在本机，请勿写入密码。">
          <textarea rows={2} className="mono" spellCheck={false} placeholder="例如：cd /srv/app" value={form.startupCommand} onChange={e => update('startupCommand', e.target.value)} />
        </Field>
      </section>
      {original?.routeReview && <div className="form-error route-review">
        <p><ShieldAlert size={14} aria-hidden="true" />原跳板路径已失效。请核对目标地址、跳板机和启动命令。</p>
        <label className="check-label"><input type="checkbox" required checked={approved} onChange={event => setApproved(event.target.checked)} />
          {form.proxyJumpId ? '确认使用所选跳板机' : '确认不使用跳板机，直接连接'}
        </label>
      </div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" busy={busy}><Check size={15} />保存主机</Button>
      </div>
    </form>
  </Modal>
}
