import { memo, useState, type FormEvent } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Settings2 } from 'lucide-react'
import type { Workspace } from '../../shared/schema'
import type { Notify } from '../types'
import { api, errorMessage, isDesktop } from '../api'
import { Button, Presence, Field, IconButton, Modal, PageHeader } from '../components/ui'

type Mode = 'export' | 'restore' | 'cloud-export' | 'cloud-restore'

export const BackupPage = memo(function BackupPage({ workspace, update, notify, onRestored }: { workspace: Workspace; update: (w: Workspace) => void; notify: Notify; onRestored: () => void }) {
  const [mode, setMode] = useState<Mode | null>(null), [lastExport, setLastExport] = useState('')
  const [configOpen, setConfigOpen] = useState(false), [testing, setTesting] = useState(false)
  const cloud = workspace.cloud, configured = !!cloud.endpoint
  async function testCloud() {
    setTesting(true)
    try { await api.testCloud(); notify('WebDAV 连接正常') }
    catch (e) { notify(errorMessage(e), 'error') }
    finally { setTesting(false) }
  }
  function complete(next: Workspace, completed: Mode) {
    update(next)
    if (completed === 'restore' || completed === 'cloud-restore') { onRestored(); notify('备份已恢复，工作区已更新') }
    else if (completed === 'cloud-export') notify('云端备份已完成')
    else { setLastExport(new Date().toLocaleString('zh-CN')); notify('加密备份已导出') }
    setMode(null)
  }
  const lastBackup = cloud.lastBackup ? new Date(cloud.lastBackup).toLocaleString('zh-CN') : ''
  return <div className="page backup-page">
    <PageHeader title="加密备份" />
    {!isDesktop && <p className="field-hint">请在桌面应用中备份或恢复工作区。</p>}
    <section className="backup-section" aria-labelledby="backup-local">
      <h2 id="backup-local">本地备份</h2>
      <p className="field-hint">.postern 文件包含 {workspace.hosts.length} 台主机、{workspace.identities.length} 个身份及凭据、{workspace.snippets.length} 条命令片段和工作区设置。</p>
      {lastExport && <p className="field-hint" role="status">上次导出 {lastExport}</p>}
      <div className="header-actions">
        <Button variant="primary" disabled={!isDesktop} onClick={() => setMode('export')}><ArrowUpFromLine size={15} />导出加密备份</Button>
        <Button disabled={!isDesktop} onClick={() => setMode('restore')}><ArrowDownToLine size={15} />从备份恢复</Button>
      </div>
    </section>
    <section className="backup-section" aria-labelledby="backup-cloud">
      <h2 id="backup-cloud">WebDAV 备份</h2>
      <p className="field-hint">备份在本机加密。仅在手动备份、恢复或测试连接时访问服务器。</p>
      {configured && <dl className="cloud-details">
        <div><dt>目录地址</dt><dd className="mono">{cloud.endpoint}</dd></div>
        <div><dt>账号</dt><dd>{cloud.username || '未设置账号'}</dd></div>
        <div><dt>上次备份</dt><dd>{lastBackup || '尚未备份'}</dd></div>
      </dl>}
      <div className="header-actions">
        {configured ? <>
          <Button variant="primary" disabled={!isDesktop} onClick={() => setMode('cloud-export')}><ArrowUpFromLine size={15} />立即备份</Button>
          <Button disabled={!isDesktop} onClick={() => setMode('cloud-restore')}><ArrowDownToLine size={15} />云端恢复</Button>
          <Button disabled={!isDesktop} busy={testing} onClick={() => void testCloud()}>测试连接</Button>
          <IconButton label="WebDAV 设置" disabled={!isDesktop} onClick={() => setConfigOpen(true)}><Settings2 size={15} /></IconButton>
        </> : <Button disabled={!isDesktop} onClick={() => setConfigOpen(true)}><Settings2 size={15} />配置 WebDAV</Button>}
      </div>
    </section>
    <Presence>{mode && <BackupDialog mode={mode} onClose={() => setMode(null)} onComplete={workspace => complete(workspace, mode)} />}</Presence>
    <Presence>{configOpen && <CloudConfigDialog workspace={workspace} onClose={() => setConfigOpen(false)} onSaved={(next, removed) => { update(next); setConfigOpen(false); notify(removed ? '已移除 WebDAV 配置' : 'WebDAV 配置已保存') }} />}</Presence>
  </div>
})

function BackupDialog({ mode, onClose, onComplete }: { mode: Mode; onClose: () => void; onComplete: (w: Workspace) => void }) {
  const [passphrase, setPassphrase] = useState(''), [confirmation, setConfirmation] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const cloud = mode === 'cloud-export' || mode === 'cloud-restore', exporting = mode === 'export' || mode === 'cloud-export'
  const titles: Record<Mode, string> = { export: '导出加密备份', restore: '从备份恢复', 'cloud-export': '备份到云端', 'cloud-restore': '从云端恢复' }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('')
    if (exporting && passphrase !== confirmation) { setError('两次输入的口令不一致。'); return }
    setBusy(true)
    try {
      const result = exporting
        ? await api.backup({ passphrase, target: cloud ? 'cloud' : 'file' })
        : await api.restore({ passphrase, source: cloud ? 'cloud' : 'file' })
      if (!result.cancelled) { setPassphrase(''); setConfirmation(''); onComplete(result.workspace) }
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={titles[mode]} subtitle={exporting
    ? (cloud ? '上传会覆盖 WebDAV 目录中的同名备份。' : undefined)
    : '恢复将替换当前工作区并关闭所有连接。'}
    onClose={() => { if (!busy) onClose() }}>
    <form className="form-body" onSubmit={submit}>
      <Field label="备份口令" hint={exporting ? '至少 12 个字符。遗失口令将无法恢复备份。' : '请输入备份时设置的口令。'}>
        <input autoFocus type="password" required minLength={exporting ? 12 : 1} maxLength={1024} autoComplete={exporting ? 'new-password' : 'off'} value={passphrase} onChange={event => setPassphrase(event.target.value)} />
      </Field>
      {exporting && <Field label="再次输入口令"><input type="password" required minLength={12} autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} /></Field>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" type="submit" busy={busy}>{
        mode === 'export' ? '选择保存位置' : mode === 'restore' ? '选择备份文件' : mode === 'cloud-export' ? '上传到云端' : '从云端读取'
      }</Button></div>
    </form>
  </Modal>
}

function CloudConfigDialog({ workspace, onSaved, onClose }: { workspace: Workspace; onSaved: (w: Workspace, removed?: boolean) => void; onClose: () => void }) {
  const cloud = workspace.cloud
  const [endpoint, setEndpoint] = useState(cloud.endpoint), [username, setUsername] = useState(cloud.username), [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const changed = endpoint.trim() !== cloud.endpoint || username.trim() !== cloud.username
  async function removeConfig() {
    setBusy(true); setError('')
    try { onSaved(await api.saveCloud({ endpoint: '', username: '', password: '' }), true) }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('')
    if (!endpoint.trim()) { setError('请输入 WebDAV 目录地址。'); return }
    if (!password && (changed || !cloud.hasPassword)) { setError('请输入 WebDAV 应用密码。修改地址或账号后需要重新输入密码。'); return }
    setBusy(true)
    try { onSaved(await api.saveCloud({ endpoint: endpoint.trim(), username: username.trim(), password: password || undefined })) }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  return <Modal title="WebDAV 云端备份" onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      <Field label="WebDAV 目录地址" hint="请填写已有目录的 HTTPS 地址。本机调试可使用 127.0.0.1。"><input autoFocus required maxLength={2000} placeholder="https://dav.example.com/postern/" value={endpoint} onChange={event => setEndpoint(event.target.value)} /></Field>
      <Field label="账号" hint="需有读取、写入和 PROPFIND 权限。"><input maxLength={300} autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} /></Field>
      <Field label="应用密码" hint={cloud.hasPassword && !changed ? '留空保留已保存的密码。' : '使用系统密钥库加密保存，不写入备份或日志。'}><input type="password" maxLength={10000} autoComplete="new-password" required={!cloud.hasPassword || changed} value={password} onChange={event => setPassword(event.target.value)} /></Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">{cloud.endpoint && <Button type="button" variant="danger" disabled={busy} onClick={() => void removeConfig()}>移除配置</Button>}<span className="spacer" /><Button type="button" onClick={onClose}>取消</Button><Button type="submit" variant="primary" busy={busy}>保存配置</Button></div>
    </form>
  </Modal>
}
