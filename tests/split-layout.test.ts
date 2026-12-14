import { expect, it } from 'vitest'
import { arrangeSplit, insertPane, paneIds, prunePanes, resizeSplit, siblingPane } from '../src/renderer/split-layout'

function grid() {
  const pair = insertPane(null, 'a', 'b', 'right')
  const triple = insertPane(pair, 'b', 'c', 'bottom')
  return insertPane(triple, 'a', 'd', 'top')
}

it('nests independently on either side, moves an existing pane once and collapses only its parent', () => {
  const root = grid()
  expect(paneIds(root)).toEqual(['d', 'a', 'b', 'c'])
  expect(siblingPane(root, 'a')).toBe('d')
  const moved = insertPane(root, 'c', 'a', 'left')
  expect(paneIds(moved)).toEqual(['d', 'b', 'a', 'c'])
  expect(moved.first).toBe('d')
  expect(prunePanes(moved, id => id !== 'b')).toEqual({
    ...moved, second: { direction: 'columns', ratio: 0.5, first: 'a', second: 'c' }
  })
  expect(prunePanes(root, id => id === 'b')).toBe('b')
  expect(prunePanes(root, () => false)).toBeNull()
})

it('sizes nested regions independently and protects all descendants at small window sizes', () => {
  const root = resizeSplit(grid(), '1', 0.7)
  const { panes, dividers } = arrangeSplit(root, 1200, 800)
  expect(dividers).toHaveLength(3)
  expect(panes.get('b')!.height).toBeGreaterThan(panes.get('c')!.height)
  expect(Math.abs(panes.get('d')!.height - panes.get('a')!.height)).toBeLessThanOrEqual(1)
  const compact = arrangeSplit(resizeSplit(root, '', 0.95), 400, 200)
  for (const rect of compact.panes.values()) {
    expect(rect.width).toBeGreaterThanOrEqual(260)
    expect(rect.height).toBeGreaterThanOrEqual(160)
    expect(rect.left + rect.width).toBeLessThanOrEqual(compact.width)
    expect(rect.top + rect.height).toBeLessThanOrEqual(compact.height)
  }
})
