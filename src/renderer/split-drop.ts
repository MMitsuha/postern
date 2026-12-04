export const SESSION_DRAG_TYPE = 'application/x-postern-session'
export type SplitEdge = 'left' | 'right' | 'top' | 'bottom'

export function nearestSplitEdge(bounds: DOMRect, clientX: number, clientY: number): SplitEdge {
  const x = (clientX - bounds.left) / bounds.width - 0.5
  const y = (clientY - bounds.top) / bounds.height - 0.5
  if (Math.abs(x) >= Math.abs(y)) return x < 0 ? 'left' : 'right'
  return y < 0 ? 'top' : 'bottom'
}
