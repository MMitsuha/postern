import type { SplitEdge } from './split-drop'

export type SplitNode = string | SplitLayout
export type SplitLayout = {
  direction: 'columns' | 'rows'
  ratio: number
  first: SplitNode
  second: SplitNode
}

export function paneIds(node: SplitNode): string[] {
  return typeof node === 'string' ? [node] : [...paneIds(node.first), ...paneIds(node.second)]
}

export function prunePanes(node: SplitNode, keep: (id: string) => boolean): SplitNode | null {
  if (typeof node === 'string') return keep(node) ? node : null
  const first = prunePanes(node.first, keep), second = prunePanes(node.second, keep)
  if (!first || !second) return first ?? second
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

export function withoutPane(root: SplitLayout | null, id: string) {
  const next = root && prunePanes(root, item => item !== id)
  return typeof next === 'string' ? null : next
}

export function siblingPane(node: SplitNode, id: string): string | undefined {
  if (typeof node === 'string') return
  if (node.first === id) return paneIds(node.second)[0]
  if (node.second === id) return paneIds(node.first).at(-1)
  return siblingPane(node.first, id) ?? siblingPane(node.second, id)
}

export function insertPane(root: SplitLayout | null, target: string, incoming: string, edge: SplitEdge): SplitLayout {
  const before = edge === 'left' || edge === 'top'
  const pair: SplitLayout = {
    direction: edge === 'left' || edge === 'right' ? 'columns' : 'rows',
    ratio: 0.5, first: before ? incoming : target, second: before ? target : incoming
  }
  if (!root || !paneIds(root).includes(target)) return pair
  // Moving a live tab must not put its terminal in two branches at once.
  const rest = withoutPane(root, incoming)
  function replace(node: SplitNode): SplitNode {
    if (typeof node === 'string') return node === target ? pair : node
    return { ...node, first: replace(node.first), second: replace(node.second) }
  }
  return rest ? { ...rest, first: replace(rest.first), second: replace(rest.second) } : pair
}

export function resizeSplit(root: SplitLayout, path: string, ratio: number): SplitLayout {
  if (!path) return { ...root, ratio }
  const side = path[0] === '0' ? 'first' : 'second'
  const child = root[side]
  return typeof child === 'string' ? root : { ...root, [side]: resizeSplit(child, path.slice(1), ratio) }
}

type Size = { width: number; height: number }
type Rect = Size & { left: number; top: number }
export type Divider = {
  path: string; vertical: boolean; rect: Rect; span: number; position: number; min: number; max: number
}
const gap = 6
const minimum = { width: 280, height: 184 }

// Measure bottom-up, then allocate top-down. Keep every xterm in the same
// flat React list even when a change moves it to a different branch.
export function arrangeSplit(root: SplitLayout, width: number, height: number) {
  const sizes = new Map<SplitNode, Size>()
  const panes = new Map<string, Rect>(), dividers: Divider[] = []
  function measure(node: SplitNode): Size {
    if (typeof node === 'string') return minimum
    const a = measure(node.first), b = measure(node.second)
    const size = node.direction === 'columns'
      ? { width: a.width + gap + b.width, height: Math.max(a.height, b.height) }
      : { height: a.height + gap + b.height, width: Math.max(a.width, b.width) }
    sizes.set(node, size)
    return size
  }
  function place(node: SplitNode, rect: Rect, path: string) {
    if (typeof node === 'string') { panes.set(node, rect); return }
    const vertical = node.direction === 'columns'
    const axis = vertical ? 'width' : 'height', offset = vertical ? 'left' : 'top'
    const span = rect[axis] - gap
    const min = (sizes.get(node.first) ?? minimum)[axis]
    const max = span - (sizes.get(node.second) ?? minimum)[axis]
    const position = Math.max(min, Math.min(max, Math.round(span * node.ratio)))
    dividers.push({ path, vertical, span, min, max, position,
      rect: { ...rect, [axis]: gap, [offset]: rect[offset] + position } })
    place(node.first, { ...rect, [axis]: position }, path + '0')
    place(node.second, { ...rect, [offset]: rect[offset] + position + gap, [axis]: span - position }, path + '1')
  }
  const min = measure(root)
  width = Math.max(width, min.width)
  height = Math.max(height, min.height)
  place(root, { left: 0, top: 0, width, height }, '')
  return { width, height, panes, dividers }
}
