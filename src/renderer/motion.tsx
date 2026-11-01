import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type HTMLAttributes, type ReactNode } from 'react'

const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
const subscribe = (notify: () => void) => {
  preference.addEventListener('change', notify)
  return () => preference.removeEventListener('change', notify)
}
export const useReducedMotion = () => useSyncExternalStore(subscribe, () => preference.matches)
const Present = createContext(true)
export const usePresent = () => useContext(Present)

function duration(name: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return Number.parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0
}

// Retain the closing surface briefly without delaying the action that closes it.
// Reopening cancels removal; reduced motion releases focus and content immediately.
export function Presence({ children }: { children: ReactNode }) {
  const present = Boolean(children), reduced = useReducedMotion()
  const [retained, setRetained] = useState(present)
  const latest = useRef(children)
  useLayoutEffect(() => {
    if (present) { latest.current = children; setRetained(true) }
  }, [children, present])
  useLayoutEffect(() => {
    if (present || !retained) return
    if (reduced) { setRetained(false); return }
    const timer = window.setTimeout(() => setRetained(false), duration('--motion-exit') + 20)
    return () => window.clearTimeout(timer)
  }, [present, retained, reduced])
  if (!present && !retained) return null
  return <Present value={present}>{present ? children : latest.current}</Present>
}

export function MotionSurface({ children, ...props }: HTMLAttributes<HTMLDivElement>) {
  const present = usePresent()
  return <div {...props} data-state={present ? 'open' : 'closed'} inert={!present} aria-hidden={!present || undefined}>{children}</div>
}

// Animate surviving rows from their previous layout after insertion, deletion or sorting.
// Layout coordinates exclude scrolling; hidden pages discard stale measurements.
export function useListMotion<T extends HTMLElement>(keys: string) {
  const ref = useRef<T>(null), previous = useRef(new Map<string, { x: number; y: number }>())
  const animations = useRef(new Map<HTMLElement, Animation>())
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const root = ref.current
    if (!root?.getClientRects().length) { previous.current.clear(); return }
    const next = new Map<string, { x: number; y: number }>()
    for (const element of root.querySelectorAll<HTMLElement>('[data-motion-key]')) {
      if (!element.getClientRects().length) continue
      const key = element.dataset.motionKey!, position = { x: element.offsetLeft, y: element.offsetTop }
      const before = previous.current.get(key)
      next.set(key, position)
      animations.current.get(element)?.cancel()
      animations.current.delete(element)
      if (!reduced && before && (before.x !== position.x || before.y !== position.y)) {
        const animation = element.animate([
          { translate: `${before.x - position.x}px ${before.y - position.y}px` }, { translate: '0 0' }
        ], { duration: duration('--motion-layout'), easing: 'cubic-bezier(.22, 1, .36, 1)' })
        animations.current.set(element, animation)
        void animation.finished.then(() => { if (animations.current.get(element) === animation) animations.current.delete(element) }).catch(() => {})
      }
    }
    previous.current = next
    if (reduced) { animations.current.forEach(animation => animation.cancel()); animations.current.clear() }
  }, [keys, reduced])
  useLayoutEffect(() => () => { animations.current.forEach(animation => animation.cancel()); animations.current.clear() }, [])
  return ref
}
