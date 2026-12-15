import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import { ArrowUp, Download, File, Folder, HardDrive, RefreshCw, Search, Server, Star, Upload } from 'lucide-react'
import { maxFileSelection } from '../../shared/schema'
import type { RemoteFile } from '../../shared/api'
import { useListMotion } from '../motion'
import { IconButton, formatBytes } from '../components/ui'

type PaneProps = {
  local?: boolean
  label: string
  path: string
  files: RemoteFile[]
  selected: string[]
  setSelected: (names: string[]) => void
  busy: boolean
  error?: string
  load: (path: string) => void
  transfer: (files: RemoteFile[]) => void
  onDrag: (files: RemoteFile[] | null) => void
  onDrop: (files: File[]) => void
  actions?: ReactNode
  children?: ReactNode
  hostId?: string
}

function readFavorites(key: string): string[] {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(paths)) return paths.filter(path => typeof path === 'string' && path.startsWith('/'))
  } catch { /* Bookmarks are optional when storage is unavailable. */ }
  return []
}

function Favorites({ hostId, path, load }: Pick<PaneProps, 'path' | 'load'> & { hostId: string }) {
  const key = 'postern.sftp.favorites.' + hostId
  const [paths, setPaths] = useState(() => readFavorites(key))
  const saved = paths.includes(path)
  function toggle() {
    const next = saved ? paths.filter(item => item !== path) : [...paths, path]
    setPaths(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Retain session-only favorites. */ }
  }
  return <>
    <IconButton label={saved ? '取消收藏目录' : '收藏当前目录'} aria-pressed={saved} onClick={toggle}>
      <Star size={16} fill={saved ? 'currentColor' : 'none'} />
    </IconButton>
    {paths.length > 0 && <select className="file-favorites" value="" aria-label="收藏目录" onChange={event => load(event.target.value)}>
      <option value="" disabled>收藏</option>
      {paths.map(item => <option key={item} value={item}>{item}</option>)}
    </select>}
  </>
}

export function FilePane({ local, label, path, files, selected, setSelected, busy, error, load, transfer, onDrag, onDrop, actions, children, hostId }: PaneProps) {
  const [query, setQuery] = useState(''), [draft, setDraft] = useState(path), [dragging, setDragging] = useState(false)
  const filtered = query ? files.filter(file => file.name.toLowerCase().includes(query.toLowerCase())) : files
  const listRef = useListMotion<HTMLTableSectionElement>(filtered.map(file => path + '/' + file.name).join('|'))
  const checked = new Set(selected)
  const side = local ? '本地' : '远程'
  const all = filtered.length > 0 && filtered.every(item => checked.has(item.name))
  useEffect(() => { setDraft(path); setQuery('') }, [path])
  function toggle(name: string) { setSelected(checked.has(name) ? selected.filter(item => item !== name) : [...selected, name]) }
  function startDrag(event: DragEvent, file: RemoteFile) {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/x-postern-files', side)
    onDrag(checked.has(file.name) ? files.filter(item => checked.has(item.name)) : [file])
  }
  function accept(event: DragEvent) {
    event.preventDefault()
    if (busy || (!event.dataTransfer.types.includes('application/x-postern-files') && (local || !event.dataTransfer.types.includes('Files')))) return
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }

  return <section className={'file-pane' + (dragging ? ' file-drop' : '')} aria-label={side + '文件'}
    onDragOver={accept} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
    onDragEnd={() => { onDrag(null); setDragging(false) }}
    onDrop={event => {
      event.preventDefault()
      setDragging(false)
      if (!busy) onDrop(Array.from(event.dataTransfer.files))
    }}>
    <div className="file-pane-heading">
      {local ? <HardDrive size={16} /> : <Server size={16} />}
      <strong>{side}</strong>
      {label && <span className="tag" title={label}>{label}</span>}
      {actions}
    </div>
    {children ?? <>
      <div className="file-toolbar">
        <IconButton label={local ? '本地上级目录' : '上级目录'} disabled={path === '/'} onClick={() => load(path.slice(0, path.lastIndexOf('/')) || '/')}><ArrowUp size={16} /></IconButton>
        <form onSubmit={event => { event.preventDefault(); load(draft.startsWith('/') ? draft : '/' + draft) }}>
          <input aria-label={side + '目录路径'} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setDraft(path) }} />
        </form>
        <IconButton label={local ? '刷新本地目录' : '刷新目录'} disabled={busy} onClick={() => load(path)}><RefreshCw size={15} className={busy ? 'spin' : ''} /></IconButton>
      </div>
      <div className="file-filter">
        <label><Search size={14} /><input type="search" value={query} aria-label={'搜索' + side + '文件'} placeholder="搜索当前目录"
          onChange={event => { setQuery(event.target.value); setSelected([]) }} /></label>
        {hostId && <Favorites hostId={hostId} path={path} load={load} />}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="file-table-wrap">
        <table className="file-table">
          <thead><tr>
            <th className="file-check"><input type="checkbox" aria-label={local ? '全选本地文件' : '全选文件'} checked={all}
              disabled={!filtered.length} onChange={() => setSelected(all ? [] : filtered.map(file => file.name))} /></th>
            <th>文件名</th><th>权限</th><th>大小</th><th>修改时间</th><th aria-label="操作" />
          </tr></thead>
          <tbody ref={listRef}>{filtered.map(file => {
            const mode = (file.isSymlink ? 'l' : file.isDirectory ? 'd' : '-') + (file.mode & 0o7777).toString(8).padStart(4, '0')
            const modified = new Date(file.modified * 1000).toLocaleString('zh-CN')
            const itemPath = path.replace(/\/$/, '') + '/' + file.name
            return <tr key={itemPath} data-motion-key={itemPath} className={checked.has(file.name) ? 'selected' : ''}
              draggable onDragStart={event => startDrag(event, file)}>
              <td className="file-check"><input type="checkbox" aria-label={(local ? '选择本地 ' : '选择 ') + file.name} checked={checked.has(file.name)} onChange={() => toggle(file.name)} /></td>
              <td>
                <button className="file-name" title={file.name} onClick={() => file.isDirectory ? load(itemPath) : toggle(file.name)}>
                  {file.isDirectory ? <Folder size={16} className="accent" /> : <File size={16} />}
                  <span>{file.name}{file.isSymlink && <small className="symlink-mark">链接</small>}</span>
                </button>
                <small className="file-compact-meta"><span className="mono">{mode}</span><span>{modified}</span></small>
              </td>
              <td className="mono">{mode}</td><td>{file.isDirectory ? '—' : formatBytes(file.size)}</td><td>{modified}</td>
              <td><IconButton label={(local ? '上传 ' : '下载 ') + file.name} onClick={() => transfer([file])}>
                {local ? <Upload size={15} /> : <Download size={15} />}
              </IconButton></td>
            </tr>
          })}</tbody>
        </table>
        {!filtered.length && !busy && !error && <p className="file-placeholder">{query ? '没有匹配的文件' : '此目录为空'}</p>}
      </div>
      <div className="file-status">
        <span>{filtered.length} 个项目</span>
        {selected.length > 0 && selected.length <= maxFileSelection && <span>已选择 {selected.length} 项</span>}
        {selected.length > maxFileSelection && <span className="form-error">单次最多 {maxFileSelection} 项</span>}
        {busy && <span role="status">正在读取目录…</span>}
      </div>
    </>}
  </section>
}
