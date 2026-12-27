import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { createCipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { SyncStore } from '../server/store'
import { createSyncServer } from '../server/service'
import { createWorkspace } from '../src/shared/defaults'
import type { SyncDocument, SyncResult } from '../src/shared/sync'

const password = 'sample-account-password'
const secret = 'sample-private-ssh-password'
function document(): SyncDocument {
  return {
    settings: createWorkspace().settings, hosts: [], snippets: [], identities: [],
    knownHosts: {}, cloud: { endpoint: '', username: '', password: '', lastBackup: '' }
  }
}

describe('authenticated sync service', () => {
  let directory: string, url: string, token: string
  let service: ReturnType<typeof createSyncServer> | undefined

  async function start() {
    const current = createSyncServer(directory)
    service = current
    await new Promise<void>(resolve => current.server.listen(0, '127.0.0.1', resolve))
    const address = current.server.address()
    if (!address || typeof address === 'string') throw new Error('missing listener')
    url = 'http://127.0.0.1:' + address.port
  }
  async function stop() {
    if (!service) return
    const current = service
    await new Promise<void>(resolve => { current.server.once('close', resolve); current.close() })
    current.store.close()
    service = undefined
  }
  function post(path: string, data: unknown, bearer?: string) {
    return fetch(url + '/v1/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer && { Authorization: 'Bearer ' + bearer }) }, body: JSON.stringify(data) })
  }
  async function login(username: string) {
    const response = await post('login', { username, password })
    expect(response.status).toBe(200)
    return (await response.json()).token as string
  }
  async function sync(baseRevision: number | null, document: SyncDocument, requestId?: string, bearer = token): Promise<SyncResult> {
    const result = await post('sync', { baseRevision, document, requestId }, bearer)
    expect(result.status).toBe(200)
    return result.json()
  }
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'myssh-service-'))
    await start()
    await service!.store.accounts.create('alice', password)
    token = await login('alice')
  })
  afterEach(async () => { await stop(); rmSync(directory, { recursive: true, force: true }) })

  it('returns a readable 401 to revoked devices even when the pull body arrives after the headers', async () => {
    await post('logout', {}, token)
    let consumed = false
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const query = request(url + '/v2/pull', { method:'POST',
        headers: { 'Content-Type':'application/json', Authorization:'Bearer ' + token } }, response => {
        response.on('end', () => resolve(response.statusCode))
        response.resume()
      })
      query.on('error', reject)
      service!.server.prependOnceListener('request', (incoming, response) => {
        response.once('finish', () => { consumed = incoming.complete })
        setImmediate(() => query.end('{"revision":1}'))
      })
      query.flushHeaders()
    })
    expect(status).toBe(401)
    expect(consumed).toBe(true)
  })

  it('rejects stale encrypted writes, plaintext downgrades and plaintext restores', async () => {
    await sync(null, document())
    const encrypted = { ...document(), vault: 'a'.repeat(80) }
    expect((await sync(1, encrypted)).revision).toBe(2)
    expect((await post('sync', { baseRevision: 1, document: encrypted }, token)).status).toBe(409)
    expect((await post('sync', { baseRevision: 2, document: document() }, token)).status).toBe(409)
    expect(() => service!.store.restore(1, 1, 2)).toThrow(/加密/)
  })

  it('answers unauthenticated health probes without returning sync data', async () => {
    const response = await fetch(url + '/healthz')
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect((await fetch(url + '/v1/sync')).status).toBe(405)
  })

  it('grants a session only to the winner of concurrent registrations for the same username', async () => {
    const credentials = [{ username: ' bob ', password }, { username: 'bob', password: 'another-account-password' }]
    const results = await Promise.all(credentials.map(account => post('register', account)))
    expect(results.map(result => result.status).sort()).toEqual([201, 409])
    const winner = results.findIndex(result => result.status === 201)
    const { token: registeredToken } = await results[winner].json()
    expect(registeredToken).toMatch(/^[0-9a-f]{64}$/)
    const local = document()
    local.settings.fontSize = 18
    await sync(null, local, undefined, registeredToken)
    expect((await post('login', credentials[1 - winner])).status).toBe(401)
    const loginResult = await post('login', credentials[winner])
    expect(loginResult.status).toBe(200)
    expect((await sync(1, local, undefined, (await loginResult.json()).token)).revision).toBe(1)
  })

  it('validates registration credentials and shares the login rate limit', async () => {
    const account = { username: 'bob', password }
    for (const invalid of [{ ...account, username: ' ' }, { ...account, username: 'a\u0000b' }, { ...account, password: 'short' }, { ...account, password: 'x'.repeat(1025) }]) {
      expect((await post('register', invalid)).status).toBe(400)
    }
    expect((await post('login', account)).status).toBe(401)
    for (let attempt = 0; attempt < 30; attempt++) await post('register', {})
    expect((await post('register', account)).status).toBe(429)
    expect((await post('login', { username: 'alice', password })).status).toBe(429)
  })

  it('rejects invalid credentials, isolates accounts and revokes logout tokens', async () => {
    expect((await post('login', { username: 'alice', password: 'incorrect' })).status).toBe(401)
    expect((await post('sync', { baseRevision: null, document: document() })).status).toBe(401)
    const local = document()
    local.cloud.password = secret
    expect((await sync(null, local)).revision).toBe(1)
    await service!.store.accounts.create('bob', password)
    const bob = await login('bob')
    expect((await post('sync', { baseRevision: 1, document: document() }, bob)).status).toBe(409)
    expect((await sync(null, document(), undefined, bob)).document.cloud.password).toBe('')
    expect((await post('logout', {}, token)).status).toBe(204)
    expect((await post('sync', {}, token)).status).toBe(401)
  })

  it('keeps full configuration encrypted through restart, refuses a missing key', async () => {
    const local = document()
    local.cloud.password = secret
    local.snippets.push({ id: 'hello', command: 'sample-sensitive-command', name: 'Example', group: '' })
    const result = await sync(null, local)
    for (const name of readdirSync(directory).filter(name => name.startsWith('sync.sqlite'))) {
      const bytes = readFileSync(join(directory, name))
      for (const sensitive of [secret, local.snippets[0].command, password, token]) expect(bytes.includes(sensitive)).toBe(false)
    }
    await stop()
    await start()
    expect(await sync(result.revision, local)).toEqual(result)
    await stop()
    renameSync(join(directory, 'server.key'), join(directory, 'saved-key'))
    expect(() => createSyncServer(directory)).toThrow(/server.key/)
  })

  it('rejects malformed inputs without exposing values or changing the stored revision', async () => {
    const initial = await sync(null, document())
    const invalid = { ...initial.document, unexpectedSecret: secret }
    const bad = await post('sync', { baseRevision: initial.revision, document: invalid }, token)
    expect(bad.status).toBe(400)
    expect(await bad.text()).not.toContain(secret)
    const response = await fetch(url + '/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(9000) })
    expect(response.status).toBe(413)
    expect(await sync(initial.revision, initial.document)).toEqual(initial)
  })

  it('merges concurrent changes atomically and keeps no-op polling live', async () => {
    const initial = await sync(null, document())
    const polling = '1'.repeat(64)
    expect((await sync(initial.revision, initial.document, polling)).revision).toBe(initial.revision)
    const left = structuredClone(initial.document), right = structuredClone(initial.document)
    left.settings.fontSize = 16
    right.settings.cursorStyle = 'block'
    const writes = await Promise.all([sync(1, left), sync(1, right)])
    expect(writes.map(row => row.revision).sort()).toEqual([2, 3])
    const updated = await sync(initial.revision, initial.document, polling)
    expect(updated.revision).toBe(3)
    expect(updated.document.settings).toMatchObject({ fontSize: 16, cursorStyle: 'block' })
    expect((await post('sync', { baseRevision: 99, document: left }, token)).status).toBe(409)
  })

  it('notifies only watchers of a changed account, and returns just the head revision', async () => {
    expect((await post('changes', { revision: 0 })).status).toBe(401)
    expect((await post('changes', { revision: -1 }, token)).status).toBe(400)
    const initial = await sync(null, document())
    await service!.store.accounts.create('bob', password)
    const bob = await login('bob')
    const watching = new Promise<void>(resolve => service!.server.once('request', () => resolve()))
    let answered = false
    const waiting = post('changes', { revision: initial.revision }, token).then(async response => {
      answered = true
      expect(response.status).toBe(200)
      return response.json()
    })
    await watching
    await sync(null, document(), undefined, bob)
    await sync(initial.revision, initial.document)
    expect(answered).toBe(false)
    initial.document.settings.fontSize = 19
    await sync(initial.revision, initial.document)
    expect(await waiting).toEqual({ revision: 2 })
    expect(await (await post('changes', { revision: 1 }, token)).json()).toEqual({ revision: 2 })
    expect(await (await post('changes', { revision: 0 }, bob)).json()).toEqual({ revision: 1 })
  })

  it('revokes a waiting notification on logout', async () => {
    const watching = new Promise<void>(resolve => service!.server.once('request', () => resolve()))
    const waiting = post('changes', { revision: 0 }, token)
    await watching
    expect((await post('logout', {}, token)).status).toBe(204)
    expect((await waiting).status).toBe(401)
  })

  it('recovers a lost first response without reviving a subsequently deleted snippet', async () => {
    const first = document()
    first.snippets.push({ id: 'r', command: 'date', name: 'Now', group: '' })
    const requestId = '2'.repeat(64)
    const initial = await sync(null, first, requestId)
    expect((await sync(initial.revision, document())).document.snippets).toEqual([])
    expect(await sync(null, first, requestId)).toEqual(initial)
    expect((await sync(initial.revision, first)).document.snippets).toEqual([])
    expect((await post('sync', { baseRevision: null, document: document(), requestId }, token)).status).toBe(409)
  })

  it('replays a legacy request with its original receipt before upgrading to current settings', async () => {
    const requestId = '3'.repeat(64)
    const legacy = {
      settings: { terminalTheme: 'ink', fontSize: 17, cursorStyle: 'bar', keepaliveInterval: 30, confirmClose: true },
      hosts: [], identities: [], snippets: [{ id: 'legacy', name: 'Legacy', command: 'pwd', group: '' }],
      knownHosts: {}, cloud: { endpoint: '', username: '', lastBackup: '', password: '' }
    }
    const replay = { baseRevision: null, document: legacy, requestId }
    expect((await post('sync', { baseRevision: null, document: legacy }, token)).status).toBe(400)
    // Model a revision and receipt already committed by the five-setting build.
    const key = readFileSync(join(directory, 'server.key'))
    const seal = (object: unknown, context: string) => {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(context))
      return Buffer.concat([nonce, cipher.update(JSON.stringify(object)), cipher.final(), cipher.getAuthTag()])
    }
    const db = new DatabaseSync(join(directory, 'sync.sqlite'))
    try {
      db.prepare('INSERT INTO revisions VALUES (1, 1, ?)').run(seal(legacy, 'revision:1:1'))
      const digest = createHmac('sha256', key).update(JSON.stringify([null, legacy])).digest()
      db.prepare('INSERT INTO receipts VALUES (1, ?, ?, 1, ?)').run(requestId, digest, seal([], 'receipt:1:' + requestId))
    } finally { db.close() }
    const first = await post('sync', replay, token)
    expect(first.status).toBe(200)
    const original = await first.json() as SyncResult
    expect(original.document.settings).toEqual({ ...createWorkspace().settings, ...legacy.settings })
    await sync(original.revision, document())
    expect(await (await post('sync', replay, token)).json()).toEqual(original)
    expect((await sync(original.revision, original.document)).document.snippets).toEqual([])
  })
})

it('migrates pre-console accounts, session hashes and encrypted revisions in place', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'postern-legacy-db-'))
  const key = randomBytes(32), salt = randomBytes(16), token = randomBytes(32).toString('hex')
  writeFileSync(join(directory, 'server.key'), key, { mode: 0o600 })
  const old = new DatabaseSync(join(directory, 'sync.sqlite'))
  try {
    old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL);
      CREATE TABLE sessions (hash BLOB PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
      CREATE TABLE revisions (user INTEGER NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(user, revision));`)
    const hash = scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
    old.prepare('INSERT INTO users VALUES (42, ?, ?, ?)').run('legacy', salt, hash)
    old.prepare('INSERT INTO sessions VALUES (?, 42, ?)').run(createHash('sha256').update(token).digest(), Date.now() + 60000)
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from('revision:42:1'))
    old.prepare('INSERT INTO revisions VALUES (42, 1, ?)').run(Buffer.concat([nonce, cipher.update(JSON.stringify(document())), cipher.final(), cipher.getAuthTag()]))
  } finally { old.close() }
  const store = new SyncStore(directory)
  try {
    expect(store.accounts.authenticate(token, 'desktop')).toMatchObject({ user: 42, admin: false, label: '旧版客户端' })
    expect(store.history(42, 0)).toEqual([{ revision: 1, created: null, source: null }])
    expect(store.pull(42, 0)?.document).toEqual(document())
    const session = await store.accounts.login('legacy', password, { kind: 'web', label: '网页控制台' })
    expect(session.workspaceId).toMatch(/^[a-f0-9]{32}$/)
    expect(store.accounts.authenticate(session.token, 'web').user).toBe(42)
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
})
