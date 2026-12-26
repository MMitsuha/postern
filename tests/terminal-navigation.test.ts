import { Terminal } from '@xterm/xterm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { TerminalNavigator } from '../src/renderer/terminal-navigation'

function pane(cols = 8, scrollback = 8) {
  const term = new Terminal({ cols, rows: 4, scrollback, allowProposedApi: false })
  const nav = new TerminalNavigator(term)
  const write = (data: string) => new Promise<void>(done => term.write(data, done))
  // xterm's parser and marker machinery work without a DOM. Selection needs a mounted renderer.
  const selections: number[][] = []
  vi.spyOn(term, 'select').mockImplementation((x, y, length) => {
    expect(nav.selecting).toBe(true)
    selections.push([x, y, length])
  })
  const input = vi.fn()
  term.onData(input)
  const controller = new AbortController()
  onTestFinished(() => {
    controller.abort()
    nav.dispose()
    term.dispose()
  })
  const search = (query: string, limit?: number) => nav.search(query, controller.signal, limit)
  return { nav, term, write, selections, input, search, controller }
}

it('marks the selected physical row, joins soft wraps and retains printed spaces and blank lines when copying', async () => {
  const { nav, term, write, selections, input } = pane(5)
  await write('skip\r\nabcd中文\r\n1234 56\r\n\r\nend')
  vi.spyOn(term, 'getSelectionPosition').mockReturnValue({ start: { x: 2, y: 1 }, end: { x: 2, y: 2 } })
  nav.addMark('  起点  ')
  const [mark] = nav.marks
  expect(mark.name).toBe('起点')
  expect(nav.copyFrom(mark)).toBe('abcd中文\n1234 56\n\nend')
  expect(nav.jump(mark)).toBe(true)
  expect(selections).toEqual([[0, 1, 5]])
  expect(nav.selecting).toBe(false)
  expect(input).not.toHaveBeenCalled()
})

it('tracks a cursor mark through scrollback eviction and removes a trimmed mark before its row is reused', async () => {
  const { nav, term, write, selections } = pane(8, 2)
  await write('one\r\ntwo\r\nthree')
  nav.addMark()
  const [mark] = nav.marks
  await write('\r\n4\r\n5\r\n6\r\n7')
  expect(nav.copyFrom(mark)).toBe('three\n4\n5\n6\n7')
  expect(nav.jump(mark)).toBe(true)
  expect(selections).toEqual([[0, 1, 8]])
  await write('\r\n8\r\n9')
  nav.addMark('out of range', term.buffer.active.length)
  nav.addMark('out of range', -1)
  expect(nav.marks).toHaveLength(0)
  expect(nav.copyFrom(mark)).toBeUndefined()
  expect(nav.jump(mark)).toBe(false)
})

it('copies real blank lines through the cursor, excluding the unused area below it', async () => {
  const { nav, write } = pane()
  await write('ready\r\n\r\n')
  nav.addMark('start', 0)
  expect(nav.copyFrom(nav.marks[0])).toBe('ready\n\n')
})

it('keeps named marks local to the owning pane and invalidates deleted, cleared and disposed marks', async () => {
  const { nav, write } = pane()
  const other = pane()
  await write('aaa\r\nbbb')
  nav.addMark('bad', -1)
  nav.addMark('bad', 5)
  nav.addMark('first', 0)
  const [mark] = nav.marks
  expect(nav.marks).toHaveLength(1)
  expect(other.nav.copyFrom(mark)).toBeUndefined()
  expect(other.nav.jump(mark)).toBe(false)
  nav.renameMark(mark, '初始')
  expect(nav.marks[0].name).toBe('初始')
  nav.deleteMark(nav.marks[0])
  expect(nav.marks).toHaveLength(0)
  expect(nav.copyFrom(mark)).toBeUndefined()
  for (const reset of ['\x1b[2J', '\x1b[3J', '\x1bc']) {
    nav.addMark('old')
    await write(reset)
    expect(nav.marks).toHaveLength(0)
  }
  nav.addMark('old')
  nav.clear()
  expect(nav.marks).toHaveLength(0)
  nav.addMark('old')
  nav.dispose()
  nav.addMark('late')
  expect(nav.marks).toHaveLength(0)
})

it('limits mark retention, releasing old markers', () => {
  const { nav } = pane()
  nav.addMark('first')
  const [first] = nav.marks
  expect(first?.name).toBe('first')
  for (let i = 0; i < 150; i++) nav.addMark()
  expect(nav.marks.length).toBeLessThan(150)
  expect(nav.jump(first)).toBe(false)
})

it('locates literal matches across CJK padding and soft wraps with cell-accurate highlights after combined characters', async () => {
  const { nav, write, search, selections, input } = pane()
  await write('前e\u0301AB.c中文后\r\nabc\r\n中文')
  const hits = await search('.C中')
  expect(hits).toMatchObject([{ before: '前e\u0301AB', match: '.c中', after: '文后' }])
  expect(nav.jump(hits[0])).toBe(true)
  // 前 occupies 2 cells, e + accent 1. ".c" and 中 span the unused last column.
  expect(selections).toEqual([[5, 0, 5]])
  expect(await search('c文')).toEqual([])
  expect(await search('abc中')).toEqual([])
  const [multi] = await search('abc\r\n中文')
  expect(nav.jump(multi)).toBe(true)
  expect(selections.at(-1)).toEqual([0, 2, 12])
  expect(input).not.toHaveBeenCalled()
})

it('yields bounded results, newest rows first, and selects each matching occurrence on the same line independently', async () => {
  const { nav, write, search, selections } = pane(16)
  await write('old HIT\r\nİ hit HIT error')
  const hits = await search('hit', 2)
  expect(hits.map(hit => hit.match)).toEqual(['hit', 'HIT'])
  for (const hit of hits) expect(nav.jump(hit)).toBe(true)
  expect(selections).toEqual([[2, 1, 3], [6, 1, 3]])
  expect(await search('')).toEqual([])
  expect(await search('hit'.repeat(512))).toEqual([])
})

it('searches pasted CRLF selections by literal content without treating trailing newlines as cells', async () => {
  const { nav, write, selections, search } = pane(16)
  await write('first [a.*]\r\nnext')
  const [hit] = await search('\r\n[a.*]\r\n')
  expect(hit?.match).toBe('[a.*]')
  expect(nav.jump(hit)).toBe(true)
  expect(selections).toEqual([[6, 0, 5]])
})

it('follows a matching line when the buffer trims, rejects overwritten text and releases hits on cancellation', async () => {
  const { nav, write, search, selections, controller } = pane(8, 2)
  await write('old\r\nrow\r\nmatch\r\n4\r\n5\r\nmatch')
  const [latest, earlier] = await search('match')
  await write('\rreplace')
  expect(nav.jump(latest)).toBe(false)
  await write('\r\n6')
  expect(nav.jump(earlier)).toBe(true)
  expect(selections).toEqual([[0, 1, 5]])
  controller.abort()
  expect(earlier.marker.isDisposed).toBe(true)
  expect(nav.jump(earlier)).toBe(false)
  expect(await search('match')).toEqual([])
})

it('does not reuse search results across terminal instances, resets or reconnects', async () => {
  const { nav, write, search } = pane()
  const other = pane()
  await write('error')
  await other.write('error')
  const [hit] = await search('error')
  expect(other.nav.jump(hit)).toBe(false)
  nav.clear()
  expect(nav.jump(hit)).toBe(false)
  expect(hit.marker.isDisposed).toBe(true)
  const [fresh] = await search('error')
  expect(nav.jump(fresh)).toBe(true)
  nav.dispose()
  expect(fresh.marker.isDisposed).toBe(true)
  expect(await search('error')).toEqual([])
})

it('excludes the alternate screen and preserves only normal screen marks when returning', async () => {
  const { nav, write, search } = pane()
  await write('main')
  nav.addMark('main')
  const [mark] = nav.marks
  const [hit] = await search('main')
  await write('\x1b[?1049h\x1b[2Jalternate')
  expect(nav.available).toBe(false)
  nav.addMark('alt')
  expect(nav.copyFrom(mark)).toBeUndefined()
  expect(nav.jump(hit)).toBe(false)
  expect(await search('alternate')).toEqual([])
  await write('\x1b[?1049l')
  expect(nav.marks).toEqual([mark])
  expect(nav.copyFrom(mark)).toBe('main')
})

it('allows in-flight work on a large scrollback to be cancelled without returning partial hits', async () => {
  const { write, search, controller } = pane(16, 5000)
  await write('output\r\n'.repeat(4200) + 'latest')
  const pending = search('latest')
  controller.abort()
  expect(await pending).toEqual([])
})
