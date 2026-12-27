import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { createSyncServer } from '../server/service'
import { createWorkspace } from '../src/shared/defaults'

let service: ReturnType<typeof createSyncServer>, directory: string, endpoint: string
const password = 'fixture-account-password'
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'postern-web-'))
  service = createSyncServer(directory)
  service.server.listen(0, '127.0.0.1')
  await once(service.server, 'listening')
  endpoint = `http://127.0.0.1:${(service.server.address() as AddressInfo).port}`
})
afterEach(async () => {
  const closed = once(service.server, 'close')
  service.close()
  await closed
  service.store.close()
  await rm(directory, { recursive: true, force: true })
})

function api(path: string, body: unknown, token?: string, device?: string) {
  return fetch(endpoint + path, { method: 'POST', body: JSON.stringify(body), headers: {
    'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...(device && { 'X-Postern-Device': device })
  } })
}
async function deviceLogin(username: string, label: string, action = 'login') {
  const response = await api('/v1/' + action, { username, password }, undefined, label)
  expect(response.status).toBe(action === 'register' ? 201 : 200)
  const session = await response.json()
  expect(session).toMatchObject({ protocol: 2, workspaceId: expect.stringMatching(/^[a-f0-9]{32}$/) })
  return session.token as string
}
function browser() {
  const jar = new Map<string, string>()
  let csrf = ''
  async function request(query: string, form?: Record<string, string>) {
    const response = await fetch(endpoint + '/?' + query, { method: form ? 'POST' : 'GET', redirect: 'manual',
      headers: { Cookie: [...jar].map(([key, value]) => key + '=' + value).join('; ') },
      body: form && new URLSearchParams({ csrf, ...form }) })
    for (const entry of response.headers.getSetCookie()) {
      const [key, value] = entry.split(';')[0].split('=')
      if (value) jar.set(key, value); else jar.delete(key)
    }
    const text = await response.text()
    const field = text.match(/name="csrf" value="([0-9a-f]{64})"/)
    if (field) csrf = field[1]
    return { response, status: response.status, text }
  }
  return { jar, get: (view = 'overview') => request('view=' + view),
    post: (action: string, form: Record<string, string> = {}) => request('action=' + action, form),
    async login(username: string, register = false) {
      await request('view=' + (register ? 'register' : 'login'))
      const login = await request('action=' + (register ? 'register' : 'login'), { username, password })
      expect(login.status).toBe(303)
      return request('view=overview')
    }
  }
}

it('binds management forms to a browser session and keeps desktop and web credentials separate', async () => {
  const web = browser()
  const landing = await web.get()
  expect(landing.text).toContain('登录控制台')
  expect(landing.response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  expect(landing.response.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/)
  expect((await fetch(endpoint + '/?asset=console.css')).headers.get('content-type')).toMatch(/text\/css/)
  expect((await web.post('register', { username: 'alice', password, csrf: '' })).status).toBe(403)
  await web.login('alice', true)
  const token = await deviceLogin('alice', 'Laptop <A>')
  const sessions = await web.get('sessions')
  expect(sessions.text).toContain('Laptop &lt;A&gt;')
  expect(sessions.text).toContain('当前会话')
  expect(sessions.text.match(/action="\?action=revoke"/g)).toHaveLength(1)
  expect(sessions.text).toContain('action="?action=logout"')
  for (const secret of [password, token, web.jar.get('postern_session')!]) expect(sessions.text).not.toContain(secret)
  expect((await web.get('admin')).status).toBe(403)
  expect((await web.post('registration', { open: 'no' })).status).toBe(403)
  expect((await web.post('password', { current: password, password, csrf: '' })).status).toBe(403)
  expect((await api('/v2/pull', { revision: 0 }, web.jar.get('postern_session'))).status).toBe(401)
  const other = browser()
  other.jar.set('postern_session', token)
  expect((await other.get('sessions')).text).toContain('登录控制台')
  await other.login('bob', true)
  const id = sessions.text.match(/Laptop &lt;A&gt;[\s\S]*?name="session" value="(\w+)"/)![1]
  expect((await other.post('revoke', { session: id })).status).toBe(404)
  const started = once(service.server, 'request')
  const watching = api('/v2/changes', { revision: 0 }, token)
  await started
  expect((await web.post('revoke', { session: id })).status).toBe(303)
  expect((await watching).status).toBe(401)
  expect((await web.get('sessions')).text).not.toContain('Laptop')
})

it('enforces the console registration policy, suspension and credential resets on web and desktop sessions', async () => {
  await service.store.accounts.create('operator', password, { admin: true })
  const admin = browser(), user = browser()
  await admin.login('operator')
  await user.get('register')
  expect((await admin.post('registration', { open: 'no' })).status).toBe(303)
  expect(await (await fetch(endpoint + '/v2/info')).json()).toMatchObject({ registrationOpen: false })
  expect((await user.post('register', { username: 'alice', password })).status).toBe(403)
  expect((await api('/v1/register', { username: 'alice', password })).status).toBe(403)
  expect((await admin.post('create', { username: 'alice', password })).status).toBe(303)
  expect((await admin.post('create', { username: 'alice', password })).status).toBe(409)
  const index = await admin.get('admin')
  expect(index.text).toContain('服务状态')
  expect(index.text).toContain('action="?action=prune"')
  expect(index.text).toContain('action="?action=registration"')
  const target = { user: index.text.match(/管理 alice[\s\S]*?name="user" value="([a-f0-9]{32})"/)![1] }
  const operator = service.store.accounts.list(0).find(row => row.admin)!
  expect((await admin.post('disable', { user: operator.id })).status).toBe(403)
  await user.login('alice')
  const first = await deviceLogin('alice', 'A')
  await admin.post('disable', target)
  expect((await api('/v2/pull', { revision: 0 }, first)).status).toBe(401)
  expect((await api('/v1/login', { username: 'alice', password })).status).toBe(401)
  expect((await user.get()).text).toContain('登录控制台')
  await admin.post('enable', target)
  const second = await deviceLogin('alice', 'B')
  expect((await api('/v2/pull', { revision: 0 }, first)).status).toBe(401)
  expect((await admin.post('revoke-all', target)).status).toBe(303)
  expect((await api('/v2/pull', { revision: 0 }, second)).status).toBe(401)
  await user.login('alice')
  const replacement = password + '-new'
  expect((await admin.post('reset', { ...target, password: replacement })).status).toBe(303)
  expect((await user.post('restore', { from: '1', head: '2' })).status).toBe(401)
  expect((await api('/v1/login', { username: 'alice', password })).status).toBe(401)
  await user.get()
  expect((await user.post('login', { username: 'alice', password: replacement })).status).toBe(303)
  await user.get()
  expect((await user.post('password', { current: password, password })).status).toBe(401)
  expect((await user.post('password', { current: replacement, password })).status).toBe(303)
  expect(user.jar.has('postern_session')).toBe(false)
  const last = await deviceLogin('alice', 'A')
  expect((await admin.post('remove', { ...target, confirmation: 'bob' })).status).toBe(400)
  expect((await admin.post('remove', { ...target, confirmation: 'alice' })).status).toBe(303)
  expect((await api('/v2/pull', { revision: 0 }, last)).status).toBe(401)
  await admin.post('create', { username: 'alice', password })
  expect((await admin.post('disable', target)).status).toBe(404)
  expect((await admin.post('registration', { open: 'yes' })).status).toBe(303)
  await browser().login('bob', true)
})

it('restores only the signed-in workspace as a new revision and immediately wakes clients for read-only pull', async () => {
  const device = await deviceLogin('alice', 'Laptop', 'register')
  const workspace = createWorkspace()
  const first = { settings: workspace.settings, hosts: [], snippets: [], identities: [], knownHosts: {},
    cloud: { endpoint: '', username: '', password: 'sync-history-secret', lastBackup: '' } }
  const push = (baseRevision: number | null, document: typeof first, id: string) => api('/v2/push', { baseRevision, document, requestId: id.repeat(64) }, device)
  expect((await push(null, first, '1')).status).toBe(200)
  const second = structuredClone(first)
  second.settings.fontSize++
  await push(1, second, '2')
  const web = browser(), other = browser()
  await web.login('alice')
  await other.login('bob', true)
  expect((await other.post('restore', { from: '1', head: '2', user: '1' })).status).toBe(409)
  const history = await web.get('history')
  expect(history.text).toContain('view=restore&amp;from=1&amp;head=2')
  expect(history.text).not.toContain(first.cloud.password)
  expect((await web.get('restore&from=1&head=2')).text).toContain('确认恢复')
  const started = once(service.server, 'request')
  const watching = api('/v2/changes', { revision: 2 }, device)
  await started
  expect((await web.post('restore', { from: '1', head: '2' })).status).toBe(303)
  expect(await (await watching).json()).toEqual({ revision: 3 })
  expect((await web.post('restore', { from: '1', head: '2' })).status).toBe(409)
  expect(await (await api('/v2/pull', { revision: 2 }, device)).json()).toEqual({ revision: 3, document: first, conflicts: [] })
  expect((await api('/v2/pull', { revision: 3 }, device)).status).toBe(204)
  expect((await api('/v2/pull', { revision: 4 }, device)).status).toBe(409)
  expect((await (await push(1, second, '2')).json()).revision).toBe(2)
  expect((await web.get('history')).text).toContain('网页恢复 · 版本 1')
})

it('streams successive heads to desktop and web, scopes by account and ends revoked sessions', async () => {
  const alice = await deviceLogin('alice', 'A', 'register'), bob = await deviceLogin('bob', 'B', 'register')
  const web = browser()
  const overview = await web.login('alice')
  expect(overview.text).toContain('data-live-revision="0"')
  expect((await web.get('sessions')).text).not.toContain('src="?asset=live.js"')
  const cookie = 'postern_session=' + web.jar.get('postern_session')
  expect((await fetch(endpoint + '/v2/events', { headers: { Cookie: cookie } })).status).toBe(401)
  expect((await fetch(endpoint + '/?events=1', { headers: { Authorization: 'Bearer ' + alice } })).status).toBe(401)

  async function open(path: string, headers: Record<string, string>) {
    const res = await fetch(endpoint + path, { headers })
    expect(res.headers.get('Content-Type')).toContain('text/event-stream')
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    return async () => {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) return null
        buffer += value
      }
      const end = buffer.indexOf('\n\n')
      const data = JSON.parse(buffer.slice('data: '.length, end))
      buffer = buffer.slice(end + 2)
      return data
    }
  }
  const desktopEvent = await open('/v2/events', { Authorization: 'Bearer ' + alice })
  const webEvent = await open('/?events=1', { Cookie: cookie })
  const expectHead = async (revision: number) => {
    expect(await Promise.all([desktopEvent(), webEvent()])).toEqual([{ revision }, { revision }])
  }
  await expectHead(0)
  const doc = { settings: createWorkspace().settings, hosts: [], snippets: [], identities: [], knownHosts: {},
    cloud: { endpoint: '', username: '', password: 'ssh-test-secret', lastBackup: '' } }
  await api('/v1/sync', { baseRevision: null, document: doc }, bob)
  doc.settings.fontSize++
  await api('/v2/push', { baseRevision: null, document: doc, requestId: 'a'.repeat(64) }, alice)
  await expectHead(1)
  await api('/v1/sync', { baseRevision: 1, document: doc }, alice) // no-op
  doc.settings.fontSize++
  await api('/v1/sync', { baseRevision: 1, document: doc }, alice)
  await expectHead(2)
  expect((await web.post('restore', { from: '1', head: '2' })).status).toBe(303)
  await expectHead(3)
  await api('/v2/logout', {}, alice)
  expect(await desktopEvent()).toEqual({ revoked: true })
  expect(await desktopEvent()).toBeNull()
  await web.post('logout')
  expect(await webEvent()).toEqual({ revoked: true })
  expect(await webEvent()).toBeNull()
})
