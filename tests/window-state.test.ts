import { describe, expect, it } from 'vitest'
import { normalizeWindowState } from '../electron/window-state'

const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1440, height: 900 }]

describe('window state restoration', () => {
  it('keeps a remembered position that is still visible on a connected display', () => {
    expect(normalizeWindowState({ x: 200, y: 100, width: 1400, height: 900, maximized: true }, displays))
      .toEqual({ x: 200, y: 100, width: 1400, height: 900, maximized: true })
  })
  it('drops positions on disconnected displays and clamps unreasonable sizes', () => {
    expect(normalizeWindowState({ x: 9000, y: 9000, width: 99999, height: 1 }, displays))
      .toEqual({ width: 7680, height: 640, maximized: false })
    expect(normalizeWindowState({ x: 'nope', y: null, width: -4, height: 'x' }, displays))
      .toEqual({ width: 900, height: 920, maximized: false })
  })
  it('accepts a window on a secondary display even when it spans the boundary', () => {
    const state = normalizeWindowState({ x: 1850, y: 80, width: 1200, height: 800 }, displays)
    expect(state).toEqual({ x: 1850, y: 80, width: 1200, height: 800, maximized: false })
  })
  it('falls back to defaults for malformed persisted data', () => {
    expect(normalizeWindowState(null, displays)).toEqual({ width: 1440, height: 920, maximized: false })
    expect(normalizeWindowState('garbage', [])).toEqual({ width: 1440, height: 920, maximized: false })
  })
})
