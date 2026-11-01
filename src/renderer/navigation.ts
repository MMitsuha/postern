import { useCallback, useEffect, useRef, useState } from 'react'
import type { View } from './types'

const paths: Record<View, string> = {
  workspace: 'hosts', identities: 'identities', snippets: 'snippets',
  files: 'files', forwards: 'forwards', backup: 'backup', settings: 'settings'
}
export type Route = { view: View; sessionId?: string }
export function routeHref(view: View, sessionId?: string) {
  return view === 'workspace' && sessionId ? `#/sessions/${encodeURIComponent(sessionId)}` : `#/${paths[view]}`
}
function readRoute(): Route {
  const path = window.location.hash.slice(2)
  if (/^sessions\/[a-zA-Z0-9-]+$/.test(path)) return { view: 'workspace', sessionId: path.slice(9) }
  const view = (Object.keys(paths) as View[]).find(key => paths[key] === path)
  return { view: view ?? 'workspace' }
}

// Hash URLs also work in the packaged app's file:// document.
export function useNavigation() {
  const [route, setRoute] = useState<Route>(readRoute)
  const [position, setPosition] = useState({ index: 0, end: 0 })
  const cursor = useRef({ index: 0, end: 0 })
  useEffect(() => {
    window.history.replaceState({ posternIndex: 0 }, '', routeHref(route.view, route.sessionId))
    function sync() {
      const next = readRoute()
      const index = window.history.state?.posternIndex
      if (typeof index === 'number') cursor.current.index = index
      else {
        cursor.current.index++
        cursor.current.end = cursor.current.index
      }
      window.history.replaceState({ posternIndex: cursor.current.index }, '', routeHref(next.view, next.sessionId))
      setPosition({ ...cursor.current })
      setRoute(next)
    }
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync) }
  }, [])
  const navigate = useCallback((view: View, sessionId?: string, replace = false) => {
    const hash = routeHref(view, sessionId)
    if (window.location.hash === hash) return
    if (!replace) {
      cursor.current.index++
      cursor.current.end = cursor.current.index
    }
    window.history[replace ? 'replaceState' : 'pushState']({ posternIndex: cursor.current.index }, '', hash)
    setPosition({ ...cursor.current })
    setRoute({ view, sessionId })
  }, [])
  const back = useCallback(() => { if (cursor.current.index > 0) window.history.back() }, [])
  const forward = useCallback(() => { if (cursor.current.index < cursor.current.end) window.history.forward() }, [])
  return { route, navigate, back, forward, canBack: position.index > 0, canForward: position.index < position.end }
}
