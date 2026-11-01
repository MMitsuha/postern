import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ArrowUpFromLine, Download, File, Folder, FolderOpen, RefreshCw, Server } from 'lucide-react'
import type { RemoteFile } from '../../shared/api'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Empty, IconButton, PageHeader, formatBytes } from '../components/ui'

export function FilesPage({ session, notify, onConnect }: { session?: Session; notify: Notify; onConnect: () => void }) {
  const [path, setPath] = useState('/'), [draft, setDraft] = useState('/'), [files, setFiles] = useState<RemoteFile[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(''), [transfer, setTransfer] = useState('')
  const listRef = useListMotion<HTMLTableSectionElement>(files.map(file => `${path}/${file.name}`).join('|'))
  const sequence = useRef(0)
  const connected = session?.status === 'connected'
  async function load(next: string) {
    if (!session || !connected) return
    const seq = ++sequence.current; setBusy(true); setError('')
    try { const result = await api.listFiles(session.id, next); if (seq === sequence.current) { setFiles(result); setPath(next); setDraft(next) } }
    catch (e) { if (seq === sequence.current) setError(errorMessage(e)) }
    finally { if (seq === sequence.current) setBusy(false) }
  }
  useEffect(() => { setFiles([]); setPath('/'); setDraft('/'); if (connected) void load('/'); return () => { sequence.current++ } }, [session?.id, connected])
  function child(name: string) { return `${path.replace(/\/$/, '')}/${name}` }
  return <div className="page files-page"><PageHeader eyebrow="SFTP" title="SFTP 文件" description="浏览远程目录，在本机与服务器之间传输文件。" action={<Button variant="primary" disabled={!connected || !!transfer} busy={transfer === '上传中'} onClick={async () => { if (!session) return; setTransfer('上传中'); try { const name = await api.upload(session.id, path); if (name) { notify(`${name} 已上传`); void load(path) } } catch (e) { notify(`上传失败：${errorMessage(e)}。同名文件不会被覆盖。`, 'error') } finally { setTransfer('') } }}><ArrowUpFromLine size={15} />上传文件</Button>} />
    {!connected ? <Empty icon={<FolderOpen size={33} strokeWidth={1} />} title="尚未连接主机" description="连接主机后即可浏览目录、上传和下载文件。" action={<Button variant="primary" onClick={onConnect}><Server size={15} />选择主机</Button>} /> : <><div className="file-toolbar"><IconButton label="上级目录" disabled={path === '/'} onClick={() => void load(path.split('/').slice(0, -1).join('/') || '/')}><ArrowUp size={16} /></IconButton><form onSubmit={e => { e.preventDefault(); void load(draft.startsWith('/') ? draft : '/' + draft) }}><Folder size={15} /><input aria-label="远程目录路径" value={draft} onChange={e => setDraft(e.target.value)} /></form><IconButton label="刷新目录" disabled={busy} onClick={() => void load(path)}><RefreshCw size={15} className={busy ? 'spin' : ''} /></IconButton><span className="tag">{session?.host.name}</span></div>{error && <p className="form-error" role="alert">{error}</p>}<table className="file-table"><thead><tr><th>文件名</th><th>大小</th><th>修改时间</th><th /></tr></thead><tbody ref={listRef}>{files.map(file => <tr key={`${path}/${file.name}`} data-motion-key={`${path}/${file.name}`} onDoubleClick={() => { if (file.isDirectory) void load(child(file.name)) }}><td><button className="file-name" onClick={() => { if (file.isDirectory) void load(child(file.name)) }}>{file.isDirectory ? <Folder size={17} className="accent" /> : <File size={17} />}<span>{file.name}</span></button></td><td>{file.isDirectory ? '—' : formatBytes(file.size)}</td><td>{new Date(file.modified * 1000).toLocaleString('zh-CN')}</td><td>{!file.isDirectory && <IconButton label={`下载 ${file.name}`} disabled={!!transfer} onClick={async () => { setTransfer(`下载 ${file.name}`); try { if (await api.download(session!.id, child(file.name))) notify(`${file.name} 已下载`) } catch (e) { notify(errorMessage(e), 'error') } finally { setTransfer('') } }}><Download size={15} /></IconButton>}</td></tr>)}</tbody></table>{!files.length && !busy && !error && <Empty icon={<FolderOpen size={28} />} title="此目录为空" description="可以上传文件，或打开其他目录。" />}<div className="file-status"><span>{files.length} 个项目</span><span>{transfer || 'SFTP · 加密传输'}</span></div></>}
  </div>
}
