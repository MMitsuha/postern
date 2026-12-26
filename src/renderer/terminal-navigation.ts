import type { IBufferLine, IDisposable, IMarker, Terminal } from '@xterm/xterm'

export type NavigationRequest = { mode: 'search' | 'marks'; query?: string; sessionId: string }
export type TerminalMark = { name: string; marker: IMarker }
export type TerminalHit = { marker: IMarker; offset: number; before: string; match: string; after: string }
export const maxTerminalMarks = 50
export const maxTerminalQuery = 512

export function navigationLocked() {
  return typeof document !== 'undefined' && document.body.classList.contains('device-locked')
}

// Regex positions are in UTF-16 units. Only walk cells for the chosen result.
function column(line: IBufferLine, offset: number, end: boolean) {
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x)
    if (!cell?.getWidth()) continue
    offset -= cell.getChars().length || 1
    if (offset < 0) return end ? x + cell.getWidth() : x
  }
}

function locate(term: Terminal, row: number, offset: number, match?: string) {
  const buffer = term.buffer.active
  if (row < 0 || row >= buffer.length) return
  let first = buffer.getLine(row)
  while (first && offset > 0) {
    const length = first.translateToString(true, 0, term.cols).length
    if (offset < length) break
    if (++row >= buffer.length) return
    first = buffer.getLine(row)
    if (!first?.isWrapped) return
    offset -= length
  }
  if (!first) return
  if (!match) return { row, start: 0, length: term.cols }
  const start = column(first, offset, false)
  if (start === undefined) return
  // A marker tracks row moves, but it cannot guarantee the text wasn't overwritten.
  let text = ''
  for (let y = row; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line) return
    if (y > row && !line.isWrapped) text += '\n'
    const last = offset + match.length - text.length - 1
    text += line.translateToString(true, 0, term.cols)
    if (text.length < offset + match.length) continue
    if (text.slice(offset, offset + match.length) !== match) return
    const end = column(line, last, true)
    if (end !== undefined) return { row, start, length: (y - row) * term.cols + end - start }
    return
  }
}

export class TerminalNavigator {
  private readonly handlers: IDisposable[]
  private disposed = false
  private sequence = 0
  private items: TerminalMark[] = []
  private searchMarkers = new Set<IMarker>()
  private pending?: IMarker
  private listeners = new Set<() => void>()
  private version = 0
  // The pane's copy-on-select handler should ignore highlights made here.
  selecting = false

  constructor(private term: Terminal) {
    this.handlers = [
      term.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
        if ((mode === 2 || mode === 3) && term.buffer.active.type === 'normal') this.clear()
        return false
      }),
      term.parser.registerEscHandler({ final: 'c' }, () => {
        this.clear()
        return false
      }),
      term.buffer.onBufferChange(() => {
        this.pending?.dispose()
        this.publish()
      }),
      term.onResize(() => this.publish())
    ]
  }

  get available() {
    return !this.disposed && !navigationLocked() && this.term.buffer.active.type === 'normal'
  }

  get marks(): readonly TerminalMark[] {
    return this.available ? this.items : []
  }

  snapshot = () => this.version
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish() {
    this.version++
    this.listeners.forEach(listener => listener())
  }

  private anchor(row: number) {
    const buffer = this.term.buffer.active
    return this.term.registerMarker(row - buffer.baseY - buffer.cursorY)
  }

  addMark(name?: string, row?: number) {
    if (!this.available) return
    const buffer = this.term.buffer.active
    const y = row ?? this.term.getSelectionPosition()?.start.y ?? buffer.baseY + buffer.cursorY
    if (!Number.isInteger(y) || y < 0 || y >= buffer.length) return
    const marker = this.anchor(y)
    const mark = { marker, name: name?.trim().slice(0, 64) || '标记 ' + ++this.sequence }
    this.items.unshift(mark)
    marker.onDispose(() => {
      this.items = this.items.filter(item => item !== mark)
      this.publish()
    })
    if (this.items.length > maxTerminalMarks) this.items.at(-1)!.marker.dispose()
    this.publish()
  }

  renameMark(mark: TerminalMark, name: string) {
    if (!name.trim() || !this.marks.includes(mark)) return
    mark.name = name.trim().slice(0, 64)
    this.publish()
  }

  deleteMark(mark: TerminalMark) {
    if (this.marks.includes(mark)) mark.marker.dispose()
  }

  preview(mark: TerminalMark) {
    if (this.marks.includes(mark)) {
      return this.term.buffer.active.getLine(mark.marker.line)?.translateToString(true, 0, Math.min(100, this.term.cols))
    }
  }

  copyFrom(mark: TerminalMark) {
    if (!this.marks.includes(mark)) return
    const buffer = this.term.buffer.active
    let text = '', end = 0
    for (let y = mark.marker.line; y < buffer.length; y++) {
      const line = buffer.getLine(y)
      if (!line) return
      if (y !== mark.marker.line && !line.isWrapped) text += '\n'
      // xterm trims unused cells (including padding before a wide glyph), retaining printed spaces.
      const part = line.translateToString(true, 0, this.term.cols)
      text += part
      if (part || y <= buffer.baseY + buffer.cursorY) end = text.length
    }
    return text.slice(0, end)
  }

  async search(query: string, signal: AbortSignal, limit = 50): Promise<TerminalHit[]> {
    if (!this.available || signal.aborted || !query || query.length > maxTerminalQuery) return []
    const needle = query.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    if (!needle) return []
    const pattern = new RegExp(needle.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), 'giu')
    const hits: TerminalHit[] = []
    const release = () => hits.forEach(hit => hit.marker.dispose())
    signal.addEventListener('abort', release, { once: true })
    const buffer = this.term.buffer.active, version = this.version
    // Search newest rows first, keeping only enough of the following rows to
    // match across wraps and show context (even for an extremely long line).
    let suffix = '', deadline = performance.now() + 6
    for (let y = buffer.length - 1; y >= 0 && hits.length < limit; y--) {
      const line = buffer.getLine(y)
      if (!line) break
      const part = line.translateToString(true, 0, this.term.cols)
      const text = part + suffix
      pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while (hits.length < limit && (match = pattern.exec(text)) && match.index < part.length) {
        const marker = this.anchor(y)
        this.searchMarkers.add(marker)
        marker.onDispose(() => this.searchMarkers.delete(marker))
        const offset = match.index, end = offset + match[0].length
        hits.push({
          marker, offset, match: match[0],
          before: text.slice(Math.max(0, offset - 36), offset),
          after: text.slice(end, end + 56).split('\n', 1)[0]
        })
      }
      suffix = line.isWrapped ? text : needle.includes('\n') ? '\n' + text : ''
      suffix = suffix.slice(0, needle.length + 56)
      if (y && y % 128 === 0 && (y % 2048 === 0 || performance.now() >= deadline)) {
        // Track the next row during the yield, since new output may trim scrollback.
        const cursor = this.anchor(y - 1)
        await new Promise(resolve => setTimeout(resolve, 0))
        y = cursor.line + 1
        cursor.dispose()
        if (signal.aborted || version !== this.version || !this.available) {
          release()
          return []
        }
        deadline = performance.now() + 6
      }
    }
    return hits.filter(hit => !hit.marker.isDisposed)
  }

  jump(target: TerminalMark | TerminalHit, activate?: () => void) {
    if (!this.available || target.marker.isDisposed) return false
    if ('match' in target ? !this.searchMarkers.has(target.marker) : !this.items.includes(target)) return false
    let row = target.marker.line, offset = 'match' in target ? target.offset : 0
    const match = 'match' in target ? target.match : undefined
    const range = locate(this.term, row, offset, match)
    if (!range) return false
    if (!activate) {
      this.highlight(range)
      return true
    }
    // A hidden pane can reflow on activation. Preserve a logical offset relative
    // to its first physical row across both the dialog teardown and the fit.
    const buffer = this.term.buffer.active
    while (row > 0 && buffer.getLine(row)?.isWrapped) {
      offset += buffer.getLine(--row)!.translateToString(true, 0, this.term.cols).length
    }
    this.pending?.dispose()
    const anchor = this.pending = this.anchor(row)
    activate()
    requestAnimationFrame(() => {
      if (!anchor.isDisposed && this.available) {
        const current = locate(this.term, anchor.line, offset, match)
        if (current) {
          this.term.focus()
          this.highlight(current)
        }
      }
      anchor.dispose()
    })
    return true
  }

  private highlight({ row, start, length }: { row: number; start: number; length: number }) {
    this.term.scrollToLine(Math.max(0, row - Math.floor(this.term.rows / 3)))
    this.selecting = true
    try { this.term.select(start, row, length) } finally { this.selecting = false }
  }

  clear() {
    this.pending?.dispose()
    this.items.forEach(mark => mark.marker.dispose())
    this.searchMarkers.forEach(marker => marker.dispose())
    this.publish()
  }

  dispose() {
    this.disposed = true
    this.handlers.forEach(handler => handler.dispose())
    this.clear()
    this.listeners.clear()
  }
}
