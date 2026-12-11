import { setTimeout as delay } from 'node:timers/promises'
import type { SyncEvent } from '../src/shared/api'
import type { Store } from './store'

export class RealtimeSync {
  private dirty = true
  private stopped = false
  private retry = 1000
  private wait?: AbortController

  constructor(private store: Store, private publish: (event: SyncEvent) => void) {}

  changed() {
    this.retry = 1000
    this.dirty = true
    this.wait?.abort()
  }

  stop() {
    this.stopped = true
    this.wait?.abort()
  }

  async run() {
    while (!this.stopped) {
      try {
        if (this.dirty) {
          this.dirty = false
          const result = await this.store.syncRun()
          if (this.stopped) return
          this.publish({ type: 'synced', ...result })
        } else {
          this.wait = new AbortController()
          if (await this.store.waitForSyncChange(this.wait.signal)) this.dirty = true
          this.retry = 1000
        }
      } catch (error) {
        if (this.stopped) return
        if (this.wait?.signal.aborted) continue
        const status = this.store.syncStatus()
        this.publish({ type: 'error', status, error: error instanceof Error ? error.message : '自动同步失败。' })
        if (!status.loggedIn) return
        this.dirty = true
        this.wait = new AbortController()
        const pause = this.retry
        this.retry = Math.min(pause * 2, 30_000)
        await delay(pause, undefined, { signal: this.wait.signal }).catch(() => {})
      } finally { this.wait = undefined }
    }
  }
}
