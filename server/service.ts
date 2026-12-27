import { liveSockets } from './live'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { syncCredentialsSchema } from '../src/shared/sync-auth'
import { deviceNameSchema, documentLimit, revisionQuerySchema, syncRequestSchema } from '../src/shared/sync-protocol'
import type { AuditRecordInput } from './audit'
import { createLogger, resolveServerConfig, type Logger, type ServerOptions } from './config'
import { RequestError } from './database'
import {
  AccountLimiter,
  applyBaseSecurityHeaders,
  clientAddress,
  errorHeaders,
  publicError,
  readJson,
  send,
  sendHtml
} from './http'
import { SyncNotifications } from './notifications'
import { PreviewInbox } from './previews'
import { SyncStore } from './store'
import { errorView } from './views'
import { createWebConsole } from './web'

const MAINTENANCE_INTERVAL_MS = 10 * 60 * 1000

export type SyncServerOptions = ServerOptions & {
  logger?: Logger
}

function peekUsername(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const value = (payload as Record<string, unknown>).username
  return typeof value === 'string' ? value : undefined
}

export function createSyncServer(directory: string, options: SyncServerOptions = {}) {
  const startedAt = Date.now()
  const config = resolveServerConfig(directory, { ...options, logLevel: options.logLevel ?? 'silent' })
  const logger = options.logger ?? createLogger(config.logLevel)
  const store = new SyncStore(config.directory, {
    maxRevisions: config.maxRevisions,
    auditMaxRows: config.auditMaxRows
  })
  const { accounts } = store
  const previews = new PreviewInbox()
  const handoffs = new PreviewInbox('handoff')
  const limiter = new AccountLimiter({ trustProxy: config.trustProxy })
  const notifications = new SyncNotifications(user => store.revision(user), {
    maxSubscribers: config.maxSubscribers,
    maxUserSubscribers: config.maxUserSubscribers
  })
  const web = createWebConsole(store, limiter, notifications, {
    secureCookies: config.secureCookies,
    trustProxy: config.trustProxy,
    startedAt,
    logger
  })

  let reading = 0
  let active = 0
  let closing = false
  let forceCloseTimer: ReturnType<typeof setTimeout> | undefined

  function safeAudit(entry: AuditRecordInput) {
    try {
      store.audit.record(entry)
    } catch (error) {
      logger.warn('audit.record_failed', { action: entry.action, error })
    }
  }

  let maintenanceTimer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
    if (closing) return
    try {
      const expiredSessions = accounts.pruneExpiredSessions()
      previews.sweep()
      handoffs.sweep()
      const sweptBuckets = limiter.sweep()
      if (expiredSessions > 0 || sweptBuckets > 0) {
        logger.debug('maintenance.sweep', { expiredSessions, sweptBuckets })
      }
    } catch (error) {
      logger.warn('maintenance.sweep_failed', { error })
    }
  }, MAINTENANCE_INTERVAL_MS)
  maintenanceTimer.unref()

  async function api(request: IncomingMessage, response: ServerResponse, path: string) {
    if (request.method === 'GET' && path === '/healthz') {
      if (closing || !store.health()) return send(response, 503)
      return send(response, 204)
    }
    if (request.method === 'GET' && path === '/readyz') {
      if (closing || !store.health()) return send(response, 503, { ok: false })
      return send(response, 200, {
        ok: true,
        service: 'postern-sync',
        protocol: 2,
        uptimeSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        notifications: notifications.metrics()
      })
    }
    if (request.method === 'GET' && path === '/v2/info') {
      return send(response, 200, { service: 'postern-sync', protocol: 2, registrationOpen: accounts.registrationOpen() })
    }
    const authenticate = () => accounts.authenticate(/^Bearer ([0-9a-f]{64})$/i.exec(request.headers.authorization ?? '')?.[1], 'desktop')
    if (request.method === 'GET' && path === '/v2/events') return notifications.stream(response, authenticate)
    if (request.method !== 'POST') throw new RequestError(path.startsWith('/v') ? 405 : 404, '接口或请求方式无效。')

    switch (path) {
      case '/v2/projects': {
        authenticate()
        if (reading >= 8) throw new RequestError(429, '同步服务繁忙。', 1)
        reading++
        try {
          const body = await readJson(request, 2 * 1024 * 1024 + 200)
          return send(response, 200, store.projects.run(authenticate().user, body))
        } finally { reading-- }
      }
      case '/v2/handoffs': case '/v2/previews': {
        authenticate()
        const inbox = path === '/v2/previews' ? previews : handoffs
        const body = await readJson(request, inbox === previews ? 8192 : 33792)
        const actor = authenticate()
        return send(response, 200, inbox.run(actor, body, id => accounts.deviceActive(actor.user, id)))
      }
      // Negotiate at the existing sign-in endpoint, without retrying passwords or registrations.
      case '/v2/team': {
        authenticate()
        if (reading >= 8) throw new RequestError(429, '团队服务繁忙。', 1)
        reading++
        try {
          const body = await readJson(request, documentLimit)
          const result = store.teams.run(authenticate(), body)
          if (body && typeof body === 'object' && 'op' in body && ['control', 'stop', 'member', 'delete'].includes(String(body.op))) {
            live.wake()
          }
          return send(response, 200, result)
        } finally { reading-- }
      }
      case '/v1/login': case '/v1/register': {
        const ip = clientAddress(request, config.trustProxy)
        const payload = await readJson(request, 8192)
        const accountKey = peekUsername(payload)
        return limiter.run(request, async () => {
          const { username, password } = syncCredentialsSchema.parse(payload)
          const device = request.headers['x-postern-device']
          const label = device === undefined ? '旧版客户端' : deviceNameSchema.parse(device)
          const session = { kind: 'desktop', label, ip } as const
          const register = path === '/v1/register'
          if (register) {
            const issued = await accounts.create(username, password, { session })
            const account = accounts.findByWorkspaceId(issued.workspaceId)
            safeAudit({
              user: account?.id ?? null,
              actorName: account?.username ?? username,
              action: 'register',
              detail: label,
              ip
            })
            logger.info('auth.register', { username: account?.username ?? username, label, ip })
            send(response, 201, device === undefined ? { token: issued.token } : { protocol: 2, vault: true, ...issued })
            return
          }
          try {
            const issued = await accounts.login(username, password, session)
            const account = accounts.findByWorkspaceId(issued.workspaceId)
            safeAudit({
              user: account?.id ?? null,
              actorName: account?.username ?? username,
              action: 'login',
              detail: label,
              ip
            })
            logger.info('auth.login', { username: account?.username ?? username, label, ip })
            send(response, 200, device === undefined ? { token: issued.token } : { protocol: 2, vault: true, ...issued })
          } catch (error) {
            if (error instanceof RequestError && error.status === 401) {
              const account = accounts.findByUsername(username)
              safeAudit({
                user: account?.id ?? null,
                actorName: account?.username ?? username,
                action: 'login_failed',
                detail: label,
                ip
              })
              logger.warn('auth.login_failed', { username: account?.username ?? username, label, ip })
            }
            throw error
          }
        }, accountKey)
      }
      case '/v2/push': case '/v1/sync': {
        authenticate()
        if (reading >= 4) throw new RequestError(429, '同步繁忙，请稍后再试。', 1)
        reading++
        try {
          const input = syncRequestSchema.parse(await readJson(request, documentLimit))
          if (path === '/v2/push' && !input.requestId) throw new RequestError(400, '缺少同步请求标识。')
          const actor = authenticate() // A slow upload may have been revoked while reading.
          const head = store.revision(actor.user)
          const result = store.sync(actor.user, input, actor.label)
          if (result.revision > head) {
            notifications.wake(actor.user)
            safeAudit({
              user: actor.user,
              actorName: actor.username,
              action: 'sync_push',
              detail: `版本 ${result.revision} · ${actor.label}`,
              ip: clientAddress(request, config.trustProxy)
            })
            logger.debug('sync.push', {
              user: actor.user,
              username: actor.username,
              revision: result.revision,
              label: actor.label
            })
          }
          return send(response, 200, result)
        } finally { reading-- }
      }
      case '/v2/pull': case '/v2/changes': case '/v1/changes': {
        // Finish this small, bounded upload before replying. A revoked device
        // can otherwise get a socket reset mid-write instead of the 401.
        const body = await readJson(request, 1024)
        const actor = authenticate()
        const { revision } = revisionQuerySchema.parse(body)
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
        live.wake()
        safeAudit({
          user: actor.user,
          actorName: actor.username,
          action: 'logout',
          detail: actor.label,
          ip: clientAddress(request, config.trustProxy)
        })
        logger.info('auth.logout', { user: actor.user, username: actor.username, label: actor.label })
        return send(response, 204)
      }
      default: throw new RequestError(404, '接口不存在。')
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (request, response) => {
    applyBaseSecurityHeaders(response)
    const [path, query] = (request.url ?? '').split('?', 2)
    if (closing) {
      response.setHeader('Connection', 'close')
      if (path === '/readyz') return send(response, 503, { ok: false })
      if (path === '/healthz') return send(response, 503)
      return send(response, 503, { error: '同步服务正在关闭。' })
    }
    active++
    response.once('close', () => {
      active--
      if (closing && !active) {
        if (forceCloseTimer !== undefined) {
          clearTimeout(forceCloseTimer)
          forceCloseTimer = undefined
        }
        server.closeAllConnections()
      }
    })
    const handling = path === '/' ? web(request, response, new URLSearchParams(query)) : api(request, response, path)
    void handling.catch((error: unknown) => {
      if (response.destroyed || response.writableEnded) return
      if (!request.complete) response.setHeader('Connection', 'close')
      const { status, message, retryAfter } = publicError(error)
      const headers = errorHeaders(error) ?? (status === 429 ? { 'Retry-After': String(retryAfter ?? 5) } : undefined)
      if (status >= 500) {
        logger.error('http.error', { method: request.method, path, status, error })
      } else if (status === 429) {
        logger.warn('http.rate_limited', {
          method: request.method,
          path,
          status,
          ip: clientAddress(request, config.trustProxy)
        })
      }
      if (response.headersSent) {
        response.destroy()
        return
      }
      if (path === '/') sendHtml(response, errorView(message), status, headers)
      else send(response, status, { error: message }, headers)
    })
  })
  const live = liveSockets(server, store)
  server.maxConnections = config.maxConnections

  server.once('close', () => {
    if (maintenanceTimer !== undefined) {
      clearInterval(maintenanceTimer)
      maintenanceTimer = undefined
    }
    if (forceCloseTimer !== undefined) {
      clearTimeout(forceCloseTimer)
      forceCloseTimer = undefined
    }
    live.close()
    logger.info('server.closed')
  })

  function close() {
    if (closing) return
    closing = true
    logger.info('server.closing', { activeRequests: active })
    if (maintenanceTimer !== undefined) {
      clearInterval(maintenanceTimer)
      maintenanceTimer = undefined
    }
    live.close()
    server.close()
    notifications.close()
    // Browsers can keep speculative connections without an HTTP request. Drain
    // real responses first, then release those sockets so restart can proceed.
    if (!active) {
      server.closeAllConnections()
      return
    }
    if (config.shutdownTimeoutMs > 0) {
      forceCloseTimer = setTimeout(() => {
        forceCloseTimer = undefined
        logger.warn('server.force_close', { activeRequests: active })
        server.closeAllConnections()
      }, config.shutdownTimeoutMs)
      forceCloseTimer.unref()
    } else {
      server.closeAllConnections()
    }
  }

  return { store, server, close, config, notifications }
}
