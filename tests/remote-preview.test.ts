import { once } from 'node:events'
import { generateKeyPairSync } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { Client, Server, type SFTPWrapper } from 'ssh2'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readRemoteChunk, registerRemotePreview } from '../electron/remote-preview'
import { previewChunkBytes as block } from '../src/shared/remote-preview'
import { searchPreview } from '../src/shared/remote-search'

// Exercise ssh2's actual offset encoding, including files whose prefix doesn't fit in 32 bits.
const client = new Client()
let server: Server, sftp: SFTPWrapper
const reads: { position: number; bytes: number }[] = []
const opens: number[] = []
let closed = 0
let file: { body: Buffer; base?: number; mode?: number; initialSize?: number; size?: number }

beforeAll(async () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'sec1', format: 'pem' })
  server = new Server({ hostKeys: [key] }, connection => {
    connection.on('authentication', auth => auth.method === 'password' && auth.password === 'fixture' ? auth.accept() : auth.reject())
    connection.on('session', accept => accept().on('sftp', allow => {
      const channel = allow()
      const attrs = () => ({
        mode: file.mode ?? 0o100600, size: file.size ?? (file.base ?? 0) + file.body.length,
        uid: 1000, gid: 1000, atime: 1700000000, mtime: 1700000000
      })
      channel.on('LSTAT', id => channel.attrs(id, { ...attrs(), size: file.initialSize ?? attrs().size }))
      channel.on('OPEN', (id, path, flags) => { opens.push(flags); channel.handle(id, Buffer.from(path)) })
      channel.on('FSTAT', id => channel.attrs(id, attrs()))
      channel.on('READ', (id, _handle, position, length) => {
        const index = position - (file.base ?? 0)
        if (index < 0 || index >= file.body.length) return channel.status(id, 1)
        const bytes = file.body.subarray(index, index + Math.min(8192, length)) // force short reads
        reads.push({ position, bytes: bytes.length })
        channel.data(id, bytes)
      })
      channel.on('CLOSE', id => { closed++; channel.status(id, 0) })
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  client.connect({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'reader', password: 'fixture' })
  await once(client, 'ready')
  sftp = await new Promise<SFTPWrapper>((resolve, reject) => client.sftp((error, channel) => error ? reject(error) : resolve(channel)))
})
afterAll(async () => {
  client.end()
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
})
beforeEach(() => {
  reads.length = opens.length = closed = 0
  file = { body: Buffer.alloc(0) }
})

describe('read-only remote preview', () => {
  it('finds a word split through a four-byte character across actual SFTP pages and reopens the exact hit', async () => {
    const prefix = '\uFEFF' + 'x'.repeat(block - 9)
    file.body = Buffer.from(prefix + '日🌍 和 日🌍')
    const progress = vi.fn()
    const found = await searchPreview('日🌍', offset => readRemoteChunk(sftp, '/log', offset), progress, new AbortController().signal)
    expect(found.offsets).toEqual([block - 6, block + 6])
    expect(progress.mock.calls.map(([page]) => page.bytes)).toEqual([block - 3, file.body.length])
    expect((await readRemoteChunk(sftp, '/log', found.offsets[0])).text).toBe('日🌍 和 日🌍')
    expect(opens).toEqual([1, 1, 1])
    expect(closed).toBe(3)
  })

  it('reads just one tail window at a 5 GiB offset over SFTP and includes the split character', async () => {
    const base = 5 * 1024 ** 3
    file = { base, body: Buffer.from('🪶' + 'x'.repeat(block - 1)) }
    const tail = await readRemoteChunk(sftp, '/log', 'tail')
    expect(tail).toMatchObject({ start: base, end: base + block + 3, text: file.body.toString() })
    expect(reads[0].position).toBe(base)
    expect(reads.reduce((n, part) => n + part.bytes, 0)).toBe(block + 3)
    expect(opens).toEqual([1])
    expect(closed).toBe(1)
  })

  it('round-trips UTF-8 across page boundaries, jumps and a split write at EOF', async () => {
    const head = '\ufeff' + 'a'.repeat(block - 5)
    file.body = Buffer.from(head + '🌍好\r\n')
    const first = await readRemoteChunk(sftp, '/log', 0)
    expect(first).toMatchObject({ start: 0, end: block - 2, text: head, incomplete: false })
    const next = await readRemoteChunk(sftp, '/log', first.end)
    expect(first.text + next.text).toBe(file.body.toString())
    expect(await readRemoteChunk(sftp, '/log', block + 1)).toEqual(next)
    const full = Buffer.from('正在写入…')
    file.body = full.subarray(0, full.length - 1)
    const pending = await readRemoteChunk(sftp, '/log', 'tail')
    expect(pending).toMatchObject({ text: '正在写入', end: 12, incomplete: true })
    file.body = full
    expect(await readRemoteChunk(sftp, '/log', pending.end)).toMatchObject({ text: '…', incomplete: false })
  })

  it('uses the open handle after rotation and reads nothing on an empty file', async () => {
    expect(await readRemoteChunk(sftp, '/log', 'tail')).toMatchObject({ text: '', size: 0, start: 0, end: 0 })
    expect(reads).toHaveLength(0)
    file = { initialSize: 5 * 1024 ** 3, body: Buffer.from('new log') }
    expect(await readRemoteChunk(sftp, '/log', block)).toMatchObject({ text: 'new log', size: 7, start: 0 })
  })

  it('rejects symlinks, directories, devices and unsafe sizes before opening', async () => {
    for (const mode of [0o120777, 0o40755, 0o20600]) {
      file = { mode, body: Buffer.alloc(0) }
      await expect(readRemoteChunk(sftp, '/log', 0)).rejects.toThrow('普通文件')
    }
    file = { size: Number.MAX_SAFE_INTEGER + 1, body: Buffer.alloc(0) }
    await expect(readRemoteChunk(sftp, '/log', 0)).rejects.toThrow('文件大小')
    expect(opens).toHaveLength(0)
  })

  it('closes handles after binary, invalid UTF-8 and premature EOF errors', async () => {
    file.body = Buffer.from('bin\0ary')
    await expect(readRemoteChunk(sftp, '/log', 0)).rejects.toThrow('二进制')
    file.body = Buffer.from([0xff])
    await expect(readRemoteChunk(sftp, '/log', 0)).rejects.toThrow('UTF-8')
    file = { body: Buffer.from('truncated'), size: 12345 }
    await expect(readRemoteChunk(sftp, '/log', 0)).rejects.toThrow('已变化')
    expect(closed).toBe(3)
  })

  it('accepts only the typed read payload and does not trust a caller-supplied chunk length', async () => {
    const getSftp = vi.fn(async () => sftp)
    let invoke!: (value: unknown) => unknown
    registerRemotePreview((channel, schema, action) => {
      expect(channel).toBe('sftp:read-chunk')
      invoke = value => action(schema.parse(value))
    }, { getSftp })
    const valid = { sessionId: 'a', path: '/log', offset: 'tail' }
    for (const invalid of [{ sessionId: '' }, { path: './log' }, { path: '/a\0b' }, { length: 100000000 },
      { offset: -1 }, { offset: 1.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { offset: '0' }]) {
      expect(() => invoke({ ...valid, ...invalid })).toThrow()
    }
    expect(getSftp).not.toHaveBeenCalled()
    await expect(invoke(valid)).resolves.toMatchObject({ size: 0 })
    expect(getSftp).toHaveBeenCalledWith('a')
  })
})
