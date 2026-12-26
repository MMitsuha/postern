import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePresent } from '../motion'

export type ContextMenuItem = {
  id: string
  label: string
  icon: ReactNode
  onSelect: () => void
  separatorBefore?: boolean
  danger?: boolean
  disabled?: boolean
}
export type ContextMenuAnchor = { x: number; y: number; trigger: HTMLElement; placement?: 'bottom-end' }

export function ContextMenu({ anchor, label, description, items, onClose }: {
  anchor: ContextMenuAnchor
  label: string
  description?: string
  items: ContextMenuItem[]
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null), present = usePresent()
  const [position, setPosition] = useState({ x: anchor.x, y: anchor.y })
  // Keep document listeners stable while menu actions reflect the latest state.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useLayoutEffect(() => {
    if (!present) return
    const menu = ref.current!
    const bounds = { width: menu.offsetWidth, height: menu.offsetHeight }
    const x = anchor.placement === 'bottom-end' ? anchor.x - bounds.width : anchor.x
    setPosition({
      x: Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8)),
      y: Math.max(8, Math.min(anchor.y, window.innerHeight - bounds.height - 8))
    })
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [anchor.x, anchor.y, anchor.trigger, anchor.placement, present])

  useEffect(() => {
    if (!present) return
    const close = () => closeRef.current()
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (anchor.placement && anchor.trigger.contains(target)) return
      if (!ref.current?.contains(target)) close()
    }
    const scroll = (event: Event) => { if (!ref.current?.contains(event.target as Node)) close() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [present, anchor.trigger, anchor.placement])

  function dismiss() {
    if (anchor.trigger.isConnected) anchor.trigger.focus({ preventScroll: true })
    onClose()
  }

  return createPortal(
    <div
      ref={ref}
      data-state={present ? 'open' : 'closed'}
      inert={!present}
      aria-hidden={!present || undefined}
      className="context-menu"
      role="menu"
      aria-label={label}
      aria-orientation="vertical"
      style={{
        left: position.x,
        top: position.y,
        transformOrigin: `${Math.max(0, anchor.x - position.x)}px ${Math.max(0, anchor.y - position.y)}px`
      }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')]
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
        let next: number | undefined
        if (buttons.length) {
          if (event.key === 'ArrowDown') next = (current + 1) % buttons.length
          if (event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length
          if (event.key === 'Home') next = 0
          if (event.key === 'End') next = buttons.length - 1
        }
        if (next !== undefined) {
          event.preventDefault()
          event.stopPropagation()
          buttons[next]?.focus()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        } else if (event.key === 'Tab') {
          // Return to the invoking control, then let the browser continue tabbing.
          dismiss()
        }
      }}
    >
      <div className="context-menu-heading" role="presentation">
        <strong>{label}</strong>
        {description && <span>{description}</span>}
      </div>
      {items.map(item => <div key={item.id} role="none">
        {item.separatorBefore && <div className="context-menu-separator" role="separator" />}
        <button
          role="menuitem"
          type="button"
          tabIndex={-1}
          disabled={item.disabled}
          className={item.danger ? 'context-menu-item danger' : 'context-menu-item'}
          onClick={() => { if (item.disabled) return; dismiss(); item.onSelect() }}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      </div>)}
    </div>,
    document.body
  )
}
