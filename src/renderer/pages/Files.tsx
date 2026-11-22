import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUp, ArrowUpFromLine, Download, File, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, Server, Trash2, X } from 'lucide-react'
import type { RemoteFile, TransferEvent } from '../../shared/api'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Empty, IconButton, Modal, PageHeader, Presence, formatBytes } from '../components/ui'

function permissions(file: RemoteFile): string {
  const mode = (file.mode & 0o7777).toString(8).padStart(4, '0')
  return `${file.isDirectory ? 'd' : file.isSymlink ? 'l' : '-'}${mode}`
}
function percent(event: TransferEvent): number { return event.total ? Math.min(100, Math.round(event.transferred / event.total * 100)) : 0 }

export function FilesPage({ session, notify, onConnect }: { session?: Session; notify: Notify; onConnect: () => void }) {
  const [path, setPath] = useState('/'), [draft, setDraft] = useState('/'), [files, setFiles] = useState<RemoteFile[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [selected, setSelected] = useState<string[]>([]), [transfers, setTransfers] = useState<TransferEvent[]>([])
  const [creating, setCreating] = useState(false), [renaming, setRenaming] = useState<RemoteFile | null>(null), [deleting, setDeleting] = useState<RemoteFile[] | null>(null)
  const listRef = useListMotion<HTMLTableSectionElement>(files.map(file => `${path}/${file.name}`).join('|'))
  const sequence = useRef(0)
  const connected = session?.status === 'connected'
  const latest = useRef({ sessionId: session?.id, path })
  latest.current = { sessionId: session?.id, path }
  const selectedFiles = files.filter(file => selected.includes(file.name))
  const canDownload = selectedFiles.length > 0 && selectedFiles.every(file => !file.isDirectory)
  const transferOptions = transfers.filter(item => item.sessionId === session?.id)

  async function load(next: string) {
    if (!session || !connected) return
    const sessionId = session.id
    const seq = ++sequence.current; setBusy(true); setError('')
    try {
      const result = await api.listFiles(sessionId, next)
      if (seq === sequence.current && latest.current.sessionId === sessionId) { setFiles(result); setPath(next); setDraft(next); setSelected([]) }
    } catch (e) { if (seq === sequence.current && latest.current.sessionId === sessionId) setError(errorMessage(e)) }
    finally { if (seq === sequence.current && latest.current.sessionId === sessionId) setBusy(false) }
  }
  useEffect(() => {
    setFiles([]); setPath('/'); setDraft('/'); setSelected([]); setTransfers([])
    if (!connected || !session) { setBusy(false); return () => { sequence.current++ } }
    const sessionId = session.id, homeSequence = sequence.current
    const stillAtStart = () => latest.current.sessionId === sessionId && latest.current.path === '/' && sequence.current === homeSequence
    setBusy(true)
    void api.homeDirectory(sessionId).then(home => {
      if (stillAtStart()) void load(home || '/')
    }).catch(() => { if (stillAtStart()) void load('/') })
    return () => { sequence.current++ }
  }, [session?.id, connected])
  useEffect(() => api.onTransfer(event => {
    if (event.sessionId !== latest.current.sessionId) return
    setTransfers(current => {
      const next = current.some(item => item.id === event.id) ? current.map(item => item.id === event.id ? event : item) : [...current, event]
      if (event.state === 'done' || event.state === 'cancelled') {
        const finished = next.find(item => item.id === event.id)
        if (finished) setTimeout(() => setTransfers(list => list.filter(item => item.id !== event.id)), event.state === 'done' ? 4000 : 1500)
      }
      return next.slice(-20)
    })
  }), [])
  function child(name: string): string { return `${path.replace(/\/$/, '')}/${name}` }
  function toggle(name: string) { setSelected(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]) }
  function toggleAll() { setSelected(selected.length === files.length ? [] : files.map(file => file.name)) }
  function refreshAfterChange(originPath: string, originSequence: number, sessionId: string) {
    if (latest.current.sessionId === sessionId && latest.current.path === originPath && sequence.current === originSequence) void load(originPath)
  }
  async function upload() {
    if (!session) return
    const sessionId = session.id, originPath = path, originSequence = sequence.current
    try {
      const result = await api.upload(sessionId, originPath)
      if (result.names.length) notify(result.names.length === 1 ? `${result.names[0]} 已上传` : `已上传 ${result.names.length} 个文件`)
      if (result.failed.length) notify(`部分上传失败：${result.failed[0].name}：${result.failed[0].error}。同名文件不会被覆盖。`, 'error')
      if (result.names.length) refreshAfterChange(originPath, originSequence, sessionId)
    } catch (e) { notify(`上传失败：${errorMessage(e)}。同名文件不会被覆盖。`, 'error') }
  }
  async function download(items: RemoteFile[]) {
    if (!session || !items.length) return
    const sessionId = session.id
    try {
      const result = await api.download(sessionId, items.map(item => child(item.name)))
      if (result.names.length) notify(result.names.length === 1 ? `${result.names[0]} 已下载` : `已下载 ${result.names.length} 个文件`)
      if (result.failed.length) notify(`部分下载失败：${result.failed[0].name}：${result.failed[0].error}`, 'error')
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session) return
    const form = new FormData(event.currentTarget), name = String(form.get('name') || '').trim()
    if (!name || name === '.' || name === '..' || name.includes('/')) { notify('请输入不含斜杠的文件夹名称。', 'error'); return }
    const originPath = path, originSequence = sequence.current
    try { await api.createDirectory(session.id, child(name)); setCreating(false); notify('文件夹已创建'); refreshAfterChange(originPath, originSequence, session.id) }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session || !renaming) return
    const form = new FormData(event.currentTarget), name = String(form.get('name') || '').trim()
    if (!name || name === '.' || name === '..' || name.includes('/')) { notify('请输入不含斜杠的新名称。', 'error'); return }
    if (files.some(file => file.name === name && file.name !== renaming.name)) { notify('同名项目已存在，请换一个名称。', 'error'); return }
    const originPath = path, originSequence = sequence.current
    try { await api.rename(session.id, child(renaming.name), child(name)); setRenaming(null); notify('已重命名'); refreshAfterChange(originPath, originSequence, session.id) }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function remove() {
    if (!session || !deleting?.length) return
    const originPath = path, originSequence = sequence.current
    try { const count = await api.remove(session.id, deleting.map(file => child(file.name))); setDeleting(null); setSelected([]); notify(`已删除 ${count} 个项目`); refreshAfterChange(originPath, originSequence, session.id) }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  return <div className="page files-page">
    <PageHeader title="SFTP 文件" action={<div className="header-actions">{selected.length > 0 ? <><span className="selection-count">已选择 {selected.length} 项</span><Button disabled={!canDownload} title={canDownload ? undefined : '文件夹暂不支持批量下载'} onClick={() => void download(selectedFiles)}><Download size={14} />下载</Button>{selected.length === 1 && <Button onClick={() => setRenaming(selectedFiles[0])}><Pencil size={14} />重命名</Button>}<Button variant="danger" onClick={() => setDeleting(selectedFiles)}><Trash2 size={14} />删除</Button></> : <><Button onClick={() => setCreating(true)} disabled={!connected}><FolderPlus size={15} />新建文件夹</Button><Button variant="primary" disabled={!connected} onClick={() => void upload()}><ArrowUpFromLine size={15} />上传文件</Button></>}</div>} />
    {!connected ? <Empty icon={<FolderOpen size={33} strokeWidth={1} />} title="尚未连接主机" action={<Button variant="primary" onClick={onConnect}><Server size={15} />选择主机</Button>} /> : <>
      <div className="file-toolbar">
        <IconButton label="上级目录" disabled={path === '/'} onClick={() => void load(path.split('/').slice(0, -1).join('/') || '/')}><ArrowUp size={16} /></IconButton>
        <form onSubmit={event => { event.preventDefault(); void load(draft.startsWith('/') ? draft : '/' + draft) }}><Folder size={15} /><input aria-label="远程目录路径" value={draft} onChange={event => setDraft(event.target.value)} /></form>
        <IconButton label="刷新目录" disabled={busy} onClick={() => void load(path)}><RefreshCw size={15} className={busy ? 'spin' : ''} /></IconButton>
        <span className="tag">{session?.host.name}</span>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="file-table-wrap"><table className="file-table">
        <thead><tr><th className="file-check"><input type="checkbox" aria-label="全选文件" checked={files.length > 0 && selected.length === files.length} onChange={toggleAll} /></th><th>文件名</th><th>权限</th><th>大小</th><th>修改时间</th><th /></tr></thead>
        <tbody ref={listRef}>{files.map(file => <tr key={`${path}/${file.name}`} data-motion-key={`${path}/${file.name}`} className={selected.includes(file.name) ? 'selected' : ''}>
          <td className="file-check"><input type="checkbox" aria-label={`选择 ${file.name}`} checked={selected.includes(file.name)} onChange={() => toggle(file.name)} /></td>
          <td><button className="file-name" title={file.isDirectory ? '打开文件夹' : '选择文件'} onClick={() => { if (file.isDirectory) void load(child(file.name)); else toggle(file.name) }}>{file.isSymlink ? <File size={17} className="accent" /> : file.isDirectory ? <Folder size={17} className="accent" /> : <File size={17} />}<span>{file.name}{file.isSymlink && <small className="symlink-mark">链接</small>}</span></button></td>
          <td className="mono">{permissions(file)}</td>
          <td>{file.isDirectory ? '—' : formatBytes(file.size)}</td>
          <td>{new Date(file.modified * 1000).toLocaleString('zh-CN')}</td>
          <td>{!file.isDirectory && <IconButton label={`下载 ${file.name}`} onClick={() => void download([file])}><Download size={15} /></IconButton>}</td>
        </tr>)}</tbody>
      </table></div>
      {!files.length && !busy && !error && <Empty icon={<FolderOpen size={28} />} title="此目录为空" />}
      {transferOptions.length > 0 && <div className="transfer-list" aria-label="传输队列">{transferOptions.map(event => <div className="transfer-row" key={event.id}>
        <div className="transfer-name"><strong>{event.direction === 'upload' ? '上传' : '下载'} {event.name}</strong><span>{event.state === 'error' ? event.error : event.state === 'cancelled' ? '已取消' : event.state === 'done' ? '完成' : `${formatBytes(event.transferred)} / ${event.total ? formatBytes(event.total) : '—'}`}</span></div>
        <div className="transfer-progress"><span style={{ width: `${event.state === 'done' ? 100 : percent(event)}%` }} className={event.state === 'error' ? 'error' : event.state === 'cancelled' ? 'cancelled' : ''} /></div>
        {(event.state === 'start' || event.state === 'progress') ? <IconButton label={`取消 ${event.name}`} onClick={() => void api.cancelTransfer(event.id)}><X size={14} /></IconButton> : <IconButton label="从列表移除" onClick={() => setTransfers(current => current.filter(item => item.id !== event.id))}><X size={14} /></IconButton>}
      </div>)}</div>}
      <div className="file-status"><span>{files.length} 个项目{selected.length ? ` · 已选 ${selected.length}` : ''}</span>{busy && <span role="status">正在读取目录…</span>}</div>
    </>}
    <Presence>{creating && <Modal title="新建文件夹" subtitle={`在 ${path} 中创建。`} onClose={() => setCreating(false)}><form className="form-body" onSubmit={createFolder}><label className="field"><span className="field-label">文件夹名称</span><input autoFocus name="name" required maxLength={255} /></label><div className="modal-actions"><Button type="button" onClick={() => setCreating(false)}>取消</Button><Button type="submit" variant="primary">创建</Button></div></form></Modal>}</Presence>
    <Presence>{renaming && <Modal title="重命名" subtitle={renaming.name} onClose={() => setRenaming(null)}><form className="form-body" onSubmit={rename}><label className="field"><span className="field-label">新名称</span><input autoFocus name="name" required maxLength={255} defaultValue={renaming.name} /></label><div className="modal-actions"><Button type="button" onClick={() => setRenaming(null)}>取消</Button><Button type="submit" variant="primary">重命名</Button></div></form></Modal>}</Presence>
    <Presence>{deleting && <Modal title="删除所选项目？" subtitle={deleting.length === 1 ? `“${deleting[0].name}”${deleting[0].isDirectory ? '及其中的全部内容' : ''}将被永久删除。` : `${deleting.length} 个项目将被永久删除；文件夹会递归删除其中的内容。`} onClose={() => setDeleting(null)}><div className="modal-actions"><Button onClick={() => setDeleting(null)}>取消</Button><Button variant="danger" onClick={() => void remove()}>永久删除</Button></div></Modal>}</Presence>
  </div>
}
