import { useState, type FormEvent } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, ArrowUpRight, Check } from 'lucide-react'
import type { Workspace } from '../../shared/schema'
import type { Notify } from '../types'
import { api, errorMessage } from '../api'
import { Button, Presence, Field, Modal, PageHeader } from '../components/ui'

export function BackupPage({ workspace, update, notify, onRestored }: { workspace: Workspace; update: (w: Workspace) => void; notify: Notify; onRestored: () => void }) {
  const [mode, setMode] = useState<'export' | 'restore' | null>(null), [lastExport, setLastExport] = useState('')
  return <div className="page backup-page">
    <PageHeader title="加密备份" />
    <dl className="backup-inventory">{[
      { label: '主机', value: workspace.hosts.length },
      { label: '身份', value: workspace.identities.length },
      { label: '命令片段', value: workspace.snippets.length }
    ].map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
    <div className="backup-operation"><div><h2>导出备份</h2><p>将主机、身份凭据、命令和设置保存为加密文件。</p></div><Button variant="primary" onClick={() => setMode('export')}><ArrowUpFromLine size={16} />导出加密备份</Button></div>
    <div className="backup-operation"><div><h2>恢复备份</h2><p>从 .postern 文件恢复工作区。</p></div><Button onClick={() => setMode('restore')}><ArrowDownToLine size={16} />从备份恢复</Button></div>
    {lastExport && <p className="export-success"><Check size={14} />上次导出：{lastExport}</p>}
    <Presence>{mode && <BackupDialog mode={mode} onClose={() => setMode(null)} onComplete={w => { update(w); if (mode === 'restore') { onRestored(); notify('备份已恢复，工作区已更新') } else { setLastExport(new Date().toLocaleString('zh-CN')); notify('加密备份已导出') } setMode(null) }} />}</Presence>
  </div>
}
function BackupDialog({ mode, onClose, onComplete }: { mode: 'export' | 'restore'; onClose: () => void; onComplete: (w: Workspace) => void }) {
  const [passphrase, setPassphrase] = useState(''), [confirmation, setConfirmation] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    if (mode === 'export' && passphrase !== confirmation) { setError('两次输入的口令不一致。'); return }
    setBusy(true)
    try {
      const result = mode === 'export' ? await api.backup({ passphrase, target: 'file' }) : await api.restore({ passphrase, source: 'file' })
      if (!result.cancelled) { setPassphrase(''); setConfirmation(''); onComplete(result.workspace) }
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={mode === 'export' ? '导出加密备份' : '从备份恢复'} subtitle={mode === 'export' ? '设置备份口令，恢复时需要使用。' : '选择 .postern 文件。恢复将替换当前工作区并关闭所有连接。'} onClose={() => { if (!busy) onClose() }}>
    <form className="form-body" onSubmit={submit}>
      <Field label="备份口令" hint={mode === 'export' ? '至少 12 个字符。请保存好口令，遗失后无法恢复备份。' : '请输入导出时设置的口令。'}>
        <input autoFocus type="password" required minLength={mode === 'export' ? 12 : 1} maxLength={1024} autoComplete={mode === 'export' ? 'new-password' : 'off'} value={passphrase} onChange={e => setPassphrase(e.target.value)} />
      </Field>
      {mode === 'export' && <Field label="再次输入口令"><input type="password" required minLength={12} autoComplete="new-password" value={confirmation} onChange={e => setConfirmation(e.target.value)} /></Field>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" type="submit" busy={busy}>{mode === 'export' ? '选择保存位置' : '选择备份文件'}<ArrowUpRight size={14} /></Button></div>
    </form>
  </Modal>
}
