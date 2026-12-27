import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSyncServer } from '../server/service'
import { registerContinuity } from '../electron/continuity-ipc'
import type { Store } from '../electron/store'
import type { SSHService } from '../electron/ssh'
import { deviceNotes, loadProjects, saveProjects, sendDeviceNote } from '../electron/continuity'
import { deviceItemSchema, hostRef, matchesHostRef, projectsSchema } from '../src/shared/continuity'
import { hostSchema } from '../src/shared/schema'

const host = hostSchema.parse({
  id: 'h', name: 'Dev', username: 'developer', address: 'sample.test', port: 22, identityId: 'private',
  favorite: false, group: '', note: 'only local'
})
const project = {
  name: '开发环境', id: randomUUID(), snippetIds: ['tail'],
  entries: [{ ...hostRef(host), cwd: '/srv/site', ports: [{ name: 'web', host: '127.0.0.1' as const, port: 5173, protocol: 'http' as const }] }]
}
const device = { kind: 'desktop', label: 'fixture' } as const
let app: ReturnType<typeof createSyncServer>
let folder: string
async function start() {
  app = createSyncServer(folder)
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw Error('No listener')
  return 'http://127.0.0.1:' + addr.port
}
async function setup() {
  folder = mkdtempSync(join(tmpdir(), 'postern-projects-'))
  const endpoint = await start()
  const { token, workspaceId: workspace } = await app.store.accounts.create('dev', 'test-only-password', { session: device })
  const source = { endpoint, workspace, token, key: randomBytes(32).toString('hex') }
  const phone = { ...source, token: (await app.store.accounts.login('dev', 'test-only-password', device)).token }
  const other = { ...source, token: (await app.store.accounts.create('other', 'test-only-password', { session: device })).token }
  return { source, phone, other }
}
afterEach(() => {
  vi.restoreAllMocks()
  app?.close()
  app?.store.close()
  if (folder) rmSync(folder, { recursive: true, force: true })
})
describe('encrypted continuity', () => {
  it('refuses to post an old draft after an account merge leaves the SSH session open', async () => {
    const { source } = await setup()
    const actions = new Map<string,(input:unknown)=>unknown>()
    registerContinuity((name,schema,action) => actions.set(name, data => action(schema.parse(data))),
      {teamSession:()=>source,workspace:{hosts:[host]}} as unknown as Store,
      {personalConnection:()=>true,describe:()=>host} as unknown as SSHService, () => true)
    await expect(actions.get('handoff:send')!({sessionId:'a',workspaceId:'b'.repeat(32),item:{kind:'command',text:'echo test'}}))
      .rejects.toThrow(/账号/)
    expect(await deviceNotes(source)).toEqual([])
  })
  it('only delivers explicit fields to the correct account, with expiry and device revocation', async () => {
    const { source, phone, other } = await setup()
    const expiry = await sendDeviceNote(source, host, { kind: 'file', path: '/srv/config', line: 25 })
    await sendDeviceNote(source, host, { kind: 'command', text: 'git status' })
    await sendDeviceNote(source, host, { kind: 'tmux', name: 'build' })
    const rows = await deviceNotes(phone)
    expect(rows.map(row => row.kind)).toEqual(['tmux', 'command', 'file'])
    expect(rows[2]).toMatchObject({ line: 25, expiresAt: expiry, ...hostRef(host) })
    expect(JSON.stringify(rows)).not.toMatch(/only local|private|identityId/)
    expect(matchesHostRef(host, rows[0])).toBe(true)
    expect(matchesHostRef({ ...host, username: 'other' }, rows[0])).toBe(false)
    expect(await deviceNotes(other)).toEqual([])
    expect(await deviceNotes({ ...phone, key: randomBytes(32).toString('hex') })).toEqual([])
    const raw = await fetch(phone.endpoint + '/v2/handoffs', { method: 'POST', body: '{"op":"list"}',
      headers: { authorization: 'Bearer ' + phone.token, 'content-type': 'application/json' } })
    expect(await raw.text()).not.toMatch(/git status|sample\.test|config/)
    const now = vi.spyOn(Date, 'now').mockReturnValue(expiry + 10000)
    expect(await deviceNotes(phone)).toEqual([])
    now.mockRestore()
    await sendDeviceNote(source, host, { kind: 'command', text: 'echo test' })
    app.store.accounts.revoke(1, app.store.accounts.authenticate(source.token, 'desktop').sessionId)
    expect(await deviceNotes(phone)).toEqual([])
    await expect(deviceNotes(source)).rejects.toThrow(/登录/)
  })

  it('persists encrypted projects across restarts, independently of the vault and with conflict checks', async () => {
    const { source, phone, other } = await setup()
    expect(await loadProjects(phone)).toEqual({ revision: 0, items: [] })
    expect(await saveProjects(source, 0, [project])).toBe(1)
    expect(await loadProjects(other)).toEqual({ revision: 0, items: [] })
    expect(await loadProjects(phone)).toEqual({ revision: 1, items: [project] })
    await expect(saveProjects(phone, 0, [])).rejects.toThrow(/版本|更新/)
    await expect(loadProjects({ ...source, key: randomBytes(32).toString('hex') })).rejects.toThrow(/损坏|口令/)
    expect(app.store.revision(1)).toBe(0)
    app.close()
    app.store.close()
    const endpoint = await start()
    expect(await loadProjects({ ...phone, endpoint })).toEqual({ revision: 1, items: [project] })
    expect(await saveProjects({ ...phone, endpoint }, 1, [])).toBe(2)
    expect(await loadProjects({ ...source, endpoint })).toEqual({ revision: 2, items: [] })
  })
})
it('rejects commands with control characters, invalid paths, credentials and non-loopback port data', () => {
  for (const item of [{ kind:'command', text:'ls\rwhoami' }, { kind:'command', text:'a\x1bb' },
    { kind:'file', path:'/etc/../log', line:1 }, { kind:'file', path:'/a', line:0 }, { kind:'tmux', name:'a b' }]) {
    expect(deviceItemSchema.safeParse(item).success).toBe(false)
  }
  const entry = project.entries[0]
  for (const change of [{ password:'x' }, { cwd:'../home' }, { ports:[{...entry.ports[0],host:'other.test'}] }]) {
    expect(projectsSchema.safeParse([{ ...project, entries:[{ ...entry, ...change }] }]).success).toBe(false)
  }
  expect(projectsSchema.safeParse([project, project]).success).toBe(false)
})
