import { Terminal } from '@xterm/xterm'
import { expect, it, onTestFinished } from 'vitest'
import { ShellTracker } from '../src/renderer/shell-tracker'

const osc = (data: string, code = 133) => `\x1b]${code};${data}\x07`

function session(scrollback = 1000) {
  let now = 45
  const tracker = new ShellTracker(() => {}, () => now)
  const term = new Terminal({ cols: 40, rows: 6, scrollback, allowProposedApi: false })
  const handlers = tracker.attach(term)
  const write = (s: string) => new Promise<void>(resolve => term.write(s, resolve))
  onTestFinished(() => {
    handlers.forEach(h => h.dispose())
    term.dispose()
  })
  async function start(command: string) {
    await write('\r\n$ ' + osc('B') + command)
    tracker.entered(command)
    await write('\r\n' + osc('C'))
    now += 235
  }
  return { tracker, term, write, start }
}

it('records one completed block from the normal screen between C and D, excluding the prompt and echo', async () => {
  const { tracker, write, start } = session()
  await start('npm test')
  await write('\x1b[31m失败\x1b[0m\r\n' + 'a'.repeat(41) + '!' + osc('D;1') + osc('D;1', 633) + osc('A') + '$ ')
  expect(tracker.blocks.history).toEqual([
    expect.objectContaining({
      command: 'npm test', output: '失败\n' + 'a'.repeat(41) + '!', truncated: false, exit: 1, elapsed: 235
    })
  ])
  tracker.reset()
  expect(tracker.blocks.history).toEqual([])
})

it('uses the verified echo at C when Enter arrives before the last characters, even at the scrollback limit', async () => {
  const { tracker, write } = session(10)
  await write('previous\r\n'.repeat(40) + '主机 $ ' + osc('B') + 'pw')
  tracker.entered('pw')
  await write('d\r\n' + osc('C') + '/home/me' + osc('D;0'))
  expect(tracker.blocks.history).toMatchObject([{ command: 'pwd', output: '/home/me' }])
})

it('does not reuse a stale B position when unrelated text scrolls onto the same row before Enter', async () => {
  const { tracker, write } = session(10)
  await write('previous\r\n'.repeat(40) + '$ ' + osc('B'))
  await write('log\r\n$ unrelated')
  tracker.entered('unrelated')
  await write('\r\n' + osc('C') + 'unrelated output' + osc('D;1'))
  expect(tracker.blocks.history).toEqual([])
})

it('drops delayed sensitive suffixes, rewritten or multiline echoes, and commands without an explicit Enter', async () => {
  const { tracker, write } = session()
  for (const rest of ['token=hidden', '\r\x1b[2Kreplaced', 'line\r\nsecond', 'x'.repeat(50)]) {
    await write('\r\n' + osc('B') + 'echo ')
    tracker.entered('echo ')
    await write(rest + '\r\n' + osc('C') + 'private' + osc('D;0'))
  }
  await write('\r\n' + osc('B') + 'pwd\r\n' + osc('C') + 'unrequested' + osc('D;0'))
  expect(tracker.blocks.history).toEqual([])
})

it('RIS clears completed and pending blocks and leaves xterm reset and subsequent tracking intact', async () => {
  const { tracker, term, start, write } = session()
  await start('first')
  await write('old' + osc('D;0'))
  await start('second')
  await write('unfinished\x1bc')
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('')
  expect(tracker.blocks.history).toEqual([])
  await write('late' + osc('D;0'))
  expect(tracker.blocks.history).toEqual([])
  await start('pwd')
  await write('/now' + osc('D;0'))
  expect(tracker.blocks.history).toMatchObject([{ command: 'pwd', output: '/now' }])
})

it('respects marker columns, ignores alternate screen content and ends at the next prompt when D is missing', async () => {
  const { tracker, write } = session()
  await write(osc('A', 633) + '> ' + osc('B', 633) + 'make')
  tracker.entered('make')
  await write('\r\n前缀' + osc('C', 633) + '编译' + '\x1b[?1049h' + 'alt' + osc('D;3') + '\x1b[?1049l')
  await write('完成' + osc('A', 633) + 'new prompt')
  expect(tracker.blocks.history).toMatchObject([{ output: '编译完成', exit: undefined }])
})

it('keeps a bounded tail of long output including after scrollback eviction', async () => {
  const { tracker, start, write } = session(10)
  await start('make')
  await write('first\r\n' + 'row\r\n'.repeat(100) + 'final error' + osc('D;2'))
  const [block] = tracker.blocks.history
  expect(block.truncated).toBe(true)
  expect(block.output).not.toContain('first')
  expect(block.output).toMatch(/final error$/)
  const large = session()
  await large.start('make')
  await large.write('x'.repeat(20_000) + 'end' + osc('D;0'))
  const [tail] = large.tracker.blocks.history
  expect(tail.truncated).toBe(true)
  expect(tail.output?.length).toBeLessThanOrEqual(16_384)
  expect(tail.output).toMatch(/end$/)
  await large.start('short lines')
  await large.write('row\r\n'.repeat(900) + 'last' + osc('D;0'))
  const [lines] = large.tracker.blocks.history
  expect(lines.truncated).toBe(true)
  expect(lines.output?.split('\n').length).toBeLessThanOrEqual(512)
  expect(lines.output).toMatch(/last$/)
})

it('does not include earlier commands if the start row was erased in an already full buffer', async () => {
  const { tracker, start, write } = session(10)
  await write('earlier command\r\n'.repeat(40))
  await start('make')
  await write('progress\r\n\x1b[1Jfinal' + osc('D;2'))
  expect(tracker.blocks.history).toHaveLength(1)
  expect(tracker.blocks.history[0].output ?? '').not.toContain('earlier command')
})

it('abandons the unfinished block at a new prompt even when D and A were both lost', async () => {
  const { tracker, start, write } = session()
  await start('make')
  await write('partial\r\n$ ' + osc('B') + 'other\r\n' + osc('C') + 'unrelated' + osc('D;0'))
  expect(tracker.blocks.history).toEqual([])
  await start('pwd')
  await write('/next' + osc('D;0'))
  expect(tracker.blocks.history).toMatchObject([{ command: 'pwd', output: '/next', elapsed: 235 }])
})

it('does not infer commands from output, unsafe text, or Enter during a running process', async () => {
  const { tracker, write } = session()
  await write(osc('B') + 'echo hello\r\n' + osc('C') + 'remote' + osc('D;0'))
  tracker.entered('echo hello')
  for (const value of ['', 'echo secret', 'pwd\rwhoami', 'cat \u2028file', 'echo \u202Etxt']) {
    await write(osc('B'))
    tracker.entered(value)
    await write(osc('C') + 'private' + osc('D;1') + osc('A'))
  }
  expect(tracker.blocks.history).toEqual([])
  await write('\r\n' + osc('B') + 'sudo ls')
  tracker.entered('sudo ls')
  await write(osc('C') + 'Password: ')
  tracker.entered('hidden input')
  await write('done' + osc('D;0'))
  expect(tracker.blocks.history).toMatchObject([{ command: 'sudo ls', output: 'Password: done' }])
})

it('discards pending work on clear, screen erase and reconnect without affecting another session', async () => {
  const a = session(), b = session()
  await b.start('pwd')
  await b.write('/tmp' + osc('D;0'))
  for (const clear of [() => a.tracker.blocks.clear(), () => a.tracker.reset(), () => a.write('\x1b[2J')]) {
    await a.start('first')
    await a.write('old' + osc('D;0') + osc('A'))
    await a.start('second')
    await clear()
    await a.write('after' + osc('D;0'))
    expect(a.tracker.blocks.history).toEqual([])
  }
  expect(b.tracker.blocks.history).toMatchObject([{ command: 'pwd', output: '/tmp' }])
})

it('uses verified single-line echo and a valid completion when the shell has no C marker', async () => {
  const { tracker, write } = session()
  const prompt = osc('A') + 'PS C:\\> ' + osc('B')
  await write(prompt + 'skipped')
  tracker.entered()
  await write('\r\nignored' + osc('D;0') + prompt + 'echo ')
  tracker.entered('echo ')
  await write('secret')
  await write('\r\nignored' + osc('D;0') + prompt + 'pwd')
  tracker.entered('pwd')
  await write('\r\ntext' + osc('D;1') + prompt + 'dir')
  tracker.entered('dir')
  await write('\r\ntext' + osc('D;' + '9'.repeat(400)) + prompt)
  expect(tracker.blocks.history).toMatchObject([
    { command: 'dir', exit: undefined, output: undefined },
    { command: 'pwd', exit: 1, output: 'text', inferred: true }
  ])
})

it('never infers output without a verified next line and explicit completion', async () => {
  const { tracker, write } = session()
  await write('$ ' + osc('B') + 'pwd')
  tracker.entered('pwd')
  await write(osc('D;0') + '\r\n$ ' + osc('B') + 'ls')
  tracker.entered('ls')
  await write('\r\nunbounded content\r\n' + osc('A'))
  expect(tracker.blocks.history.map(block => block.output)).toEqual([undefined, undefined])
})

it('discards a command continued on a second Enter before the output boundary', async () => {
  const { tracker, write } = session()
  await write('$ ' + osc('B') + "echo 'first")
  tracker.entered("echo 'first")
  await write("\r\n> second'")
  tracker.entered()
  await write('\r\nfirst\r\nsecond\r\n' + osc('D;0'))
  expect(tracker.blocks.history).toEqual([])
})

it('retains only the most recent commands', () => {
  const tracker = new ShellTracker(() => {})
  for (let i = 0; i <= 100; i++) {
    tracker.marker(133, 'B', 1, 2)
    tracker.entered('echo ' + i)
    tracker.marker(133, 'D;0', 2, 0)
    tracker.marker(133, 'A', 2, 0)
  }
  expect(tracker.blocks.history.length).toBeLessThanOrEqual(100)
  expect(tracker.blocks.history[0]).toMatchObject({ command: 'echo 100', output: undefined, exit: 0 })
  expect(tracker.blocks.history.some(item => item.command === 'echo 0')).toBe(false)
})
