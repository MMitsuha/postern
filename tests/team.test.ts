import { it, expect } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createSyncServer } from '../server/service'
import { TeamClient, TeamKeys } from '../electron/team-client'
import { Collaboration } from '../electron/collaboration'
import type { Store } from '../electron/store'
import type { SessionEvent } from '../src/shared/api'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema } from '../src/shared/schema'

const random = () => randomBytes(32).toString('hex')
it('binds encrypted team copies to sender, recipient and asset', () => {
  const a = new TeamKeys(random(), 'a'),
    b = new TeamKeys(random(), 'b'),
    c = new TeamKeys(random(), 'c')
  const wrapped = { sender: a.me, box: a.wrap(b.me, 'one', 'private') }
  expect(b.read(wrapped, 'one')).toBe('private')
  expect(() => c.read(wrapped, 'one')).toThrow()
  expect(() => b.read(wrapped, 'two')).toThrow()
})
async function until(check: () => boolean) {
  for (let i = 0; i < 70; i++) {
    if (check()) return
    await delay(50)
  }
  throw new Error('未收到协作消息。')
}
it('shares encrypted snapshots, enforces grants, hands off live input and revokes members', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'postern-team-'))
  const server = createSyncServer(dir)
  await new Promise<void>((resolve) => server.server.listen(0, '127.0.0.1', resolve))
  const address = server.server.address()
  if (!address || typeof address === 'string') throw Error('listener')
  const endpoint = 'http://127.0.0.1:' + address.port
  const sessions: Collaboration[] = []
  async function account(username: string) {
    const { token, workspaceId } = await server.store.accounts.create(username, random(), {
      session: { kind: 'desktop', label: username }
    })
    const key = random()
    const store = {
      teamSession: () => ({ endpoint, key, workspace: workspaceId, token }),
      workspace: createWorkspace(),
      secrets: {}
    } as unknown as Store
    const client = new TeamClient(store)
    await client.list()
    const received: SessionEvent[] = [],
      inputs: string[] = []
    const live = new Collaboration(
      store,
      (e) => received.push(e),
      (_, text) => inputs.push(text),
      () => true,
      () => true
    )
    sessions.push(live)
    return { client, store, live, received, inputs }
  }
  try {
    const a = await account('alpha'),
      b = await account('beta'),
      c = await account('gamma')
    const h = hostSchema.parse({
      id: 'web',
      name: 'Internal service',
      address: 'demo.test',
      port: 22,
      username: 'alice',
      identityId: 'key',
      group: 'dev',
      favorite: false,
      note: ''
    })
    a.store.workspace.hosts = [h]
    a.store.workspace.identities = [
      { id: 'key', kind: 'password', username: 'alice', name: 'test', createdAt: '', fingerprint: '', publicKey: '' }
    ]
    const password = random()
    a.store.secrets = { key: { password } }
    a.store.workspace.snippets = [{ id: 's', name: 'clock', command: 'date', group: '' }]
    const team = (await a.client.action({ op: 'create', name: 'demo' })).view!.id
    await expect(c.client.view(team)).rejects.toThrow()
    const published = (
      await a.client.action({ op: 'publish', team, revision: 1, source: 'web', kind: 'host', credential: true })
    ).view!
    const { id, asset } = published.items[0]
    const bob = b.client.keys.me
    await a.client.action({ op: 'add', team, revision: 2, username: 'beta', role: 'viewer' })
    const entry = (await b.client.view(team)).items[0]
    expect(entry.asset).toMatchObject({ address: h.address })
    expect(entry.available).toBe(false)
    expect((await b.client.resolve(team, id, asset)).secret).toBeUndefined()
    await expect(b.client.action({ op: 'remove', team, id, revision: 3 })).rejects.toThrow()
    await expect(b.client.request({ op: 'grant', team, revision: 3, key: bob, id, secret: null })).rejects.toThrow()
    await a.client.action({ op: 'allow', team, id, revision: 3, enabled: true, key: bob })
    expect((await b.client.resolve(team, id, asset)).secret?.password).toBe(password)
    await expect(b.client.resolve(team, id, { ...asset, name: 'different' })).rejects.toThrow()
    const raw = JSON.stringify(await b.client.wire(team))
    expect(raw).not.toContain(password)
    expect(raw).not.toContain(h.address)
    await a.client.action({ op: 'allow', team, id, revision: 4, enabled: false, key: bob })
    expect((await b.client.resolve(team, id, asset)).secret).toBeUndefined()
    await a.client.action({ op: 'publish', team, revision: 5, kind: 'snippet', source: 's', credential: false })
    await a.client.action({ op: 'add', team, revision: 6, username: 'gamma', role: 'editor' })
    expect((await c.client.view(team)).items).toHaveLength(2)
    const host = randomUUID(),
      guest = randomUUID()
    const room = (
      await a.live.action({ op: 'share', team, sessionId: host, revision: 7, guests: [bob], cols: 80, rows: 24 })
    ).view!.rooms[0].id
    await expect(c.client.request({ op: 'join', team, id: room })).rejects.toThrow()
    await b.live.join({ sessionId: guest, target: { kind: 'room', team, id: room }, cols: 80, rows: 24 })
    b.live.write(guest, 'ignored')
    a.live.output(host, 'hello')
    await until(() => b.received.some((e) => e.type === 'data' && e.data === 'hello'))
    expect(a.inputs).toEqual([])
    await a.live.action({ op: 'control', team, id: room, key: bob })
    await until(() => b.received.some((e) => e.type === 'access' && e.writable))
    b.live.write(guest, 'date')
    await until(() => a.inputs.includes('date'))
    expect(a.inputs).toEqual(['date'])
    const large = '文'.repeat(63999) + '🌏' + 'x'.repeat(70000)
    b.live.write(guest, large)
    b.live['links'].get(guest)!.socket!.terminate()
    await until(() => a.inputs.join('') === 'date' + large)
    expect(a.inputs.join('')).toBe('date' + large)
    await a.live.action({ op: 'control', team, id: room, key: null })
    await a.client.action({ op: 'member', team, revision: 7, key: bob, role: null })
    await until(() => b.received.some((e) => e.type === 'closed'))
    await expect(b.client.view(team)).rejects.toThrow()
    await expect(c.client.action({ op: 'delete', team, revision: 8 })).rejects.toThrow()
    await a.client.action({ op: 'allow', team, id, revision: 8, key: c.client.keys.me, enabled: true })
    a.store.secrets.key.password = 'new-fixture'
    const renamed = { ...asset, name: 'updated' }
    await a.client.action({ op: 'edit', team, id, asset: renamed, identity: 'key', revision: 9 })
    expect((await c.client.resolve(team, id, renamed)).secret?.password).toBe('new-fixture')
    await expect(c.client.action({ op: 'edit', team, id, asset, revision: 10 })).rejects.toThrow()
    await expect(a.client.action({ op: 'restore', team, version: 9, revision: 8 })).rejects.toThrow()
    await a.client.action({ op: 'restore', team, version: 9, revision: 10 })
    expect((await a.client.resolve(team, id, asset)).secret?.password).toBe(password)
    expect((await c.client.resolve(team, id, asset)).secret).toBeUndefined()
    expect((await a.client.view(team)).history?.[0].version).toBe(10)
    await a.client.action({ op: 'delete', team, revision: 11 })
    expect(await c.client.list()).toEqual([])
  } finally {
    for (const live of sessions) live.clear()
    await new Promise<void>((resolve) => {
      server.server.once('close', resolve)
      server.close()
    })
    server.store.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)
