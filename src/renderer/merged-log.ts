import { OutputText } from './output-watch'

export type LogSource = { id: string; label: string; endpoint: string }
export type LogLine = { id: number; at: number; source: LogSource; text: string; truncated: boolean }
type Stream = { parser: OutputText; pending?: number }
export const maxLogLines = 500
const maxLineLength = 4096

export class MergedLog {
  private streams = new Map<string, Stream>()
  private rows = new Map<number, LogLine>()
  private sequence = 0

  get lines() { return [...this.rows.values()] }

  append(source: LogSource, data: string, at: number) {
    const stream: Stream = this.streams.get(source.id) ?? { parser: new OutputText('log') }
    this.streams.set(source.id, stream)
    // Keep temporary allocations bounded even for a single very large IPC event.
    for (let offset = 0; offset < data.length; offset += 8192) {
      const text = stream.parser.read(data.slice(offset, offset + 8192))?.text
      if (!text) continue
      for (let start = 0; start < text.length;) {
        const end = text.indexOf('\n', start)
        const id = stream.pending ?? ++this.sequence
        const line = this.rows.get(id)
        // The beginning of a pending line may have aged out while another
        // terminal was busy. Discard its tail up to the next newline.
        if (stream.pending === undefined || (line && !line.truncated)) {
          const merged = (line?.text ?? '') + text.slice(start, end < 0 ? text.length : end)
          const truncated = merged.length > maxLineLength
          const value = truncated ? merged.slice(0, maxLineLength).replace(/[\uD800-\uDBFF]$/, '') : merged
          this.rows.set(id, { id, at: line?.at ?? at, source, text: value, truncated })
          if (this.rows.size > maxLogLines) this.rows.delete(this.rows.keys().next().value!)
        }
        stream.pending = end < 0 ? id : undefined
        if (end < 0) break
        start = end + 1
      }
    }
  }

  keep(ids: Set<string>) {
    for (const id of this.streams.keys()) if (!ids.has(id)) this.streams.delete(id)
  }

  clear() {
    this.rows.clear()
    // Preserve only protocol state so a split OSC payload stays hidden.
    for (const stream of this.streams.values()) stream.pending = undefined
  }

  dispose() {
    this.rows.clear()
    this.streams.clear()
  }
}
