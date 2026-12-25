import type { ServerResponse } from 'node:http'
import type { Actor } from './accounts'
import { RequestError } from './database'

type SubscriberKind = 'stream' | 'poll'
type Subscriber = { user: number; sessionId: string; kind: SubscriberKind; wake: () => void; close: () => void }

export type NotificationOptions = {
  maxSubscribers?: number
  maxUserSubscribers?: number
  heartbeatMs?: number
  waitTimeoutMs?: number
}

export type NotificationMetrics = {
  totalSubscribers: number
  streamSubscribers: number
  pollWaiters: number
  connectedUsers: number
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

export class SyncNotifications {
  private readonly byUser = new Map<number, Set<Subscriber>>()
  private readonly maxSubscribers: number
  private readonly maxUserSubscribers: number
  private readonly heartbeatMs: number
  private readonly waitTimeoutMs: number
  private totalCount = 0
  private streamCount = 0
  private pollCount = 0
  private closing = false

  constructor(private revision: (user: number) => number, options?: NotificationOptions) {
    this.maxSubscribers = positiveInt(options?.maxSubscribers, 256)
    this.maxUserSubscribers = positiveInt(options?.maxUserSubscribers, 16)
    this.heartbeatMs = positiveInt(options?.heartbeatMs, 15_000)
    this.waitTimeoutMs = positiveInt(options?.waitTimeoutMs, 20_000)
  }

  private subscribe(actor: Actor, kind: SubscriberKind, wake: () => void, close: () => void) {
    if (this.closing) throw new RequestError(503, '同步服务正在关闭。')
    let userSubscribers = this.byUser.get(actor.user)
    if (userSubscribers && userSubscribers.size >= this.maxUserSubscribers) {
      throw new RequestError(429, '当前账号的实时连接过多，请关闭多余会话后重试。')
    }
    if (this.totalCount >= this.maxSubscribers) throw new RequestError(429, '同步通知繁忙，请稍后再试。')
    if (!userSubscribers) {
      userSubscribers = new Set()
      this.byUser.set(actor.user, userSubscribers)
    }
    const subscriber: Subscriber = { user: actor.user, sessionId: actor.sessionId, kind, wake, close }
    userSubscribers.add(subscriber)
    this.totalCount++
    if (kind === 'stream') this.streamCount++
    else this.pollCount++
    let active = true
    return () => {
      if (!active) return
      active = false
      const set = this.byUser.get(subscriber.user)
      if (set && set.delete(subscriber)) {
        if (set.size === 0) this.byUser.delete(subscriber.user)
        this.totalCount--
        if (kind === 'stream') this.streamCount--
        else this.pollCount--
      }
    }
  }

  wake(user: number, sessionId?: string) {
    const userSubscribers = this.byUser.get(user)
    if (!userSubscribers) return
    for (const subscriber of [...userSubscribers]) {
      if (!sessionId || subscriber.sessionId === sessionId) subscriber.wake()
    }
  }

  close() {
    this.closing = true
    const active: Subscriber[] = []
    for (const userSubscribers of this.byUser.values()) {
      for (const subscriber of userSubscribers) active.push(subscriber)
    }
    for (const subscriber of active) subscriber.close()
  }

  metrics(): NotificationMetrics {
    return {
      totalSubscribers: this.totalCount,
      streamSubscribers: this.streamCount,
      pollWaiters: this.pollCount,
      connectedUsers: this.byUser.size
    }
  }

  // Previous clients wait for a single notification per request.
  async wait(response: ServerResponse, actor: Actor, revision: number) {
    if (response.destroyed || this.revision(actor.user) !== revision) return
    await new Promise<void>(resolve => {
      let finished = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (finished) return
        finished = true
        unsubscribe()
        if (timer !== undefined) clearTimeout(timer)
        response.off('close', finish)
        resolve()
      }
      const unsubscribe = this.subscribe(actor, 'poll', finish, finish)
      timer = setTimeout(finish, this.waitTimeoutMs).unref()
      response.once('close', finish)
    })
    if (this.closing) throw new RequestError(503, '同步服务正在关闭。')
  }

  stream(response: ServerResponse, authenticate: () => Actor) {
    const actor = authenticate()
    if (response.destroyed) return
    let last: number | undefined
    let closed = false
    let timer: ReturnType<typeof setInterval> | undefined
    const cleanup = () => {
      if (closed) return
      closed = true
      unsubscribe()
      if (timer !== undefined) clearInterval(timer)
      response.off('close', cleanup)
    }
    const close = (frame?: string) => {
      cleanup()
      if (!response.writableEnded && !response.destroyed) response.end(frame)
    }
    const publish = (heartbeat = false) => {
      if (closed || response.destroyed || response.writableEnded) { cleanup(); return }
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
    const unsubscribe = this.subscribe(actor, 'stream', () => publish(), () => close())
    try {
      timer = setInterval(() => publish(true), this.heartbeatMs).unref()
      response.once('close', cleanup)
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no'
      })
    } catch (error) {
      cleanup()
      throw error
    }
    publish() // Always send the head, including updates missed between connections.
  }
}
