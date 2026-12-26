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
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const root = ref.current
    if (reduced || !root?.getClientRects().length) { previous.current.clear(); return }
    // Finish all geometry reads before starting any animation. A translate
    // can invalidate scroll bounds and force layout on the next offset read.
    const next = new Map<string, { x: number; y: number }>()
    const moves: { element: HTMLElement; x: number; y: number }[] = []
    for (const element of root.querySelectorAll<HTMLElement>('[data-motion-key]')) {
      if (!element.getClientRects().length) continue
      const key = element.dataset.motionKey!, position = { x: element.offsetLeft, y: element.offsetTop }
      const before = previous.current.get(key)
      next.set(key, position)
      if (before && (before.x !== position.x || before.y !== position.y)) {
        moves.push({ element, x: before.x - position.x, y: before.y - position.y })
      }
    }
    previous.current = next
    if (!moves.length) return
    const timing = { duration: duration('--motion-layout'), easing: 'cubic-bezier(.22, 1, .36, 1)' }
    const animations = moves.map(({ element, x, y }) => element.animate([
      { translate: `${x}px ${y}px` }, { translate: '0 0' }
    ], timing))
    return () => animations.forEach(animation => animation.cancel())
  }, [keys, reduced])
  return ref
}
