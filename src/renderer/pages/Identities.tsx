import { memo, useId, useState, type FormEvent } from 'react'
import { KeyRound, Plus, Copy, Trash2, Upload, Fingerprint, Pencil, Lock, Terminal } from 'lucide-react'
import { sameIdentity } from '../../shared/edit'
import type { Identity, IdentityInput, Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { useListMotion } from '../motion'
import type { Notify } from '../types'
import { Button, Presence, Empty, Field, Modal, PageHeader, formatDate } from '../components/ui'

const identityKinds = { key: 'SSH 密钥', agent: 'SSH Agent', password: '登录密码' }
const identityIcons = { key: KeyRound, agent: Terminal, password: Lock }

function keyAlgorithm(publicKey: string) {
  const type = publicKey.trim().split(/\s+/)[0] ?? ''
  if (type === 'ssh-ed25519') return 'Ed25519'
  if (type === 'ssh-rsa') return 'RSA'
  const curve = /^ecdsa-sha2-nistp(\d+)$/.exec(type)
  if (curve) return `ECDSA P-${curve[1]}`
  return type
}

function Segmented<T extends string | number>({ label, value, options, onChange }: {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
}) {
  const id = useId()
  return <div className="field">
    <span className="field-label" id={id}>{label}</span>
    <div className="segmented" role="group" aria-labelledby={id}>
      {options.map(option => <button type="button" key={option.value} aria-pressed={value === option.value}
        className={value === option.value ? 'active' : ''} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  </div>
}

export const Identities = memo(function Identities({ workspace, update, notify }: { workspace: Workspace; update: (w: Workspace) => void; notify: Notify }) {
  const [editing, setEditing] = useState<Identity | null>(null)
  const [adding, setAdding] = useState(false), [selected, setSelected] = useState('')
  const [deleting, setDeleting] = useState<Identity | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const identity = deleting ?? workspace.identities.find(i => i.id === selected) ?? workspace.identities[0]
  const targetChanged = !!deleting && !sameIdentity(workspace.identities.find(i => i.id === deleting.id), deleting)
  const needle = query.trim().toLowerCase()
  const visible = needle ? workspace.identities.filter(item =>
    `${item.name} ${item.username} ${identityKinds[item.kind]} ${item.fingerprint}`.toLowerCase().includes(needle)) : workspace.identities
  const listRef = useListMotion<HTMLDivElement>(visible.map(item => item.id).join('|'))
  const hosts = workspace.hosts.filter(h => h.identityId === identity?.id)
  const usage = (id: string) => workspace.hosts.filter(h => h.identityId === id).length
  async function confirmDelete() {
    if (!deleting || targetChanged || hosts.length) return
    try {
      update(await api.deleteIdentity(deleting.id, deleting))
      setDeleting(null)
      notify('身份已删除')
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  return <div className="page identities-page">
    <PageHeader title="身份管理"
      action={<Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />新建身份</Button>} />
    {identity ? <div className="identity-layout">
      <aside className="identity-index-panel">
        <input type="search" aria-label="搜索身份" placeholder="搜索名称、用户名或指纹" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="identity-index" ref={listRef}>
          {visible.map(item => {
            const count = usage(item.id)
            const Icon = identityIcons[item.kind]
            return <button type="button" key={item.id} data-motion-key={item.id} aria-pressed={identity.id === item.id}
              className={`identity-index-item ${identity.id === item.id ? 'selected' : ''}`} onClick={() => setSelected(item.id)}>
              <Icon size={16} aria-hidden="true" />
              <span className="identity-index-copy">
                <strong>{item.name}</strong>
                <small>{identityKinds[item.kind]}{item.username ? ` · ${item.username}` : ''}</small>
              </span>
              {count > 0 && <span className="muted small" title={`${count} 台主机使用`}>{count}</span>}
            </button>
          })}
          {!visible.length && <p className="identity-index-empty">没有匹配的身份</p>}
        </div>
      </aside>
      <article className="identity-folio" key={identity.id}>
        <header className="identity-title">
          <div className="identity-title-copy">
            <h2>{identity.name}</h2>
            <span className="muted small">{[identityKinds[identity.kind], keyAlgorithm(identity.publicKey)].filter(Boolean).join(' · ')}</span>
          </div>
          <div className="header-actions">
            <Button onClick={() => setEditing(identity)}>编辑凭据</Button>
            <Button variant="ghost" onClick={() => setRenaming(identity.id)}><Pencil size={14} />重命名</Button>
          </div>
        </header>
        <dl className="identity-meta">
          <div><dt>用户名</dt><dd>{identity.username || '由主机指定'}</dd></div>
          <div><dt>同步范围</dt><dd>{{ full: '完整凭据', metadata: '仅身份信息', local: '仅本机' }[identity.syncMode ?? 'full']}</dd></div>
          <div><dt>创建时间</dt><dd>{formatDate(identity.createdAt)}</dd></div>
        </dl>
        {identity.publicKey ? <section className="identity-section">
          <div className="key-viewer">
            <div className="key-viewer-head">
              <span className="field-label">公钥</span>
              <Button variant="ghost" onClick={() => { void navigator.clipboard.writeText(identity.publicKey).then(() => notify('公钥已复制')).catch(e => notify(errorMessage(e), 'error')) }}><Copy size={13} />复制公钥</Button>
            </div>
            <pre className="key-viewer-body">{identity.publicKey}</pre>
          </div>
          {identity.fingerprint && <div className="fingerprint" title="公钥指纹"><Fingerprint size={14} /><span>{identity.fingerprint}</span></div>}
        </section> : identity.kind === 'agent' && <p className="field-hint">由系统 SSH Agent 提供密钥，Postern 不保存私钥。</p>}
        {hosts.length > 0 && <section className="identity-section">
          <h3 className="field-label">关联主机（{hosts.length}）</h3>
          <p className="muted small">{hosts.map(host => host.name).join('、')}</p>
        </section>}
        <footer className="folio-footer">
          {hosts.length > 0 && <span>删除前请先在关联主机中更换身份。</span>}
          <Button variant="danger" disabled={!!hosts.length} onClick={() => { setSelected(identity.id); setDeleting({ ...identity }) }}><Trash2 size={14} />删除身份</Button>
        </footer>
      </article>
    </div> : <Empty title="暂无身份" description="可添加 SSH 密钥、密码或 SSH Agent。" />}
    <Presence>{editing && <IdentityForm key={editing.id} original={editing} onClose={() => setEditing(null)} onSave={w => { update(w); notify('身份已更新，下次连接时生效') }} />}</Presence>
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
})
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
const keyTypes = [
  { value: 'ed25519' as const, label: 'Ed25519（推荐）' },
  { value: 'rsa' as const, label: 'RSA' },
  { value: 'ecdsa' as const, label: 'ECDSA' }
]
const rsaSizes = [
  { value: 2048, label: '2048 位' },
  { value: 3072, label: '3072 位（推荐）' },
  { value: 4096, label: '4096 位' }
]
const ecdsaCurves = [
  { value: 256 as const, label: 'P-256' },
  { value: 384 as const, label: 'P-384' },
  { value: 521 as const, label: 'P-521' }
]

function IdentityForm({ original, onSave, onClose }: { original?: Identity; onSave: (w: Workspace) => void; onClose: () => void }) {
  const [kind, setKind] = useState<'generate' | 'import' | 'password' | 'agent'>(original?.kind === 'key' ? 'import' : original?.kind ?? 'generate')
  const [syncMode, setMode] = useState<NonNullable<Identity['syncMode']>>(original?.syncMode ?? 'full')
  const [name, setName] = useState(original?.name ?? ''), [username, setUsername] = useState(original?.username ?? ''), [password, setPassword] = useState(''), [privateKey, setPrivateKey] = useState(''), [passphrase, setPassphrase] = useState('')
  const [keyType, setKeyType] = useState<'ed25519' | 'rsa' | 'ecdsa'>('ed25519'), [keyBits, setKeyBits] = useState(3072), [ecdsaCurve, setEcdsaCurve] = useState<256 | 384 | 521>(256)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('')
    const input: IdentityInput = { name, username, syncMode, kind: kind === 'generate' || kind === 'import' ? 'key' : kind, generate: kind === 'generate', keyType, keyBits, ecdsaCurve, ...(kind === 'password' ? { password } : { privateKey, passphrase }) }
    try { onSave(await api.createIdentity(input, original)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={original ? '编辑凭据' : '新建身份'} subtitle={original ? undefined : '凭据使用系统密钥库加密保存在本机。'} onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      {original ? <p className="field-hint">{identityKinds[original.kind]} · 留空保留原凭据。替换后所有关联主机下次连接时使用新凭据。请先在服务器上完成变更。</p> : <div className="segmented identity-kinds" role="group" aria-label="身份类型">{(['generate', 'import', 'password', 'agent'] as const).map(k =>
        <button type="button" key={k} aria-pressed={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
          {{ generate: '生成密钥', import: '导入密钥', password: '密码', agent: 'SSH Agent' }[k]}
        </button>)}</div>}
      <Field label="同步范围" hint="仅影响后续工作区同步。历史版本和单独导出的加密备份仍可能包含原凭据。">
        <select value={syncMode} onChange={e => setMode(e.target.value as typeof syncMode)}>
          <option value="local">仅本机，不同步身份</option>
          <option value="metadata">仅身份信息，不同步密码或私钥</option>
          <option value="full">同步完整凭据</option>
        </select>
      </Field>
      <Field label="身份名称"><input autoFocus required value={name} onChange={e => setName(e.target.value)} /></Field>
      <Field label="默认用户名（可选）"><input value={username} onChange={e => setUsername(e.target.value)} /></Field>
      {kind === 'generate' && <div className="form-subsection key-options">
        <Segmented label="密钥类型" value={keyType} options={keyTypes} onChange={setKeyType} />
        {keyType === 'rsa' && <Segmented label="密钥长度" value={keyBits} options={rsaSizes} onChange={setKeyBits} />}
        {keyType === 'ecdsa' && <Segmented label="椭圆曲线" value={ecdsaCurve} options={ecdsaCurves} onChange={setEcdsaCurve} />}
      </div>}
      {kind === 'import' && <Field label="SSH 私钥">
        <textarea className="mono" required={!original} rows={5} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" value={privateKey} onChange={e => setPrivateKey(e.target.value)} />
        <Button type="button" onClick={async () => { try { const text = await api.pickPrivateKey(); if (text) setPrivateKey(text) } catch (e) { setError(errorMessage(e)) } }}><Upload size={14} />从文件导入</Button>
      </Field>}
      {(kind === 'import' || kind === 'generate') && <Field label={kind === 'import' ? '私钥口令（如有）' : '私钥口令（可选）'}><input type="password" autoComplete="new-password" value={passphrase} onChange={e => setPassphrase(e.target.value)} /></Field>}
      {kind === 'password' && <Field label="登录密码"><input type="password" required={!original} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>}
      {kind === 'agent' && <p className="field-hint">连接前请将密钥加入系统 SSH Agent。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" busy={busy}>{kind === 'generate' ? '生成并保存' : '保存身份'}</Button>
      </div>
    </form>
  </Modal>
}
