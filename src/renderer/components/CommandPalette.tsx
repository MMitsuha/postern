import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CornerDownLeft, Search } from 'lucide-react'

export type PaletteItem = { id: string; label: string; hint?: string; group: string; icon?: ReactNode; run: () => void }

export function CommandPalette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matches = needle ? items.filter(item => `${item.label} ${item.hint ?? ''} ${item.group}`.toLowerCase().includes(needle)) : items
    return matches.slice(0, 40)
  }, [items, query])
  useLayoutEffect(() => {
    const element = dialog.current!, trigger = document.activeElement
    element.showModal()
    return () => {
      element.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => { setIndex(0) }, [query])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [index])
  function run(item: PaletteItem | undefined) { if (!item) return; onClose(); item.run() }
  let lastGroup = ''
  return <dialog
    ref={dialog}
    className="command-palette"
    aria-label="命令面板"
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === dialog.current) onClose() }}
  >
    <div className="palette-search">
      <Search size={17} />
      <input
        ref={input}
        aria-label="搜索命令"
        aria-controls="palette-results"
        aria-activedescendant={filtered[index]?.id}
        placeholder="搜索主机、页面或操作…"
        value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(current => filtered.length ? (current + 1) % filtered.length : 0) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(current => filtered.length ? (current - 1 + filtered.length) % filtered.length : 0) }
          else if (event.key === 'Enter') { event.preventDefault(); run(filtered[index]) }
          else if (event.key === 'Escape') { event.preventDefault(); onClose() }
        }}
      />
      <kbd>Esc</kbd>
    </div>
    <div className="palette-results" id="palette-results" role="listbox" aria-label="命令结果" ref={list}>
      {filtered.map((item, position) => {
        const heading = item.group !== lastGroup ? item.group : null
        const selected = position === index
        lastGroup = item.group
        return <div key={item.id} role="none">
          {heading && <div className="palette-group" role="presentation">{heading}</div>}
          <button
            type="button"
            role="option"
            id={item.id}
            aria-selected={selected}
            className={selected ? 'palette-item selected' : 'palette-item'}
            onPointerMove={() => setIndex(position)}
            onClick={() => run(item)}
          >
            <span className="palette-icon">{item.icon}</span>
            <span className="palette-copy">
              <strong>{item.label}</strong>
              {item.hint && <small>{item.hint}</small>}
            </span>
            {selected && <span className="palette-enter" aria-hidden="true"><CornerDownLeft size={13} /></span>}
          </button>
        </div>
      })}
      {!filtered.length && <div className="palette-empty"><Search size={20} /><p>没有匹配的主机或操作。</p></div>}
    </div>
    <footer className="palette-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
      <span><kbd>Enter</kbd> 运行</span>
      <span><kbd>Esc</kbd> 关闭</span>
    </footer>
  </dialog>
}
