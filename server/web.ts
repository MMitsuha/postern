import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { z } from 'zod'
import { syncCredentialsSchema } from '../src/shared/sync-auth'
import { workspaceIdSchema } from '../src/shared/sync-protocol'
import { pageSize, type Actor } from './accounts'
import { RequestError } from './database'
import { AccountLimiter, publicError, readBody } from './http'
import type { SyncNotifications } from './notifications'
import type { SyncStore } from './store'
import { adminView, historyView, layout, notices, overviewView, restoreView, sessionView, signInView, type Notice } from './views'
import styles from './console.css?raw'
import liveScript from './console-live.js?raw'

const sessionCookie = 'postern_session', loginCookie = 'postern_login'
const browser = { kind: 'web', label: '网页控制台' } as const

function cookie(request: IncomingMessage, name: string) {
  const value = (request.headers.cookie ?? '').split(';').map(pair => pair.trim()).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1)
  return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined
}
function positive(value: string | null) {
  return z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(value)
}
function html(response: ServerResponse, body: string, status = 200) {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(body)
}
function redirect(response: ServerResponse, view: string, notice: Notice) {
  response.writeHead(303, { Location: `?view=${view}&notice=${notice}` }).end()
}

export function createWebConsole(store: SyncStore, limiter: AccountLimiter, notifications: SyncNotifications, secureCookies: boolean) {
  const { accounts } = store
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
    const secure = secureCookies || !!(request.socket as TLSSocket).encrypted || request.headers['x-forwarded-proto'] === 'https'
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
        return html(response, signInView(view === 'register', open, store.csrfToken(challenge), { notice, secure }))
      }
      const csrf = store.csrfToken(token!)
      const requestedPage = positive(query.get('page') ?? '1')
      const offset = (requestedPage - 1) * pageSize
      if (!Number.isSafeInteger(offset)) throw new RequestError(400, '页码无效。')
      switch (view) {
        case 'overview': case 'login': case 'register': {
          const [latest] = store.history(actor.user, 0)
          const content = overviewView(latest?.revision ?? 0, accounts.countSessions(actor.user), latest)
          return html(response, layout('工作区概览', content, actor, csrf, 'overview', notice, latest?.revision ?? 0))
        }
        case 'sessions': {
          const content = sessionView(actor, accounts.sessions(actor.user, offset), requestedPage, csrf)
          return html(response, layout('设备与会话', content, actor, csrf, 'sessions', notice))
        }
        case 'history': {
          const head = store.revision(actor.user)
          const content = historyView(store.history(actor.user, offset), head, requestedPage)
          return html(response, layout('版本历史', content, actor, csrf, 'history', notice, head))
        }
        case 'restore': {
          const content = restoreView(positive(query.get('from')), positive(query.get('head')), csrf)
          return html(response, layout('恢复历史版本', content, actor, csrf, 'history'))
        }
        case 'admin': {
          requireAdmin()
          const content = adminView(accounts.list(offset), accounts.registrationOpen(), requestedPage, csrf)
          return html(response, layout('账号管理', content, actor, csrf, 'admin', notice))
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
      try {
        const session = await limiter.run(request, async () => {
          const { username, password } = credentials()
          return action === 'register' ? accounts.create(username, password, { session: browser }) : accounts.login(username, password, browser)
        })
        setCookie(sessionCookie, session.token, 86400)
      } catch (error) {
        const { status, message } = publicError(error)
        const open = accounts.registrationOpen()
        return html(response, signInView(action === 'register' && open, open, csrf, {
          secure, error: message, username: form.get('username') ?? ''
        }), status)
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
        return signOut('signedOut')
      case 'restore':
        store.restore(actor.user, positive(form.get('from')), positive(form.get('head')))
        notifications.wake(actor.user)
        return redirect(response, 'history', 'restored')
      case 'revoke': {
        const id = z.string().regex(/^[a-f0-9]{32}$/).parse(form.get('session'))
        accounts.revoke(actor.user, id)
        notifications.wake(actor.user, id)
        return id === actor.sessionId ? signOut('signedOut') : redirect(response, 'sessions', 'revoked')
      }
      case 'password':
        await limiter.run(request, () => accounts.changePassword(actor.username, syncCredentialsSchema.shape.password.parse(form.get('current')), form.get('password') ?? '', authenticate))
        notifications.wake(actor.user)
        return signOut('password')
    }
    requireAdmin()
    const target = () => workspaceIdSchema.parse(form.get('user'))
    switch (action) {
      case 'registration':
        accounts.setRegistration(z.enum(['yes', 'no']).parse(form.get('open')) === 'yes')
        return redirect(response, 'admin', 'registration')
      case 'create': {
        const { username, password } = credentials()
        await limiter.run(request, () => accounts.create(username, password, { authorize: requireAdmin }))
        return redirect(response, 'admin', 'created')
      }
      case 'enable': case 'disable': {
        notifications.wake(accounts.setDisabled(target(), action === 'disable'))
        return redirect(response, 'admin', action === 'disable' ? 'disabled' : 'enabled')
      }
      case 'revoke-all': {
        notifications.wake(accounts.revokeAll(target()))
        return redirect(response, 'admin', 'revokedAll')
      }
      case 'remove':
        notifications.wake(accounts.remove(target(), form.get('confirmation') ?? ''))
        return redirect(response, 'admin', 'removed')
      case 'reset': {
        const user = await limiter.run(request, () => accounts.resetManagedPassword(target(), form.get('password') ?? '', requireAdmin))
        notifications.wake(user)
        return redirect(response, 'admin', 'password')
      }
      default: throw new RequestError(404, '操作不存在。')
    }
  }
}
