import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Terminal, type IBuffer } from '@xterm/xterm'
import { findLinks, linkProvider, resolveFileTarget, visibleUrls, watchPreviewUrls } from '../src/renderer/terminal-links'

function rows(...lines: string[]) {
  const data = lines.map(value => {
    const isWrapped = value.startsWith('↳')
    const text = value.replace(/^↳/, '')
    const cells = [...text].flatMap(char => {
      const width = char === '错' || char === '误' ? 2 : 1
      return [{ getChars: () => char, getWidth: () => width },
        ...(width === 2 ? [{ getChars: () => '', getWidth: () => 0 }] : [])]
    })
    return { isWrapped, length: cells.length, getCell: (x: number) => cells[x], translateToString: () => text }
  })
  return { getLine: (y: number) => data[y], length: data.length, baseY: 0, cursorY: data.length - 1 } as IBuffer
}

describe('terminal links', () => {
  it('recognizes source locations and POSIX directories, keeping URL paths out of SFTP', () => {
    const text = 'at run (src/index.ts:18:3) in /srv/app/ see http://localhost:5173/path?q=1#view.'
    expect(findLinks(text, true).map(link => link.value)).toEqual([
      { path: 'src/index.ts', line: 18, column: 3 }, { path: '/srv/app/' }, 'http://localhost:5173/path?q=1#view'
    ])
    expect(findLinks(text, false).map(link => link.value)).toEqual(['http://localhost:5173/path?q=1#view'])
    expect(findLinks('file "src/两个 words.ts":8:2, foo.js:10: error', true).map(link => link.value))
      .toEqual([{ path: 'src/两个 words.ts', line: 8, column: 2 }, { path: 'foo.js', line: 10 }])
    expect(findLinks('~/my-file.ts:32, ../other ./test.js /tmp', true).map(link => link.value))
      .toEqual([{ path: '~/my-file.ts', line: 32 }, { path: '../other' }, { path: './test.js' }, { path: '/tmp' }])
  })

  it('retains ordinary web links and balanced delimiters without leaking unsupported schemes into paths', () => {
    expect(findLinks('www.example.org/a (https://[::1]:5173/a(b)) file:///tmp/test.txt https://localhost:3000/', true)
      .map(link => link.value)).toEqual(['https://www.example.org/a', 'https://[::1]:5173/a(b)', 'https://localhost:3000/'])
    expect(findLinks('12:30:11 version 1/2 user@host:22 and //host/files', true)).toEqual([])
  })

  it('uses the originating working directory or home, never a guessed fallback', () => {
    expect(resolveFileTarget({ path: '../src/app.ts', line: 8 }, '/work/app')).toEqual({ path: '/work/src/app.ts', line: 8 })
    expect(resolveFileTarget({ path: '~/src/app.ts' }, '/work', '/home/test')).toEqual({ path: '/home/test/src/app.ts' })
    expect(resolveFileTarget({ path: '/etc/hosts' })).toEqual({ path: '/etc/hosts' })
    expect(resolveFileTarget({ path: 'src/app.ts' })).toBeUndefined()
    expect(resolveFileTarget({ path: '~/app' }, '/work')).toBeUndefined()
    expect(resolveFileTarget({ path: '/tmp/a\nb' })).toBeUndefined()
    expect(resolveFileTarget({ path: 'bin/ls' }, 'C:\\Windows')).toBeUndefined()
  })

  it('maps click coordinates across wrapped rows, CJK cells and UTF-16 offsets', () => {
    const buffer = rows('错误 src/ma', '↳in.ts:3:5', 'done')
    const open = vi.fn()
    const provider = linkProvider({ buffer: { active: buffer }, cols: 11 }, () => true, open)
    for (const y of [1, 2]) {
      const callback = vi.fn()
      provider.provideLinks(y, callback)
      const link = callback.mock.calls[0][0][0]
      expect(link.range).toEqual({ start: { x: 6, y: 1 }, end: { x: 9, y: 2 } })
      link.activate({ metaKey: false, ctrlKey: false }, link.text)
      expect(open).not.toHaveBeenCalled()
      link.activate({ ctrlKey: true }, link.text)
      expect(open).toHaveBeenCalledWith({ path: 'src/main.ts', line: 3, column: 5 })
      open.mockClear()
    }
  })

  it('discovers split URLs from the parsed display near the cursor and honors the connection boundary', () => {
    const buffer = rows('http://localhost:1111', ' ➜ http://local', '↳host:5173/a', 'https://127.0.0.1:8443/', 'prompt')
    expect(visibleUrls(buffer, 1)).toEqual(['http://localhost:5173/a', 'https://127.0.0.1:8443/'])
    expect(visibleUrls(buffer, 4)).toEqual([])
  })

  it.each([
    ['src/main/', { path: 'src/main/错.ts', line: 2, column: 4 }],
    ['http://localhost:3000/', 'http://localhost:3000/错.ts:2:4']
  ] as const)('skips xterm padding before a double-width glyph after %s', async (prefix, expected) => {
    const term = new Terminal({ cols: prefix.length + 1, rows: 5 })
    onTestFinished(() => term.dispose())
    const text = prefix + '错.ts:2:4'
    await new Promise<void>(resolve => term.write(text, resolve))
    const open = vi.fn()
    const provider = linkProvider(term, () => true, open)
    const callback = vi.fn()
    provider.provideLinks(1, callback)
    const link = callback.mock.calls[0][0][0]
    expect(link.text).toBe(text)
    expect(link.range.end).toEqual({ x: 9, y: 2 })
    link.activate({ ctrlKey: true }, link.text)
    expect(open).toHaveBeenCalledWith(expected)
    if (typeof expected === 'string') expect(visibleUrls(term.buffer.active, 0)).toEqual([expected])
  })

  it('discovers a service after the scrollback limit and cancels pending updates on disconnect', async () => {
    const term = new Terminal({ cols: 24, rows: 4, scrollback: 8 })
    const receive = vi.fn()
    const watcher = watchPreviewUrls(term, receive)
    onTestFinished(() => { watcher.dispose(); term.dispose() })
    const write = (text: string) => new Promise<void>(resolve => term.write(text, resolve))
    await write('old\r\n'.repeat(30))
    watcher.mark()
    await write('before\r\n\x1b[36mhttp://localhost:3000/hello\x1b[0m\r\nafter\r\n')
    await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(['http://localhost:3000/hello']))
    watcher.mark()
    await write('http://127.0.0.1:4000/\r\n')
    watcher.reset()
    watcher.mark()
    await write('http://localhost:5000/\r\n')
    await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(['http://localhost:5000/']))
    expect(receive).toHaveBeenCalledTimes(2)
  })
})
