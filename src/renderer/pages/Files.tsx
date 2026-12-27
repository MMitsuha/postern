import { memo, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUpFromLine, Columns2, Download, Eye, FilePenLine, FolderOpen, FolderPlus, FolderUp, GitCompare, KeyRound, LocateFixed, Pencil, Server, ServerCog, SquareTerminal, Trash2, Upload } from 'lucide-react'
import { maxFileSelection } from '../../shared/schema'
import type { ConflictPolicy, LocalFolder, LocalLocation, RemoteFile, UploadResult } from '../../shared/api'
import { counterpart, type DirectoryJob, type DirectoryOptions, type DirectoryPair, type DirectoryTransfer } from '../../shared/directory'
import { sessionEndpoint, type Notify, type Session } from '../types'
import { isRemoteTerminal, validRemotePath, type FileTarget } from '../terminal-files'
import { api, errorMessage } from '../api'
import { Button, Empty, IconButton, Modal, PageHeader, Presence } from '../components/ui'
import { FilePane } from './FilePane'
import { CompareFilesDialog, PermissionsDialog, CopyDialog, useFileEditors, type FileEditorCache } from './FileDialogs'
import { canTrashSelection, trashDirectory } from '../../shared/remote-trash'
import { allowsMobilePreview } from '../../shared/preview-invite'
import { RemoteSearchDialog } from './RemoteSearchDialog'
import { RemoteTrashDialog } from './RemoteTrash'
import { DeviceHandoff } from '../components/DeviceHandoff'
import { TransferQueue } from './TransferQueue'
import { DirectoryMenu, DirectoryDialog, DirectoryJobsDialog, type DirectoryContext } from './DirectoryTools'
import { RemotePreview } from './RemotePreview'
import './files.css'

type TerminalNavigation = {
  editorCache?: FileEditorCache
  pair?: DirectoryPair
  onPairChange?: (pair: DirectoryPair | null) => void
  target?: FileTarget
  onTargetHandled?: (target: FileTarget) => void
  onInsertPaths?: (paths: string[]) => void
  onSplitDirectory?: (path: string) => void
}
type FilesPageProps = TerminalNavigation & { session?: Session; sessions?: Session[]; notify: Notify; onConnect: () => void }
type DragSource = { local: boolean; path: string; files: RemoteFile[] }

export const FilesPage = memo(function FilesPage({ session, sessions = [], notify, onConnect, ...navigation }: FilesPageProps) {
  if (!session || session.status !== 'connected' || session.host.local) return <div className="page files-page">
    <PageHeader title="SFTP 文件" />
    <Empty title="尚未连接主机" action={<Button variant="primary" onClick={onConnect}><Server size={15} />选择主机</Button>} />
  </div>
  const targets = sessions.filter(item => item.status === 'connected' && !item.host.local && item.id !== session.id)
  return <SessionFiles key={session.id + ':' + (session.attempt ?? 0)} session={session} targets={targets} notify={notify} {...navigation} />
})

function SessionFiles({ session, targets, notify, target, onTargetHandled, onInsertPaths, onSplitDirectory, pair, onPairChange, editorCache }:
  TerminalNavigation & { session: Session; targets: Session[]; notify: Notify }) {
  const [path, setPath] = useState('/'), [files, setFiles] = useState<RemoteFile[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [creating, setCreating] = useState<{ path: string } | null>(null)
  const [renaming, setRenaming] = useState<RemoteFile | null>(null), [deleting, setDeleting] = useState<RemoteFile[] | null>(null)
  const [operation, setOperation] = useState<{ kind: 'compare' | 'chmod' | 'copy'; items: RemoteFile[] }
    | { kind: 'preview'; path: string; offset?: number } | { kind: 'trash'; items?: RemoteFile[] } | { kind: 'search' } | null>(null)
  const [reveal, setReveal] = useState<FileTarget>()
  const replacementRefresh = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [sending, setSending] = useState<{ path: string; line: number }>()
  const [conflict, setConflict] = useState<ConflictPolicy>('skip')
  const [overwrite, setOverwrite] = useState<{ run: () => void } | null>(null)
  const [local, setLocal] = useState<LocalFolder>(), [localBusy, setLocalBusy] = useState(false)
  const [localSelected, setLocalSelected] = useState<string[]>([])
  const [binding, setBinding] = useState<{ root: LocalLocation; pair: DirectoryPair }>()
  const [pairing, setPairing] = useState(false)
  const [tools, setTools] = useState<'jobs' | DirectoryContext>()
  const localListing = useRef<{ sequence: number; active?: LocalLocation; pending: boolean; refresh: boolean }>({
    sequence: 0, pending: false, refresh: false
  })
  const drag = useRef<DragSource | null>(null)
  const listing = useRef({ path: '/', requestedPath: '/', sequence: 0, mounted: false, refreshOnFailure: false,
    loaded: false, pendingTarget: undefined as FileTarget | undefined })
  const sessionId = session.id
  const selectedFiles = files.filter(file => selected.includes(file.name))
  const single = selectedFiles.length === 1 ? selectedFiles[0] : undefined
  const tooMany = selectedFiles.length > maxFileSelection
  const location = local && { rootId: local.rootId, path: local.path }
  const terminal = isRemoteTerminal(session) ? session : undefined
  const cwd = terminal?.shell?.cwd
  const canSave = !session.host.temporary
  const editors = useFileEditors({
    sessionId, session, cache: editorCache,
    saved: file => {
      notify('已保存文件')
      refreshAfterChange(file.slice(0, file.lastIndexOf('/')) || '/')
    },
    onSend: allowsMobilePreview(session.host) ? (path, line) => setSending({ path, line }) : undefined
  })

  function unlink() {
    setBinding(undefined)
    onPairChange?.(null)
  }

  async function togglePair() {
    if (binding) { unlink(); return }
    if (!location) return
    const left = localListing.current.sequence, right = listing.current.sequence
    setPairing(true)
    try {
      const next = await api.pairDirectories(sessionId, location, path)
      if (left !== localListing.current.sequence || right !== listing.current.sequence) return
      setBinding({ root: location, pair: next })
      onPairChange?.(next)
      notify('目录已配对，两侧将按相对路径联动。')
    } catch (e) { notify(errorMessage(e), 'error') }
    finally { setPairing(false) }
  }

  async function loadLocal(destination?: LocalLocation, mode: 'navigate' | 'mirror' | 'refresh' = 'navigate', restore?: DirectoryPair) {
    if (!listing.current.mounted) return
    const current = localListing.current
    const remoteSequence = listing.current.sequence
    const seq = ++current.sequence
    current.pending = true
    setLocalBusy(true)
    try {
      const result = restore ? await api.authorizeDirectory(sessionId, restore) :
        destination ? await api.listLocalFiles(sessionId, destination) : await api.chooseLocalFolder(sessionId)
      if (!result || seq !== current.sequence) return
      current.active = { rootId: result.rootId, path: result.path }
      current.refresh = false
      setLocal(result)
      setLocalSelected([])
      if (!destination) {
        if (binding || (pair && !restore)) unlink()
      } else if (mode === 'navigate' && binding && binding.root.rootId === result.rootId && listing.current.sequence === remoteSequence) {
        const next = counterpart('/' + binding.root.path, binding.pair.remote, '/' + result.path)
        if (!next) notify('已离开配对范围，远程目录保持原位。', 'error')
        else if (next !== listing.current.path || next !== listing.current.requestedPath) void load(next, false, 'mirror')
      }
      return result
    } catch (e) {
      if (seq !== current.sequence) return
      if (restore) throw e
      notify((mode === 'mirror' ? '本地对应目录不可用，已停留在原处。' : '') + errorMessage(e), 'error')
    }
    finally {
      if (seq === current.sequence) {
        current.pending = false
        setLocalBusy(false)
        if (current.refresh && current.active) {
          current.refresh = false
          void loadLocal(current.active, 'refresh')
        }
      }
    }
  }

  function refreshLocal() {
    const current = localListing.current
    if (!location || location.rootId !== current.active?.rootId || location.path !== current.active.path) return
    if (current.pending) current.refresh = true
    else void loadLocal(location, 'refresh')
  }
  async function load(destination: string | FileTarget, backgroundRefresh = false, mode: 'navigate' | 'mirror' | 'restore' = 'navigate') {
    const current = listing.current
    if (!sessionId || !current.mounted) return
    const localSequence = localListing.current.sequence
    const link = typeof destination === 'string' ? undefined : destination
    const nextPath = typeof destination === 'string' ? destination : destination.path
    let next = nextPath.replace(/\/+$/, '') || '/'
    const seq = ++current.sequence
    if (current.pendingTarget && !link) onTargetHandled?.(current.pendingTarget)
    current.pendingTarget = link
    current.requestedPath = next
    setBusy(true)
    if (!backgroundRefresh) setError('')
    async function read(directory: string) {
      if (binding && mode !== 'restore') {
        const checked = await api.pairDirectories(sessionId, binding.root, directory)
        if (seq !== current.sequence) return []
        if (checked.identity !== binding.pair.identity || checked.scope !== binding.pair.scope) throw new Error('配对目录已变化，请重新配对。')
      }
      return api.listFiles(sessionId, directory)
    }
    try {
      let result: RemoteFile[] | undefined, item: RemoteFile | undefined
      if (link && !validRemotePath(link.path)) throw new Error('远程路径无效。')
      // SFTP exposes a listing, not a separate stat call. A directory can
      // still be readable even if its parent cannot be listed.
      if (link && !link.path.endsWith('/') && next !== session.shell?.cwd) {
        const slash = next.lastIndexOf('/'), parent = next.slice(0, slash) || '/', name = next.slice(slash + 1)
        const siblings = await read(parent).catch(() => undefined)
        if (seq !== current.sequence) return
        const match = siblings?.find(file => file.name === name)
        if (match && !match.isDirectory) {
          item = match
          next = parent
          result = siblings
        }
      }
      result ??= await read(next)
      if (seq !== current.sequence) return
      if (next !== current.path || link) {
        if (mode !== 'restore') setTools(undefined)
        setCreating(null)
        setRenaming(null)
        setDeleting(null)
        setOperation(null)
        setReveal(link)
        if (link && item && !item.isSymlink) editors.open([link])
        if (item?.isSymlink) setError('无法编辑符号链接。')
        setOverwrite(null)
      }
      if (backgroundRefresh && next === current.path) {
        const names = new Set(result.map(file => file.name))
        setSelected(previous => previous.filter(name => names.has(name)))
      } else setSelected(item ? [item.name] : [])
      current.path = current.requestedPath = next
      current.loaded = true
      current.refreshOnFailure = false
      setFiles(result)
      setPath(next)
      if (binding && mode === 'navigate' && !backgroundRefresh && localListing.current.sequence === localSequence) {
        const peer = counterpart(binding.pair.remote, '/' + binding.root.path, next)
        if (!peer) notify('已离开配对范围，本地目录保持原位。', 'error')
        // Returning to the displayed path must supersede an older mirror still in flight.
        else if (localListing.current.pending || peer.slice(1) !== localListing.current.active?.path) {
          void loadLocal({ rootId: binding.root.rootId, path: peer.slice(1) }, 'mirror')
        }
      }
      return true
    } catch (e) {
      if (seq !== current.sequence) return
      current.requestedPath = current.path
      if (mode === 'mirror') notify('远程对应目录不可用，已停留在原处。' + errorMessage(e), 'error')
      else setError(errorMessage(e))
      if (current.refreshOnFailure) {
        current.refreshOnFailure = false
        void load(current.path, true)
      }
    } finally {
      if (seq === current.sequence) {
        current.pendingTarget = undefined
        setBusy(false)
        if (link) onTargetHandled?.(link)
      }
    }
  }
  async function restorePair(saved: DirectoryPair, job?: DirectoryJob) {
    const remoteSequence = listing.current.sequence
    const chosen = await loadLocal(undefined, 'navigate', saved)
    if (!chosen || listing.current.sequence !== remoteSequence) return
    const root = { rootId: chosen.rootId, path: chosen.path }
    if (!await load(saved.remote, false, 'restore')) throw new Error('远程目录不可用，请检查路径。')
    if (localListing.current.active?.rootId !== root.rootId) return
    if (job) {
      if (pair && !binding) unlink()
      setTools({ job, local: root, label: chosen.label, remote: saved.remote })
    } else {
      setBinding({ root, pair: saved })
      onPairChange?.(saved)
    }
  }
  useEffect(() => {
    if (!sessionId) return
    const current = listing.current
    current.mounted = true
    if (!target) {
      const homeSequence = current.sequence
      setBusy(true)
      void api.homeDirectory(sessionId).catch(() => '/').then(home => {
        if (current.sequence === homeSequence) void load(home)
      })
    }
    return () => {
      current.mounted = false
      clearTimeout(replacementRefresh.current)
      current.sequence++
      localListing.current.sequence++
    }
  }, [sessionId])
  useEffect(() => {
    if (target) { void load(target); return }
    // Visited pages stay mounted. Withdrawing a pending link must prevent
    // the hidden file page from opening a modal after the user navigates away.
    const current = listing.current
    if (!current.pendingTarget) return
    current.sequence++
    current.pendingTarget = undefined
    current.requestedPath = current.path
    if (!current.loaded || current.refreshOnFailure) void load(current.path, true)
    else setBusy(false)
  }, [target])
  function child(name: string): string { return `${path.replace(/\/$/, '')}/${name}` }
  function refreshAfterChange(originPath: string) {
    const current = listing.current
    if (current.requestedPath === originPath) void load(originPath, true)
    // Keep the newer navigation in flight. Its fallback may still show the changed directory.
    else if (current.path === originPath) current.refreshOnFailure = true
  }
  async function runTransfer(verb: '上传' | '下载' | '复制', start: () => Promise<UploadResult>, reviewed = false) {
    try {
      const { names, failed, skipped, cancelled } = await start()
      if (names.length) notify(names.length === 1 ? names[0] + ' 已' + verb : `已${verb} ${names.length} 个项目`)
      if (skipped) notify(`已跳过 ${skipped} 个同名项目`)
      if (failed.length) {
        const status = reviewed ? '已停止' + verb : '部分' + verb + '失败'
        notify(`${status}：${failed[0].name}：${failed[0].error}`, 'error')
      }
      if (reviewed && cancelled) notify(`已取消后续${verb}，已完成 ${names.length} 项。`)
      if (names.length || failed.length || skipped) {
        if (verb === '上传') refreshAfterChange(path)
        if (verb === '下载') refreshLocal()
      }
    } catch (e) { notify(verb + '失败：' + errorMessage(e), 'error') }
  }
  function transfer(verb: '上传' | '下载' | '复制', start: () => Promise<UploadResult>, count = 1) {
    if (count > maxFileSelection) { notify(`单次最多 ${maxFileSelection} 项`, 'error'); return }
    if (!count) return
    if (conflict === 'overwrite') setOverwrite({ run: () => void runTransfer(verb, start) })
    else void runTransfer(verb, start)
  }

  function startReviewed(input: DirectoryTransfer, direction: DirectoryOptions['direction']) {
    setTools(undefined)
    void runTransfer(direction === 'upload' ? '上传' : '下载', () => api.transferDirectory(input), true)
  }

  function uploadLocal(items: RemoteFile[]) {
    if (location) transfer('上传', () => api.uploadLocal(sessionId, path, location, items.map(file => file.name), conflict), items.length)
  }
  function download(items: RemoteFile[]) {
    transfer('下载', () => api.download(sessionId, items.map(item => child(item.name)), conflict, location), items.length)
  }
  function insertPaths() {
    const paths = selectedFiles.length ? selectedFiles.map(file => child(file.name)) : [path]
    if (!paths.every(validRemotePath)) { notify('无法插入路径，请检查长度和控制字符。', 'error'); return }
    onInsertPaths?.(paths)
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
    notify('已修改权限')
    closeOperation()
    refreshAfterChange(path)
  }
  return <div className="page files-page">
    <PageHeader title="SFTP 文件" subtitle={sessionEndpoint(session)} action={<div className="header-actions file-actions">
      {editors.resume}
      <DirectoryMenu ready={!!local && listing.current.loaded} busy={busy || localBusy || pairing} paired={binding?.pair}
        onSearch={() => setOperation({ kind: 'search' })}
        onTrash={trashDirectory.safeParse(path).success ? () => setOperation({ kind: 'trash' }) : undefined}
        canSave={canSave} onPair={() => void togglePair()} onJobs={() => setTools('jobs')}
        onCompare={() => {
          if (location && local) setTools({ local: location, label: local.label + (local.path ? '/' + local.path : ''), remote: path })
        }} />
      <label className="file-conflict">同名项目
        <select value={conflict} aria-label="同名处理" onChange={event => setConflict(event.target.value as ConflictPolicy)}>
          <option value="skip">跳过</option><option value="rename">自动重命名</option><option value="overwrite">覆盖</option>
        </select>
      </label>
      {selected.length > 0 ? <>
        <Button disabled={tooMany} onClick={() => download(selectedFiles)}><Download size={14} />下载</Button>
        {!!selectedFiles.length && selectedFiles.every(file => !file.isDirectory && !file.isSymlink) &&
          <IconButton label={single ? '编辑文本' : '批量打开文本'} disabled={tooMany}
            onClick={() => editors.open(selectedFiles.map(file => ({ path: child(file.name) })))}><FilePenLine size={16} /></IconButton>}
        {single && <>
          {!single.isDirectory && !single.isSymlink && <IconButton label="预览文件" onClick={() => setOperation({ kind: 'preview', path: child(single.name) })}><Eye size={16} /></IconButton>}
          {!single.isDirectory && !single.isSymlink && targets.length > 0 && <IconButton label="跨主机对比" onClick={() => setOperation({ kind: 'compare', items: [single] })}><GitCompare size={16} /></IconButton>}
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
          {pair ? <>
            <p>工作区配对 · {pair.local} ↔ {pair.remote}</p>
            <Button busy={localBusy} disabled={busy} onClick={() => void restorePair(pair).catch(e => notify(errorMessage(e), 'error'))}>
              <FolderOpen size={15} />重新授权并配对
            </Button>
            <Button variant="ghost" disabled={localBusy} onClick={unlink}>解除目录配对</Button>
          </> : <>
            <p>选择要授权给当前会话的文件夹。</p>
            <Button busy={localBusy} onClick={() => void loadLocal()}><FolderOpen size={15} />选择本地文件夹</Button>
          </>}
        </div> : undefined}
      </FilePane>
      <FilePane label={session.host.name} hostId={session.host.id} path={path} files={files} busy={busy} error={error}
        terminal={onInsertPaths ? terminal : undefined} onSplitDirectory={terminal && onSplitDirectory} reveal={reveal}
        selected={selected} setSelected={setSelected} load={load} transfer={download}
        onDrag={items => { drag.current = items && { local: false, path, files: items } }}
        onDrop={items => drop(false, items)}
        actions={terminal && <>
          {cwd && validRemotePath(cwd) && <Button variant="ghost" aria-label="转到终端当前目录" title={'转到终端当前目录 ' + cwd}
            onClick={() => void load(cwd)}><LocateFixed size={14} />终端目录</Button>}
          {onInsertPaths && <Button variant="ghost" disabled={busy || tooMany} title={selected.length ? '将所选路径插入原终端' : '将当前目录路径插入原终端'}
            onClick={insertPaths}><SquareTerminal size={14} />插入路径</Button>}
          {onSplitDirectory && <IconButton label="在当前目录打开分屏" disabled={busy || !validRemotePath(path)}
            onClick={() => onSplitDirectory(path)}><Columns2 size={15} /></IconButton>}
        </>} />
    </div>
    <TransferQueue sessionId={sessionId} notify={notify} onRetry={direction => {
      if (direction === 'upload') refreshAfterChange(path)
      if (direction === 'download') refreshLocal()
    }} />
    <Presence>{tools === 'jobs' && <DirectoryJobsDialog sessionId={sessionId} onClose={() => setTools(undefined)}
      onOpen={job => restorePair(job.pair, job)} />}</Presence>
    <Presence>{tools && tools !== 'jobs' && <DirectoryDialog sessionId={sessionId} context={tools} canSave={canSave}
      onClose={() => setTools(undefined)} onStart={startReviewed} />}</Presence>
    {editors.dialog}
    {sending && <DeviceHandoff session={session} initial={{ kind: 'file', ...sending }} notify={notify} onClose={() => setSending(undefined)} />}
    <Presence>{operation?.kind === 'preview' && <RemotePreview sessionId={sessionId} path={operation.path} initialOffset={operation.offset} onClose={closeOperation} />}</Presence>
    <Presence>{operation?.kind === 'compare' && <CompareFilesDialog session={session} path={child(operation.items[0].name)} targets={targets} close={closeOperation} />}</Presence>
    <Presence>{operation?.kind === 'trash' && <RemoteTrashDialog sessionId={sessionId} directory={path} items={operation.items}
      onClose={closeOperation} onChanged={() => { setSelected([]); refreshAfterChange(path) }} />}</Presence>
    <Presence>{operation?.kind === 'search' && <RemoteSearchDialog sessionId={sessionId} path={path}
      onClose={closeOperation} onSaved={paths => {
        if (!listing.current.mounted) return
        editors.changed(paths)
        clearTimeout(replacementRefresh.current)
        replacementRefresh.current = setTimeout(() => refreshAfterChange(path), 250)
      }} onOpen={(file, line, size, offset) => {
        if (size > 1024 * 1024) setOperation({ kind: 'preview', path: file, offset })
        else { closeOperation(); editors.open([{ path: file, line }]) }
      }} />}</Presence>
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
    <Presence>{deleting && <Modal title="删除所选项目？"
      subtitle={(deleting.length === 1 ? `“${deleting[0].name}”` : `已选择 ${deleting.length} 个项目`) + '。永久删除包含文件夹内的全部内容，无法撤销。'}
      onClose={() => setDeleting(null)}>
      <div className="modal-actions">
        <Button onClick={() => setDeleting(null)}>取消</Button>
        <Button variant="danger" onClick={() => void remove()}>永久删除</Button>
        {canTrashSelection(path, deleting) && <Button variant="primary" onClick={() => {
          setOperation({ kind: 'trash', items: deleting })
          setDeleting(null)
        }}>移到回收站…</Button>}
      </div>
    </Modal>}</Presence>
  </div>
}
