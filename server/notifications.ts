import type { ServerResponse } from 'node:http'
import type { Actor } from './accounts'
import { RequestError } from './database'

type Subscriber = { user: number; sessionId: string; wake: () => void; close: () => void }
const heartbeatMs = 15_000

export class SyncNotifications {
  private readonly subscribers = new Set<Subscriber>()
  private closing = false

  constructor(private revision: (user: number) => number) {}

  private subscribe(actor: Actor, wake: () => void, close: () => void) {
    if (this.closing) throw new RequestError(503, '同步服务正在关闭。')
    if (this.subscribers.size >= 64) throw new RequestError(429, '同步通知繁忙，请稍后再试。')
    const subscriber = { user: actor.user, sessionId: actor.sessionId, wake, close }
    this.subscribers.add(subscriber)
    return () => this.subscribers.delete(subscriber)
  }

  wake(user: number, sessionId?: string) {
    for (const subscriber of this.subscribers) {
      if (subscriber.user === user && (!sessionId || subscriber.sessionId === sessionId)) subscriber.wake()
    }
  }

  close() {
    this.closing = true
    for (const subscriber of this.subscribers) subscriber.close()
  }

  // Previous clients wait for a single notification per request.
  async wait(response: ServerResponse, actor: Actor, revision: number) {
    if (response.destroyed || this.revision(actor.user) !== revision) return
    await new Promise<void>(resolve => {
      const finish = () => {
        unsubscribe()
        clearTimeout(timer)
        response.off('close', finish)
        resolve()
      }
      const unsubscribe = this.subscribe(actor, finish, finish)
      const timer = setTimeout(finish, 20_000).unref()
      response.once('close', finish)
    })
    if (this.closing) throw new RequestError(503, '同步服务正在关闭。')
  }

  stream(response: ServerResponse, authenticate: () => Actor) {
    const actor = authenticate()
    if (response.destroyed) return
    let last: number | undefined
    const cleanup = () => {
      unsubscribe()
      clearInterval(timer)
      response.off('close', cleanup)
    }
    const close = (frame?: string) => { cleanup(); response.end(frame) }
    const publish = (heartbeat = false) => {
      try {
        // Also detect expiry, CLI password resets and commits from another process.
        authenticate()
        const revision = this.revision(actor.user)
        if (revision === last && !heartbeat) return
        last = revision
        if (!response.write(`data: ${JSON.stringify({ revision })}\n\n`)) {
          cleanup()
          response.destroy() // Slow subscribers catch up from the head on reconnect.
        }
      } catch (error) {
        close(error instanceof RequestError && error.status === 401 ? 'data: {"revoked":true}\n\n' : undefined)
      }
    }
    const unsubscribe = this.subscribe(actor, () => publish(), () => close())
    const timer = setInterval(() => publish(true), heartbeatMs).unref()
    response.once('close', cleanup)
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    })
    publish() // Always send the head, including updates missed between connections.
  }
}
