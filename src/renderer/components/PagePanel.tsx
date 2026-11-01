import { useEffect, useState, type ReactNode } from 'react'

// Keep visited pages mounted so filters, scroll positions and unsaved settings survive navigation.
export function PagePanel({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active)
  useEffect(() => { if (active) setVisited(true) }, [active])
  return <div className="page-panel" hidden={!active}>{(active || visited) && children}</div>
}
