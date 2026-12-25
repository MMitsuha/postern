import { Children, cloneElement, isValidElement, useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import { Check, Info, LoaderCircle, X } from 'lucide-react'
import { MotionSurface, usePresent } from '../motion'

export { Presence } from '../motion'

export function Button({ children, variant = 'secondary', busy, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  busy?: boolean
}) {
  const classes = className ? `btn btn-${variant} ${className}` : `btn btn-${variant}`
  return <button {...props} aria-busy={busy || undefined} disabled={props.disabled || busy} className={classes}>
    {busy && <LoaderCircle className="spin" size={15} />}
    {children}
  </button>
}

export function IconButton({ children, label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  const classes = className ? `icon-btn ${className}` : 'icon-btn'
  return <button type="button" {...props} title={label} aria-label={label} className={classes}>{children}</button>
}

export function Badge({ children, variant = 'neutral', className = '', ...props }: HTMLAttributes<HTMLSpanElement> & {
  variant?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
}) {
  const variantClass = variant === 'neutral' ? '' : ` badge-${variant}`
  const classes = className ? `badge${variantClass} ${className}` : `badge${variantClass}`
  return <span {...props} className={classes}>{children}</span>
}

export function Modal({ title, subtitle, children, onClose, wide = false }: {
  title: string
  subtitle?: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null), heading = useId(), present = usePresent()
  useLayoutEffect(() => {
    const dialog = ref.current!, trigger = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (!document.querySelector('dialog[open]') && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    const dialog = ref.current!
    if (present && !dialog.contains(document.activeElement)) {
      dialog.querySelector<HTMLElement>('[autofocus], input, select, textarea, button')?.focus({ preventScroll: true })
    }
  }, [present])
  return <dialog
    ref={ref}
    data-state={present ? 'open' : 'closed'}
    inert={!present}
    aria-labelledby={heading}
    className={wide ? 'modal modal-wide' : 'modal'}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => {
      if (event.target === ref.current) {
        const rect = ref.current.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
      }
    }}
  >
    <div className="modal-head">
      <div className="modal-head-copy">
        <h2 id={heading}>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <IconButton label="关闭对话框" onClick={onClose}><X size={17} /></IconButton>
    </div>
    {children}
  </dialog>
}

export function Field({ label, hint, children, className = '' }: {
  label: string
  hint?: string
  children: ReactNode
  className?: string
}) {
  const id = useId()
  const classes = className ? `field ${className}` : 'field'
  return <div className={classes}>
    <label className="field-label" htmlFor={id}>{label}</label>
    {Children.map(children, child =>
      isValidElement<{ id?: string; 'aria-describedby'?: string }>(child) && ['input', 'select', 'textarea'].includes(String(child.type))
        ? cloneElement(child, { id, 'aria-describedby': hint ? `${id}-hint` : undefined })
        : child
    )}
    {hint && <span id={`${id}-hint`} className="field-hint">{hint}</span>}
  </div>
}

export function Empty({ icon, title, description, action }: {
  icon: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return <div className="empty">
    <div className="empty-icon">{icon}</div>
    <h3>{title}</h3>
    {description && <p>{description}</p>}
    {action}
  </div>
}

export function PageHeader({ title, subtitle, badge, action }: {
  title: string
  subtitle?: string
  badge?: ReactNode
  action?: ReactNode
}) {
  return <header className="page-heading">
    <div className="page-heading-copy">
      <div className="page-heading-title">
        <h1>{title}</h1>
        {badge}
      </div>
      {subtitle && <p className="page-subtitle">{subtitle}</p>}
    </div>
    {action}
  </header>
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(value))
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

export function Toast({ message, type, onClose }: { message: string; type: 'success' | 'error'; onClose: () => void }) {
  return <MotionSurface className={`toast ${type}`} role="status">
    {type === 'success' ? <Check size={16} /> : <Info size={16} />}
    <span className="toast-message">{message}</span>
    <IconButton label="关闭提示" onClick={onClose}><X size={14} /></IconButton>
  </MotionSurface>
}
