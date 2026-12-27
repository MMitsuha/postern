import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, CornerDownLeft, Search, X, Zap } from 'lucide-react'
import type { Snippet } from '../../shared/schema'
import { extractSnippetVariables, normalizeSnippet, renderSnippetTemplate } from '../snippet'
import { MotionSurface } from '../motion'
import { Button, IconButton } from './ui'
import './operations.css'

const ungrouped = '未分组'

function matches(snippet: Snippet, query: string) {
  if (!query) return true
  const needle = query.toLowerCase()
  return snippet.name.toLowerCase().includes(needle) || snippet.command.toLowerCase().includes(needle) || snippet.group.toLowerCase().includes(needle)
}

export function isSnippetShortcut(event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, platform: string) {
  const mac = platform === 'darwin'
  return (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 's'
}

export function TerminalSnippetsDrawer({ snippets, projectSnippetIds, platform, canInsert, onInsert, onClose }: {
  snippets: Snippet[]
  projectSnippetIds?: string[]
  platform: string
  canInsert: boolean
  onInsert: (command: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const search = useRef<HTMLInputElement>(null), firstField = useRef<HTMLInputElement>(null)
  const listId = useId()
  const editing = useMemo(() => editingId ? snippets.find(snippet => snippet.id === editingId) ?? null : null, [editingId, snippets])

  const filtered = useMemo(() => snippets.filter(snippet => matches(snippet, query.trim())), [snippets, query])
  const groups = useMemo(() => {
    const map = new Map<string, Snippet[]>()
    const pinned = new Set(projectSnippetIds)
    for (const snippet of filtered) {
      const name = pinned.has(snippet.id) ? '项目片段' : snippet.group.trim() || ungrouped
      map.set(name, [...(map.get(name) ?? []), snippet])
    }
    return [...map.entries()].sort(([a], [b]) => a === '项目片段' ? -1 : b === '项目片段' ? 1
      : a === ungrouped ? 1 : b === ungrouped ? -1 : a.localeCompare(b, 'zh-CN'))
  }, [filtered, projectSnippetIds])
  const ordered = useMemo(() => groups.flatMap(([, items]) => items), [groups])
  const active = ordered[Math.min(cursor, ordered.length - 1)]
  const variables = useMemo(() => editing ? extractSnippetVariables(editing.command) : [], [editing])
  const preview = editing ? normalizeSnippet(renderSnippetTemplate(editing.command, values)) : ''

  useEffect(() => { setCursor(0) }, [query])
  useEffect(() => {
    const frame = requestAnimationFrame(() => (editing ? firstField.current : search.current)?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [editing])
  useEffect(() => {
    if (!active) return
    document.getElementById(`${listId}-${active.id}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, listId])

  function choose(snippet: Snippet) {
    if (extractSnippetVariables(snippet.command).length) { setValues({}); setEditingId(snippet.id); return }
    if (canInsert) onInsert(normalizeSnippet(snippet.command))
  }
  function back() { setEditingId(null); setValues({}) }
  function submit() { if (editing && canInsert && preview.trim()) onInsert(preview) }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isSnippetShortcut(event, platform)) { event.preventDefault(); event.stopPropagation(); onClose(); return }
    if (event.key !== 'Escape') return
    event.preventDefault(); event.stopPropagation()
    if (editing) back(); else onClose()
  }
  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!ordered.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor(current => (Math.min(current, ordered.length - 1) + step + ordered.length) % ordered.length)
    } else if (event.key === 'Enter' && active && !event.nativeEvent.isComposing) {
      event.preventDefault(); choose(active)
    }
  }

  const showGroupLabels = groups.length > 1 || (groups.length === 1 && groups[0][0] !== ungrouped)
  const shortcut = platform === 'darwin' ? '⌘⇧S' : 'Ctrl+Shift+S'
  return <MotionSurface className="terminal-snippets-drawer" role="complementary" aria-label="快捷命令片段" onKeyDown={onKeyDown}>
    <div className="terminal-snippets-head">
      <span className="terminal-snippets-title"><Zap size={14} />快捷命令<span className="terminal-snippets-count">{snippets.length}</span></span>
      <kbd>{shortcut}</kbd>
      <IconButton label="关闭快捷命令" onClick={onClose}><X size={14} /></IconButton>
    </div>
    {editing ? <form className="terminal-snippet-form" onSubmit={event => { event.preventDefault(); submit() }}>
      <button type="button" className="terminal-snippet-back" onClick={back}><ArrowLeft size={13} />返回列表</button>
      <div className="terminal-snippet-form-title">
        <strong>{editing.name}</strong>
        <span>{variables.length} 个参数</span>
      </div>
      <div className="terminal-snippet-fields">
        {variables.map((variable, index) => <label key={variable.name} className="terminal-snippet-field">
          <span><code>{variable.name}</code>{variable.defaultValue && <small>默认 {variable.defaultValue}</small>}</span>
          <input ref={index === 0 ? firstField : undefined} aria-label={`参数 ${variable.name}`} placeholder={variable.defaultValue || variable.name}
            value={values[variable.name] ?? ''} spellCheck={false} autoComplete="off"
            onChange={event => setValues(current => ({ ...current, [variable.name]: event.target.value }))} />
        </label>)}
      </div>
      <div className="terminal-snippet-preview">
        <span>命令预览</span>
        <pre aria-label="命令预览" tabIndex={0}>{preview}</pre>
      </div>
      {!canInsert && <p className="terminal-snippets-note">终端未连接，暂不能插入命令。</p>}
      <div className="terminal-snippet-actions">
        <Button type="button" variant="ghost" onClick={back}>取消</Button>
        <Button type="submit" variant="primary" disabled={!canInsert || !preview.trim()}><CornerDownLeft size={14} />插入终端</Button>
      </div>
    </form> : <>
      <div className="terminal-snippets-search">
        <Search size={14} />
        <input ref={search} role="combobox" aria-label="搜索命令片段" placeholder="搜索命令片段…" value={query} spellCheck={false} autoComplete="off"
          aria-expanded={ordered.length > 0} aria-controls={listId} aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          onChange={event => setQuery(event.target.value)} onKeyDown={onSearchKey} />
      </div>
      {!canInsert && snippets.length > 0 && <p className="terminal-snippets-note">终端未连接，暂不能插入命令。</p>}
      {snippets.length === 0 ? <div className="terminal-snippets-empty">
        <Zap size={18} />
        <p>暂无命令片段，可在“命令片段”页面创建</p>
      </div> : ordered.length === 0 ? <div className="terminal-snippets-empty"><p>没有匹配的命令片段</p></div>
        : <div className="terminal-snippets-list" id={listId} role="listbox" aria-label="命令片段">
          {groups.map(([group, items]) => <div key={group} role="group" aria-label={group} className="terminal-snippets-group">
            {showGroupLabels && <div className="terminal-snippets-group-label" aria-hidden="true">{group}<span>{items.length}</span></div>}
            {items.map(snippet => {
              const params = extractSnippetVariables(snippet.command)
              const selected = snippet.id === active?.id
              return <div key={snippet.id} id={`${listId}-${snippet.id}`} role="option" aria-selected={selected}
                aria-disabled={!canInsert && !params.length} className={`terminal-snippet-item${selected ? ' active' : ''}`}
                onMouseDown={event => event.preventDefault()} onMouseEnter={() => setCursor(ordered.indexOf(snippet))} onClick={() => choose(snippet)}>
                <span className="terminal-snippet-name"><strong>{snippet.name}</strong>
                  {params.length > 0 && <span className="terminal-snippet-params">{params.slice(0, 3).map(param => <span key={param.name}>{param.name}</span>)}{params.length > 3 && <span>+{params.length - 3}</span>}</span>}
                </span>
                <code>{normalizeSnippet(snippet.command)}</code>
              </div>
            })}
          </div>)}
        </div>}
      <div className="terminal-snippets-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd>选择</span><span><kbd>Enter</kbd>插入</span><span><kbd>Esc</kbd>关闭</span></div>
    </>}
  </MotionSurface>
}
