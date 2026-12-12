import { useState, type FormEvent } from 'react'
import { KeyRound, Plus, ArrowUpRight, Copy, Trash2, Upload, Fingerprint, Pencil } from 'lucide-react'
import { sameIdentity } from '../../shared/edit'
import type { Identity, IdentityInput, Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { useListMotion } from '../motion'
import type { Notify } from '../types'
import { Button, Presence, Empty, Field, Modal, PageHeader, formatDate } from '../components/ui'

const identityKinds = { key: 'SSH 密钥', agent: 'SSH Agent', password: '登录密码' }
export function Identities({ workspace, update, notify }: { workspace: Workspace; update: (w: Workspace) => void; notify: Notify }) {
  const [adding, setAdding] = useState(false), [selected, setSelected] = useState('')
  const [deleting, setDeleting] = useState<Identity | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const identity = deleting ?? workspace.identities.find(i => i.id === selected) ?? workspace.identities[0]
  const targetChanged = !!deleting && !sameIdentity(workspace.identities.find(i => i.id === deleting.id), deleting)
  const listRef = useListMotion<HTMLDivElement>(workspace.identities.map(item => item.id).join('|'))
  const hosts = workspace.hosts.filter(h => h.identityId === identity?.id)
  async function confirmDelete() {
    if (!deleting || targetChanged || hosts.length) return
    try {
      update(await api.deleteIdentity(deleting.id, deleting))
      setDeleting(null)
      notify('身份已删除')
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  return <div className="page identities-page">
    <PageHeader title="身份管理" action={<Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />新建身份</Button>} />
    {identity ? <div className="identity-layout">
      <div className="identity-index" ref={listRef}>{workspace.identities.map(item => <button key={item.id} data-motion-key={item.id} aria-pressed={identity.id === item.id} className={`identity-index-item ${identity.id === item.id ? 'selected' : ''}`} onClick={() => setSelected(item.id)}><KeyRound size={16} /><span><strong>{item.name}</strong><small>{identityKinds[item.kind]}</small></span></button>)}</div>
      <article className="identity-folio" key={identity.id}>
        <header className="identity-title">
          <h2>{identity.name}</h2>
          <Button variant="ghost" onClick={() => setRenaming(identity.id)}><Pencil size={14} />重命名</Button>
        </header>
        <div className="identity-meta"><div><span>用户名</span><strong>{identity.username || '由主机指定'}</strong></div><div><span>创建时间</span><strong>{formatDate(identity.createdAt)}</strong></div><div><span>关联主机</span><strong>{hosts.length} 台</strong></div></div>
        {identity.publicKey && <><div className="section-caption"><span>公钥</span><Button variant="ghost" onClick={() => { void navigator.clipboard.writeText(identity.publicKey).then(() => notify('公钥已复制')).catch(e => notify(errorMessage(e), 'error')) }}><Copy size={13} />复制公钥</Button></div><div className="code-block">{identity.publicKey}</div><div className="fingerprint" title="公钥指纹"><Fingerprint size={15} />{identity.fingerprint}</div></>}
        <div className="section-caption"><span>关联主机</span></div><div className="tags">{hosts.length ? hosts.map(host => <span className="tag" key={host.id}>{host.name}</span>) : <span className="muted small">暂无关联主机</span>}</div>
        <div className="folio-footer"><Button variant="ghost" onClick={() => { setSelected(identity.id); setDeleting({ ...identity }) }}><Trash2 size={14} />删除身份</Button></div>
      </article>
    </div> : <Empty icon={<KeyRound size={30} />} title="暂无身份" description="新建身份后，多台主机可以共用同一把密钥或登录凭据。" />}
    <Presence>{adding && <IdentityForm onClose={() => setAdding(false)} onSave={w => { update(w); setSelected(w.identities.at(-1)?.id ?? ''); notify('身份已保存') }} />}</Presence>
    <Presence>{identity && renaming === identity.id && <RenameIdentityForm key={identity.id} identity={identity}
      onClose={() => setRenaming(null)}
      onSave={w => { update(w); setRenaming(null); notify('身份已重命名') }} />}</Presence>
    <Presence>{deleting && <Modal title="删除此身份？" onClose={() => setDeleting(null)}
      subtitle={targetChanged ? `“${deleting.name}”已被修改或删除，请关闭后重新确认。`
        : hosts.length ? `“${deleting.name}”仍被 ${hosts.length} 台主机使用。请先修改主机的身份设置。`
        : `“${deleting.name}”的凭据将从本机删除。`}>
      <div className="modal-actions">
        <Button onClick={() => setDeleting(null)}>取消</Button>
        <Button variant="danger" disabled={targetChanged || !!hosts.length} onClick={confirmDelete}>删除身份</Button>
      </div>
    </Modal>}</Presence>
  </div>
}
function RenameIdentityForm({ identity, onClose, onSave }: {
  identity: Workspace['identities'][number]
  onClose: () => void
  onSave: (workspace: Workspace) => void
}) {
  const [name, setName] = useState(identity.name)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const trimmed = name.trim()
  const canSave = trimmed.length > 0 && trimmed !== identity.name

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSave || busy) return
    setBusy(true)
    setError('')
    try { onSave(await api.renameIdentity(identity.id, trimmed)) }
    catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  return <Modal title="重命名身份" onClose={() => { if (!busy) onClose() }}>
    <form className="form-body" onSubmit={submit}>
      <Field label="身份名称"><input autoFocus required maxLength={100} value={name} disabled={busy}
        onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} /></Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={!canSave} busy={busy}>保存</Button>
      </div>
    </form>
  </Modal>
}
function IdentityForm({ onSave, onClose }: { onSave: (w: Workspace) => void; onClose: () => void }) {
  const [kind, setKind] = useState<'generate' | 'import' | 'password' | 'agent'>('generate')
  const [name, setName] = useState(''), [username, setUsername] = useState(''), [password, setPassword] = useState(''), [privateKey, setPrivateKey] = useState(''), [passphrase, setPassphrase] = useState('')
  const [keyType, setKeyType] = useState<'ed25519' | 'rsa' | 'ecdsa'>('ed25519'), [keyBits, setKeyBits] = useState(3072), [ecdsaCurve, setEcdsaCurve] = useState<256 | 384 | 521>(256)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('')
    const input: IdentityInput = { name, username, kind: kind === 'generate' || kind === 'import' ? 'key' : kind, generate: kind === 'generate', keyType, keyBits, ecdsaCurve, ...(kind === 'password' ? { password } : { privateKey, passphrase }) }
    try { onSave(await api.createIdentity(input)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title="新建身份" onClose={onClose}><form className="form-body" onSubmit={submit}><div className="segmented">{(['generate', 'import', 'password', 'agent'] as const).map(k => <button type="button" key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>{{ generate: '生成密钥', import: '导入密钥', password: '密码', agent: 'SSH Agent' }[k]}</button>)}</div><Field label="身份名称"><input autoFocus required value={name} onChange={e => setName(e.target.value)} /></Field><Field label="默认用户名（可选）"><input value={username} onChange={e => setUsername(e.target.value)} /></Field>{kind === 'generate' && <p className="field-hint">密钥类型：Ed25519</p>}{kind === 'import' && <Field label="SSH 私钥"><textarea className="mono" required rows={5} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" value={privateKey} onChange={e => setPrivateKey(e.target.value)} /><Button type="button" onClick={async () => { try { const text = await api.pickPrivateKey(); if (text) setPrivateKey(text) } catch (e) { setError(errorMessage(e)) } }}><Upload size={14} />从文件导入</Button></Field>}{(kind === 'import' || kind === 'generate') && <Field label={kind === 'import' ? '私钥口令（如有）' : '私钥口令（可选）'}><input type="password" autoComplete="new-password" value={passphrase} onChange={e => setPassphrase(e.target.value)} /></Field>}{kind === 'password' && <Field label="登录密码"><input type="password" required autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>}{kind === 'agent' && <div className="inline-note">使用系统 SSH Agent 中的密钥。请先将所需密钥加入 Agent。</div>}{error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>{kind === 'generate' ? '生成并保存' : '保存身份'}<ArrowUpRight size={14} /></Button></div></form></Modal>
}
