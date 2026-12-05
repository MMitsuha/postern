import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { syncCredentialsSchema } from '../src/shared/sync-auth'
import { SyncStore, RequestError, documentLimit, syncRequestSchema } from './store'

async function readJson(request: IncomingMessage, limit: number): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw new RequestError(415, '请求应使用 JSON。')
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, '请求超过大小限制。')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) throw new RequestError(413, '请求超过大小限制。')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new RequestError(400, 'JSON 无效。') }
}

function send(response: ServerResponse, status: number, result?: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  response.end(result === undefined ? undefined : JSON.stringify(result))
}

export function createSyncServer(directory: string) {
  const store = new SyncStore(directory)
  const attempts = new Map<string, { count: number; until: number }>()
  const watchers = new Set<{ user: number; revision: number; token: string; wake: () => void }>()
  let hashing = 0
  let reading = 0
  let closing = false

  function waitForChanges(response: ServerResponse, user: number, token: string, revision: number) {
    if (closing || response.destroyed || store.revision(user) !== revision) return
    if (watchers.size >= 64) throw new RequestError(429, '同步通知繁忙，请稍后再试。')
    return new Promise<void>(resolve => {
      function wake() {
        watchers.delete(watcher)
        clearTimeout(timer)
        response.off('close', wake)
        resolve()
      }
      const watcher = { user, token, revision, wake }
      const timer = setTimeout(wake, 20_000).unref()
      response.once('close', wake)
      watchers.add(watcher)
    })
  }

  function takeAttempt(address: string) {
    const now = Date.now()
    const entry = attempts.get(address)
    if (entry && entry.until > now) {
      if (entry.count >= 30) throw new RequestError(429, '账号请求过于频繁，请稍后再试。')
      entry.count++
    } else {
      if (attempts.size >= 4096) {
        for (const [key, window] of attempts) if (window.until <= now) attempts.delete(key)
        if (attempts.size >= 4096) throw new RequestError(429, '账号服务繁忙，请稍后再试。')
      }
      attempts.set(address, { count: 1, until: now + 60_000 })
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.method === 'GET' && request.url === '/healthz') return send(response, 204)
    if (request.method !== 'POST') throw new RequestError(405, '请使用 POST。')
    switch (request.url) {
      case '/v1/login':
      case '/v1/register': {
        takeAttempt(request.socket.remoteAddress ?? '')
        const { username, password } = syncCredentialsSchema.parse(await readJson(request, 8192))
        if (hashing >= 4) throw new RequestError(429, '账号服务繁忙，请稍后再试。')
        hashing++
        try {
          if (request.url === '/v1/register') {
            send(response, 201, await store.createUser(username, password, { issueSession: true }))
          } else {
            send(response, 200, await store.login(username, password))
          }
        } finally { hashing-- }
        break
      }
      case '/v1/sync': {
        store.authenticate(request.headers.authorization)
        if (reading >= 4) throw new RequestError(429, '同步繁忙，请稍后再试。')
        reading++
        try {
          const input = syncRequestSchema.parse(await readJson(request, documentLimit))
          // The client may have logged out while a slow upload was in progress.
          const { user } = store.authenticate(request.headers.authorization)
          const result = store.sync(user, input)
          if (watchers.size) {
            const revision = store.revision(user)
            for (const watcher of watchers) if (watcher.user === user && watcher.revision !== revision) watcher.wake()
          }
          send(response, 200, result)
        } finally { reading-- }
        break
      }
      case '/v1/changes': {
        const auth = request.headers.authorization
        store.authenticate(auth)
        const { revision } = z.object({ revision: z.number().int().nonnegative() }).parse(await readJson(request, 1024))
        const { user, token } = store.authenticate(auth)
        await waitForChanges(response, user, token, revision)
        if (response.destroyed) return
        if (closing) {
          response.setHeader('Connection', 'close')
          throw new RequestError(503, '同步服务正在关闭。')
        }
        store.authenticate(auth)
        send(response, 200, { revision: store.revision(user) })
        break
      }
      case '/v1/logout': {
        const { token } = store.authenticate(request.headers.authorization)
        store.logout(token)
        for (const watcher of watchers) if (watcher.token === token) watcher.wake()
        send(response, 204)
        break
      }
      default: throw new RequestError(404, '接口不存在。')
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!request.complete) response.setHeader('Connection', 'close')
      if (error instanceof RequestError) send(response, error.status, { error: error.message })
      else if (error instanceof z.ZodError) send(response, 400, { error: '同步请求格式无效。' })
      else send(response, 500, { error: '同步服务器处理失败。' })
    })
  })
  server.maxConnections = 128
  function close() {
    closing = true
    server.close()
    for (const watcher of watchers) watcher.wake()
  }
  return { store, server, close }
}
