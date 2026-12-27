import { expect, it } from 'vitest'
import { MergedLog } from '../src/renderer/merged-log'

const a = { id: 'a', label: '01 · API', endpoint: 'user@a.test:22' }
const b = { id: 'b', label: '02 · API', endpoint: 'user@b.test:22' }

it('assembles split lines per terminal and orders them by the first visible fragment', () => {
  const log = new MergedLog()
  log.append(a, '\x1b[3', 100)
  log.append(a, '2m正', 110)
  log.append(b, 'beta\r', 120)
  expect(log.lines.map(line => line.text)).toEqual(['正', 'beta'])
  log.append(a, '常\x1b[0m\r', 130)
  log.append(a, '\nnext\n', 140)
  log.append(b, '\n二\r三\n', 150)
  expect(log.lines.map(({ at, source, text }) => [at, source.label, text])).toEqual([
    [110, '01 · API', '正常'], [120, '02 · API', 'beta'], [140, '01 · API', 'next'],
    [150, '02 · API', '二'], [150, '02 · API', '三']
  ])
})

it('drops split OSC, DCS and character-set controls while retaining text after screen resets', () => {
  const log = new MergedLog()
  for (const packet of [
    '\x1b]0;hidden', ' title\ntext\x1b', '\\first\n\x1b[2', 'Jsecond\n\x1bPpayload',
    '\x1b\\\x1bc\x1b(Bthird\x9dprivate\x9c\n'
  ]) log.append(a, packet, 100)
  expect(log.lines.map(line => line.text)).toEqual(['first', 'second', 'third'])
})

it('bounds a long unterminated line without tearing a Unicode pair and resumes on the next line', () => {
  const log = new MergedLog()
  log.append(a, 'x'.repeat(4095) + '🚀' + 'y'.repeat(50_000), 100)
  expect(log.lines[0]).toMatchObject({ text: 'x'.repeat(4095), truncated: true })
  log.append(a, 'tail\nshort\n', 200)
  expect(log.lines.map(line => line.text)).toEqual(['x'.repeat(4095), 'short'])
})

it('evicts old output even inside one large packet and never resurrects evicted partial lines', () => {
  const log = new MergedLog()
  log.append(a, 'old', 100)
  log.append(b, Array.from({ length: 3000 }, (_, index) => String(index) + '\n').join(''), 200)
  log.append(a, 'suffix\nlatest', 300)
  expect(log.lines).toHaveLength(500)
  expect(log.lines[0].text).toBe('2501')
  expect(log.lines.at(-1)?.text).toBe('latest')
  expect(log.lines.some(line => line.text.includes('suffix'))).toBe(false)
})

it('ends only the removed stream and clears both history and unfinished lines on reset', () => {
  const log = new MergedLog()
  log.append(a, 'old', 100)
  log.append(b, 'not', 110)
  log.keep(new Set(['b']))
  log.append(a, 'new', 120)
  log.append(b, ' changed', 130)
  expect(log.lines.map(line => line.text)).toEqual(['old', 'not changed', 'new'])
  log.clear()
  expect(log.lines).toEqual([])
  log.append(a, 'after', 140)
  expect(log.lines.map(line => line.text)).toEqual(['after'])
})
