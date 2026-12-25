import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { z } from 'zod'
import { syncCredentialsSchema } from '../src/shared/sync-auth'
import { workspaceIdSchema } from '../src/shared/sync-protocol'
import { pageSize, type Actor, type SessionInput } from './accounts'
import type { AuditAction } from './audit'
import type { Logger } from './config'
import { RequestError } from './database'
import { AccountLimiter, clientAddress, errorHeaders, publicError, readBody, sendHtml } from './http'
import type { SyncNotifications } from './notifications'
import type { SyncStore } from './store'
import {
  adminView,
  auditView,
  errorView,
  historyView,
  layout,
  notices,
  overviewView,
  restoreView,
  sessionView,
  signInView,
  type AuditScope,
  type Notice
} from './views'
import styles from './console.css?raw'
import liveScript from './console-live.js?raw'

const sessionCookie = 'postern_session', loginCookie = 'postern_login'
const RECEIPT_PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000

function cookie(request: IncomingMessage, name: string) {
  const value = (request.headers.cookie ?? '').split(';').map(pair => pair.trim()).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1)
  return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined
}

function positive(value: string | null) {
  return z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(value)
}

function redirect(response: ServerResponse, view: string, notice: Notice) {
  response.writeHead(303, { Location: `?view=${view}&notice=${notice}` }).end()
}

function isForwardedHttps(header: string | string[] | undefined): boolean {
  if (!header) return false
  const first = Array.isArray(header) ? header[0] : header
  return first?.split(',')[0]?.trim().toLowerCase() === 'https'
}

export type WebConsoleOptions = {
  secureCookies?: boolean
  trustProxy?: boolean
  startedAt?: number
  logger?: Logger
}

export function createWebConsole(
  store: SyncStore,
  limiter: AccountLimiter,
  notifications: SyncNotifications,
  options: boolean | WebConsoleOptions = false
) {
  const opts: WebConsoleOptions = typeof options === 'boolean' ? { secureCookies: options } : options
  const secureCookies = Boolean(opts.secureCookies)
  const trustProxy = Boolean(opts.trustProxy)
  const startedAt = opts.startedAt ?? Date.now()
  const logger = opts.logger
  const { accounts, audit } = store

  return async (request: IncomingMessage, response: ServerResponse, query: URLSearchParams) => {
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    response.setHeader('X-Frame-Options', 'DENY')
    if (request.method === 'GET' && query.get('asset') === 'console.css') {
      response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(styles)
      return
    }
    if (request.method === 'GET' && query.get('asset') === 'live.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(liveScript)
      return
    }

    const ip = clientAddress(request, trustProxy)
    const browserSession: SessionInput = { kind: 'web', label: '网页控制台', ip }
    const recordAudit = (user: number | null, actorName: string, action: AuditAction, detail = '') => {
      try {
        audit.record({ user, actorName, action, detail, ip })
      } catch (error) {
        logger?.warn('web.audit_record_failed', { action, error })
      }
    }

    const secure = secureCookies || !!(request.socket as TLSSocket).encrypted || isForwardedHttps(request.headers['x-forwarded-proto'])
    const setCookie = (name: string, value: string, age: number) => {
      // The browser's default path also scopes cookies correctly under a reverse proxy's prefix.
      response.appendHeader('Set-Cookie', `${name}=${value}; Max-Age=${age}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`)
    }
    const token = cookie(request, sessionCookie)
    const authenticate = () => accounts.authenticate(token, 'web')
    const requireAdmin = () => {
      const actor = authenticate()
      if (!actor.admin) throw new RequestError(403, '此操作需要管理员权限。')
      return actor
    }

    try {
      if (request.method === 'GET') {
        if (query.get('events') === '1') return notifications.stream(response, authenticate)
        const view = query.get('view') ?? 'overview'
        const message = query.get('notice')
        const notice = message && Object.hasOwn(notices, message) ? message as Notice : undefined
        let actor: Actor | undefined
        if (token) {
          try { actor = authenticate() } catch (error) {
            if (!(error instanceof RequestError) || error.status !== 401) throw error
            setCookie(sessionCookie, '', 0)
          }
        }
        if (!actor) {
          const open = accounts.registrationOpen()
          if (view === 'register' && !open) throw new RequestError(403, '公开注册已关闭，请联系管理员。')
          let challenge = cookie(request, loginCookie)
          if (!challenge) { challenge = randomBytes(32).toString('hex'); setCookie(loginCookie, challenge, 1800) }
          return sendHtml(response, signInView(view === 'register', open, store.csrfToken(challenge), { notice, secure }))
        }
        const csrf = store.csrfToken(token!)
        const requestedPage = positive(query.get('page') ?? '1')
        const offset = (requestedPage - 1) * pageSize
        if (!Number.isSafeInteger(offset)) throw new RequestError(400, '页码无效。')
        switch (view) {
          case 'overview': case 'login': case 'register': {
            const vaultSummary = store.vaultSummary(actor.user)
            const [latest] = store.history(actor.user, 0)
            const recentAudit = audit.forUser(actor.user, 0, 5)
            const content = overviewView(vaultSummary, latest, recentAudit)
            return sendHtml(response, layout('工作区概览', content, actor, csrf, 'overview', notice, vaultSummary.revision))
          }
          case 'sessions': {
            const rows = accounts.sessions(actor.user, offset)
            const totalSessions = accounts.countSessions(actor.user)
            const content = sessionView(actor, rows, totalSessions, requestedPage, csrf)
            return sendHtml(response, layout('设备与会话', content, actor, csrf, 'sessions', notice))
          }
          case 'history': {
            const head = store.revision(actor.user)
            const headEncrypted = store.isEncrypted(actor.user)
            const content = historyView(store.history(actor.user, offset), head, headEncrypted, requestedPage)
            return sendHtml(response, layout('版本历史', content, actor, csrf, 'history', notice, head))
          }
          case 'restore': {
            const content = restoreView(positive(query.get('from')), positive(query.get('head')), csrf)
            return sendHtml(response, layout('恢复历史版本', content, actor, csrf, 'history'))
          }
          case 'audit': {
            const rawScope = query.get('scope')
            if (rawScope !== null && rawScope !== 'mine' && rawScope !== 'all') {
              throw new RequestError(400, '审计范围无效。')
            }
            const scope: AuditScope = rawScope === 'all' ? 'all' : 'mine'
            if (scope === 'all' && !actor.admin) {
              throw new RequestError(403, '查看全局审计日志需要管理员权限。')
            }
            const rows = scope === 'all' ? audit.recentAll(offset) : audit.forUser(actor.user, offset)
            const content = auditView(rows, scope, actor.admin, requestedPage)
            return sendHtml(response, layout('安全审计', content, actor, csrf, 'audit', notice))
          }
          case 'admin': {
            requireAdmin()
            const serverStats = store.stats()
            const liveMetrics = notifications.metrics()
            const uptimeSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
            const content = adminView(
              accounts.list(offset),
              accounts.registrationOpen(),
              requestedPage,
              csrf,
              serverStats,
              liveMetrics,
              uptimeSeconds
            )
            return sendHtml(response, layout('账号管理', content, actor, csrf, 'admin', notice))
          }
          default: throw new RequestError(404, '页面不存在。')
        }
      }

      if (request.method !== 'POST') throw new RequestError(405, '请求方式无效。')
      const action = query.get('action')
      const form = new URLSearchParams(await readBody(request, 32 * 1024, 'application/x-www-form-urlencoded'))
      const signIn = action === 'login' || action === 'register'
      const secret = signIn ? cookie(request, loginCookie) : token
      const csrf = form.get('csrf') ?? ''
      if (!secret || !/^[a-f0-9]{64}$/.test(csrf) || !timingSafeEqual(Buffer.from(csrf), Buffer.from(store.csrfToken(secret)))) {
        throw new RequestError(403, '表单已过期，请刷新页面后重试。')
      }
      const credentials = () => syncCredentialsSchema.parse({ username: form.get('username'), password: form.get('password') })
      if (signIn) {
        const rawUsername = form.get('username') ?? ''
        try {
          const { username, session } = await limiter.run(request, async () => {
            const { username, password } = credentials()
            const issued = action === 'register'
              ? await accounts.create(username, password, { session: browserSession })
              : await accounts.login(username, password, browserSession)
            return { username, session: issued }
          }, rawUsername)
          setCookie(sessionCookie, session.token, 86400)
          const account = accounts.findByUsername(username)
          recordAudit(
            account?.id ?? null,
            username,
            action === 'register' ? 'register' : 'login',
            action === 'register' ? '通过网页控制台注册' : '登录网页控制台'
          )
          logger?.info(action === 'register' ? 'web.register' : 'web.login', { username, ip })
        } catch (error) {
          if (action === 'login' && error instanceof RequestError && error.status === 401) {
            const trimmed = rawUsername.trim()
            const account = trimmed ? accounts.findByUsername(trimmed) : undefined
            recordAudit(
              account?.id ?? null,
              account?.username ?? (trimmed || '未知账号'),
              'login_failed',
              '网页控制台登录失败'
            )
            logger?.warn('web.login_failed', { username: trimmed || undefined, ip })
          }
          const { status, message } = publicError(error)
          const open = accounts.registrationOpen()
          return sendHtml(
            response,
            signInView(action === 'register' && open, open, csrf, {
              secure, error: message, username: rawUsername
            }),
            status,
            errorHeaders(error)
          )
        }
        setCookie(loginCookie, '', 0)
        response.writeHead(303, { Location: '?view=overview' }).end()
        return
      }

      const actor = authenticate()
      const signOut = (notice: Notice) => {
        setCookie(sessionCookie, '', 0)
        redirect(response, 'login', notice)
      }
      switch (action) {
        case 'logout':
          accounts.revoke(actor.user, actor.sessionId)
          notifications.wake(actor.user, actor.sessionId)
          recordAudit(actor.user, actor.username, 'logout', '退出网页控制台')
          return signOut('signedOut')
        case 'restore': {
          const from = positive(form.get('from'))
          const head = positive(form.get('head'))
          const restoredRevision = store.restore(actor.user, from, head)
          notifications.wake(actor.user)
          recordAudit(actor.user, actor.username, 'revision_restore', `从版本 ${from} 恢复为版本 ${restoredRevision}`)
          return redirect(response, 'history', 'restored')
        }
        case 'revoke': {
          const id = z.string().regex(/^[a-f0-9]{32}$/).parse(form.get('session'))
          accounts.revoke(actor.user, id)
          notifications.wake(actor.user, id)
          recordAudit(
            actor.user,
            actor.username,
            'session_revoke',
            id === actor.sessionId ? '撤销当前网页会话' : `撤销会话 ${id.slice(0, 8)}`
          )
          return id === actor.sessionId ? signOut('signedOut') : redirect(response, 'sessions', 'revoked')
        }
        case 'revoke-others': {
          const count = accounts.revokeOthers(actor.user, actor.sessionId)
          notifications.wake(actor.user)
          recordAudit(actor.user, actor.username, 'sessions_revoke_other', `撤销其余 ${count} 个会话`)
          return redirect(response, 'sessions', 'revokedOthers')
        }
        case 'password':
          await limiter.run(
            request,
            () => accounts.changePassword(
              actor.username,
              syncCredentialsSchema.shape.password.parse(form.get('current')),
              form.get('password') ?? '',
              authenticate
            ),
            actor.username
          )
          notifications.wake(actor.user)
          recordAudit(actor.user, actor.username, 'password_change', '修改账号密码并撤销全部会话')
          return signOut('password')
      }

      requireAdmin()
      const target = () => workspaceIdSchema.parse(form.get('user'))
      switch (action) {
        case 'registration': {
          const open = z.enum(['yes', 'no']).parse(form.get('open')) === 'yes'
          accounts.setRegistration(open)
          recordAudit(actor.user, actor.username, 'admin_registration_policy', open ? '开放公开注册' : '关闭公开注册')
          return redirect(response, 'admin', 'registration')
        }
        case 'create': {
          const { username, password } = credentials()
          await limiter.run(request, () => accounts.create(username, password, { authorize: requireAdmin }), username)
          recordAudit(actor.user, actor.username, 'admin_create_user', `创建账号 ${username}`)
          return redirect(response, 'admin', 'created')
        }
        case 'enable': case 'disable': {
          const workspaceId = target()
          const info = accounts.findByWorkspaceId(workspaceId)
          const disable = action === 'disable'
          notifications.wake(accounts.setDisabled(workspaceId, disable))
          recordAudit(
            actor.user,
            actor.username,
            disable ? 'admin_disable_user' : 'admin_enable_user',
            `${disable ? '停用' : '启用'}账号 ${info?.username ?? workspaceId.slice(0, 8)}`
          )
          return redirect(response, 'admin', disable ? 'disabled' : 'enabled')
        }
        case 'revoke-all': {
          const workspaceId = target()
          const info = accounts.findByWorkspaceId(workspaceId)
          notifications.wake(accounts.revokeAll(workspaceId))
          recordAudit(
            actor.user,
            actor.username,
            'admin_revoke_all',
            `撤销账号 ${info?.username ?? workspaceId.slice(0, 8)} 的全部会话`
          )
          return redirect(response, 'admin', 'revokedAll')
        }
        case 'remove': {
          const workspaceId = target()
          const info = accounts.findByWorkspaceId(workspaceId)
          const confirmation = form.get('confirmation') ?? ''
          notifications.wake(accounts.remove(workspaceId, confirmation))
          recordAudit(actor.user, actor.username, 'admin_remove_user', `删除账号 ${info?.username ?? confirmation}`)
          return redirect(response, 'admin', 'removed')
        }
        case 'reset': {
          const workspaceId = target()
          const info = accounts.findByWorkspaceId(workspaceId)
          const user = await limiter.run(
            request,
            () => accounts.resetManagedPassword(workspaceId, form.get('password') ?? '', requireAdmin),
            info?.username
          )
          notifications.wake(user)
          recordAudit(
            actor.user,
            actor.username,
            'admin_reset_password',
            `重置账号 ${info?.username ?? workspaceId.slice(0, 8)} 密码`
          )
          return redirect(response, 'admin', 'password')
        }
        case 'prune': {
          const pruned = store.prune({ receiptMaxAgeMs: RECEIPT_PRUNE_AGE_MS })
          recordAudit(
            actor.user,
            actor.username,
            'maintenance_prune',
            `清理过期会话 ${pruned.expiredSessions}、回执 ${pruned.expiredReceipts}、历史版本 ${pruned.prunedRevisions}、审计日志 ${pruned.prunedAuditLogs}`
          )
          logger?.info('web.maintenance_prune', { actor: actor.username, ...pruned })
          return redirect(response, 'admin', 'pruned')
        }
        default: throw new RequestError(404, '操作不存在。')
      }
    } catch (error) {
      if (response.destroyed || response.headersSent) throw error
      if (error instanceof RequestError || error instanceof z.ZodError) {
        if (!request.complete) response.setHeader('Connection', 'close')
        const { status, message } = publicError(error)
        return sendHtml(response, errorView(message), status, errorHeaders(error))
      }
      throw error
    }
  }
}
