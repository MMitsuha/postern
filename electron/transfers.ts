import { randomUUID } from 'node:crypto'
import type { TransferEvent } from '../src/shared/api'
import { TransferCancelled, type TransferOptions } from './file-transfer'

export class Transfers {
  private active = new Map<string, { controller: AbortController; sessionId: string }>()
  constructor(private emit: (event: TransferEvent) => void) {}
  async run(direction: 'upload' | 'download', sessionId: string, name: string, expected: number | null, operation: (options: TransferOptions) => Promise<void>): Promise<void> {
    const id = randomUUID(), controller = new AbortController()
    this.active.set(id, { controller, sessionId })
    const total = expected ?? 0
    let transferred = 0
    this.emit({ id, sessionId, direction, name, transferred: 0, total, state: 'start' })
    try {
      await operation({
        signal: controller.signal,
        total: expected,
        onProgress: (bytes) => {
          transferred = bytes
          this.emit({ id, sessionId, direction, name, transferred, total, state: 'progress' })
        }
      })
      this.emit({ id, sessionId, direction, name, transferred, total: expected ?? transferred, state: 'done' })
    } catch (error) {
      if (error instanceof TransferCancelled || controller.signal.aborted) {
        this.emit({ id, sessionId, direction, name, transferred, total, state: 'cancelled' })
      } else {
        const message = error instanceof Error ? error.message : String(error)
        this.emit({ id, sessionId, direction, name, transferred, total, state: 'error', error: message })
      }
      throw error
    } finally { this.active.delete(id) }
  }
  cancel(id: string): void {
    this.active.get(id)?.controller.abort()
  }
  cancelForSession(sessionId: string): void {
    for (const entry of this.active.values()) if (entry.sessionId === sessionId) entry.controller.abort()
  }
  cancelAll(): void { for (const entry of this.active.values()) entry.controller.abort() }
}
