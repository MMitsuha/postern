import { useState, type FormEvent } from 'react'
import { Check, Network } from 'lucide-react'
import { groupPaths, defaultsFor, inheritHost } from '../../shared/groups'
import { groupFields, hostSchema, type Host, type Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'

export function HostForm({ host, workspace, onSave, onClose }: { host?: Host; workspace: Workspace; onSave: (workspace: Workspace) => void; onClose: () => void }) {
  const [approved, setApproved] = useState(false)
  const [original] = useState(() => host && { ...host })
  const [draft, setForm] = useState<Host>(() => original ?? {
    id: crypto.randomUUID(), name: '', address: '', port: 22, username: 'root', group: '', identityId: '', note: '', favorite: false,
    proxyJumpId: '', startupCommand: '', agentForward: false
  })
  const form = inheritHost(draft, workspace.groups)
  const [tags, setTags] = useState(host?.tags?.join(', ') ?? '')
  const defaults = defaultsFor(form.group, workspace.groups)
  const labels = { port: '端口', username: '用户名', proxyJumpId: '跳板机', identityId: '身份' }
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [usernameEdited, setUsernameEdited] = useState(Boolean(host))
  function update<K extends keyof Host>(key: K, value: Host[K]) {
    setForm(current => {
      const next = { ...current, [key]: value }
      if (key === 'transport' && value) {
        delete next.proxy
        delete next.retryNetwork
      }
      if (key === 'group' && !original) {
        const available = defaultsFor(next.group, workspace.groups)
        next.inherit = groupFields.filter(k => available[k] !== undefined)
        if (!next.inherit.length) delete next.inherit
      }
      return next
    })
  }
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
    if ((form.proxy && (form.proxyJumpId || form.transport)) || (form.transport && (form.proxyJumpId || form.agentForward || form.startupCommand.trim()))) {
      setBusy(false); setError('代理仅可配置在第一跳。专用终端请清除代理、跳板、Agent 转发和启动命令。'); return
    }
    try { const parsed = hostSchema.parse({ ...form, ...((tags || original?.tags) && { tags: [...new Set(tags.split(/[,，\s]+/).filter(Boolean))] }) }); if (original?.routeReview && approved) delete parsed.routeReview; onSave(await api.saveHost(parsed, original)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={host ? '编辑主机' : '添加一台主机'} onClose={onClose} wide>
    <form onSubmit={save} className="form-body host-editor">
      <Field label="主机名称">
        <input autoFocus required maxLength={100} value={form.name} onChange={e => update('name', e.target.value)} />
      </Field>
      <div className="form-grid address-grid">
        <Field label="主机地址"><input required className="mono" placeholder="域名或 IP 地址" value={form.address} onChange={e => update('address', e.target.value)} /></Field>
        <Field label="端口"><input disabled={form.inherit?.includes('port')} type="number" className="mono" min={1} max={65535} required value={form.port} onChange={e => update('port', Number(e.target.value))} /></Field>
      </div>
      <div className="form-grid">
        <Field label="用户名"><input disabled={form.inherit?.includes('username')} required value={form.username} onChange={e => { setUsernameEdited(true); update('username', e.target.value) }} /></Field>
        <Field label="身份凭据">
          <select disabled={form.inherit?.includes('identityId')} value={form.identityId} onChange={e => {
            const identityId = e.target.value
            const identity = workspace.identities.find(item => item.id === identityId)
            setForm(current => ({ ...current, identityId, username: !current.inherit?.includes('username') && !usernameEdited && identity?.username ? identity.username : current.username }))
          }}>
            <option value="">连接时输入密码（不保存）</option>
            {workspace.identities.map(identity => <option value={identity.id} key={identity.id}>{identity.name} · {identity.kind === 'key' ? 'SSH 密钥' : identity.kind === 'agent' ? 'SSH Agent' : '密码'}</option>)}
          </select>
        </Field>
      </div>
      <section className="host-editor-section" aria-label="主机整理">
        <h3>主机整理</h3>
        <div className="form-grid host-group-fields">
          <Field label="分组">
            <input list="host-groups" value={form.group} onChange={e => update('group', e.target.value)} />
            <datalist id="host-groups">{groupPaths(workspace).map(group => <option key={group} value={group} />)}</datalist>
          </Field>
          <label className="check-label"><input type="checkbox" checked={form.favorite} onChange={e => update('favorite', e.target.checked)} />加入收藏</label>
        </div>
        <div className="tags">{groupFields.filter(k => defaults[k] !== undefined || form.inherit?.includes(k)).map(k =>
          <label key={k} className="check-label"><input type="checkbox" checked={!!form.inherit?.includes(k)} onChange={e => {
            setApproved(false)
            update('inherit', e.target.checked ? [...(form.inherit ?? []), k] : form.inherit?.filter(f => f !== k))
          }} />继承{labels[k]}</label>)}</div>
        <Field label="标签"><input value={tags} placeholder="用空格或逗号分隔" onChange={e => setTags(e.target.value)} /></Field>
        <Field label="备注（可选）"><textarea rows={2} maxLength={2000} value={form.note} onChange={e => update('note', e.target.value)} /></Field>
      </section>
      <section className="host-editor-section" aria-label="跳板与启动">
        <Field label="终端连接方式">
          <select value={form.transport ?? ''} onChange={e => update('transport', (e.target.value || undefined) as Host['transport'])}>
            <option value="">SSH</option><option value="certificate">OpenSSH 用户证书</option>
            <option value="fido2">FIDO2 安全密钥</option><option value="mosh">Mosh 弱网终端</option>
          </select>
        </Field>
        {form.transport ? <p className="field-hint">{form.transport === 'mosh'
          ? '使用上方身份登录后启动 mosh-server，需本机 mosh-client 和可达的 UDP 端口。'
          : '使用系统 OpenSSH。每次连接时选择本机私钥或硬件密钥句柄，证书模式还需选择证书。上方已存身份不用于该终端。'} 专用终端仅支持直连，不执行启动命令。</p> : <>
          <Field label="前置代理" hint="有跳板时，请在最外层跳板配置代理。代理密码仅在连接时询问。">
            <select value={form.proxy?.kind ?? ''} onChange={e => update('proxy', e.target.value ? {
              kind: e.target.value as 'http' | 'socks5', address: form.proxy?.address ?? '127.0.0.1',
              port: form.proxy?.port ?? (e.target.value === 'http' ? 8080 : 1080), user: form.proxy?.user ?? ''
            } : undefined)}>
              <option value="">不使用代理</option><option value="http">HTTP CONNECT</option><option value="socks5">SOCKS5</option>
            </select>
          </Field>
          {form.proxy && <div className="form-grid">
            <Field label="代理地址"><input required value={form.proxy.address} onChange={e => update('proxy',{ ...form.proxy!, address:e.target.value })}/></Field>
            <Field label="代理端口"><input type="number" required min={1} max={65535} value={form.proxy.port} onChange={e => update('proxy',{ ...form.proxy!, port:Number(e.target.value) })}/></Field>
            <Field label="代理用户名（可选）"><input value={form.proxy.user} onChange={e => update('proxy',{ ...form.proxy!, user:e.target.value })}/></Field>
          </div>}
          <label className="check-label"><input type="checkbox" checked={!!form.retryNetwork} onChange={e => update('retryNetwork',e.target.checked || undefined)} />网络中断后自动重连（已保存身份，最多 3 次）</label>
        </>}
        <h3><Network size={16} />跳板与启动</h3>
        <Field label="跳板机" hint={jumpHosts.length ? '先连接跳板机，再连接目标主机。' : '添加其他主机后，可选择其中一台作为跳板。'}>
          <select value={form.proxyJumpId} onChange={e => { setApproved(false); update('proxyJumpId', e.target.value) }} disabled={!jumpHosts.length || form.inherit?.includes('proxyJumpId')}>
            <option value="">直接连接</option>
            {jumpHosts.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.username}@{candidate.address}:{candidate.port}</option>)}
          </select>
        </Field>
        <label className="check-label"><input type="checkbox" checked={form.agentForward} onChange={e => update('agentForward', e.target.checked)} />启用 Agent 转发</label>
        <p className="field-hint agent-hint">允许远端使用本机 SSH Agent 进行身份验证。仅对信任的服务器启用。</p>
        <Field label="启动命令（可选）" hint="登录后执行一次。命令以明文保存在本机，请勿写入密码。">
          <textarea rows={2} className="mono" placeholder="例如：cd /srv/app" value={form.startupCommand} onChange={e => update('startupCommand', e.target.value)} />
        </Field>
      </section>
      {original?.routeReview && <div className="form-error">
        <p>原跳板路径已失效。请核对目标地址、跳板机和启动命令。</p>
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
