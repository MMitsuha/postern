import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelRemoteSearches, registerRemoteSearch } from '../electron/remote-search'
import { maxTextBytes } from '../electron/sftp-remote'
import { searchLimits, searchPreview, type RemoteSearchResult } from '../src/shared/remote-search'
import { maxDirectoryDepth, maxDirectoryEntries } from '../src/shared/directory'

const roots: string[] = []
afterEach(async () => {
  cancelRemoteSearches()
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

// Serve a temporary tree via the same handle-based interface used by the paired directory scan.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'postern-search-'))
  roots.push(root)
  await mkdir(join(root, 'work'))
  const opened = new Set<Buffer>(), read: string[] = []
  const server = {
    lstat: (path, cb) => lstat(join(root, path)).then(info => cb(null, info), cb),
    opendir: (path, cb) => { const handle = Buffer.from(path); opened.add(handle); cb(null, handle) },
    readdir: (handle, cb) => {
      if (!opened.has(handle)) return cb({ code: 1 })
      opened.delete(handle)
      void readdir(join(root, handle.toString())).then(list => cb(null, list.sort().map(filename => ({ filename }))), cb)
    },
    close: (handle, cb) => { opened.delete(handle); cb() },
    createReadStream: (path: string) => { read.push(path); return createReadStream(join(root, path)) }
  } satisfies Record<string, (...args: any[]) => unknown>
  const sftp = server as unknown as SFTPWrapper
  const getSftp = vi.fn(async (_sessionId: string) => sftp)
  const handlers = new Map<string, (input: unknown) => unknown>()
  registerRemoteSearch((name, schema, handler) => handlers.set(name, value => handler(schema.parse(value))), { getSftp })
  const sessionId = 'main', searchId = 'query'
  const search = async (options = {}) => await handlers.get('sftp:search-directory')!({
    sessionId, searchId, path: '/work', filename: '', extension: '', content: '示例', ...options
  }) as RemoteSearchResult
  const check = async (path: string, revision?: string) => handlers.get('sftp:read-search-file')!({ sessionId, path, revision })
  const cancel = (id = searchId) => handlers.get('sftp:cancel-search')!({ sessionId, searchId: id })
  const write = (path: string, body: string | Buffer) => writeFile(join(root, path), body)
  return { root, write, server, getSftp, sftp, read, opened, search, check, cancel }
}

describe('remote directory search', () => {
  it('combines case-insensitive filename and extension with literal text, preserves source lines and excludes links', async () => {
    const { root, write, search, read, opened } = await fixture()
    await mkdir(join(root, 'work', 'sub'))
    await write('work/sub/Server.TXT', '\uFEFFheader\r\n示例 A示例!\r尾示例\n')
    await write('work/sub/Server.bin', '示例')
    await write('work/sub/unrelated.txt', '示例')
    await symlink('sub', join(root, 'work', 'link'))
    await symlink('Server.TXT', join(root, 'work', 'sub', 'Server.link.txt'))
    const result = await search({ filename: 'server', extension: '.txt,md' })
    expect(result.files).toEqual([{
      path: '/work/sub/Server.TXT', size: expect.any(Number), revision: expect.stringMatching(/^[0-9a-f]{64}$/),
      matches: 3, lines: [{ line: 2, fragments: ['', ' A', '!'] }, { line: 3, fragments: ['尾', ''] }]
    }])
    expect(result.skipped).toBe(2)
    expect(read).toEqual(['/work/sub/Server.TXT'])
    expect(opened.size).toBe(0)
    await expect(search({ path: '/work/link' })).rejects.toThrow(/符号链接/)
    const names = await search({ filename: 'server', content: '' })
    expect(names.files.map(file => file.path)).toEqual(['/work/sub/Server.TXT', '/work/sub/Server.bin'])
    expect(read).toHaveLength(1)
  })

  it('checks both the original revision and ancestors of each reviewed file before editing', async () => {
    const { root, write, search, check } = await fixture()
    await write('work/note', '示例 old')
    const file = (await search()).files[0]
    await expect(check(file.path, file.revision)).resolves.toMatchObject({ text: '示例 old' })
    await write('work/note', '示例 new')
    await expect(check(file.path, file.revision)).rejects.toThrow(/已变化/)
    await rename(join(root, 'work', 'note'), join(root, 'work', 'renamed'))
    await symlink('renamed', join(root, 'work', 'note'))
    await expect(check(file.path, file.revision)).rejects.toThrow(/普通文件|链接/)
    await unlink(join(root, 'work', 'note'))
    await write('work/note', '示例 old')
    await rename(join(root, 'work'), join(root, 'other'))
    await symlink('other', join(root, 'work'))
    await expect(check(file.path, file.revision)).rejects.toThrow(/链接/)
  })

  it('binds reviewed paths to a live SFTP channel and discards them when locked or replaced by another search', async () => {
    const { write, search, getSftp, sftp, check, read } = await fixture()
    await write('work/note', '示例 old')
    const file = (await search()).files[0]
    getSftp.mockResolvedValueOnce({ ...sftp } as SFTPWrapper)
    await expect(check(file.path, file.revision)).rejects.toThrow(/重新搜索/)
    expect(read).toHaveLength(1)
    cancelRemoteSearches()
    await expect(check(file.path, file.revision)).rejects.toThrow(/重新搜索/)
    await search()
    await search({ filename: 'different' })
    await expect(check(file.path, file.revision)).rejects.toThrow(/重新搜索/)
  })

  it('does not descend into the remote trash or open a temporary upload', async () => {
    const { root, write, read, search } = await fixture()
    await mkdir(join(root, 'work', '.postern-trash'))
    await write('work/.postern-trash/old', '示例')
    await write('work/.postern-12345678-1234-1234-1234-123456789abc.tmp', '示例')
    const result = await search()
    expect(result.files).toHaveLength(0)
    expect(result.skipped).toBe(2)
    expect(read).toHaveLength(0)
    await expect(search({ path: '/work/.postern-trash' })).rejects.toThrow(/回收站/)
  })

  it('skips large, binary and malformed text, clips context and prevents editing partial results', async () => {
    const { root, write, read, search } = await fixture()
    await write('work/binary', '示例\0')
    await write('work/invalid', Buffer.from([0xff]))
    await write('work/large', '')
    await truncate(join(root, 'work/large'), maxTextBytes + 1)
    await write('work/many', 'a'.repeat(10000) + '示例'.repeat(searchLimits.matches + 1))
    const result = await search()
    expect(result.skipped).toBe(3)
    expect(result.examples.map(e => e.reason).join(' ')).toMatch(/二进制.*UTF-8.*1 MB/)
    expect(read).not.toContain('/work/large')
    expect(result.truncated).toBeTruthy()
    expect(result.files[0]).toMatchObject({ matches: searchLimits.matches, partial: true })
    expect(result.files[0].revision).toBeUndefined()
    expect(result.files[0].lines[0].fragments[0].length).toBeLessThan(100)
  })

  it('stops at the byte and depth limits and tracks omitted examples separately', async () => {
    const { root, write, read, search } = await fixture()
    const bytes = Buffer.alloc(maxTextBytes, 65)
    const count = searchLimits.bytes / maxTextBytes
    for (let n = 0; n < count + 3; n++) await write('work/large-' + n, bytes)
    const result = await search()
    expect(read).toHaveLength(count)
    expect(result.readBytes).toBe(searchLimits.bytes)
    expect(result.skipped || result.truncated).toBeTruthy()
    const deep = 'work/' + 'sub/'.repeat(maxDirectoryDepth + 2)
    await mkdir(join(root, deep), { recursive: true })
    await write(deep + 'target', '示例')
    const names = await search({ filename: 'target', content: '' })
    expect(names.files).toHaveLength(0)
    expect(names.skipped).toBeGreaterThan(0)
  })

  it('bounds the number of inspected names, even when directory entries are malformed', async () => {
    const { server, search } = await fixture()
    server.readdir = (_handle, cb) => cb(null, Array.from({ length: maxDirectoryEntries + 2 }, () => ({ filename: '../' })))
    const result = await search()
    expect(result.visited).toBe(maxDirectoryEntries)
    expect(result.skipped).toBe(maxDirectoryEntries)
    expect(result.examples).toHaveLength(searchLimits.skipExamples)
    expect(result.truncated).toBeTruthy()
  })

  it.each(['lock', 'cancel', 'superseded'])('interrupts a stalled SFTP request on %s and ignores late replies', async reason => {
    const { search, cancel, getSftp, sftp, read } = await fixture()
    let resolve!: (sftp: SFTPWrapper) => void
    getSftp.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const pending = search()
    cancel('other')
    const interrupted = expect(pending).rejects.toThrow(/取消/)
    if (reason === 'lock') cancelRemoteSearches()
    if (reason === 'cancel') cancel()
    if (reason === 'superseded') await search({ searchId: 'next' })
    await interrupted
    resolve(sftp)
    expect(read).toEqual([])
  })

  it('validates input before acquiring any SFTP channel', async () => {
    const { search, getSftp } = await fixture()
    for (const invalid of [{ path: '/work/../other' }, { path: 'work' }, { content: '' }, { content: 'a\nb' },
      { content: 'x'.repeat(searchLimits.query + 1) }, { extension: '*' }, { searchId: '' }, { limit: Infinity }]) {
      await expect(search(invalid)).rejects.toThrow()
    }
    expect(getSftp).not.toHaveBeenCalled()
  })
})

it('keeps the offset list bounded, counts all non-overlapping matches and rejects truncation', async () => {
  const body = 'a'.repeat(2 * searchLimits.matches + 3)
  const read = async (offset: number) => {
    const text = body.slice(offset, offset + 7)
    return { start: offset, end: offset + text.length, size: body.length, text }
  }
  const signal = new AbortController().signal
  const result = await searchPreview('aa', read, vi.fn(), signal)
  expect(result.matches).toBe(searchLimits.matches + 1)
  expect(result.offsets).toEqual(Array.from({ length: searchLimits.matches }, (_, i) => i * 2))
  await expect(searchPreview('a', async offset => ({ ...await read(offset), size: body.length - offset }), vi.fn(), signal))
    .rejects.toThrow(/文件已变化/)
})

it('searches a growing log up to its initial length, including only complete characters', async () => {
  const signal = new AbortController().signal
  const page = async (offset: number) => offset
    ? { start: 3, end: 14, size: 14, text: '🌍日🌍' }
    : { start: 0, end: 3, size: 9, text: '日' }
  const result = await searchPreview('日🌍', page, vi.fn(), signal)
  expect(result).toMatchObject({ matches: 1, offsets: [0], incomplete: true, grew: true })
})
