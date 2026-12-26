import type { Terminal } from '@xterm/xterm'
import { directoryFromOsc, type ShellStatus } from '../shared/shell'
import { CommandBlockStore, type ShellAnchor } from './command-blocks'

// Read shell protocol markers only. Terminal output never submits text or runs a command.
export class ShellTracker {
  readonly blocks = new CommandBlockStore()
  private prompt?: { line: number; x: number; anchor?: ShellAnchor }
  private start?: number
  private accepting = false
  private status: ShellStatus = {}
  constructor(
    private update: (status: ShellStatus, completed: boolean) => void,
    private clock = () => performance.now()
  ) {}
  reset() {
    this.blocks.clear()
    this.status = {}
    this.clearPrompt()
    this.accepting = false
    this.start = undefined
    this.update({}, false)
  }
  private publish(change: ShellStatus, completed = false) {
    this.status = { ...this.status, ...change }
    this.update(this.status, completed)
  }
  entered(command?: string) {
    if (!this.accepting) {
      this.blocks.continued()
      return
    }
    if (this.prompt) {
      // The pending block owns the prompt marker until C or completion.
      this.blocks.begin(command, this.prompt.anchor)
      this.prompt = undefined
    }
    this.running()
  }
  private clearPrompt() {
    this.prompt?.anchor?.marker.dispose()
    this.prompt = undefined
  }
  private running() {
    this.accepting = false
    this.clearPrompt()
    if (this.start !== undefined) return
    this.start = this.clock()
    this.publish({ running: true, integrated: true, exit: undefined, elapsed: undefined })
  }
  marker(code: number, data: string, line: number, x: number, term?: Terminal) {
    const cwd = directoryFromOsc(code, data)
    if (cwd) {
      this.publish({ cwd })
      return true
    }
    if (code === 7) return false
    const [op, value] = data.split(';', 2)
    if (op === 'A') {
      if (this.start !== undefined) this.finish()
      this.clearPrompt()
      this.accepting = true
      if (!this.status.integrated) this.publish({ integrated: true })
    } else if (op === 'B') {
      if (this.start !== undefined) {
        // No D or A before this prompt. Don't attach the next job to the old one.
        this.blocks.cancel()
        this.start = undefined
        this.publish({ running: false })
      }
      this.clearPrompt()
      this.prompt = { line, x, anchor: term && { term, x, marker: term.registerMarker() } }
      this.accepting = true
      if (!this.status.integrated) this.publish({ integrated: true })
    } else if (op === 'C') {
      this.running()
      if (term) this.blocks.markOutput(term)
    } else if (op === 'D') this.finish(value)
    else return false
    return true
  }
  private finish(value?: string) {
    const started = this.start
    this.start = undefined
    this.clearPrompt()
    this.accepting = false
    if (started === undefined) return
    const elapsed = Math.round(this.clock() - started)
    const parsed = value && /^-?\d+$/.test(value) ? Number(value) : undefined
    const exit = Number.isSafeInteger(parsed) ? parsed : undefined
    this.blocks.finish(elapsed, exit)
    this.publish({ running: false, elapsed, exit }, true)
  }
  column(line: number) {
    const prompt = this.prompt
    return prompt && (prompt.anchor?.marker.line ?? prompt.line) === line ? prompt.x : undefined
  }
  attach(term: Terminal) {
    const handlers = [7, 133, 633].map((code) =>
      term.parser.registerOscHandler(code, (data) => {
        const buffer = term.buffer.active
        return buffer.type === 'normal' && this.marker(code, data, buffer.baseY + buffer.cursorY, buffer.cursorX, term)
      })
    )
    handlers.push(term.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
      if ((mode === 2 || mode === 3) && term.buffer.active.type === 'normal') this.blocks.clear()
      return false
    }))
    handlers.push(term.parser.registerEscHandler({ final: 'c' }, () => {
      this.reset()
      return false
    }))
    handlers.push({ dispose: () => {
      if (this.prompt?.anchor?.term === term) this.clearPrompt()
      this.blocks.clear()
    } })
    return handlers
  }
}
