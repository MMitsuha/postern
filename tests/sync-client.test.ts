import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../electron/store'
import { createWorkspace } from '../src/shared/defaults'

vi.mock('electron', () => ({
  app: {},
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => Buffer.from(value),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString() })
  }
}))

const login = { endpoint: 'http://127.0.0.1:8787', username: 'tester', password: 'login-only-fixture' }
const token = 'session-token-fixture-1234567890'
let dir: string
let store: Store
const request = vi.fn<typeof fetch>()
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'postern-sync-'))
  store = new Store(dir)
  await store.load()
  request.mockReset()
  vi.stubGlobal('fetch', request)
})
afterEach(async () => { store.stopAutoSync(); vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }) })

async function signIn() {
  request.mockResolvedValueOnce(Response.json({ token }))
  return store.syncLogin(login)
}

function deferred<Value = void>() {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>(done => { resolve = done })
  return { promise, resolve }
}

it.each(['public', 'sealed'])('replays the original %s legacy journal after restart and preserves newer edits', async placement => {
  await signIn()
  const file = join(dir, 'workspace.json')
  const disk = JSON.parse(await readFile(file, 'utf8'))
  const legacy = {
    settings: { terminalTheme: 'paper', fontSize: 15, cursorStyle: 'bar', keepaliveInterval: 30, confirmClose: true },
    hosts: [], identities: [], snippets: [], knownHosts: {},
    cloud: { endpoint: '', username: '', lastBackup: '', password: '' }
  }
  const sealed = JSON.parse(Buffer.from(disk.sealed, 'base64').toString())
  if (placement === 'public') disk.pendingPublicSync = legacy
  else sealed.pendingSync = legacy
  disk.sealed = Buffer.from(JSON.stringify(sealed)).toString('base64')
  disk.workspace.settings.fontSize = 15
  disk.workspace.settings.scrollback = 45000
  await writeFile(file, JSON.stringify(disk))
  const reloaded = new Store(dir)
  await reloaded.load()
  const id = createHash('sha256').update(JSON.stringify([disk.deviceId, login.endpoint, login.username, null, legacy])).digest('hex')
  request.mockImplementationOnce(async (_url, init) => {
    expect(JSON.parse(init!.body as string)).toEqual({ document: legacy, baseRevision: null, requestId: id })
    return Response.json({ revision: 1, conflicts: [], document: { ...legacy, settings: { ...store.workspace.settings, ...legacy.settings, cursorStyle: 'block' } } })
  })
  request.mockImplementationOnce(async (_url, init) => Response.json({ revision: 2, conflicts: [], document: JSON.parse(init!.body as string).document }))
  const result = await reloaded.syncRun()
  expect(result.workspace.settings).toMatchObject({ fontSize: 15, scrollback: 45000, cursorStyle: 'block' })
})

it('keeps credentials out of the renderer and persists merged secret material with its revision', async () => {
  await signIn()
  const pin = '[example.org]:22'
  request.mockImplementationOnce(async (_url, init) => {
    const { document, baseRevision } = JSON.parse(init!.body as string)
    expect(baseRevision).toBeNull()
    const identity = { id: 'credential', name: 'Login', kind: 'password', username: 'alice', fingerprint: '', publicKey: '', createdAt: '', secret: { password: 'ssh-only-fixture' } }
    document.identities.push(identity)
    document.knownHosts[pin] = 'SHA256:abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq'
    document.cloud = { endpoint: 'https://example.org/webdav/', username: 'alice', password: 'dav-only-fixture', lastBackup: '' }
    return Response.json({ document, revision: 3, conflicts: [] })
  })
  const result = await store.syncRun()
  expect(result.status.revision).toEqual(3)
  expect(result.workspace.identities[0].id).toEqual('credential')
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.secrets.credential.password).toEqual('ssh-only-fixture')
  expect(reloaded.credentials().password).toEqual('dav-only-fixture')
  expect(reloaded.syncStatus()).toEqual(result.status)
  for (const view of [JSON.stringify(result), await readFile(join(dir, 'workspace.json'), 'utf8')])
    for (const sensitive of [login.password, token, 'ssh-only-fixture', 'dav-only-fixture']) expect(view).not.toContain(sensitive)
})

it('encrypts the entire wire document, reopens it on another device and rejects wrong passphrases', async () => {
  const credentials = { ...login, passphrase: 'independent-vault-phrase' }
  const session = { token: 'a'.repeat(64), protocol: 2, workspaceId: 'b'.repeat(32), vault: true }
  let revision = 0, document: any
  request.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname
    const body = JSON.parse(String(init!.body))
    if (path.endsWith('/logout')) return new Response(null, { status: 204 })
    if (path.endsWith('/login')) return Response.json(session)
    if (path.endsWith('/pull') && body.revision === revision) return new Response(null, { status: 204 })
    if (path.endsWith('/push')) {
      if (body.baseRevision !== (revision || null)) return new Response(null, { status: 409 })
      document = body.document
      revision++
    }
    return Response.json({ revision, document, conflicts: [] })
  })
  await store.syncLogin(credentials)
  await store.createIdentity({ kind: 'password', name: 'secret-label', username: 'u', password: 'fixture-sensitive', keyType: 'ed25519' })
  await store.syncRun()
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/secret-label|fixture-sensitive|independent-vault-phrase/)
  expect(document.vault).toBeTruthy()
  const second = new Store(join(dir, 'second'))
  await second.load()
  await expect(second.syncLogin({ ...credentials, passphrase: 'wrong-passphrase' })).rejects.toThrow(/口令/)
  expect(second.syncStatus().loggedIn).toBe(false)
  await second.syncLogin(credentials)
  await second.syncRun()
  expect(second.secrets[second.workspace.identities[0].id].password).toBe('fixture-sensitive')
  const reloaded = new Store(dir)
  await reloaded.load()
  await reloaded.transaction(() => { reloaded.workspace.settings.fontSize = 21 })
  await second.transaction(() => { second.workspace.settings.lineHeight = 1.9 })
  await second.syncRun()
  await reloaded.syncRun()
  await second.syncRun()
  expect(second.workspace.settings).toMatchObject({ fontSize: 21, lineHeight: 1.9 })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/secret-label|fixture-sensitive|independent-vault-phrase/)
})

it('migrates a stale legacy device with a recovery copy and only retries ciphertext', async () => {
  await signIn()
  await store.transaction(() => { store.workspace.snippets.push({ id: 's', group: '', name: 'retired', command: 'fixture-old' }) })
  request.mockImplementationOnce(async (_url, init) => Response.json({ revision: 1, conflicts: [], document: JSON.parse(String(init!.body)).document }))
  await store.syncRun()
  const upgraded = new Store(dir)
  await upgraded.load(true)
  expect(upgraded.syncStatus().loggedIn).toBe(false)
  request.mockReset()
  const latest = { snippets: [], hosts: [], settings: createWorkspace().settings, identities: [], knownHosts: {}, cloud: { endpoint: '', username: '', password: '', lastBackup: '' } }
  request.mockResolvedValueOnce(Response.json({ ...v2Session, vault: true }))
    .mockResolvedValueOnce(Response.json({ revision: 2, conflicts: [], document: latest }))
  await upgraded.syncLogin({ ...login, passphrase: 'independent-vault-phrase' }, async () => 'separate')
  expect(upgraded.workspace.snippets).toEqual([])
  expect((await readdir(dir)).some(name => name.startsWith('workspace.json.before-switch-'))).toBe(true)
  await upgraded.transaction(() => { upgraded.workspace.snippets.push({ id: 'new', group: '', name: 'private', command: 'fixture-new' }) })
  request.mockResolvedValueOnce(new Response(null, { status: 204 })).mockRejectedValueOnce(new Error('lost acknowledgement'))
  await expect(upgraded.syncRun()).rejects.toThrow()
  const lost = String(request.mock.calls.at(-1)![1]!.body)
  expect(JSON.parse(lost).document.vault).toBeTruthy()
  expect(lost).not.toContain('fixture-new')
  const restarted = new Store(dir)
  await restarted.load(true)
  request.mockResolvedValueOnce(Response.json({ revision: 3, document: JSON.parse(lost).document, conflicts: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  await restarted.syncRun()
  expect(request.mock.calls.at(-2)![1]!.body).toBe(lost)
  expect(restarted.syncStatus().revision).toBe(3)
})

it('clears expired tokens on disk without discarding the prior revision', async () => {
  await signIn()
  request.mockImplementationOnce(async (_url, init) => Response.json({ document: JSON.parse(init!.body as string).document, revision: 2, conflicts: [] }))
  await store.syncRun()
  request.mockResolvedValueOnce(new Response('sensitive server error', { status: 401 }))
  await expect(store.syncRun()).rejects.toThrow('登录')
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.syncStatus()).toMatchObject({ loggedIn: false, revision: 2 })
})

it.each([['syncLogin', 'login', 200], ['syncRegister', 'register', 201]] as const)('uses HTTPS for %s and keeps the session token private', async (method, route, status) => {
  const endpoint = 'https://sync.example.org:8787/path'
  request.mockResolvedValueOnce(Response.json({ token }, { status }))
  const account = await store[method]({ ...login, endpoint: endpoint + '/' })
  expect(request).toHaveBeenCalledWith(endpoint + '/v1/' + route, expect.objectContaining({
    method: 'POST', redirect: 'error', body: JSON.stringify({ username: login.username, password: login.password })
  }))
  expect(account).toEqual({ endpoint, username: login.username, loggedIn: true, revision: null, lastSynced: '' })
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.syncStatus()).toEqual(account)
})

it.each(['http://sync.example.org:8787/path', 'http://localhost.example.org', 'ftp://example.org', 'not a URL', 'http://user:pass@example.org', 'http://example.org/?token=secret', 'https://example.org/#fragment'])('rejects unsafe sync URL %s before sending credentials', async endpoint => {
  await expect(store.syncLogin({ ...login, endpoint })).rejects.toThrow()
  await expect(store.syncRegister({ ...login, endpoint })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})

it('preserves the current account on a registration conflict and starts with a fresh revision on success', async () => {
  await signIn()
  request.mockImplementationOnce(async (_url, init) => Response.json({ revision: 4, document: JSON.parse(init!.body as string).document, conflicts: [] }))
  const current = await store.syncRun()
  request.mockResolvedValueOnce(new Response(null, { status: 409 }))
  await expect(store.syncRegister(login)).rejects.toThrow('用户名已存在')
  expect(store.syncStatus()).toEqual(current.status)
  request.mockResolvedValueOnce(Response.json({ token: 'replacement-token' }, { status: 201 }))
  expect(await store.syncRegister(login)).toMatchObject({ loggedIn: true, revision: null, lastSynced: '' })
})

it('preserves local changes queued while the merged document is in flight', async () => {
  await signIn()
  let observed!: () => void
  const started = new Promise<void>(resolve => { observed = resolve })
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    observed()
    await paused
    document.settings.cursorStyle = 'block'
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  const syncing = store.syncRun()
  await started
  await store.transaction(() => { store.workspace.settings.fontSize = 19 })
  release()
  await syncing
  expect(store.workspace.settings).toMatchObject({ fontSize: 19, cursorStyle: 'block' })
})

it('uploads edits saved during the first automatic sync and cancels the revision watch on logout', async () => {
  store.startAutoSync(vi.fn())
  const editing = deferred()
  const watching = deferred<AbortSignal>()
  const synced = deferred()
  const uploads: number[] = []
  request.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === '/v1/login') return Response.json({ token })
    if (path === '/v1/logout') return new Response(null, { status: 204 })
    if (path === '/v1/changes') {
      watching.resolve(init!.signal!)
      return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    const { document } = JSON.parse(init!.body as string)
    uploads.push(document.settings.fontSize)
    if (uploads.length === 1) { synced.resolve(); await editing.promise }
    return Response.json({ revision: uploads.length, conflicts: [], document })
  })
  await store.syncLogin(login)
  await synced.promise
  await store.transaction(() => { store.workspace.settings.fontSize = 19 })
  await store.transaction(() => { store.workspace.settings.fontSize = 20 })
  editing.resolve()
  const signal = await watching.promise
  expect(uploads).toEqual([14, 20])
  expect(store.syncStatus().revision).toBe(2)
  await store.syncLogout()
  expect(signal.aborted).toBe(true)
  await store.transaction(() => { store.workspace.settings.fontSize = 21 })
  expect(uploads).toHaveLength(2)
})

it('discards an old response that arrives after switching accounts', async () => {
  await signIn()
  const sent = deferred()
  const ack = deferred()
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    document.settings.fontSize = 21
    sent.resolve()
    await ack.promise
    return Response.json({ revision: 5, conflicts: [], document })
  })
  const original = store.syncRun()
  await sent.promise
  request.mockResolvedValueOnce(Response.json({ token: 'other-session' }))
  await store.syncLogin({ ...login, username: 'other' })
  ack.resolve()
  await expect(original).rejects.toThrow('会话')
  expect(store.syncStatus()).toMatchObject({ username: 'other', revision: null, loggedIn: true })
  expect(store.workspace.settings.fontSize).not.toBe(21)
})

it('publishes an edit even when automatic sync joins an older manual request', async () => {
  await signIn()
  const idle = deferred(), manualStarted = deferred(), release = deferred(), published = deferred()
  const uploads: number[] = []
  const run = vi.spyOn(store, 'syncRun')
  request.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/changes')) {
      idle.resolve()
      return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    const { document } = JSON.parse(init!.body as string)
    uploads.push(document.settings.fontSize)
    if (uploads.length === 2) { manualStarted.resolve(); await release.promise }
    return Response.json({ revision: document.settings.fontSize === 20 ? 2 : 1, conflicts: [], document })
  })
  store.startAutoSync(event => { if (event.status.revision === 2) published.resolve() })
  await idle.promise
  const manual = store.syncRun()
  await manualStarted.promise
  await store.transaction(() => { store.workspace.settings.fontSize = 20 })
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
  release.resolve()
  await manual
  await published.promise
  expect(uploads).toEqual([14, 14, 20])
})

it('retries an unacknowledged sync with the same request ID after restart', async () => {
  await signIn()
  request.mockRejectedValueOnce(new Error('connection reset'))
  await expect(store.syncRun()).rejects.toThrow('网络')
  const failed = JSON.parse(request.mock.calls[1][1]!.body as string)
  const reloaded = new Store(dir)
  await reloaded.load()
  request.mockImplementationOnce(async (_url, init) => {
    const retry = JSON.parse(init!.body as string)
    expect(retry).toEqual(failed)
    expect(retry.requestId).toMatch(/^[a-f0-9]{64}$/)
    return Response.json({ document: retry.document, revision: 1, conflicts: [] })
  })
  request.mockImplementationOnce(async (_url, init) => {
    const followUp = JSON.parse(init!.body as string)
    expect(followUp.baseRevision).toBe(1)
    followUp.document.settings.fontSize = 16
    return Response.json({ document: followUp.document, revision: 2, conflicts: [] })
  })
  expect((await reloaded.syncRun()).workspace.settings.fontSize).toBe(16)
})

it('requires secure storage to apply secret material, and leaves local state intact on failure', async () => {
  store.secureStorage = false
  await signIn()
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    document.settings.fontSize = 20
    document.cloud = { ...document.cloud, password: 'secret-sync-fixture' }
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  await expect(store.syncRun()).rejects.toThrow('密钥库')
  expect(store.workspace.settings.fontSize).toBe(14)
  expect(store.cloudPassword).toBe('')
  expect(store.syncStatus()).toMatchObject({ revision: null, loggedIn: true })
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.syncStatus().loggedIn).toBe(false)
})

it('requires explicit verification when the server returns a different locally pinned key', async () => {
  await signIn()
  const address = '[host]:22'
  store.knownHosts[address] = 'SHA256:old'
  request.mockImplementation(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    document.knownHosts[address] = 'SHA256:new'
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  await store.syncRun()
  expect(store.knownHosts[address]).toBe('')
  await store.syncRun()
  expect(store.knownHosts[address]).toBe('')
})

it('forgets the revision when switching accounts and retains it across logout and same-account login', async () => {
  await signIn()
  request.mockImplementationOnce(async (_url, init) => Response.json({ document: JSON.parse(init!.body as string).document, revision: 2, conflicts: [] }))
  await store.syncRun()
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
  expect(await store.syncLogout()).toMatchObject({ loggedIn: false, revision: 2 })
  expect(await signIn()).toMatchObject({ loggedIn: true, revision: 2 })
  request.mockResolvedValueOnce(Response.json({ token }))
  const next = await store.syncLogin({ ...login, username: 'second' })
  expect(next).toMatchObject({ username: 'second', revision: null, lastSynced: '' })
})

it('keeps local re-verification pending without clearing a fingerprint verified by another device', async () => {
  await signIn()
  const address = '[host]:22'
  store.knownHosts[address] = ''
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    document.knownHosts[address] = 'SHA256:confirmed-by-peer'
    return Response.json({ document, revision: 2, conflicts: [] })
  })
  await store.syncRun()
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.knownHosts[address]).toBe('')
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    expect(document.knownHosts[address]).toBe('SHA256:confirmed-by-peer')
    return Response.json({ document, revision: 2, conflicts: [] })
  })
  await reloaded.syncRun()
  expect(reloaded.knownHosts[address]).toBe('')
})

it('recovers a lost first acknowledgement before sending edits made since the failed request', async () => {
  await signIn()
  store.workspace.snippets.push({ id: 's', command: 'pwd', name: 'old', group: '' })
  request.mockRejectedValueOnce(new Error('response lost'))
  await expect(store.syncRun()).rejects.toThrow()
  const original = JSON.parse(request.mock.calls[1][1]!.body as string)
  await store.transaction(() => { store.workspace.snippets[0].name = 'edited offline' })
  const reloaded = new Store(dir)
  await reloaded.load()
  const ack = structuredClone(original.document)
  ack.settings.fontSize = 17
  request.mockResolvedValueOnce(Response.json({ revision: 3, document: ack, conflicts: [] }))
  request.mockImplementationOnce(async (_url, init) => {
    const update = JSON.parse(init!.body as string)
    return Response.json({ revision: 4, document: update.document, conflicts: [] })
  })
  const result = await reloaded.syncRun()
  expect(JSON.parse(request.mock.calls[2][1]!.body as string)).toEqual(original)
  expect(JSON.parse(request.mock.calls[3][1]!.body as string)).toMatchObject({ baseRevision: 3 })
  expect(result.workspace.snippets[0].name).toBe('edited offline')
  expect(result.workspace.settings.fontSize).toBe(17)
  expect(result.status.revision).toBe(4)
})

it.each([400, 413])('sends the corrected document after an uncommitted HTTP %s rejection', async status => {
  await signIn()
  store.workspace.snippets.push({ id: 's', command: 'pwd', name: 'old', group: '' })
  request.mockResolvedValueOnce(new Response(null, { status }))
  await expect(store.syncRun()).rejects.toThrow()
  await store.transaction(() => { store.workspace.snippets = [] })
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    return Response.json({ revision: 1, document, conflicts: [] })
  })
  const result = await store.syncRun()
  expect(result.workspace.snippets).toEqual([])
  expect(JSON.parse(request.mock.calls[2][1]!.body as string).document.snippets).toEqual([])
})

it('keeps pending identity and WebDAV secrets only inside the sealed payload', async () => {
  await signIn()
  await store.createIdentity({ name: 'fixture', kind: 'password', keyType: 'ed25519', username: 'alice', password: 'journal-secret-fixture' })
  await store.saveCloud({ endpoint: 'https://example.org/path', username: 'alice', password: 'journal-dav-fixture' })
  request.mockRejectedValueOnce(new Error('network interruption'))
  await expect(store.syncRun()).rejects.toThrow()
  const file = await readFile(join(dir, 'workspace.json'), 'utf8')
  const disk = JSON.parse(file)
  expect(disk.pendingPublicSync).toBeUndefined()
  expect(file).not.toContain('journal-secret-fixture')
  expect(file).not.toContain('journal-dav-fixture')
  const sealed = JSON.parse(Buffer.from(disk.sealed, 'base64').toString())
  expect(sealed.pendingSync.identities[0].secret.password).toBe('journal-secret-fixture')
  expect(sealed.pendingSync.cloud.password).toBe('journal-dav-fixture')
})

it('retains a multi-key known_hosts import when the server returns its pins in a different order', async () => {
  await signIn()
  const address = '[host]:22'
  const pins = ['SHA256:ecdsa', 'SHA256:ed25519', 'SHA256:rsa']
  store.knownHosts[address] = [...pins].reverse().join('\n')
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    document.knownHosts[address] = pins.join('\n')
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  await store.syncRun()
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.knownHosts[address].split('\n').sort()).toEqual(pins)
})

it('round trips ProxyJump hosts, startup and agent forwarding options, and custom terminal preferences', async () => {
  await signIn()
  const common = { address: 'example.org', port: 22, username: 'alice', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
  await store.transaction(() => {
    store.workspace.hosts = [
      { ...common, id: 'jump', name: 'Jump' },
      { ...common, id: 'target', name: 'Target', proxyJumpId: 'jump', startupCommand: 'pwd', agentForward: true }
    ]
    store.workspace.settings = {
      ...store.workspace.settings, uiFontFamily: 'mono', terminalTheme: 'custom',
      terminalColors: { foreground: '#cccccc', background: '#000000', cursor: '#ffffff' },
      scrollback: 32000, rightClickAction: 'paste', terminalBell: true
    }
  })
  const before = store.snapshot()
  request.mockImplementationOnce(async (_url, init) => {
    const { document } = JSON.parse(init!.body as string)
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  const outcome = await store.syncRun()
  expect(outcome.workspace).toEqual(before)
  const reloaded = new Store(dir)
  await reloaded.load()
  expect(reloaded.workspace).toEqual(before)
})

const v2Session = { protocol: 2, workspaceId: 'a'.repeat(32), token: 'b'.repeat(64) }

it('refuses to link existing credentials to a new account without an explicit choice', async () => {
  await signIn()
  await store.saveCloud({ endpoint: 'https://old.example', username: 'old', password: 'old-dav' })
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await store.syncLogout()
  const before = await readFile(join(dir, 'workspace.json'), 'utf8')
  request.mockResolvedValueOnce(Response.json(v2Session)).mockResolvedValueOnce(new Response(null, { status: 204 }))
  await expect(store.syncLogin({ ...login, username: 'other' })).rejects.toThrow('取消')
  expect(store.syncStatus()).toMatchObject({ username: login.username, loggedIn: false })
  expect(store.credentials().password).toBe('old-dav')
  expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(before)
  expect(request.mock.calls.some(([url]) => String(url).endsWith('/push'))).toBe(false)
})

it('can cancel registration before creating an account or sending any data', async () => {
  await store.transaction(() => { store.workspace.settings.fontSize = 18 })
  await expect(store.syncRegister(login, async () => 'cancel')).rejects.toThrow('取消')
  expect(request).not.toHaveBeenCalled()
})

it('preserves a recovery copy and isolates keys, pins, preferences and the journal on an independent switch', async () => {
  await signIn()
  await store.createIdentity({ kind: 'password', name: 'old', username: 'old', password: 'old-password', keyType: 'ed25519' })
  await store.saveCloud({ endpoint: 'https://old.example', username: 'old', password: 'old-dav' })
  await store.transaction(() => { store.knownHosts['[old]:22'] = 'old-pin'; store.workspace.settings.fontSize = 21 })
  request.mockRejectedValueOnce(new Error('offline'))
  await expect(store.syncRun()).rejects.toThrow()
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await store.syncLogout()
  const before = await readFile(join(dir, 'workspace.json'), 'utf8')
  const other = {
    hosts: [], identities: [], knownHosts: {}, settings: createWorkspace().settings,
    cloud: { endpoint: '', username: '', password: '', lastBackup: '' },
    snippets: [{ id: 'other', name: 'other', command: 'pwd', group: '' }]
  }
  request.mockReset().mockResolvedValueOnce(Response.json(v2Session))
    .mockResolvedValueOnce(Response.json({ revision: 2, document: other, conflicts: [] }))
  await store.syncLogin({ ...login, username: 'other' }, async () => 'separate')
  expect(request.mock.calls.at(-1)?.[0]).toBe(login.endpoint + '/v2/pull')
  expect(request.mock.calls.at(-1)?.[1]?.body).toBe('{"revision":0}')
  const recovery = (await readdir(dir)).find(name => name.includes('.before-switch-'))
  expect(await readFile(join(dir, recovery!), 'utf8')).toBe(before)
  const loaded = new Store(dir)
  await loaded.load()
  expect(loaded.workspace).toEqual({ ...createWorkspace(), snippets: other.snippets })
  expect(loaded.secrets).toEqual({})
  expect(loaded.cloudPassword).toBe('')
  expect(loaded.knownHosts).toEqual({})
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await loaded.syncRun()
  expect(request.mock.calls.at(-1)?.[1]?.body).toBe('{"revision":2}')
})

it('keeps the old workspace when the initial independent pull fails', async () => {
  await store.saveCloud({ endpoint: 'https://old.example', username: 'old', password: 'old-dav' })
  request.mockResolvedValueOnce(Response.json(v2Session)).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  await expect(store.syncLogin(login, async () => 'separate')).rejects.toThrow('无法连接')
  expect(store.credentials().password).toBe('old-dav')
  expect(store.syncStatus().loggedIn).toBe(false)
})

it('discards queued edits from the old workspace while a separate account is loading', async () => {
  await store.transaction(() => { store.workspace.settings.fontSize = 20 })
  const started = deferred(), finish = deferred()
  request.mockResolvedValueOnce(Response.json(v2Session)).mockImplementationOnce(async () => {
    started.resolve()
    await finish.promise
    return new Response(null, { status: 204 })
  })
  const switching = store.syncLogin(login, async () => 'separate')
  await started.promise
  const queued = store.saveCloud({ endpoint: 'https://old.example', username: 'old', password: 'old-dav' })
  finish.resolve()
  await switching
  await expect(queued).rejects.toThrow('工作区已切换')
  expect(store.workspace).toEqual(createWorkspace())
  expect(store.cloudPassword).toBe('')
})

it('uses an empty initial document for an independent legacy login and retains local data on failure', async () => {
  await store.saveCloud({ endpoint: 'https://old.example', username: 'old', password: 'old-dav' })
  request.mockResolvedValueOnce(Response.json({ token })).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  await expect(store.syncLogin(login, async () => 'separate')).rejects.toThrow('无法连接')
  expect(request.mock.calls[1][0]).toBe(login.endpoint + '/v1/sync')
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({
    baseRevision: null, document: { hosts: [], identities: [], cloud: { endpoint: '', password: '' }, knownHosts: {} }
  })
  expect(store.credentials().password).toBe('old-dav')
  expect(store.syncStatus().loggedIn).toBe(false)
})

it('keeps WebDAV success tied to the exact credentials used for an upload', async () => {
  const initial = { endpoint: 'https://old.example', username: 'old', password: 'old-dav' }
  await store.saveCloud(initial)
  const begun = deferred(), release = deferred()
  request.mockImplementationOnce(async () => {
    begun.resolve()
    await release.promise
    return new Response(null, { status: 201 })
  })
  const upload = store.backupToCloud('backup-fixture')
  await begun.promise
  await store.saveCloud({ ...initial, endpoint: 'https://new.example' })
  release.resolve()
  await expect(upload).rejects.toThrow('WebDAV 配置已更改')
  expect(request.mock.calls[0][0].toString()).toBe('https://old.example/postern-v1.postern')
  expect(store.workspace.cloud.lastBackup).toBe('')
  request.mockResolvedValueOnce(new Response(null, { status: 201 }))
  await store.backupToCloud('backup-fixture')
  expect(store.workspace.cloud.lastBackup).not.toBe('')
})

it('uses a read-only pull after restart, rebases a concurrent local edit, then pushes it exactly once', async () => {
  request.mockResolvedValueOnce(Response.json(v2Session))
  const account = await store.syncLogin(login)
  expect(account.deviceName).toBe(new Headers(request.mock.calls[0][1]?.headers).get('x-postern-device'))
  expect(account.protocol).toBe(2)
  request.mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(login.endpoint + '/v2/push')
    return Response.json({ document: JSON.parse(init!.body as string).document, revision: 1, conflicts: [] })
  })
  await store.syncRun()
  const remote = JSON.parse(request.mock.calls[1][1]!.body as string).document
  const restarted = new Store(dir)
  await restarted.load()
  expect(restarted.syncStatus().deviceName).toBe(account.deviceName)
  const received = deferred(), release = deferred()
  request.mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(login.endpoint + '/v2/pull')
    expect(JSON.parse(init!.body as string)).toEqual({ revision: 1 })
    received.resolve()
    await release.promise
    remote.settings.fontSize = 19
    return Response.json({ document: remote, revision: 2, conflicts: [] })
  })
  const pulling = restarted.syncRun()
  await received.promise
  await restarted.transaction(() => { restarted.workspace.settings.keepaliveInterval = 120 })
  release.resolve()
  expect((await pulling).workspace.settings).toMatchObject({ fontSize: 19, keepaliveInterval: 120 })
  request.mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(login.endpoint + '/v2/push')
    const { baseRevision, document } = JSON.parse(init!.body as string)
    expect(baseRevision).toBe(2)
    expect(document.settings).toMatchObject({ fontSize: 19, keepaliveInterval: 120 })
    return Response.json({ document, revision: 3, conflicts: [] })
  })
  await restarted.syncRun()
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
  expect((await restarted.syncRun()).status.revision).toBe(3)
  expect(request.mock.calls.at(-1)![1]!.body).toBe('{"revision":3}')
})

it('discards the old journal and merge base when a username is re-created at the same endpoint', async () => {
  request.mockResolvedValueOnce(Response.json(v2Session))
  await store.syncLogin(login)
  request.mockImplementationOnce(async (_url, init) => Response.json({ document: JSON.parse(init!.body as string).document, revision: 9, conflicts: [] }))
  await store.syncRun()
  await store.transaction(() => { store.workspace.settings.fontSize = 17 })
  request.mockRejectedValueOnce(new Error('interrupted'))
  await expect(store.syncRun()).rejects.toThrow()
  await store.transaction(() => { store.workspace.settings.fontSize = 18 })
  request.mockResolvedValueOnce(Response.json({ ...v2Session, workspaceId: 'c'.repeat(32), token: 'd'.repeat(64) }))
  const choose = vi.fn(async () => 'merge' as const)
  expect((await store.syncLogin(login, choose)).revision).toBeNull()
  expect(choose).toHaveBeenCalledOnce()
  request.mockImplementationOnce(async (_url, init) => {
    const { document, baseRevision } = JSON.parse(init!.body as string)
    expect(baseRevision).toBeNull()
    expect(document.settings.fontSize).toBe(18)
    return Response.json({ document, revision: 1, conflicts: [] })
  })
  expect((await store.syncRun()).status.revision).toBe(1)
})
