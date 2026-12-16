import type {TransferIndex} from './transfer-index'
import { randomUUID } from 'node:crypto'
import type { TransferEvent } from '../src/shared/api'
import { TransferCancelled, type TransferOptions } from './file-transfer'
import { UploadCache } from './upload-resume'
import { DownloadCache } from './sftp-resume'

type Job = {
  event: TransferEvent
  targetSessionId?: string
  controller: AbortController
  resume?: () => void
  paused?: Promise<void>
  retry: () => Promise<void>
  discard?: () => void
}

export class Transfers {
  readonly uploads:UploadCache
  readonly downloads:DownloadCache
  private jobs = new Map<string, Job>()
  constructor(private emit: (event: TransferEvent) => void, private index?:TransferIndex) {
    this.uploads=new UploadCache(index)
    this.downloads=new DownloadCache(index)
  }
  suspend(){
    for(const id of this.jobs.keys())this.cancel(id,true)
  }

  private update(job: Job, state: TransferEvent['state'], changes: Partial<TransferEvent> = {}): void {
    job.event = { ...job.event, state, ...changes }
    this.emit(job.event)
  }

  async run(direction: TransferEvent['direction'], sessionId: string, name: string, expected: number | null,
    operation: (options: TransferOptions) => Promise<void>, targetSessionId?: string): Promise<void> {
    const id = randomUUID(), controller = new AbortController()
    const job: Job = {
      event: { id, sessionId, direction, name, transferred: 0, total: expected ?? 0, state: 'start' },
      targetSessionId, controller,
      retry: () => this.run(direction, sessionId, name, expected, operation, targetSessionId)
    }
    this.jobs.set(id, job)
    this.emit(job.event)
    try {
      await operation({
        signal: controller.signal,
        onDiscard: discard => { job.discard = discard },
        total: expected,
        checkpoint: async () => {
          while (job.paused) await job.paused
          if (controller.signal.aborted) throw new TransferCancelled()
        },
        onProgress: (transferred, total) => this.update(job, job.paused ? 'paused' : 'progress', { transferred, total })
      })
      this.update(job, 'done', { total: job.event.total || job.event.transferred })
    } catch (error) {
      if (error instanceof TransferCancelled || controller.signal.aborted) {
        this.update(job, 'cancelled')
        throw new TransferCancelled()
      }
      this.update(job, 'error', { error: error instanceof Error ? error.message : String(error) })
      // Keep only a bounded set of retry closures; each holds transfer paths.
      const failures = [...this.jobs.values()].filter(item => item.event.state === 'error')
      if (failures.length > 20) this.jobs.delete(failures[0].event.id)
      throw error
    } finally {
      if (job.event.state !== 'error') this.jobs.delete(id)
    }
  }

  sessionFor(id:string){return this.jobs.get(id)?.event.sessionId}
  list(sessionId: string): TransferEvent[] {
    return [...this.jobs.values()].map(job => job.event).filter(event => event.sessionId === sessionId)
  }

  pause(id: string, paused: boolean): void {
    const job = this.jobs.get(id)
    if (!job || job.event.state === 'error' || job.controller.signal.aborted || paused === !!job.paused) return
    if (paused) {
      job.paused = new Promise(resolve => { job.resume = resolve })
    } else {
      job.paused = undefined
      job.resume?.()
      job.resume = undefined
    }
    this.update(job, paused ? 'paused' : 'progress')
  }

  async retry(id: string): Promise<void> {
    const job = this.jobs.get(id)
    if (!job || job.event.state !== 'error') throw new Error('传输记录已失效，请重新选择文件。')
    this.jobs.delete(id)
    await job.retry()
  }

  cancel(id: string, disconnected = false): void {
    const job = this.jobs.get(id)
    if (!job) return
    if (job.event.state === 'error') this.jobs.delete(id)
    if (!disconnected) job.discard?.()
    job.controller.abort(disconnected ? 'disconnected' : 'cancelled')
    job.paused = undefined
    job.resume?.()
  }

  cancelForSession(sessionId: string): void {
    for (const [id, job] of this.jobs) if (job.event.sessionId === sessionId || job.targetSessionId === sessionId) this.cancel(id, true)
  }

  cancelAll(): void {
    for (const id of this.jobs.keys()) this.cancel(id)
    this.downloads.clear(); this.uploads.clear();this.index?.clear()
  }
}
