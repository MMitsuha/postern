import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUpFromLine, Download, FilePenLine, FolderOpen, FolderPlus, FolderUp, HardDriveDownload, KeyRound, Pencil, Server, ServerCog, Trash2, Upload } from 'lucide-react'
import { maxFileSelection } from '../../shared/schema'
import type { ConflictPolicy, LocalFolder, LocalLocation, RemoteFile, UploadResult } from '../../shared/api'
import { sessionEndpoint, type Notify, type Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Empty, IconButton, Modal, PageHeader, Presence } from '../components/ui'
import { FilePane } from './FilePane'
import { TextEditor, PermissionsDialog, CopyDialog } from './FileDialogs'
import { TransferQueue } from './TransferQueue'
import './files.css'

type FilesPageProps = { session?: Session; sessions?: Session[]; notify: Notify; onConnect: () => void }
type DragSource = { local: boolean; path: string; files: RemoteFile[] }

export function FilesPage({ session, sessions = [], notify, onConnect }: FilesPageProps) {
  if (!session || session.status !== 'connected' || session.host.local) return <div className="page files-page">
    <PageHeader title="SFTP 文件" subtitle="本地与远程双栏文件管理，支持拖放传输。" />
    <Empty icon={<FolderOpen size={30} strokeWidth={1.5} />} title="尚未连接主机" description="连接一台 SSH 主机后，即可浏览远程文件并在本机与服务器之间传输。" action={<Button variant="primary" onClick={onConnect}><Server size={15} />选择主机</Button>} />
  </div>
  const targets = sessions.filter(item => item.status === 'connected' && !item.host.local && item.id !== session.id)
  return <SessionFiles key={session.id} session={session} targets={targets} notify={notify} />
}

function SessionFiles({ session, targets, notify }: { session: Session; targets: Session[]; notify: Notify }) {
  const [path, setPath] = useState('/'), [files, setFiles] = useState<RemoteFile[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [creating, setCreating] = useState<{ path: string } | null>(null)
  const [renaming, setRenaming] = useState<RemoteFile | null>(null), [deleting, setDeleting] = useState<RemoteFile[] | null>(null)
  const [operation, setOperation] = useState<{ kind: 'edit' | 'chmod' | 'copy'; items: RemoteFile[] } | null>(null)
  const [conflict, setConflict] = useState<ConflictPolicy>('skip')
  const [overwrite, setOverwrite] = useState<{ run: () => void } | null>(null)
  const [local, setLocal] = useState<LocalFolder>(), [localBusy, setLocalBusy] = useState(false)
  const [localSelected, setLocalSelected] = useState<string[]>([])
  const localListing = useRef<{ sequence: number; active?: LocalLocation; pending: boolean; refresh: boolean }>({
    sequence: 0, pending: false, refresh: false
  })
  const drag = useRef<DragSource | null>(null)
  const listing = useRef({ path: '/', requestedPath: '/', sequence: 0, mounted: false, refreshOnFailure: false })
  const sessionId = session.id
  const selectedFiles = files.filter(file => selected.includes(file.name))
  const single = selectedFiles.length === 1 ? selectedFiles[0] : undefined
  const tooMany = selectedFiles.length > maxFileSelection
  const location = local && { rootId: local.rootId, path: local.path }

  async function loadLocal(destination?: LocalLocation) {
    if (!listing.current.mounted) return
    const current = localListing.current
    const seq = ++current.sequence
    current.pending = true
    setLocalBusy(true)
    try {
      const result = destination ? await api.listLocalFiles(sessionId, destination) : await api.chooseLocalFolder(sessionId)
      if (!result || seq !== current.sequence) return
      current.active = { rootId: result.rootId, path: result.path }
      current.refresh = false
      setLocal(result)
      setLocalSelected([])
    } catch (e) { if (seq === current.sequence) notify(errorMessage(e), 'error') }
    finally {
      if (seq === current.sequence) {
        current.pending = false
        setLocalBusy(false)
        if (current.refresh && current.active) {
          current.refresh = false
          void loadLocal(current.active)
        }
      }
    }
  }

  function refreshLocal() {
    const current = localListing.current
    if (!location || location.rootId !== current.active?.rootId || location.path !== current.active.path) return
    if (current.pending) current.refresh = true
    else void loadLocal(location)
  }
  async function load(nextPath: string, backgroundRefresh = false) {
    const current = listing.current
    if (!sessionId || !current.mounted) return
    const next = nextPath.replace(/\/+$/, '') || '/'
    const seq = ++current.sequence
    current.requestedPath = next
    setBusy(true)
    if (!backgroundRefresh) setError('')
    try {
      const result = await api.listFiles(sessionId, next)
      if (seq !== current.sequence) return
      if (next !== current.path) {
        setCreating(null)
        setRenaming(null)
        setDeleting(null)
        setOperation(null)
        setOverwrite(null)
      }
      current.path = next
      current.refreshOnFailure = false
      setFiles(result)
      setPath(next)
      setSelected([])
    } catch (e) {
      if (seq !== current.sequence) return
      current.requestedPath = current.path
      setError(errorMessage(e))
      if (current.refreshOnFailure) {
        current.refreshOnFailure = false
        void load(current.path, true)
      }
    } finally {
      if (seq === current.sequence) setBusy(false)
    }
  }
  useEffect(() => {
    if (!sessionId) return
    const current = listing.current
    current.mounted = true
    const homeSequence = current.sequence
    setBusy(true)
    void api.homeDirectory(sessionId).catch(() => '/').then(home => {
      if (current.sequence === homeSequence) void load(home)
    })
    return () => {
      current.mounted = false
      current.sequence++
      localListing.current.sequence++
    }
  }, [sessionId])
  function child(name: string): string { return `${path.replace(/\/$/, '')}/${name}` }
  function refreshAfterChange(originPath: string) {
    const current = listing.current
    if (current.requestedPath === originPath) void load(originPath, true)
    // Keep the newer navigation in flight. Its fallback may still show the changed directory.
    else if (current.path === originPath) current.refreshOnFailure = true
  }
  function transfer(verb: '上传' | '下载' | '复制', start: () => Promise<UploadResult>, count = 1) {
    if (count > maxFileSelection) { notify(`单次最多 ${maxFileSelection} 项`, 'error'); return }
    if (!count) return
    async function run() {
      try {
        const { names, failed, skipped } = await start()
        if (names.length) notify(names.length === 1 ? names[0] + ' 已' + verb : `已${verb} ${names.length} 个项目`)
        if (skipped) notify(`已跳过 ${skipped} 个同名项目`)
        if (failed.length) notify(`部分${verb}失败：${failed[0].name}：${failed[0].error}`, 'error')
        if (names.length || failed.length || skipped) {
          if (verb === '上传') refreshAfterChange(path)
          if (verb === '下载') refreshLocal()
        }
      } catch (e) { notify(verb + '失败：' + errorMessage(e), 'error') }
    }
    if (conflict === 'overwrite') setOverwrite({ run })
    else void run()
  }

  function uploadLocal(items: RemoteFile[]) {
    if (location) transfer('上传', () => api.uploadLocal(sessionId, path, location, items.map(file => file.name), conflict), items.length)
  }
  function download(items: RemoteFile[]) {
    transfer('下载', () => api.download(sessionId, items.map(item => child(item.name)), conflict, location), items.length)
  }
  function drop(toLocal: boolean, external: File[]) {
    const source = drag.current
    drag.current = null
    if (source) {
      if (source.local && !toLocal && source.path === location?.path) uploadLocal(source.files)
      if (!source.local && toLocal && source.path === path) download(source.files)
    } else if (!toLocal && external.length) {
      transfer('上传', () => api.uploadDropped(sessionId, path, external, conflict), external.length)
    }
  }
  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session || !creating) return
    const form = new FormData(event.currentTarget), name = String(form.get('name') || '').trim()
    if (!name || name === '.' || name === '..' || name.includes('/')) { notify('请输入不含斜杠的文件夹名称。', 'error'); return }
    try {
      await api.createDirectory(session.id, child(name))
      setCreating(current => current === creating ? null : current)
      notify('文件夹已创建')
      refreshAfterChange(creating.path)
    }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session || !renaming) return
    const form = new FormData(event.currentTarget), name = String(form.get('name') || '').trim()
    if (!name || name === '.' || name === '..' || name.includes('/')) { notify('请输入不含斜杠的新名称。', 'error'); return }
    if (files.some(file => file.name === name && file.name !== renaming.name)) { notify('同名项目已存在，请换一个名称。', 'error'); return }
    try {
      await api.rename(session.id, child(renaming.name), child(name))
      setRenaming(current => current === renaming ? null : current)
      notify('已重命名')
      refreshAfterChange(path)
    }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function remove() {
    if (!session || !deleting?.length) return
    try {
      const count = await api.remove(session.id, deleting.map(file => child(file.name)))
      notify(`已删除 ${count} 个项目`)
    }
    catch (e) { notify(errorMessage(e), 'error') }
    finally {
      setDeleting(current => current === deleting ? null : current)
      // A recursive delete can remove entries before reporting a failure.
      refreshAfterChange(path)
    }
  }
  function closeOperation() { setOperation(null) }
  function saved() {
    notify(operation?.kind === 'edit' ? '已保存文件' : '已修改权限')
    closeOperation()
    refreshAfterChange(path)
  }
  return <div className="page files-page">
    <PageHeader title="SFTP 文件" subtitle={sessionEndpoint(session)} action={<div className="header-actions file-actions">
      <label className="file-conflict">同名项目
        <select value={conflict} aria-label="同名处理" onChange={event => setConflict(event.target.value as ConflictPolicy)}>
          <option value="skip">跳过</option><option value="rename">自动重命名</option><option value="overwrite">覆盖</option>
        </select>
      </label>
      {selected.length > 0 ? <>
        <Button disabled={tooMany} onClick={() => download(selectedFiles)}><Download size={14} />下载</Button>
        {single && <>
          {!single.isDirectory && !single.isSymlink && <IconButton label="编辑文本" onClick={() => setOperation({ kind: 'edit', items: [single] })}><FilePenLine size={16} /></IconButton>}
          {!single.isSymlink && <IconButton label="修改权限" onClick={() => setOperation({ kind: 'chmod', items: [single] })}><KeyRound size={16} /></IconButton>}
          <IconButton label="重命名" onClick={() => setRenaming(single)}><Pencil size={16} /></IconButton>
        </>}
        {targets.length > 0 && <IconButton label="复制到其他主机" disabled={tooMany} onClick={() => setOperation({ kind: 'copy', items: selectedFiles })}><ServerCog size={16} /></IconButton>}
        <Button variant="danger" disabled={tooMany} onClick={() => setDeleting(selectedFiles)}><Trash2 size={14} />删除</Button>
      </> : <>
        <Button onClick={() => setCreating({ path })}><FolderPlus size={15} />新建文件夹</Button>
        <Button onClick={() => transfer('上传', () => api.upload(sessionId, path, conflict, true))}><FolderUp size={15} />上传文件夹</Button>
        <Button variant="primary" onClick={() => transfer('上传', () => api.upload(sessionId, path, conflict))}><ArrowUpFromLine size={15} />上传文件</Button>
      </>}
    </div>} />
    <div className="file-panes">
      <FilePane key={local?.rootId ?? 'local'} local label={local?.label ?? ''} path={'/' + (local?.path ?? '')} files={local?.files ?? []} busy={localBusy}
        selected={localSelected} setSelected={setLocalSelected}
        load={next => { if (location) void loadLocal({ rootId: location.rootId, path: next.replace(/^\/+|\/+$/g, '') }) }}
        onDrag={items => { drag.current = items && { local: true, path: local?.path ?? '', files: items } }}
        onDrop={items => drop(true, items)} transfer={uploadLocal}
        actions={local && <>
          {localSelected.length > 0 && <Button variant="ghost" disabled={localSelected.length > maxFileSelection} onClick={() => uploadLocal(local.files.filter(file => localSelected.includes(file.name)))}><Upload size={14} />上传所选</Button>}
          <IconButton label="更换本地文件夹" onClick={() => void loadLocal()} disabled={localBusy}><FolderOpen size={16} /></IconButton>
        </>}>
        {!local ? <div className="file-authorize">
          <span className="file-authorize-icon" aria-hidden="true"><HardDriveDownload size={22} /></span>
          <p>授权一个本地文件夹，即可在两栏之间拖放上传或下载。</p>
          <Button busy={localBusy} onClick={() => void loadLocal()}><FolderOpen size={15} />选择本地文件夹</Button>
        </div> : undefined}
      </FilePane>
      <FilePane label={session.host.name} hostId={session.host.id} path={path} files={files} busy={busy} error={error}
        selected={selected} setSelected={setSelected} load={load} transfer={download}
        onDrag={items => { drag.current = items && { local: false, path, files: items } }}
        onDrop={items => drop(false, items)} />
    </div>
    <TransferQueue sessionId={sessionId} notify={notify} onRetry={direction => {
      if (direction === 'upload') refreshAfterChange(path)
      if (direction === 'download') refreshLocal()
    }} />
    <Presence>{operation?.kind === 'edit' && <TextEditor sessionId={sessionId} path={child(operation.items[0].name)} close={closeOperation} saved={saved} />}</Presence>
    <Presence>{operation?.kind === 'chmod' && <PermissionsDialog sessionId={sessionId} path={child(operation.items[0].name)} mode={operation.items[0].mode} close={closeOperation} saved={saved} />}</Presence>
    <Presence>{operation?.kind === 'copy' && <CopyDialog targets={targets} count={operation.items.length} close={closeOperation} copy={(target, destination) => {
      closeOperation()
      transfer('复制', () => api.copyRemote(sessionId, operation.items.map(file => child(file.name)), target, destination, conflict), operation.items.length)
    }} />}</Presence>
    <Presence>{overwrite && <Modal title="覆盖同名项目？" subtitle="目标位置的同名文件将被替换，此操作无法撤销。" onClose={() => setOverwrite(null)}>
      <div className="modal-actions"><Button onClick={() => setOverwrite(null)}>取消</Button>
        <Button variant="danger" onClick={() => { setOverwrite(null); overwrite.run() }}>确认覆盖</Button>
      </div>
    </Modal>}</Presence>
    <Presence>{creating && <Modal title="新建文件夹" subtitle={`在 ${creating.path} 中创建。`} onClose={() => setCreating(null)}><form className="form-body" onSubmit={createFolder}><label className="field"><span className="field-label">文件夹名称</span><input autoFocus name="name" required maxLength={255} /></label><div className="modal-actions"><Button type="button" onClick={() => setCreating(null)}>取消</Button><Button type="submit" variant="primary">创建</Button></div></form></Modal>}</Presence>
    <Presence>{renaming && <Modal title="重命名" subtitle={renaming.name} onClose={() => setRenaming(null)}><form className="form-body" onSubmit={rename}><label className="field"><span className="field-label">新名称</span><input autoFocus name="name" required maxLength={255} defaultValue={renaming.name} /></label><div className="modal-actions"><Button type="button" onClick={() => setRenaming(null)}>取消</Button><Button type="submit" variant="primary">重命名</Button></div></form></Modal>}</Presence>
    <Presence>{deleting && <Modal title="删除所选项目？" subtitle={deleting.length === 1 ? `“${deleting[0].name}”${deleting[0].isDirectory ? '及其中的全部内容' : ''}将被永久删除。` : `${deleting.length} 个项目将被永久删除；文件夹会递归删除其中的内容。`} onClose={() => setDeleting(null)}><div className="modal-actions"><Button onClick={() => setDeleting(null)}>取消</Button><Button variant="danger" onClick={() => void remove()}>永久删除</Button></div></Modal>}</Presence>
  </div>
}
