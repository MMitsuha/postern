export type WatchKind = 'keyword' | 'regex' | 'quiet' | 'resume'
export type WatchRule = ({ kind: 'keyword' | 'regex'; pattern: string } | { kind: 'quiet' | 'resume'; seconds: number }) & {
  currentOnly?: boolean
}

type WatchState = { rule?: WatchRule; checking?: boolean; error?: string }

export const maxWatchPattern = 128
const maxPending = 65_536
const locked = () => typeof document !== 'undefined' && document.body.classList.contains('device-locked')

// The lock screen leaves terminal panes mounted, including background tabs.
export function onOutputLock(cancel: () => void) {
  if (typeof document === 'undefined') return
  if (locked()) { cancel(); return }
  const observer = new MutationObserver(() => {
    if (locked()) { observer.disconnect(); cancel() }
  })
  observer.observe(document.body, { attributeFilter: ['class'] })
  return () => observer.disconnect()
}

// The SSH stream can split a control sequence at any byte. Keep only parser
// state and the short protocol prefix needed for erase and end-of-job markers.
export class OutputText {
  private mode: 'text' | 'escape' | 'charset' | 'csi' | 'string' | 'terminator' = 'text'
  private prefix = ''
  private cr = false
  constructor(private readonly purpose: 'watch' | 'log' = 'watch') {}

  read(data: string, currentOnly = false) {
    let text = ''
    for (const c of data) {
      if (c === '\x18' || c === '\x1a') { this.mode = 'text'; continue }
      if (this.mode === 'string' || this.mode === 'terminator') {
        if (c === '\x07' || c === '\x9c' || (this.mode === 'terminator' && c === '\\')) {
          this.mode = 'text'
          // The prompt can share a packet with the command's last output.
          if (currentOnly && /^(133|633);[ABD](;|$)/.test(this.prefix)) return { text, ended: true }
        } else if (c === '\x1b') this.mode = 'terminator'
        else {
          this.mode = 'string'
          if (this.prefix.length < 6) this.prefix = '136;ABD'.includes(c) ? this.prefix + c : 'ignore'
        }
        continue
      }
      if (c === '\x1b') { this.mode = 'escape'; continue }
      if (c === '\x9b' || (this.mode === 'escape' && c === '[')) {
        this.mode = 'csi'
        this.prefix = ''
        continue
      }
      if ('\x90\x98\x9d\x9e\x9f'.includes(c) || (this.mode === 'escape' && ']PX^_'.includes(c))) {
        this.mode = 'string'
        this.prefix = currentOnly && (c === ']' || c === '\x9d') ? '' : 'ignore'
        continue
      }
      if (this.mode === 'escape' || this.mode === 'charset') {
        if (this.purpose === 'watch' && this.mode === 'escape' && c === 'c') return
        this.mode = c >= ' ' && c <= '/' ? 'charset' : 'text'
        continue
      }
      if (this.mode === 'csi') {
        if (c >= '@' && c <= '~') {
          this.mode = 'text'
          if (this.purpose === 'watch' && c === 'J' && /^[23](;|$)/.test(this.prefix)) return
        } else if (this.prefix.length < 2) this.prefix += c
        continue
      }
      if (c === '\r' || (c === '\n' && !this.cr)) text += '\n'
      else if (c === '\t' || (c >= ' ' && (c < '\x7f' || c > '\x9f'))) text += c
      this.cr = c === '\r'
    }
    return { text, ended: false }
  }
}

export class OutputWatcher {
  private state: WatchState = {}
  private listeners = new Set<() => void>()
  private parser = new OutputText()
  private lastOutput = 0
  private nextAllowed = 0
  private timer?: ReturnType<typeof setTimeout>
  private unwatchLock?: () => void
  private worker?: Worker
  private prefixLength = 0
  private pending = ''
  private finishing = false

  constructor(private alert: (kind: WatchKind) => void) {}
  get active() { return !!this.state.rule }
  get snapshot() { return this.state }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(state: WatchState) {
    this.state = state
    this.listeners.forEach(listener => listener())
  }

  start(rule: WatchRule): string | undefined {
    if (locked()) return '请先解锁。'
    if (Date.now() < this.nextAllowed) return '刚刚已触发提醒，请稍后再试。'
    if ('pattern' in rule) {
      if (!rule.pattern.trim() || rule.pattern.length > maxWatchPattern || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(rule.pattern)) {
        return '请输入不含控制字符的单行内容，最多 128 个字符。'
      }
    } else if (!Number.isInteger(rule.seconds) || rule.seconds < 1 || rule.seconds > 86400) {
      return '请输入 1 至 86400 之间的整数秒数。'
    }
    this.reset()
    this.unwatchLock = onOutputLock(() => this.clear())
    this.lastOutput = Date.now()
    if (rule.kind === 'regex') {
      try {
        const worker = new Worker(new URL('./output-watch.worker.ts', import.meta.url), { type: 'module' })
        this.worker = worker
        worker.onmessage = ({ data }) => {
          if (this.worker !== worker) return
          clearTimeout(this.timer)
          this.timer = undefined
          if (data === 'invalid') return this.stop('正则表达式无效或可匹配空字符串。')
          if (data === 'match') return this.fire()
          if (data === 'ready') this.publish({ rule })
          this.matchPending()
        }
        worker.onerror = () => {
          if (this.worker === worker) this.stop('正则匹配失败，提醒已停止。')
        }
        this.timer = setTimeout(() => this.stop('正则检查超时，请简化表达式。'), 2000)
        worker.postMessage({ pattern: rule.pattern })
      } catch {
        this.clear()
        return '无法启动正则匹配。'
      }
      this.publish({ rule, checking: true })
      return
    }
    if (rule.kind === 'quiet') {
      const check = () => {
        const remaining = this.lastOutput + rule.seconds * 1000 - Date.now()
        if (remaining > 0) this.timer = setTimeout(check, remaining)
        else this.fire()
      }
      this.timer = setTimeout(check, rule.seconds * 1000)
    }
    this.publish({ rule })
  }

  feed(data: string) {
    const { rule } = this.state
    if (!rule || !data || this.finishing) return
    if (locked()) return this.clear()
    if (data.length > maxPending * 4) return this.stop('输出过快，提醒已停止。')
    const result = this.parser.read(data, rule.currentOnly)
    if (!result) return this.clear()
    const { text, ended } = result
    if (text && rule.kind === 'keyword') {
      const candidate = rule.pattern.slice(0, this.prefixLength) + text
      if (candidate.includes(rule.pattern)) return this.fire()
      // Keep a count of matched characters, never a copy of the output.
      let n = Math.min(rule.pattern.length - 1, candidate.length)
      while (n && !candidate.endsWith(rule.pattern.slice(0, n))) n--
      this.prefixLength = n
    } else if (text && rule.kind === 'regex') {
      if (this.pending.length + text.length > maxPending) return this.stop('输出过快，正则提醒已停止。请改用关键词。')
      this.pending += text
      this.matchPending()
    } else if (text && 'seconds' in rule) {
      const now = Date.now()
      if (now - this.lastOutput >= rule.seconds * 1000) return this.fire()
      this.lastOutput = now
    }
    if (ended) this.completed()
  }

  // At most one bounded test is in flight. Terminating the worker also
  // interrupts a pathological match that never yields to its own event loop.
  private matchPending() {
    if (!this.worker || this.timer !== undefined) return
    if (!this.pending) {
      if (this.finishing) this.clear()
      return
    }
    const text = this.pending.slice(0, 8192)
    this.pending = this.pending.slice(text.length)
    this.timer = setTimeout(() => this.stop('正则匹配超时，提醒已停止。'), 250)
    this.worker.postMessage({ text })
  }

  completed() {
    if (!this.state.rule?.currentOnly) return
    // Let the worker finish already accepted output, excluding later packets.
    if (this.worker && (this.pending || (!this.state.checking && this.timer !== undefined))) this.finishing = true
    else this.clear()
  }

  private fire() {
    const kind = this.state.rule?.kind
    if (!kind || locked()) return this.clear()
    this.nextAllowed = Date.now() + 2000
    this.clear()
    this.alert(kind)
  }

  private reset() {
    this.unwatchLock?.()
    this.unwatchLock = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.parser = new OutputText()
    this.prefixLength = 0
    this.pending = ''
    this.finishing = false
  }

  private stop(error: string) {
    this.reset()
    this.publish({ error })
  }

  clear() {
    this.reset()
    if (this.active || this.state.error) this.publish({})
  }

  dispose() {
    this.clear()
    this.listeners.clear()
  }
}
