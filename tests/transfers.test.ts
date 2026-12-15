import { describe, expect, it, vi } from 'vitest'
import { Transfers } from '../electron/transfers'
import { TransferCancelled, type TransferOptions } from '../electron/file-transfer'
import type { TransferEvent } from '../src/shared/api'

describe('transfer queue events', () => {
  it('pauses at a checkpoint, resumes and cancels both ends of a copy', async () => {
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))
    const job = transfers.run('copy', 'source', 'a.txt', 5, async options => {
      const id = events[0].id
      transfers.pause(id, true)
      await options.checkpoint!()
      options.onProgress!(3, 5)
      transfers.pause(id, true)
      await options.checkpoint!()
    }, 'target')
    expect(transfers.list('source')[0].state).toBe('paused')
    expect(transfers.list('other')).toEqual([])
    transfers.pause(events[0].id, false)
    await vi.waitFor(() => expect(transfers.list('source')[0]).toMatchObject({ state: 'paused', transferred: 3 }))
    transfers.cancelForSession('target')
    await expect(job).rejects.toThrow('已取消')
    expect(events.at(-1)?.state).toBe('cancelled')
    expect(transfers.list('source')).toEqual([])
  })
  it('restarts failures with a new id only while the session is open', async () => {
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))
    const operation = vi.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce(undefined)
    await expect(transfers.run('upload', 's', 'a', null, operation)).rejects.toThrow('failed')
    const failed = transfers.list('s')[0]
    await transfers.retry(failed.id)
    expect(events.at(-1)?.id).not.toBe(failed.id)
    expect(events.at(-1)?.state).toBe('done')
    expect(transfers.list('s')).toEqual([])
    await expect(transfers.run('upload', 's', 'b', null, async () => { throw new Error('failed') })).rejects.toThrow()
    transfers.cancelForSession('s')
    await expect(transfers.retry(events.at(-1)!.id)).rejects.toThrow()
  })
  it('emits start, progress and done with byte counts', async () => {
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))
    await transfers.run('upload', 'session-a', 'file.bin', 10, async (options: TransferOptions) => {
      options.onProgress?.(4, 10)
      options.onProgress?.(10, 10)
    })
    expect(events.map(event => event.state)).toEqual(['start', 'progress', 'progress', 'done'])
    expect(events.at(-1)).toMatchObject({ direction: 'upload', name: 'file.bin', transferred: 10, total: 10 })
  })
  it('marks a cancelled transfer and stops the active operation', async () => {
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => {
      events.push(event)
      if (event.state === 'start') setTimeout(() => transfers.cancel(event.id), 0)
    })
    await expect(transfers.run('download', 'session-a', 'large.iso', 100, options => new Promise<void>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new TransferCancelled()), { once: true })
    }))).rejects.toThrow('已取消')
    expect(events.some(event => event.state === 'cancelled')).toBe(true)
  })
  it('reports an operation failure without losing the transfer identity', async () => {
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))
    await expect(transfers.run('upload', 'session-a', 'file.txt', 5, async () => { throw new Error('remote disk full') })).rejects.toThrow('remote disk full')
    expect(events.at(-1)).toMatchObject({ state: 'error', error: 'remote disk full', name: 'file.txt' })
  })
  it('cancels every transfer belonging to a closed session only', async () => {
    const transfers = new Transfers(() => {})
    const started: string[] = []
    const operation = (options: TransferOptions, name: string) => new Promise<void>((_resolve, reject) => {
      started.push(name)
      options.signal?.addEventListener('abort', () => reject(new TransferCancelled()), { once: true })
    })
    const a = transfers.run('upload', 'session-a', 'a.txt', 1, options => operation(options, 'a'))
    const b = transfers.run('upload', 'session-b', 'b.txt', 1, options => operation(options, 'b'))
    await new Promise(resolve => setTimeout(resolve, 0))
    transfers.cancelForSession('session-a')
    await expect(a).rejects.toThrow()
    expect(started).toEqual(['a', 'b'])
    transfers.cancelAll()
    await expect(b).rejects.toThrow()
  })
})
