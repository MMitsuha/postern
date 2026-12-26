import type { IMarker, Terminal } from '@xterm/xterm'
import { safeCommand } from '../shared/commands'

export const maxCommandBlocks = 100
const maxRows = 512
const maxChars = 16_384

export type CommandBlock = {
  id: number
  command: string
  elapsed: number
  exit?: number
  output?: string
  truncated: boolean
  inferred?: boolean
}

export type ShellAnchor = { term: Terminal; marker: IMarker; x: number }
type OutputStart = ShellAnchor & { previousPage?: IMarker }

function recordable(text: string) {
  return safeCommand(text) && !/[\p{Cf}\u2028\u2029]/u.test(text)
}

// The last echo may still be in flight at Enter. Only accept a single prompt
// row, bounded by B and C, which still contains the observed prefix.
function confirmedEcho({ term, marker, x }: ShellAnchor, prefix: string, phase: 'enter' | 'C' | 'finish') {
  const buffer = term.buffer.active
  const distance = buffer.baseY + buffer.cursorY - marker.line
  if (buffer.type !== 'normal' || marker.isDisposed || distance < 0) return
  if ((phase === 'enter' && distance !== 0) || (phase === 'C' && distance > 1)) return
  const row = buffer.getLine(marker.line)
  if (!row || row.isWrapped || (distance > 0 && buffer.getLine(marker.line + 1)?.isWrapped)) return
  if (distance === 0 && row.translateToString(true, buffer.cursorX)) return
  const text = row.translateToString(true, x)
  // Without C, output may have changed this row. Never infer a suffix from it.
  if (phase === 'C') return text.startsWith(prefix) && recordable(text) ? text : undefined
  return text === prefix ? text : undefined
}

// Read from the rendered normal screen only once, while xterm is parsing D/A.
// Working backwards bounds the work even for long jobs and keeps the final error.
function readOutput({ term, marker, previousPage, x }: OutputStart, afterEcho = false) {
  const buffer = term.buffer.active
  const end = buffer.baseY + buffer.cursorY
  const start = marker.line + (afterEcho ? 1 : 0)
  if (buffer.type !== 'normal' || end < start) return
  // A partial screen erase can remove the marker too. If older scrollback is
  // still present we can't safely associate those lines with this command.
  if (marker.isDisposed && (buffer.baseY < (term.options.scrollback ?? 0) || previousPage?.isDisposed === false)) return
  const first = Math.max(0, start, end - maxRows + 1)
  let output = '', separator = ''
  for (let row = end; row >= first; --row) {
    const line = buffer.getLine(row)
    if (!line) return
    const part = line.translateToString(true, row === marker.line ? x : 0, row === end ? buffer.cursorX : undefined)
    output = part + separator + output
    if (output.length > maxChars) {
      return { output: output.slice(-maxChars).replace(/^[\uDC00-\uDFFF]/, ''), truncated: true }
    }
    separator = line.isWrapped ? '' : '\n'
  }
  return { output, truncated: first > start }
}

export class CommandBlockStore {
  private sequence = 0
  private items: readonly CommandBlock[] = []
  private listeners = new Set<() => void>()
  private pending?: { command: string; echo?: ShellAnchor; start?: OutputStart }

  get history() {
    return this.items
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(items: CommandBlock[]) {
    this.items = items
    this.listeners.forEach(listener => listener())
  }

  begin(command: string | undefined, echo?: ShellAnchor) {
    this.cancel()
    if (!command || !recordable(command) || (echo && !confirmedEcho(echo, command, 'enter'))) {
      echo?.marker.dispose()
      return
    }
    this.pending = { command, echo }
  }

  continued() {
    // A second Enter before C may be a continuation prompt. After C, Enter
    // belongs to the running process and does not change the command.
    if (this.pending?.echo) this.cancel()
  }

  markOutput(term: Terminal) {
    if (!this.pending || this.pending.start) return
    const { echo, command } = this.pending
    if (!echo || echo.term !== term) return this.cancel()
    const confirmed = confirmedEcho(echo, command, 'C')
    if (!confirmed) return this.cancel()
    this.pending.command = confirmed
    echo.marker.dispose()
    this.pending.echo = undefined
    const buffer = term.buffer.active
    this.pending.start = {
      term, marker: term.registerMarker(), x: buffer.cursorX,
      previousPage: buffer.baseY > 0 ? term.registerMarker(-buffer.cursorY - 1) : undefined
    }
  }

  finish(elapsed: number, exit?: number) {
    if (!this.pending) return
    const { command, echo, start } = this.pending
    if (echo && !confirmedEcho(echo, command, 'finish')) return this.cancel()
    // Older Bash and some PowerShell prompts send B/D without C. Only use the
    // next row if the complete original echo is intact and D supplied a status.
    const result = start ? readOutput(start) : echo && exit !== undefined ? readOutput(echo, true) : undefined
    this.cancel()
    const block = {
      id: ++this.sequence, command, elapsed, exit, output: result?.output, truncated: result?.truncated ?? false,
      inferred: !!result && !start
    }
    this.publish([block, ...this.items.slice(0, maxCommandBlocks - 1)])
  }

  cancel() {
    this.pending?.echo?.marker.dispose()
    this.pending?.start?.marker.dispose()
    this.pending?.start?.previousPage?.dispose()
    this.pending = undefined
  }

  clear() {
    this.cancel()
    if (this.items.length) this.publish([])
  }
}
