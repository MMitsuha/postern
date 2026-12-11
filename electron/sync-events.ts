import { EventEmitter, once } from 'node:events'
import { revisionQuerySchema } from '../src/shared/sync-protocol'
import { SyncUnauthorized, syncEndpoint, watchRevision } from './sync'

class StreamUnsupported extends Error {}
const frameLimit = 4096

async function receive(endpoint: string, token: string, lifetime: AbortSignal, onRevision: (revision: number) => void) {
  const timeout = new AbortController()
  const signal = AbortSignal.any([lifetime, timeout.signal])
  // A live connection sends a head every 15s. Also bound the initial handshake.
  const idle = setTimeout(() => timeout.abort(), 45_000).unref()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const response = await fetch(syncEndpoint(endpoint) + '/v2/events', {
      signal, redirect: 'error', headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token }
    })
    reader = response.body?.getReader()
    if (response.status === 401) throw new SyncUnauthorized('登录已失效，请重新登录。')
    if (response.status === 404 || response.status === 405) throw new StreamUnsupported()
    if (!response.ok) throw new Error('实时通知请求失败。')
    if (!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) throw new StreamUnsupported()
    if (!reader) throw new Error('实时通知响应为空。')
    const decoder = new TextDecoder()
    let pending = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error('实时通知连接已断开。')
      const frames = (pending + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/)
      pending = frames.pop()!
      if (pending.length > frameLimit) throw new Error('实时通知超过大小限制。')
      for (const frame of frames) {
        if (frame.length > frameLimit) throw new Error('实时通知超过大小限制。')
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
        if (!data) continue
        const event = JSON.parse(data)
        if (event?.revoked === true) throw new SyncUnauthorized('登录已失效，请重新登录。')
        onRevision(revisionQuerySchema.parse(event).revision)
        idle.refresh()
      }
    }
  } catch (error) {
    if (error instanceof SyncUnauthorized || error instanceof StreamUnsupported) throw error
    throw new Error('实时通知连接中断，请检查服务器和网络。')
  } finally {
    clearTimeout(idle)
    timeout.abort()
    await reader?.cancel().catch(() => {})
  }
}

// One stream per signed-in desktop. Local saves interrupt the wait, not the
// connection. A burst of notifications only needs the latest committed head.
export class RevisionStream {
  private readonly updates = new EventEmitter()
  private controller?: AbortController
  private latest?: number
  private failure?: Error
  private longPoll = false

  constructor(private endpoint: string, private token: string) {}

  close() { this.controller?.abort(); this.updates.emit('change') }

  async wait(revision: number, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    if (this.longPoll) return watchRevision(this.endpoint, this.token, revision, 2, signal)
    if (!this.controller) {
      this.latest = undefined
      this.controller = new AbortController()
      void receive(this.endpoint, this.token, this.controller.signal, head => {
        this.latest = head
        this.updates.emit('change')
      }).catch((error: Error) => { this.failure = error; this.updates.emit('change') })
    }
    for (;;) {
      signal.throwIfAborted()
      this.controller.signal.throwIfAborted()
      if (this.failure) {
        const error = this.failure
        this.failure = undefined
        this.controller = undefined
        if (!(error instanceof StreamUnsupported)) throw error
        this.longPoll = true
        return watchRevision(this.endpoint, this.token, revision, 2, signal)
      }
      if (this.latest !== undefined) {
        const head = this.latest
        this.latest = undefined
        return head !== revision
      }
      await once(this.updates, 'change', { signal })
    }
  }
}
