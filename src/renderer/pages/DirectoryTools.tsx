import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, FolderCog, GitCompare, Link2, ListChecks, Save, Trash2, Search } from 'lucide-react'
import { directoryOptionsSchema, maxVerifyFile, maxVerifyTotal,
  type DirectoryInfo, type DirectoryJob, type DirectoryOptions, type DirectoryPair,
  type DirectoryReview, type DirectoryRow, type DirectoryTransfer } from '../../shared/directory'
import type { LocalLocation } from '../../shared/api'
import { api, errorMessage } from '../api'
import { Button, Field, IconButton, Modal, Presence, formatBytes } from '../components/ui'
import { ContextMenu, type ContextMenuAnchor } from '../components/ContextMenu'

export function DirectoryMenu({ ready, busy, paired, canSave, onPair, onCompare, onJobs, onSearch, onTrash }: {
  ready: boolean; busy: boolean; paired?: DirectoryPair; canSave: boolean
  onPair: () => void; onCompare: () => void; onJobs: () => void
  onSearch?: () => void; onTrash?: () => void
}) {
  const [anchor, setAnchor] = useState<ContextMenuAnchor | null>(null)
  return <>
    <IconButton label="目录工具" title={paired ? '已配对 · ' + paired.local + ' ↔ ' + paired.remote : '目录工具'}
      className={paired ? 'directory-linked' : ''} aria-expanded={!!anchor}
      aria-haspopup="menu" onClick={event => {
        const trigger = event.currentTarget, box = trigger.getBoundingClientRect()
        setAnchor(anchor ? null : { trigger, x: box.right, y: box.bottom + 4, placement: 'bottom-end' })
      }}>
      {paired ? <Link2 size={16} /> : <FolderCog size={16} />}
    </IconButton>
    <Presence>{anchor && <ContextMenu anchor={anchor} label="目录工具" onClose={() => setAnchor(null)}
      description={paired ? paired.local + ' ↔ ' + paired.remote : !ready ? '配对和比较需要本地文件夹' : undefined}
      items={[
        { id: 'pair', label: paired ? '解除目录配对' : '配对当前目录', icon: <Link2 size={15} />, disabled: busy || (!ready && !paired), onSelect: onPair },
        { id: 'compare', label: '比较目录与增量传输', icon: <GitCompare size={15} />, disabled: busy || !ready, onSelect: onCompare },
        { id: 'jobs', label: '已保存的传输任务', icon: <ListChecks size={15} />, disabled: busy || !canSave, onSelect: onJobs },
        ...(onSearch ? [{ id: 'search', label: '搜索与替换', icon: <Search size={15} />, disabled: busy, separatorBefore: true, onSelect: onSearch }] : []),
        ...(onTrash ? [{ id: 'trash', label: '远程回收站', icon: <Trash2 size={15} />, disabled: busy, onSelect: onTrash }] : [])
      ]} />}</Presence>
  </>
}

const policyLabels = { skip: '跳过已有文件', newer: '仅覆盖较旧的文件', manual: '逐项选择覆盖' }
const verbs = { upload: '上传', download: '下载' }
const labels = {
  'local-only': '仅本地', 'remote-only': '仅远程', 'local-newer': '本地较新', 'remote-newer': '远程较新',
  different: '内容不同', same: '相同', conflict: '类型冲突', unsafe: '链接、特殊文件或名称冲突',
  uncertain: '时间未知，请校验', unverified: '超出校验上限'
}
const actions = { create: '新增', overwrite: '覆盖', skip: '跳过' }
const defaults: DirectoryOptions = { direction: 'upload', policy: 'skip', verify: false, exclude: [] }

export function DirectoryJobsDialog({ sessionId, onClose, onOpen }: {
  sessionId: string; onClose: () => void; onOpen: (job: DirectoryJob) => Promise<void>
}) {
  const [jobs, setJobs] = useState<DirectoryJob[]>(), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [remove, setRemove] = useState<string>()
  useEffect(() => {
    let current = true
    void api.directoryJobs(sessionId).then(result => { if (current) setJobs(result) })
      .catch(e => { if (current) setError(errorMessage(e)) })
    return () => { current = false }
  }, [sessionId])
  async function run(job: DirectoryJob, deleting: boolean) {
    setError('')
    setBusy(true)
    try {
      if (deleting) {
        await api.removeDirectoryJob(sessionId, job.id)
        setJobs(list => list?.filter(item => item.id !== job.id))
        setRemove(undefined)
      } else await onOpen(job)
    } catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }
  return <Modal title="已保存的传输任务" subtitle="只显示本机为当前主机、登录身份和线路保存的任务。每次打开都需重新授权并比较。"
    onClose={() => { if (!busy) onClose() }}>
    <div className="form-body">
      {error && <p className="form-error" role="alert">{error}</p>}
      {!jobs && !error && <p role="status">正在读取任务…</p>}
      {jobs?.length === 0 && <p className="field-hint">暂无任务。选择本地文件夹后，在“比较目录与增量传输”中保存设置。</p>}
      {jobs?.map(job => <div className="directory-job" key={job.id}>
        <div>
          <strong>{job.name}</strong>
          <p>{job.pair.local} {job.options.direction === 'upload' ? '→' : '←'} {job.pair.remote}</p>
          <span className="field-hint">{verbs[job.options.direction]} · {policyLabels[job.options.policy]} · {job.options.exclude.length} 条排除规则</span>
        </div>
        {remove === job.id ? <>
          <Button disabled={busy} onClick={() => setRemove(undefined)}>取消</Button>
          <Button disabled={busy} variant="danger" onClick={() => void run(job, true)}>确认移除</Button>
        </> : <>
          <Button disabled={busy} onClick={() => void run(job, false)}>授权并打开</Button>
          <IconButton disabled={busy} label={'移除任务 ' + job.name} onClick={() => setRemove(job.id)}><Trash2 size={15} /></IconButton>
        </>}
      </div>)}
      <div className="modal-actions"><Button disabled={busy} onClick={onClose}>关闭</Button></div>
    </div>
  </Modal>
}

function detail(info?: DirectoryInfo) {
  if (!info) return '—'
  if (info.kind === 'folder') return '文件夹'
  if (info.kind !== 'file') return '特殊文件'
  return formatBytes(info.size) + (info.modified ? ' · ' + new Date(info.modified * 1000).toLocaleString('zh-CN') : '')
}

function Checklist({ review, options, back, start }: {
  review: DirectoryReview; options: DirectoryOptions; back: () => void; start: (rows: number[], overwrite: boolean) => void
}) {
  const verb = verbs[options.direction]
  const automatic = useMemo(() => review.rows.flatMap((row, index) =>
    row.action === 'create' || (row.action === 'overwrite' && options.policy === 'newer') ? [index] : []), [review, options.policy])
  const [selected, setSelected] = useState(() => new Set(automatic))
  const [filter, setFilter] = useState<'changes' | 'all' | 'selected'>('changes')
  const [page, setPage] = useState(0), [confirm, setConfirm] = useState(false)
  const chosen = [...selected].sort((a, b) => a - b)
  const overwrites = chosen.filter(i => review.rows[i].action === 'overwrite')
  const bytes = chosen.reduce((sum, i) => {
    const source = options.direction === 'upload' ? review.rows[i].local : review.rows[i].remote
    return sum + (source?.kind === 'file' ? source.size : 0)
  }, 0)
  const filtered = confirm ? overwrites : review.rows.flatMap((row, i) =>
    (filter === 'all' || (filter === 'selected' ? selected.has(i) : row.status !== 'same')) ? [i] : [])
  const pages = Math.max(1, Math.ceil(filtered.length / 50)), current = Math.min(page, pages - 1)
  function toggle(index: number, row: DirectoryRow) {
    const next = new Set(selected)
    if (next.has(index)) {
      next.delete(index)
      for (const i of next) if (review.rows[i].path.startsWith(row.path + '/')) next.delete(i)
    } else {
      next.add(index)
      review.rows.forEach((entry, i) => {
        if (entry.action === 'create' && row.path.startsWith(entry.path + '/')) next.add(i)
      })
    }
    setSelected(next)
  }
  return <div className="form-body directory-review">
    {confirm ? <p className="form-error" role="alert">将覆盖以下 {overwrites.length} 个文件，无法撤销。其余勾选的新增项目也会{verb}。</p> :
      <div className="directory-review-tools">
        <select aria-label="显示比较结果" value={filter} onChange={e => { setFilter(e.target.value as typeof filter); setPage(0) }}>
          <option value="changes">仅差异</option><option value="selected">已勾选</option><option value="all">全部</option>
        </select>
        <span>共 {review.rows.length} 项 · 已排除 {review.excluded} 项</span>
        <Button variant="ghost" onClick={() => setSelected(new Set(automatic))}>按策略选择</Button>
        <Button variant="ghost" disabled={!chosen.length} onClick={() => setSelected(new Set())}>清空选择</Button>
      </div>}
    <div className="directory-rows" key={current + filter + String(confirm)}>
      {filtered.slice(current * 50, current * 50 + 50).map(i => {
        const row = review.rows[i]
        return <label className="directory-item" key={row.path} data-action={row.action}>
          {!confirm && <input type="checkbox" aria-label={'选择 ' + row.path} checked={selected.has(i)} disabled={row.action === 'skip'}
            onChange={() => toggle(i, row)} />}
          <span><strong title={row.path}>{row.path}</strong>
            <small>本地 {detail(row.local)}　远程 {detail(row.remote)}</small>
          </span>
          <span>{labels[row.status]}</span>
          <b>{actions[row.action]}</b>
        </label>
      })}
      {!filtered.length && <p className="file-placeholder">{filter === 'selected' ? '尚未勾选项目' : '没有符合条件的差异'}</p>}
    </div>
    {pages > 1 && <div className="directory-review-tools">
      <IconButton label="上一页" disabled={!current} onClick={() => setPage(current - 1)}><ArrowLeft size={14} /></IconButton>
      <span>{current + 1} / {pages}</span>
      <IconButton label="下一页" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ArrowRight size={14} /></IconButton>
    </div>}
    {!confirm && <p className="field-hint">{policyLabels[options.policy]}。{options.verify ? '同大小文件已校验，超限时跳过。' : '大小与修改时间相同时视为相同。'}不会删除文件。</p>}
    <div className="modal-actions">
      <span className="small">已选 {chosen.length} 项 · {formatBytes(bytes)} · 覆盖 {overwrites.length} 项</span>
      <Button onClick={() => { if (confirm) { setConfirm(false); setPage(0) } else back() }}>{confirm ? '返回清单' : '调整设置'}</Button>
      <Button variant={confirm ? 'danger' : 'primary'} disabled={!chosen.length} onClick={() => {
        if (!confirm && overwrites.length) { setConfirm(true); setPage(0) }
        else start(chosen, confirm)
      }}>{confirm ? '确认覆盖并' + verb : verb + '所选'}</Button>
    </div>
  </div>
}

export type DirectoryContext = { local: LocalLocation; label: string; remote: string; job?: DirectoryJob }
export function DirectoryDialog({ sessionId, context, canSave, onClose, onStart }: {
  sessionId: string; context: DirectoryContext; canSave: boolean; onClose: () => void
  onStart: (input: DirectoryTransfer, direction: DirectoryOptions['direction']) => void
}) {
  const { local, remote, job, label } = context
  const [settings, setSettings] = useState(job?.options ?? defaults)
  const [rules, setRules] = useState(settings.exclude.join(', '))
  const [name, setName] = useState(job?.name ?? ''), [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(job), [notice, setNotice] = useState('')
  const [busy, setBusy] = useState<'scan' | 'save'>(), [error, setError] = useState('')
  const [review, setReview] = useState<DirectoryReview>()
  const scanId = useRef<string | undefined>(undefined)
  function cancel() {
    const id = scanId.current
    scanId.current = undefined
    if (id) void api.cancelDirectoryScan(sessionId, id).catch(() => {})
  }
  useEffect(() => cancel, [sessionId])
  function close() { if (busy !== 'save') { cancel(); onClose() } }
  async function submit(save: boolean) {
    const options = directoryOptionsSchema.safeParse({ ...settings, exclude: rules.split(/[,，\n]/).map(s => s.trim()).filter(Boolean) })
    setNotice('')
    if (!options.success) { setError(options.error.issues[0].message); return }
    setError('')
    const input = { sessionId, local, remote, options: options.data }
    if (save) {
      setBusy('save')
      try {
        const next = await api.saveDirectoryJob({ ...input, id: saved?.id, name })
        setSaved(next)
        setNotice('已保存到本机。下次使用时需重新授权。')
        setSaving(false)
      } catch (e) { setError(errorMessage(e)) }
      finally { setBusy(undefined) }
    } else {
      const id = crypto.randomUUID()
      scanId.current = id
      setBusy('scan')
      try {
        const result = await api.compareDirectories({ ...input, scanId: id })
        if (scanId.current === id) setReview(result)
      } catch (e) { if (scanId.current === id) setError(errorMessage(e)) }
      finally { if (scanId.current === id) setBusy(undefined) }
    }
  }
  return <Modal title={review ? '核对增量传输清单' : '比较目录与增量传输'} wide={!!review} onClose={close}
    subtitle={label + (settings.direction === 'upload' ? ' → ' : ' ← ') + remote}>
    {review ? <Checklist review={review} options={settings} back={() => { cancel(); setReview(undefined) }} start={(rows, overwrite) => {
      scanId.current = undefined
      onStart({ sessionId, id: review.id, rows, overwrite }, settings.direction)
    }} /> : <div className="form-body">
      <div className="directory-config">
        <Field label="传输方向">
          <select value={settings.direction} disabled={!!busy}
            onChange={e => setSettings({ ...settings, direction: e.target.value as DirectoryOptions['direction'] })}>
            <option value="upload">上传到远程</option><option value="download">下载到本地</option>
          </select>
        </Field>
        <Field label="同名文件">
          <select value={settings.policy} disabled={!!busy}
            onChange={e => setSettings({ ...settings, policy: e.target.value as DirectoryOptions['policy'] })}>
            {Object.entries(policyLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </Field>
      </div>
      <Field label="排除规则" hint="用逗号分隔文件名、目录名或相对路径，每条可使用一个 *。">
        <input value={rules} disabled={!!busy} maxLength={4200} placeholder=".git, node_modules, *.log" onChange={e => setRules(e.target.value)} />
      </Field>
      <div>
        <label className="directory-verify"><input type="checkbox" checked={settings.verify} disabled={!!busy}
          onChange={e => setSettings({ ...settings, verify: e.target.checked })} />校验同大小文件的内容</label>
        <p className="field-hint">{settings.verify ? `比较时读取两端内容，单个文件最多 ${formatBytes(maxVerifyFile)}，每端合计 ${formatBytes(maxVerifyTotal)}。超限时跳过。`
          : '默认比较大小和修改时间。若时间戳不可靠，可启用校验。'}仅在核对清单后传输，不会删除文件。</p>
      </div>
      {saving && <Field label="任务名称"><input autoFocus maxLength={60} value={name} disabled={!!busy} placeholder="发布网站" onChange={e => setName(e.target.value)} /></Field>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="field-hint" role="status">{notice}</p>}
      <div className="modal-actions">
        {saving ? <>
          <Button disabled={!!busy} onClick={() => setSaving(false)}>返回</Button>
          <Button variant="primary" disabled={!name.trim()} busy={busy === 'save'} onClick={() => void submit(true)}>{saved ? '更新任务' : '确认保存'}</Button>
        </> : <>
          {canSave && <Button variant="ghost" className="directory-save" disabled={!!busy} onClick={() => { setError(''); setSaving(true) }}>
            <Save size={14} />{saved ? '更新任务' : '保存为任务'}
          </Button>}
          <Button onClick={close}>{busy === 'scan' ? '取消比较' : '取消'}</Button>
          <Button variant="primary" busy={busy === 'scan'} onClick={() => void submit(false)}>{busy === 'scan' ? '正在比较…' : '开始比较'}</Button>
        </>}
      </div>
    </div>}
  </Modal>
}
