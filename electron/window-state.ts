export type WindowState = { x?: number; y?: number; width: number; height: number; maximized: boolean }
export type DisplayBounds = { x: number; y: number; width: number; height: number }
export const defaultWindowState: WindowState = { width: 1440, height: 920, maximized: false }

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined
}

// Returns a usable window state: dimensions stay within sane limits and a
// remembered position is kept only when it still touches a connected display.
export function normalizeWindowState(value: unknown, displays: DisplayBounds[], defaults: WindowState = defaultWindowState): WindowState {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const width = Math.min(7680, Math.max(900, finite(record.width) ?? defaults.width))
  const height = Math.min(4320, Math.max(640, finite(record.height) ?? defaults.height))
  const x = finite(record.x), y = finite(record.y)
  const visible = x !== undefined && y !== undefined && displays.some(display =>
    x < display.x + display.width - 80 && x + width > display.x + 80 &&
    y >= display.y - 20 && y < display.y + display.height - 60)
  return { width, height, maximized: record.maximized === true, ...(visible ? { x, y } : {}) }
}
