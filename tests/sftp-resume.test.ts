import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { SFTPWrapper } from 'ssh2'
import type { TransferEvent } from '../src/shared/api'
import { transferFiles } from '../electron/sftp-transfer'
import {TransferIndex} from '../electron/transfer-index'
import { Transfers } from '../electron/transfers'
import { LocalFolders } from '../electron/sftp-local'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(mtime = 1700000000, disconnect = false, journal?:TransferIndex) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'postern-resume-')))
  roots.push(root)
  const target = join(root, 'data')
  const bytes = Buffer.alloc(2048 * 1024, 42)
  const offset = 1536 * 1024
  let fail = true
  const reads: { start: number; end?: number }[] = []
  const events: TransferEvent[] = []
  let transfers = new Transfers(event => events.push(event),journal)
  const route = () => ({
    direction: 'download' as const, endpoint: 'test-host', to: null,
    from: {
      lstat: (_path: string, callback: (error: null, info: unknown) => void) =>
        callback(null, { mode: 0o100644, size: bytes.length, mtime, isFile: () => true }),
      createReadStream: (_path: string, options: { start: number; end?: number }) => {
        reads.push(options)
        if (fail) {
          fail = false
          if (disconnect) return Readable.from((async function* () {
            yield bytes.subarray(0, offset)
            await vi.waitFor(async () => {
              const [name] = await readdir(root)
              expect((await readFile(join(root, name))).length).toBe(offset)
            })
            transfers.cancelForSession('s')
          })())
          return Readable.from([bytes.subarray(0, offset)])
        }
        return Readable.from([bytes.subarray(options.start, options.end == null ? undefined : options.end + 1)])
      }
    } as unknown as SFTPWrapper
  })
  const run = (id: string) => transferFiles(transfers, id, route(), ['/data'], root, 'overwrite')
  const result = await run('s')
  if (disconnect) expect(result.cancelled).toBe(true)
  else expect(result.failed).toHaveLength(1)
  const [partial] = await readdir(root)
  expect(partial).toMatch(/\.part$/)
  return { root, target, transfers, run, reads, bytes, offset, events, restart:(index:TransferIndex)=>{transfers=new Transfers(()=>{},index)},partial: join(root, partial) }
}

describe('SFTP download checkpoints', () => {
  it('verifies and resumes a partially written file after recreating the transfer service', async()=>{
    const dir=await mkdtemp(join(tmpdir(),'p4-index-'))
    roots.push(dir)
    const path=join(dir,'resume.bin'),key=Buffer.alloc(32,3)
    const result=await fixture(1700000000,true,new TransferIndex(path,key))
    expect(await readFile(path,'utf8')).not.toContain(result.root)
    expect(new TransferIndex(path,Buffer.alloc(32)).list()).toHaveLength(0)
    result.restart(new TransferIndex(path,key))
    expect((await result.run('new-session')).failed).toEqual([])
    expect(result.reads.at(-1)).toEqual({start:result.offset})
    expect((await readFile(result.target)).equals(result.bytes)).toBe(true)
    expect(new TransferIndex(path,key).list()).toHaveLength(0)
  })
  it('keeps private parts out of the local browser and expires them after 30 minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { root } = await fixture()
      expect((await new LocalFolders().choose({} as SFTPWrapper, root)).files).toEqual([])
      vi.advanceTimersByTime(30 * 60 * 1000)
      expect(await readdir(root)).toEqual([])
    } finally { vi.useRealTimers() }
  })
  it('compares every byte when a modification time is unknown', async () => {
    const { transfers, reads, bytes, offset, events } = await fixture(0)
    bytes[100000]++
    await transfers.retry(events[0].id)
    expect(reads.at(-2)).toEqual({ start: 0, end: offset - 1 })
    expect(reads.at(-1)).toEqual({ start: 0 })
  })
  it('retries starting at the verified byte position without rereading the entire large prefix', async () => {
    const { root, target, transfers, reads, bytes, offset, events } = await fixture()
    await transfers.retry(events[0].id)
    expect(reads.at(-1)).toEqual({ start: offset })
    expect(reads.slice(1, -1).map(item => item.end! - item.start + 1)).toEqual(Array(4).fill(65536))
    expect(events.at(-1)).toMatchObject({ state: 'done', transferred: bytes.length, total: bytes.length })
    expect((await readFile(target)).equals(bytes)).toBe(true)
    expect(await readdir(root)).toEqual(['data'])
  })
  it('reuses a checkpoint on reselection with a fresh SFTP channel and session id', async () => {
    const { target, run, reads, bytes, offset } = await fixture(1700000000, true)
    expect((await run('new')).failed).toEqual([])
    expect(reads.at(-1)).toEqual({ start: offset })
    expect((await readFile(target)).equals(bytes)).toBe(true)
  })
  it.each(['remote', 'local'])('restarts if the %s prefix changed despite unchanged size', async side => {
    const { target, transfers, reads, bytes, offset, events, partial } = await fixture()
    if (side === 'remote') bytes[1234]++
    else await writeFile(partial, Buffer.alloc(offset, 5))
    await transfers.retry(events[0].id)
    expect(reads.at(-1)).toEqual({ start: 0 })
    expect((await readFile(target)).equals(bytes)).toBe(true)
  })
  it('does not overwrite a new destination appearing in between attempts', async () => {
    const { target, transfers, events, root } = await fixture()
    await writeFile(target, 'user edit')
    await expect(transfers.retry(events[0].id)).rejects.toThrow('目标已变化')
    expect(await readFile(target, 'utf8')).toBe('user edit')
    expect(await readdir(root)).toEqual(['data'])
  })
  it('discards the cached partial on explicit cancellation', async () => {
    const { transfers, events, root } = await fixture()
    transfers.cancel(events[0].id)
    expect(await readdir(root)).toEqual([])
  })
})
