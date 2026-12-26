import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Columns2, CornerLeftUp, Download, Eye, EyeOff, File, Folder, HardDrive, Link2, MousePointer2, RefreshCw, Search, Server, Star, Upload } from 'lucide-react'
import { maxFileSelection } from '../../shared/schema'
import type { RemoteFile } from '../../shared/api'
import { useListMotion } from '../motion'
import { beginRemoteDrag, validRemotePath, type FileTarget } from '../terminal-files'
import type { Session } from '../types'
import { ContextMenu, type ContextMenuAnchor } from '../components/ContextMenu'
import { IconButton, Presence, formatBytes } from '../components/ui'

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
  terminal?: Session
  reveal?: FileTarget
  onSplitDirectory?: (path: string) => void
}

type SortKey = 'name' | 'size' | 'modified'
type Sort = { key: SortKey; direction: 'asc' | 'desc' } | null

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function sortFiles(files: RemoteFile[], sort: Sort) {
  if (!sort) return files
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...files].sort((a, b) => {
    // Directories stay grouped ahead of files regardless of the chosen column.
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    const order = sort.key === 'name' ? collator.compare(a.name, b.name)
      : sort.key === 'size' ? (a.isDirectory ? 0 : a.size - b.size)
        : a.modified - b.modified
    return (order || collator.compare(a.name, b.name)) * factor
  })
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
    <IconButton label={saved ? '取消收藏目录' : '收藏当前目录'} aria-pressed={saved} className={saved ? 'is-active' : ''} onClick={toggle}>
      <Star size={15} className={saved ? 'star-filled' : ''} />
    </IconButton>
    {paths.length > 0 && <select className="file-favorites" value="" aria-label="收藏目录" onChange={event => load(event.target.value)}>
      <option value="" disabled>收藏</option>
      {paths.map(item => <option key={item} value={item}>{item}</option>)}
    </select>}
  </>
}

function SortHeader({ label, column, sort, onSort, className }: { label: string; column: SortKey; sort: Sort; onSort: (key: SortKey) => void; className?: string }) {
  const active = sort?.key === column
  return <th className={className} aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
    <button type="button" className={`file-sort ${active ? 'active' : ''}`} title={`按${label}排序`} onClick={() => onSort(column)}>
      <span>{label}</span>
      {active ? (sort.direction === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={12} className="file-sort-idle" />}
    </button>
  </th>
}

export function FilePane({ local, label, path, files, selected, setSelected, busy, error, load, transfer, onDrag, onDrop,
  actions, children, hostId, terminal, reveal, onSplitDirectory }: PaneProps) {
  const [query, setQuery] = useState(''), [draft, setDraft] = useState(path), [dragging, setDragging] = useState(false)
  const [menu, setMenu] = useState<(ContextMenuAnchor & { path: string }) | null>(null)
  const [showHidden, setShowHidden] = useState(true), [sort, setSort] = useState<Sort>(null)
  const hiddenCount = useMemo(() => files.filter(file => file.name.startsWith('.')).length, [files])
  const filtered = useMemo(() => {
    const needle = query.toLowerCase()
    const shown = files.filter(file => (showHidden || !file.name.startsWith('.')) && (!needle || file.name.toLowerCase().includes(needle)))
    return sortFiles(shown, sort)
  }, [files, query, showHidden, sort])
  const listRef = useListMotion<HTMLTableSectionElement>(filtered.map(file => path + '/' + file.name).join('|'))
  const checked = new Set(selected)
  const endDrag = useRef<(() => void) | undefined>(undefined)
  const side = local ? '本地' : '远程'
  const all = filtered.length > 0 && filtered.every(item => checked.has(item.name))
  useEffect(() => {
    setDraft(path)
    setQuery('')
    if (reveal?.path.slice(reveal.path.lastIndexOf('/') + 1).startsWith('.')) setShowHidden(true)
  }, [reveal, path])
  useEffect(() => {
    setMenu(null)
    return () => endDrag.current?.()
  }, [path, files, terminal?.id, terminal?.attempt])
  function toggle(name: string) { setSelected(checked.has(name) ? selected.filter(item => item !== name) : [...selected, name]) }
  function changeSort(key: SortKey) {
    setSort(current => current?.key !== key ? { key, direction: 'asc' } : current.direction === 'asc' ? { key, direction: 'desc' } : null)
  }
  function itemPath(file: RemoteFile) { return path.replace(/\/$/, '') + '/' + file.name }
  function openMenu(event: MouseEvent<HTMLTableRowElement> | KeyboardEvent<HTMLTableRowElement>, file: RemoteFile) {
    if (!onSplitDirectory || !file.isDirectory || busy || !validRemotePath(itemPath(file))) return
    if ('key' in event && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.file-name')!
    const bounds = trigger.getBoundingClientRect()
    setMenu({ trigger, path: itemPath(file), x: 'clientX' in event ? event.clientX : bounds.left,
      y: 'clientY' in event ? event.clientY : bounds.bottom })
  }
  function startDrag(event: DragEvent, file: RemoteFile) {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/x-postern-files', side)
    const items = checked.has(file.name) ? files.filter(item => checked.has(item.name)) : [file]
    endDrag.current?.()
    if (terminal) endDrag.current = beginRemoteDrag(event.dataTransfer, terminal, items.map(itemPath))
    onDrag(items)
  }
  function accept(event: DragEvent) {
    event.preventDefault()
    if (busy || (!event.dataTransfer.types.includes('application/x-postern-files') && (local || !event.dataTransfer.types.includes('Files')))) return
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }

  return <section className={`file-pane ${local ? 'local' : 'remote'}${dragging ? ' file-drop' : ''}`} aria-label={side + '文件'}
    onDragOver={accept} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
    onDragEnd={() => { endDrag.current?.(); onDrag(null); setDragging(false) }}
    onDrop={event => {
      event.preventDefault()
      setDragging(false)
      if (!busy) onDrop(Array.from(event.dataTransfer.files))
    }}>
    <div className="file-pane-heading">
      <span className="file-pane-icon" aria-hidden="true">{local ? <HardDrive size={15} /> : <Server size={15} />}</span>
      <strong>{side}</strong>
      {label && <span className="tag" title={label}>{label}</span>}
      <span className="file-pane-actions">{actions}</span>
    </div>
    {children ?? <>
      <div className="file-toolbar">
        <IconButton label={local ? '本地上级目录' : '上级目录'} disabled={path === '/'} onClick={() => load(path.slice(0, path.lastIndexOf('/')) || '/')}><CornerLeftUp size={15} /></IconButton>
        <form className="file-path" onSubmit={event => { event.preventDefault(); load(draft.startsWith('/') ? draft : '/' + draft) }}>
          <input aria-label={side + '目录路径'} spellCheck={false} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setDraft(path) }} />
        </form>
        <IconButton label={local ? '刷新本地目录' : '刷新目录'} disabled={busy} onClick={() => load(path)}><RefreshCw size={14} className={busy ? 'spin' : ''} /></IconButton>
      </div>
      <div className="file-filter">
        <label className="file-search"><Search size={13} /><input type="search" value={query} aria-label={'搜索' + side + '文件'} placeholder="搜索当前目录"
          onChange={event => { setQuery(event.target.value); setSelected([]) }} /></label>
        <IconButton label={showHidden ? `隐藏${side}点文件` : `显示${side}点文件`} aria-pressed={!showHidden} className={showHidden ? '' : 'is-active'}
          onClick={() => { setShowHidden(value => !value); setSelected([]) }}>
          {showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </IconButton>
        {hostId && <Favorites hostId={hostId} path={path} load={load} />}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="file-table-wrap">
        <table className="file-table">
          <thead><tr>
            <th className="file-check"><input type="checkbox" aria-label={local ? '全选本地文件' : '全选文件'} checked={all}
              disabled={!filtered.length} onChange={() => setSelected(all ? [] : filtered.map(file => file.name))} /></th>
            <SortHeader label="文件名" column="name" sort={sort} onSort={changeSort} />
            <th className="file-col-mode">权限</th>
            <SortHeader label="大小" column="size" sort={sort} onSort={changeSort} className="file-col-size" />
            <SortHeader label="修改时间" column="modified" sort={sort} onSort={changeSort} className="file-col-modified" />
            <th className="file-col-action" aria-label="操作" />
          </tr></thead>
          <tbody ref={listRef}>{filtered.map(file => {
            const mode = (file.isSymlink ? 'l' : file.isDirectory ? 'd' : '-') + (file.mode & 0o7777).toString(8).padStart(4, '0')
            const modified = new Date(file.modified * 1000).toLocaleString('zh-CN')
            const fullPath = itemPath(file)
            return <tr key={fullPath} data-motion-key={fullPath} className={`${checked.has(file.name) ? 'selected' : ''}${file.name.startsWith('.') ? ' dotfile' : ''}`}
              onContextMenu={event => openMenu(event, file)} onKeyDown={event => openMenu(event, file)}
              draggable onDragStart={event => startDrag(event, file)}>
              <td className="file-check"><input type="checkbox" aria-label={(local ? '选择本地 ' : '选择 ') + file.name} checked={checked.has(file.name)} onChange={() => toggle(file.name)} /></td>
              <td>
                <button className={`file-name ${file.isDirectory ? 'is-directory' : ''}`} title={file.name} onClick={() => file.isDirectory ? load(fullPath) : toggle(file.name)}>
                  {file.isDirectory ? <Folder size={15} className="file-icon folder" /> : <File size={15} className="file-icon" />}
                  <span>{file.name}{file.isSymlink && <small className="symlink-mark"><Link2 size={10} />链接</small>}</span>
                </button>
                <small className="file-compact-meta"><span className="mono">{mode}</span><span>{file.isDirectory ? '文件夹' : formatBytes(file.size)}</span><span>{modified}</span></small>
              </td>
              <td className="mono file-col-mode">{mode}</td>
              <td className="file-col-size">{file.isDirectory ? '—' : formatBytes(file.size)}</td>
              <td className="file-col-modified">{modified}</td>
              <td className="file-col-action"><IconButton label={(local ? '上传 ' : '下载 ') + file.name} onClick={() => transfer([file])}>
                {local ? <Upload size={14} /> : <Download size={14} />}
              </IconButton></td>
            </tr>
          })}</tbody>
        </table>
        {!filtered.length && !busy && !error && <p className="file-placeholder">{query ? '没有匹配的文件' : !showHidden && hiddenCount ? '只有点文件，已隐藏' : '此目录为空'}</p>}
      </div>
      <div className="file-status">
        <span>{filtered.length} 个项目</span>
        {!showHidden && hiddenCount > 0 && <span className="file-status-muted">已隐藏 {hiddenCount} 个点文件</span>}
        {selected.length > 0 && selected.length <= maxFileSelection && <span className="file-status-accent">已选择 {selected.length} 项</span>}
        {selected.length > maxFileSelection && <span className="form-error">单次最多 {maxFileSelection} 项</span>}
        {terminal && !busy && !!filtered.length && <span className="file-status-drag"><MousePointer2 size={12} />拖到原终端标签可插入路径</span>}
        {busy && <span role="status" className="file-status-busy">正在读取目录…</span>}
      </div>
      <Presence>{menu && onSplitDirectory && <ContextMenu anchor={menu} label="远程目录" description={menu.path} onClose={() => setMenu(null)}
        items={[{ id: 'split', label: '在此目录打开分屏', icon: <Columns2 size={15} />, onSelect: () => onSplitDirectory(menu.path) }]} />}</Presence>
    </>}
  </section>
}
