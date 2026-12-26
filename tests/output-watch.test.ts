import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OutputWatcher } from '../src/renderer/output-watch'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for explicit arming and matches a literal across split colors, ignoring metadata and other sessions', () => {
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  const other = new OutputWatcher(alert)
  const states: boolean[] = []
  const unsubscribe = watcher.subscribe(() => states.push(watcher.active))
  watcher.feed('done.*')
  watcher.start({ kind: 'keyword', pattern: 'done.*' })
  other.feed('done.*')
  watcher.feed('\x1b]0;done.')
  watcher.feed('*\x1b\\done safely\r\ndo\x1b[')
  expect(alert).not.toHaveBeenCalled()
  watcher.feed('32mne.')
  watcher.feed('*\x1b[0m sensitive details')
  watcher.feed('done.*'.repeat(1000))
  expect(alert.mock.calls).toEqual([['keyword']])
  expect(states).toEqual([true, false])
  unsubscribe()
  expect(watcher.start({ kind: 'keyword', pattern: 'again' })).toBeTruthy()
  vi.advanceTimersByTime(3000)
  expect(watcher.start({ kind: 'keyword', pattern: 'again' })).toBeUndefined()
  watcher.clear()
  expect(states).toEqual([true, false])
})

it('measures silence from the last visible output and fires once, even during sustained control traffic', () => {
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  watcher.start({ kind: 'quiet', seconds: 3 })
  vi.advanceTimersByTime(2999)
  watcher.feed('still working')
  vi.advanceTimersByTime(2999)
  watcher.feed('\x1b]0;window title\x07\x1b[0m')
  expect(alert).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(alert.mock.calls).toEqual([['quiet']])
  vi.advanceTimersByTime(60_000)
  expect(alert).toHaveBeenCalledTimes(1)
  expect(watcher.active).toBe(false)
})

it('waits for visible output after a full quiet interval when watching for resumption', () => {
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  watcher.start({ kind: 'resume', seconds: 5 })
  vi.advanceTimersByTime(4999)
  watcher.feed('progress')
  vi.advanceTimersByTime(4999)
  watcher.feed('progress')
  vi.advanceTimersByTime(5000)
  watcher.feed('\x1bPinternal\x1b\\')
  expect(alert).not.toHaveBeenCalled()
  watcher.feed('ready')
  expect(alert.mock.calls).toEqual([['resume']])
})

it('expires command-only watches at completion, before a prompt in the same packet, while session watches survive', () => {
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  watcher.start({ kind: 'quiet', seconds: 1, currentOnly: true })
  watcher.completed()
  vi.advanceTimersByTime(1000)
  expect(watcher.active).toBe(false)
  watcher.start({ kind: 'keyword', pattern: 'prompt', currentOnly: true })
  watcher.feed('done\x1b]13')
  watcher.feed('3;D;0\x07prompt')
  expect(watcher.active).toBe(false)
  watcher.start({ kind: 'keyword', pattern: 'next' })
  watcher.completed()
  watcher.feed('next')
  expect(alert.mock.calls).toEqual([['keyword']])
})

it('clears split match state, timers and terminal erase sequences without notifying', () => {
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  const rule = { kind: 'keyword', pattern: 'done' } as const
  watcher.start(rule)
  watcher.feed('do')
  expect(watcher.active).toBe(true)
  watcher.clear()
  watcher.start(rule)
  watcher.feed('ne')
  for (const erase of ['\x1b[2J', '\x1b[3J', '\x1bc']) {
    watcher.start(rule)
    expect(watcher.active).toBe(true)
    watcher.feed(erase.slice(0, -1))
    watcher.feed(erase.at(-1) + 'done')
    expect(watcher.active).toBe(false)
  }
  watcher.start({ kind: 'quiet', seconds: 1 })
  watcher.dispose()
  vi.advanceTimersByTime(2000)
  expect(alert).not.toHaveBeenCalled()
})

it('rejects invalid durations and unbounded or hidden patterns before monitoring', () => {
  const watcher = new OutputWatcher(vi.fn())
  for (const seconds of [0, NaN, -1, 0.9, 100_000]) {
    expect(watcher.start({ kind: 'quiet', seconds })).toBeTruthy()
  }
  for (const pattern of ['', ' ', 'a'.repeat(1000), 'a\u202Eb', 'a\nb']) {
    expect(watcher.start({ kind: 'regex', pattern })).toBeTruthy()
  }
  expect(watcher.active).toBe(false)
})

// Vitest's node environment has no browser workers. Control delivery separately
// from the real matcher below to exercise timeout, cancellation and races.
function workerTransport() {
  class Transport {
    messages: unknown[] = []
    terminated = false
    onmessage?: (event: { data: string }) => void
    postMessage(data: unknown) { this.messages.push(data) }
    terminate() { this.terminated = true }
    reply(data: string) { this.onmessage?.({ data }) }
    constructor() { instances.push(this) }
  }
  const instances: Transport[] = []
  vi.stubGlobal('Worker', Transport)
  return instances
}

it('limits regex work to one request at a time and finishes matching the last command bytes before expiry', () => {
  const workers = workerTransport()
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  watcher.start({ kind: 'regex', pattern: 'DONE\\d+', currentOnly: true })
  expect(watcher.snapshot.checking).toBe(true)
  const worker = workers[0]
  worker.reply('ready')
  watcher.feed('\x1b]0;private\x07DO')
  watcher.feed('NE42')
  watcher.completed()
  watcher.feed('next command')
  expect(worker.messages).toEqual([{ pattern: 'DONE\\d+' }, { text: 'DO' }])
  worker.reply('miss')
  expect(worker.messages.at(-1)).toEqual({ text: 'NE42' })
  worker.reply('match')
  expect(alert.mock.calls).toEqual([['regex']])
  expect(worker.terminated).toBe(true)
  expect(watcher.active).toBe(false)
})

it('terminates stalled workers and discards late matches after a replacement, overload or clear', () => {
  const workers = workerTransport()
  const alert = vi.fn()
  const watcher = new OutputWatcher(alert)
  const rule = { kind: 'regex', pattern: 'job\\d+' } as const
  watcher.start(rule)
  expect(watcher.snapshot.checking).toBe(true)
  workers[0].reply('ready')
  watcher.feed('waiting')
  vi.advanceTimersByTime(1000)
  expect(watcher.active).toBe(false)
  expect(workers[0].terminated).toBe(true)
  expect(watcher.snapshot.error).toBeTruthy()
  watcher.start(rule)
  workers[0].reply('match')
  workers[1].reply('ready')
  watcher.feed('x'.repeat(1024 * 1024))
  expect(workers[1].terminated).toBe(true)
  watcher.start(rule)
  watcher.clear()
  workers[2].reply('match')
  expect(alert).not.toHaveBeenCalled()
  expect(watcher.snapshot.error).toBeUndefined()
})

it('compiles and evaluates regexes in the worker, including matches split across packets', async () => {
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} }
  vi.stubGlobal('self', port)
  await import('../src/renderer/output-watch.worker')
  for (const data of [{ pattern: '[' }, { pattern: 'build \\d+ passed' }, { text: 'build 42 ' }, { text: 'passed' }]) {
    port.onmessage({ data })
  }
  expect(port.postMessage.mock.calls).toEqual([['invalid'], ['ready'], ['miss'], ['match']])
})

it('does not invent a line start at the clipped edge of a rolling regex window', async () => {
  vi.resetModules()
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} }
  vi.stubGlobal('self', port)
  await import('../src/renderer/output-watch.worker')
  for (const data of [{ pattern: '^READY' }, { text: 'prefixREADY' + 'x'.repeat(1019) }, { text: 'tail' }, { text: '\nREADY' }]) {
    port.onmessage({ data })
  }
  expect(port.postMessage.mock.calls).toEqual([['ready'], ['miss'], ['miss'], ['match']])
})
