import { useEffect, useRef, useState } from 'react'
import type { Host } from '../shared/schema'
import type { Session } from './types'

type Usage = Record<string, { count: number; last: number }>
const key = 'postern.host-usage.v1'

function read(): Usage {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Usage
    return Object.fromEntries(Object.entries(saved).filter(([, item]) =>
      Number.isSafeInteger(item.count) && item.count > 0 && Number.isFinite(item.last) && item.last > 0))
  } catch { return {} }
}

// Reordering tabs or editing metadata must not count an existing session twice.
export function useHostUsage(sessions: Session[], hosts: Host[] | undefined, revision: number) {
  const [usage, setUsage] = useState(read)
  const recorded = useRef(new Map<string, number>())
  const scope = useRef(revision)
  useEffect(() => {
    if (!hosts) return
    const reset = revision !== scope.current
    scope.current = revision
    const ids = new Set(hosts.map(item => item.id))
    const next = Object.fromEntries(Object.entries(usage).filter(([id]) => !reset && ids.has(id)))
    const live = new Set(sessions.map(s => s.id))
    for (const id of recorded.current.keys()) if (!live.has(id)) recorded.current.delete(id)
    let changed = reset || Object.keys(next).length !== Object.keys(usage).length
    for (const session of sessions) {
      const id = session.host.id, attempt = session.attempt ?? 0
      if (session.status !== 'connected' || session.host.temporary || !ids.has(id) || recorded.current.get(session.id) === attempt) continue
      recorded.current.set(session.id, attempt)
      next[id] = { count: (Object.hasOwn(next, id) ? next[id].count : 0) + 1, last: Date.now() }
      changed = true
    }
    if (changed) {
      setUsage(next)
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* statistics remain available for this window */ }
    }
  }, [hosts, sessions, revision, usage])
  return usage
}
