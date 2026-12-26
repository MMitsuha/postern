import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { arrangeSplit, resizeSplit, type Divider, type SplitLayout } from '../split-layout'
import type { Session } from '../types'

import './operations.css'

type Props = {
  layout: SplitLayout | null
  sessions: Session[]
  active: string
  theme: string
  onChange: (layout: SplitLayout) => void
  children: (session: Session, visible: boolean, order?: number) => ReactNode
}

export function SplitSurface({ layout, sessions, active, theme, onChange, children }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [preview, setPreview] = useState<{ original: SplitLayout; next: SplitLayout } | null>(null)
  const tree = layout && preview?.original === layout ? preview.next : layout
  const bounds = tree && arrangeSplit(tree, size.width, size.height)
  const split = layout !== null
  useLayoutEffect(() => {
    // A single terminal fills its cell via CSS and already observes its own size.
    if (!split) return
    const element = viewport.current!
    const measure = () => {
      const width = element.clientWidth, height = element.clientHeight
      setSize(last => last.width === width && last.height === height ? last : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [split])
  useLayoutEffect(() => {
    if (!layout) return
    const cell = viewport.current?.querySelector<HTMLElement>('.terminal-cell.is-active')
    cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, layout])

  return <div ref={viewport} className={`terminals ${layout ? 'split' : ''}${preview ? ' is-resizing' : ''} theme-${theme}`}
    data-direction={layout?.direction} hidden={!active}>
    <div className="terminal-surface" style={bounds ? { width: bounds.width, height: bounds.height } : undefined}>
      {sessions.map(session => {
        const rect = bounds?.panes.get(session.id)
        const visible = bounds ? !!rect : active === session.id
        return <div key={session.id} hidden={!visible} className={`terminal-cell${active === session.id ? ' is-active' : ''}`} style={rect}>
          {children(session, visible, rect && bounds ? [...bounds.panes.keys()].indexOf(session.id) + 1 : undefined)}
        </div>
      })}
      {layout && bounds?.dividers.map(divider => <SplitDivider key={divider.path} divider={divider}
        onPreview={ratio => setPreview(ratio === null ? null : { original: layout, next: resizeSplit(layout, divider.path, ratio) })}
        onChange={ratio => { setPreview(null); onChange(resizeSplit(layout, divider.path, ratio)) }} />)}
    </div>
  </div>
}

function SplitDivider({ divider, onPreview, onChange }: {
  divider: Divider; onPreview: (ratio: number | null) => void; onChange: (ratio: number) => void
}) {
  const { vertical, rect, span, position, min, max } = divider
  const drag = useRef<{ id: number; start: number; position: number } | null>(null)
  const ratio = (value: number) => Math.max(min, Math.min(max, value)) / span
  const percent = (value: number) => Math.round(100 * value / span)
  return <div className="split-divider" role="separator" tabIndex={0} aria-orientation={vertical ? 'vertical' : 'horizontal'}
    aria-label={vertical ? '调整窗格宽度' : '调整窗格高度'} title="双击均分" style={rect}
    aria-valuenow={percent(position)} aria-valuemin={percent(min)} aria-valuemax={percent(max)}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, start: vertical ? event.clientX : event.clientY, position }
    }}
    onPointerMove={event => {
      const origin = drag.current
      if (!origin || event.pointerId !== origin.id) return
      onPreview(ratio(origin.position + (vertical ? event.clientX : event.clientY) - origin.start))
    }}
    onPointerUp={event => {
      const origin = drag.current
      if (!origin || event.pointerId !== origin.id) return
      drag.current = null
      onChange(ratio(origin.position + (vertical ? event.clientX : event.clientY) - origin.start))
    }}
    onLostPointerCapture={() => { if (drag.current) { drag.current = null; onPreview(null) } }}
    onDoubleClick={() => onChange(0.5)}
    onKeyDown={event => {
      const step = event.shiftKey ? 40 : 10
      if (event.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) onChange(ratio(position - step))
      else if (event.key === (vertical ? 'ArrowRight' : 'ArrowDown')) onChange(ratio(position + step))
      else if (event.key === 'Enter') onChange(0.5)
      else return
      event.preventDefault()
    }} />
}
