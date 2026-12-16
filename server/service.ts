import { liveSockets } from './live'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { syncCredentialsSchema } from '../src/shared/sync-auth'
import { deviceNameSchema, documentLimit, revisionQuerySchema, syncRequestSchema } from '../src/shared/sync-protocol'
import { RequestError } from './database'
import { AccountLimiter, publicError, readJson, send } from './http'
import { SyncNotifications } from './notifications'
import { SyncStore } from './store'
import { errorView } from './views'
import { createWebConsole } from './web'

export function createSyncServer(directory: string, { secureCookies = false } = {}) {
  const store = new SyncStore(directory)
  const { accounts } = store
  const limiter = new AccountLimiter()
  const notifications = new SyncNotifications(user => store.revision(user))
  const web = createWebConsole(store, limiter, notifications, secureCookies)
  let reading = 0
  let active = 0
  let closing = false

  async function api(request: IncomingMessage, response: ServerResponse, path: string) {
    if (request.method === 'GET' && path === '/healthz') return send(response, 204)
    if (request.method === 'GET' && path === '/v2/info') {
      return send(response, 200, { service: 'postern-sync', protocol: 2, registrationOpen: accounts.registrationOpen() })
    }
    const authenticate = () => accounts.authenticate(/^Bearer ([0-9a-f]{64})$/i.exec(request.headers.authorization ?? '')?.[1], 'desktop')
    if (request.method === 'GET' && path === '/v2/events') return notifications.stream(response, authenticate)
    if (request.method !== 'POST') throw new RequestError(path.startsWith('/v') ? 405 : 404, '接口或请求方式无效。')
    switch (path) {
      // Negotiate at the existing sign-in endpoint, without retrying passwords or registrations.
      case '/v2/team': {
        authenticate()
        if(reading>=8) throw new RequestError(429,'团队服务繁忙。')
        reading++
        try {
          const body=await readJson(request,documentLimit)
          const result=store.teams.run(authenticate(),body)
          if (body && typeof body==='object' && 'op' in body && ['control','stop','member','delete'].includes(String(body.op))) live.wake()
          return send(response,200,result)
        } finally {reading--}
      }
      case '/v1/login': case '/v1/register': {
        return limiter.run(request, async () => {
          const { username, password } = syncCredentialsSchema.parse(await readJson(request, 8192))
          const device = request.headers['x-postern-device']
          const session = { kind: 'desktop', label: device === undefined ? '旧版客户端' : deviceNameSchema.parse(device) } as const
          const register = path === '/v1/register'
          const issued = register ? await accounts.create(username, password, { session }) : await accounts.login(username, password, session)
          send(response, register ? 201 : 200, device === undefined ? { token: issued.token } : { protocol: 2, vault: true, ...issued })
        })
      }
      case '/v2/push': case '/v1/sync': {
        authenticate()
        if (reading >= 4) throw new RequestError(429, '同步繁忙，请稍后再试。')
        reading++
        try {
          const input = syncRequestSchema.parse(await readJson(request, documentLimit))
          if (path === '/v2/push' && !input.requestId) throw new RequestError(400, '缺少同步请求标识。')
          const actor = authenticate() // A slow upload may have been revoked while reading.
          const head = store.revision(actor.user)
          const result = store.sync(actor.user, input, actor.label)
          if (result.revision > head) notifications.wake(actor.user)
          return send(response, 200, result)
        } finally { reading-- }
      }
      case '/v2/pull': case '/v2/changes': case '/v1/changes': {
        authenticate()
        const { revision } = revisionQuerySchema.parse(await readJson(request, 1024))
        const actor = authenticate()
        const { user } = actor
        if (path === '/v2/pull') {
          const result = store.pull(user, revision)
          return send(response, result ? 200 : 204, result)
        }
        await notifications.wait(response, actor, revision)
        if (response.destroyed) return
        authenticate()
        return send(response, 200, { revision: store.revision(user) })
      }
      case '/v2/logout': case '/v1/logout': {
        const actor = authenticate()
        accounts.revoke(actor.user, actor.sessionId)
        notifications.wake(actor.user, actor.sessionId)
        return send(response, 204)
      }
      default: throw new RequestError(404, '接口不存在。')
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (request, response) => {
    if (closing) {
      response.setHeader('Connection', 'close')
      return send(response, 503, { error: '同步服务正在关闭。' })
    }
    active++
    response.once('close', () => {
      active--
      if (closing && !active) server.closeAllConnections()
    })
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    const [path, query] = (request.url ?? '').split('?', 2)
    const handling = path === '/' ? web(request, response, new URLSearchParams(query)) : api(request, response, path)
    void handling.catch((error: unknown) => {
      if (response.destroyed) return
      if (!request.complete) response.setHeader('Connection', 'close')
      const { status, message } = publicError(error)
      if (path === '/') response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(errorView(message))
      else send(response, status, { error: message })
    })
  })
  const live = liveSockets(server,store)
  server.maxConnections = 128
  function close() {
    if (closing) return
    closing = true
    live.close()
    server.close()
    notifications.close()
    // Browsers can keep speculative connections without an HTTP request. Drain
    // real responses first, then release those sockets so restart can proceed.
    if (!active) server.closeAllConnections()
  }
  return { store, server, close }
}
