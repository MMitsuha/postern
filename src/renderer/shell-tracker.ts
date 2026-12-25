import type { Terminal } from '@xterm/xterm'
import { directoryFromOsc, type ShellStatus } from '../shared/shell'

// Read shell protocol markers only. Terminal output never submits text or runs a command.
export class ShellTracker {
  private prompt?: { line: number; x: number }
  private start?: number
  private accepting = false
  private status: ShellStatus = {}
  constructor(
    private update: (status: ShellStatus, completed: boolean) => void,
    private clock = () => performance.now()
  ) {}
  reset() {
    this.status = {}
    this.prompt = undefined
    this.accepting = false
    this.start = undefined
    this.update({}, false)
  }
  private publish(change: ShellStatus, completed = false) {
    this.status = { ...this.status, ...change }
    this.update(this.status, completed)
  }
  entered() {
    if (this.accepting) this.running()
  }
  private running() {
    this.accepting = false
    this.prompt = undefined
    if (this.start !== undefined) return
    this.start = this.clock()
    this.publish({ running: true, integrated: true, exit: undefined, elapsed: undefined })
  }
  marker(code: number, data: string, line: number, x: number) {
    const cwd = directoryFromOsc(code, data)
    if (cwd) {
      this.publish({ cwd })
      return true
    }
    if (code === 7) return false
    const [op, value] = data.split(';')
    if (op === 'A') {
      if (this.start !== undefined) this.finish()
      this.prompt = undefined
      this.accepting = true
      if (!this.status.integrated) this.publish({ integrated: true })
    } else if (op === 'B') {
      this.prompt = { line, x }
      this.accepting = true
      if (!this.status.integrated) this.publish({ integrated: true })
    } else if (op === 'C') this.running()
    else if (op === 'D') this.finish(value)
    else return false
    return true
  }
  private finish(value?: string) {
    const started = this.start
    this.start = undefined
    this.prompt = undefined
    this.accepting = false
    if (started === undefined) return
    this.publish(
      {
        running: false,
        elapsed: Math.round(this.clock() - started),
        exit: value && /^-?\d+$/.test(value) ? Number(value) : undefined
      },
      true
    )
  }
  column(line: number) {
    return this.prompt?.line === line ? this.prompt.x : undefined
  }
  attach(term: Terminal) {
    return [7, 133, 633].map((code) =>
      term.parser.registerOscHandler(code, (data) => {
        const buffer = term.buffer.active
        return buffer.type === 'normal' && this.marker(code, data, buffer.baseY + buffer.cursorY, buffer.cursorX)
      })
    )
  }
}
