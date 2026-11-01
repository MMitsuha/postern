import { useState, type FormEvent } from 'react'
import { Archive, ArrowDownToLine, ArrowUpFromLine, ArrowUpRight, Check, FileKey2, HardDrive, KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react'
import type { Workspace } from '../../shared/schema'
import type { Notify } from '../types'
import { api, errorMessage } from '../api'
import { Button, Presence, Field, Modal, PageHeader } from '../components/ui'

export function BackupPage({ workspace, update, notify, onRestored }: { workspace: Workspace; update: (w: Workspace) => void; notify: Notify; onRestored: () => void }) {
  const [mode, setMode] = useState<'export' | 'restore' | null>(null), [lastExport, setLastExport] = useState('')
  return <div className="page backup-page"><PageHeader eyebrow="BACKUP" title="加密备份" description="导出或恢复本地加密备份文件。" />
    <div className="backup-layout"><section className="backup-main"><div className="section-caption"><span>LOCAL BACKUP / 本地加密备份</span><span className="tag"><HardDrive size={12} />已就绪</span></div><div className="backup-title"><div className="backup-icon"><Archive size={34} strokeWidth={1} /></div><div><h2>备份工作区</h2><p>导出 .postern 文件，存放在你选择的位置。<br />在 Windows、macOS 或 Linux 上，用同一口令恢复。</p></div></div><div className="backup-inventory">{[{ label: '主机与分组', value: workspace.hosts.length }, { label: '身份与凭据', value: workspace.identities.length }, { label: '命令片段', value: workspace.snippets.length }].map(item => <div key={item.label}><span>{item.label}</span><strong>{String(item.value).padStart(2, '0')}</strong></div>)}</div><div className="backup-includes"><div><Check size={15} />私钥、密码和认证身份</div><div><Check size={15} />已信任的服务器指纹</div><div><Check size={15} />主机信息、分组与收藏</div><div><Check size={15} />终端外观和个人设置</div></div><div className="backup-actions"><Button variant="primary" onClick={() => setMode('export')}><ArrowUpFromLine size={16} />导出加密备份</Button><Button onClick={() => setMode('restore')}><ArrowDownToLine size={16} />从备份恢复</Button></div>{lastExport && <p className="export-success"><Check size={14} />已于 {lastExport} 导出备份</p>}</section><aside className="backup-aside"><h2>备份口令</h2><div className="short-rule" /><p>备份文件受口令保护。恢复时需要输入导出时设置的口令。</p><div className="backup-note"><KeyRound size={17} /><span>请单独妥善保存备份口令。忘记口令后，无法恢复加密内容。</span></div><div className="backup-note"><ShieldCheck size={17} /><span>恢复前会保留当前数据的本机副本，确认后再替换工作区。</span></div></aside></div>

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
  return <Modal title={mode === 'export' ? '导出加密备份' : '从备份恢复'} subtitle={mode === 'export' ? '设置一个仅用于此备份的口令。' : '输入备份口令，然后选择 .postern 文件。'} onClose={() => { if (!busy) onClose() }}><form className="form-body" onSubmit={submit}><div className="inline-note"><FileKey2 size={22} /><span>{mode === 'export' ? '主机、身份凭据、命令和设置将一起加密。备份文件中不包含解密口令。' : '将先解密并检查备份，再显示替换工作区的确认窗口。'}</span></div><Field label="备份口令" hint={mode === 'export' ? '至少 12 个字符，建议使用多个不相关的词语。' : '请输入导出此文件时设置的口令。'}><input autoFocus type="password" required minLength={mode === 'export' ? 12 : 1} maxLength={1024} autoComplete={mode === 'export' ? 'new-password' : 'off'} value={passphrase} onChange={e => setPassphrase(e.target.value)} /></Field>{mode === 'export' && <Field label="再次输入口令"><input type="password" required minLength={12} autoComplete="new-password" value={confirmation} onChange={e => setConfirmation(e.target.value)} /></Field>}{error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><span className="muted small"><LockKeyhole size={13} />AES-256-GCM</span><Button type="button" disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" type="submit" busy={busy}>{mode === 'export' ? '选择保存位置' : '选择备份文件'}<ArrowUpRight size={14} /></Button></div></form></Modal>
}
