import { app, safeStorage } from 'electron'
import { mkdir, readFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { utils } from 'ssh2'
import { generateKey } from './keys'
import { z } from 'zod'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, workspaceSchema, secretSchema, type Backup, type Identity, type IdentityInput, sameConnectionTarget, type Secret, type Workspace } from '../src/shared/schema'
import { cloudUrl, uploadBackup, type CloudCredentials } from './cloud'
import { deriveSyncKey, encryptedDocument, encryptBackup, openWorkspace, sealWorkspace } from './crypto'
import { normalizeKnownHostPins, persistedSyncDocumentSchema, syncDocumentSchema, syncVaultSchema, upgradeSyncDocument, type PersistedSyncDocument, type SyncDocument, type SyncResult } from '../src/shared/sync'
import type { SyncEvent, SyncLogin, SyncOutcome, SyncStatus } from '../src/shared/api'
import { RevisionConflict, authenticateSync, exchange, logoutSync, pullRevision, syncEndpoint, SyncRejected, SyncUnauthorized, watchRevision, type SyncAuthAction } from './sync'
import { workspaceIdSchema } from '../src/shared/sync-protocol'
import { RevisionStream } from './sync-events'
import { RealtimeSync } from './realtime-sync'
import { atomicWriteFile } from './file-transfer'
import { mergeDocuments } from '../src/shared/sync-merge'

const accountSchema = z.object({
  endpoint: z.string(), username: z.string(), revision: z.number().int().positive().nullable(), lastSynced: z.string(),
  workspaceId: workspaceIdSchema.optional(), clean: z.boolean().optional()
})
const diskSchema = z.object({
  workspace: workspaceSchema, sealed: z.string(), knownHosts: z.record(z.string(), z.string()),
  syncAccount: accountSchema.optional(), deviceId: z.string().uuid().optional(),
  pendingPublicSync: persistedSyncDocumentSchema.optional(), unverifiedPins: z.record(z.string(), z.string()).optional()
})
const vaultState = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/), base: syncDocumentSchema.optional(), pending: syncVaultSchema.optional()
})
const privateSchema = z.object({
  vault: vaultState.optional(),
  identities: z.record(z.string(), secretSchema), cloudPassword: z.string(), syncToken: z.string().default(''),
  pendingSync: persistedSyncDocumentSchema.optional()
})

export type ChooseWorkspace = () => Promise<'merge' | 'separate' | 'cancel'>

export class Store {
  workspace: Workspace = createWorkspace()
  secrets: Record<string, Secret> = {}
  knownHosts: Record<string, string> = {}
  cloudPassword = ''
  secureStorage = false
  private syncAccount: z.infer<typeof accountSchema> = { endpoint: '', username: '', revision: null, lastSynced: '' }
  private vault?: z.infer<typeof vaultState>
  private syncToken = ''
  private syncListener?: (event: SyncEvent) => void
  private realtime?: RealtimeSync
  private revisionStream?: RevisionStream
  private inFlight?: { token: string; controller: AbortController; promise: Promise<SyncOutcome> }
  private deviceId: string = randomUUID()
  private pendingSync?: PersistedSyncDocument
  private unverifiedPins: Record<string, string> = {}
  private sealed = ''
  private queue: Promise<unknown> = Promise.resolve()
  private workspaceGeneration = 0
  private file: string
  constructor(directory = app.getPath('userData')) { this.file = join(directory, 'workspace.json') }

  async load(requireEncryptedSync = false): Promise<void> {
    this.secureStorage = await safeStorage.isAsyncEncryptionAvailable()
    // Reject Linux's plaintext fallback even when an encryption API is available.
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') this.secureStorage = false
    let contents: string
    try { contents = await readFile(this.file, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    const stored = JSON.parse(contents)
    const parsed = diskSchema.parse(stored)
    this.workspace = parsed.workspace
    this.knownHosts = parsed.knownHosts
    this.syncAccount = parsed.syncAccount ?? this.syncAccount
    this.deviceId = parsed.deviceId ?? this.deviceId
    this.pendingSync = parsed.pendingPublicSync
    this.unverifiedPins = parsed.unverifiedPins ?? {}
    this.sealed = parsed.sealed
    if (this.sealed) {
      if (!this.secureStorage) throw new Error('系统密钥库不可用，无法解锁保存的凭据。请解锁系统密钥库后重新启动。')
      const result = await safeStorage.decryptStringAsync(Buffer.from(this.sealed, 'base64'))
      const privateData = privateSchema.parse(JSON.parse(result.result))
      this.secrets = privateData.identities
      this.cloudPassword = privateData.cloudPassword
      this.vault = privateData.vault
      this.syncToken = requireEncryptedSync && !this.vault ? '' : privateData.syncToken
      this.pendingSync = privateData.pendingSync ?? this.pendingSync
    }
    if (!isDeepStrictEqual(stored.workspace, this.workspace)) {
      this.syncAccount.clean = false
      await this.persist()
    }
  }

  snapshot(): Workspace { return structuredClone(this.workspace) }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.queue.then(action)
    this.queue = operation.catch(() => {})
    return operation
  }
  private async commit(action: () => void | Promise<void>): Promise<Workspace> {
    const previous = {
      workspace: this.snapshot(), secrets: structuredClone(this.secrets), knownHosts: { ...this.knownHosts },
      cloudPassword: this.cloudPassword, syncAccount: { ...this.syncAccount }, syncToken: this.syncToken,
      vault: this.vault, pendingSync: this.pendingSync, unverifiedPins: this.unverifiedPins
    }
    try { await action(); await this.persist(); return this.snapshot() }
    catch (error) { Object.assign(this, previous); throw error }
  }
  transaction(action: () => void | Promise<void>, generation = this.workspaceGeneration): Promise<Workspace> {
    return this.serialize(async () => {
      if (generation !== this.workspaceGeneration) throw new Error('工作区已切换，请重新操作。')
      const workspace = await this.commit(async () => {
        await action()
        this.syncAccount.clean = false
      })
      this.realtime?.changed()
      return workspace
    })
  }
  private async persist(): Promise<void> {
    workspaceSchema.parse(this.workspace)
    const hasSecrets = Object.values(this.secrets).some(s => s.password || s.privateKey || s.passphrase) || !!this.cloudPassword
    const pending = this.pendingSync
    const pendingSecrets = pending?.cloud.password || pending?.identities.some(({ secret }) => secret.password || secret.privateKey || secret.passphrase)
    if ((hasSecrets || pendingSecrets) && !this.secureStorage) throw new Error('系统密钥库不可用。请启用 Keychain、凭据管理器或 Secret Service 后保存凭据。')
    const sealed = this.secureStorage && (hasSecrets || this.syncToken || pending || this.vault)
      ? (await safeStorage.encryptStringAsync(JSON.stringify({ identities: this.secrets, cloudPassword: this.cloudPassword, syncToken: this.syncToken, pendingSync: pending, vault: this.vault }))).toString('base64') : ''
    await mkdir(join(this.file, '..'), { recursive: true })
    await atomicWriteFile(this.file, JSON.stringify({
      workspace: this.workspace, knownHosts: this.knownHosts, syncAccount: this.syncAccount, deviceId: this.deviceId, sealed,
      pendingPublicSync: this.secureStorage ? undefined : pending, unverifiedPins: this.unverifiedPins
    }, null, 2))
    this.sealed = sealed
  }
  private get deviceName() {
    const platform = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'
    return `Postern ${platform} / ${this.deviceId.slice(0, 8)}`
  }
  private get protocol(): 1 | 2 { return this.syncAccount.workspaceId ? 2 : 1 }

  teamSession() {
    if (!this.vault || !this.syncAccount.workspaceId || !this.syncToken) throw new Error('请先在偏好设置登录加密同步账号。')
    return {endpoint:this.syncAccount.endpoint, token:this.syncToken, key:this.vault.key, workspace:this.syncAccount.workspaceId}
  }

  syncStatus(): SyncStatus {
    const { endpoint, username, revision, lastSynced } = this.syncAccount
    return { endpoint, username, revision, lastSynced, loggedIn: !!this.syncToken,
      ...(this.protocol === 2 && { protocol: 2, deviceName: this.deviceName, workspaceId: this.syncAccount.workspaceId }) }
  }

  startAutoSync(listener: (event: SyncEvent) => void) {
    this.syncListener = listener
    this.restartAutoSync()
  }

  stopAutoSync() {
    this.syncListener = undefined
    this.restartAutoSync()
  }

  private restartAutoSync() {
    this.realtime?.stop()
    this.realtime = undefined
    this.revisionStream?.close()
    this.revisionStream = undefined
    this.inFlight?.controller.abort()
    if (this.syncToken && this.syncListener) {
      if (this.protocol === 2) this.revisionStream = new RevisionStream(this.syncAccount.endpoint, this.syncToken)
      this.realtime = new RealtimeSync(this, this.syncListener)
      void this.realtime.run()
    }
  }

  async waitForSyncChange(signal: AbortSignal): Promise<boolean> {
    const token = this.syncToken
    const { endpoint, revision } = this.syncAccount
    if (revision === null) return true
    try {
      if (this.revisionStream) return await this.revisionStream.wait(revision, signal)
      return await watchRevision(endpoint, token, revision, this.protocol, signal)
    } catch (error) {
      if (error instanceof SyncUnauthorized) await this.clearSyncError(token, error)
      throw error
    }
  }

  syncLogin(input: SyncLogin, choose?: ChooseWorkspace) { return this.syncAuthenticate('login', input, choose) }
  syncRegister(input: SyncLogin, choose?: ChooseWorkspace) { return this.syncAuthenticate('register', input, choose) }

  private async loadSeparateWorkspace(endpoint: string, session: { token: string; workspaceId?: string }) {
    const signal = new AbortController().signal
    if (session.workspaceId) return pullRevision(endpoint, session.token, 0, signal)
    // V1 has no read-only pull. A fresh, empty request must not reuse an old receipt.
    const empty: SyncDocument = {
      settings: createWorkspace().settings, hosts: [], identities: [], snippets: [], knownHosts: {},
      cloud: { endpoint: '', username: '', password: '', lastBackup: '' }
    }
    return exchange(endpoint, session.token, null, empty, randomBytes(32).toString('hex'), 1, signal)
  }

  private async syncAuthenticate(action: SyncAuthAction, input: SyncLogin, choose?: ChooseWorkspace): Promise<SyncStatus> {
    const endpoint = syncEndpoint(input.endpoint)
    if (input.passphrase !== undefined) {
      if (!this.secureStorage) throw new Error('请先解锁系统密钥库，再启用加密同步。')
      if (input.passphrase.length < 12 || input.passphrase === input.password) throw new Error('同步口令至少 12 个字符，且不能与账号密码相同。')
    }
    const choice = async () => {
      if (isDeepStrictEqual(this.workspace, createWorkspace()) && !Object.keys(this.knownHosts).length &&
          !this.cloudPassword && !Object.keys(this.secrets).length) return
      const selected = await choose?.()
      if (selected !== 'separate' && selected !== 'merge') throw new Error('已取消关联同步工作区。')
      return selected
    }
    // Registration creates an account, so obtain consent before making that request.
    const before = this.syncAccount
    const registeredChoice = action === 'register' ? await this.serialize(choice) : undefined
    const session = await authenticateSync(action, endpoint, input.username, input.password, this.deviceName)
    try {
      if (input.passphrase && (!session.workspaceId || !session.vault)) throw new Error('请先升级同步服务器以支持加密工作区。')
      const key = input.passphrase && session.workspaceId ? await deriveSyncKey(input.passphrase, session.workspaceId) : undefined
      return await this.serialize(async () => {
        if (this.syncAccount !== before) throw new Error('工作区已切换，请重新登录。')
        const replaced = before.workspaceId && session.workspaceId !== before.workspaceId
        const fresh = action === 'register' || replaced || endpoint !== before.endpoint || input.username !== before.username
        const selection = fresh ? registeredChoice ?? await choice() : undefined
        const remote = (selection === 'separate' || key) ? await this.loadSeparateWorkspace(endpoint, session) : undefined
        if (!key && (remote?.document.vault || (!fresh && this.vault))) throw new Error('请输入同步口令。')
        if (key && !fresh && this.vault && !remote?.document.vault && before.revision) throw new Error('服务器未返回加密工作区，无法重新登录。')
        const decoded = remote?.document.vault ? openWorkspace(remote.document, key!) : remote?.document
        if (!fresh && before.revision && (remote?.revision ?? 0) < before.revision && key) throw new Error('服务器版本早于本机同步基准。')
        const migrating = !!key && !fresh && !this.vault && !!before.revision
        const stale = migrating && before.revision !== remote?.revision
        const separate = selection === 'separate' || (stale && await choice() === 'separate')
        if (separate || migrating) await copyFile(this.file, this.file + '.before-switch-' + randomUUID())
        const workspace = await this.commit(async () => {
          if (fresh) {
            this.syncAccount = { endpoint, username: input.username, revision: null, lastSynced: '' }
            this.pendingSync = undefined
            this.unverifiedPins = {}
            this.vault = undefined
          }
          if (key && (!this.vault || this.vault.key !== key)) {
            // Never replay a legacy journal as plaintext.
            this.pendingSync = undefined
            this.vault = { key }
            if (remote && decoded) {
              if (!separate && (fresh || !before.revision || stale)) this.applySync(mergeDocuments(null, this.syncDocument(), decoded).document)
              this.vault.base = structuredClone(decoded)
              this.syncAccount.revision = remote.revision
            }
            this.syncAccount.clean = false
          }
          if (separate) {
            this.workspace = createWorkspace()
            this.secrets = {}
            this.cloudPassword = ''
            this.knownHosts = {}
            if (remote && decoded) {
              this.applySync(decoded)
              this.syncAccount.revision = remote.revision
              this.syncAccount.clean = !key || !!remote.document.vault
              this.syncAccount.lastSynced = new Date().toISOString()
            }
          }
          this.syncAccount.workspaceId = session.workspaceId
          this.syncToken = session.token
        })
        const status = this.syncStatus()
        if (separate) {
          this.workspaceGeneration++
          this.syncListener?.({ type: 'switched', workspace, status })
        }
        this.restartAutoSync()
        return status
      })
    } catch (error) {
      if (session.token !== this.syncToken) void logoutSync(endpoint, session.token, session.workspaceId ? 2 : 1).catch(() => {})
      throw error
    }
  }

  async syncLogout(): Promise<SyncStatus> {
    const { endpoint, token, status } = await this.serialize(async () => {
      const token = this.syncToken
      await this.commit(() => { this.syncToken = '' })
      this.restartAutoSync()
      return { endpoint: this.syncAccount.endpoint, token, status: this.syncStatus() }
    })
    if (token) await logoutSync(endpoint, token, status.protocol ?? 1).catch(() => {})
    return status
  }

  private syncDocument(): SyncDocument {
    const { hosts, settings, snippets, identities, cloud } = this.workspace
    const local = new Set(identities.filter(i => i.syncMode === 'local').map(i => i.id))
    const parsed = syncDocumentSchema.safeParse({
      hosts: hosts.map(h => local.has(h.identityId) ? { ...h, identityId: '' } : h),
      ...(this.workspace.groups?.length && { groups: this.workspace.groups }), settings, snippets, ...(this.workspace.tunnels?.length && { tunnels: this.workspace.tunnels }),
      knownHosts: Object.fromEntries(Object.entries(this.knownHosts).map(([key, pin]) => [key, pin || this.unverifiedPins[key] || ''])),
      identities: identities.filter(i => !local.has(i.id)).map(identity => ({
        ...identity, secret: identity.syncMode === 'metadata' ? {} : this.secrets[identity.id] ?? {}
      })),
      cloud: { endpoint: cloud.endpoint, username: cloud.username, lastBackup: cloud.lastBackup, password: this.cloudPassword }
    })
    if (!parsed.success) throw new Error('本机工作区数据不完整，无法同步。')
    return parsed.data
  }

  private applySync(document: SyncDocument): void {
    const { hosts, snippets, settings, identities, cloud, knownHosts } = document
    if (cloud.endpoint) cloudUrl(cloud.endpoint)
    const { password, ...cloudConfig } = cloud
    const local = this.workspace.identities.filter(i => i.syncMode === 'local')
    const localIds = new Set(local.map(i => i.id))
    const prior = new Map(this.workspace.hosts.map(h => [h.id, h]))
    const previous = new Map(this.workspace.identities.map(i => [i.id, i]))
    const saved = this.secrets
    const incoming = identities.filter(i => !localIds.has(i.id))
    this.workspace = {
      version: 1, hosts: hosts.map(host => {
        const old = prior.get(host.id)
        if (localIds.has(host.identityId)) return { ...host, identityId: '' }
        return old && !host.identityId && localIds.has(old.identityId) && sameConnectionTarget({ ...old, identityId: '' }, host)
          ? { ...host, identityId: old.identityId } : host
      }), snippets, settings, ...(document.groups?.length && { groups: document.groups }), ...(document.tunnels?.length && { tunnels: document.tunnels }),
      identities: [...incoming.map(({ secret, ...identity }) => identity), ...local],
      cloud: { ...cloudConfig, hasPassword: !!password }
    }
    this.cloudPassword = password
    this.secrets = Object.fromEntries([
      ...incoming.map(identity => {
        const before = previous.get(identity.id)
        const retain = identity.syncMode === 'metadata' && before?.syncMode === 'metadata' &&
          before.kind === identity.kind && before.fingerprint === identity.fingerprint
        return [identity.id, retain ? saved[identity.id] ?? {} : identity.secret]
      }),
      ...local.map(i => [i.id, saved[i.id] ?? {}])
    ])
    this.unverifiedPins = {}
    this.knownHosts = Object.fromEntries(Object.entries(knownHosts).map(([address, fingerprint]) => {
      if (Object.hasOwn(this.knownHosts, address) && normalizeKnownHostPins(this.knownHosts[address]) !== fingerprint) {
        if (fingerprint) this.unverifiedPins[address] = fingerprint
        return [address, '']
      }
      return [address, fingerprint]
    }))
  }

  async syncRun(): Promise<SyncOutcome> {
    const token = this.syncToken
    if (!token) throw new Error('请先登录同步服务器。')
    if (this.inFlight?.token === token && !this.inFlight.controller.signal.aborted) return this.inFlight.promise
    const controller = new AbortController()
    const promise = this.synchronize(token, controller.signal)
    this.inFlight = { token, controller, promise }
    try { return await promise }
    finally { if (this.inFlight?.promise === promise) this.inFlight = undefined }
  }

  private async synchronize(token: string, signal: AbortSignal): Promise<SyncOutcome> {
    const checkSession = () => {
      if (signal.aborted || this.syncToken !== token) throw new Error('同步会话已结束。')
    }
    if (this.vault) {
      try { return await this.syncVault(token, signal, checkSession) }
      catch (error) {
        if (!signal.aborted && error instanceof SyncUnauthorized) await this.clearSyncError(token, error)
        throw error
      }
    }
    const prepared = await this.serialize(async () => {
      checkSession()
      const { endpoint, username, revision, clean } = this.syncAccount
      const account = { endpoint, username, protocol: this.protocol }
      if (account.protocol === 2 && clean && revision !== null && !this.pendingSync) {
        return { ...account, pull: true, revision, document: this.syncDocument() } as const
      }
      const replay = !!this.pendingSync
      const document = this.pendingSync ?? this.syncDocument()
      if (!replay) await this.commit(() => { this.pendingSync = document })
      return { ...account, pull: false, revision, document, replay } as const
    })
    const paths = new Set<string>()
    const accept = (document: PersistedSyncDocument, result: SyncResult, replay: boolean) =>
      this.serialize(async () => {
        checkSession()
        const current = this.syncDocument()
        const original = upgradeSyncDocument(document)
        const rebased = isDeepStrictEqual(original, current) ? result : mergeDocuments(original, current, result.document)
        for (const path of [...result.conflicts, ...rebased.conflicts]) paths.add(path)
        const workspace = await this.commit(() => {
          this.applySync(rebased.document)
          this.syncAccount.revision = result.revision
          this.syncAccount.clean = !replay && isDeepStrictEqual(rebased.document, result.document)
          this.pendingSync = replay ? this.syncDocument() : undefined
          if (!replay) this.syncAccount.lastSynced = new Date().toISOString()
        })
        if (!replay && !isDeepStrictEqual(rebased.document, result.document)) this.realtime?.changed()
        const conflicts = [...paths].map(path => {
          const [group, field] = path.split('.')
          if (group === 'settings' && Object.hasOwn(current.settings, field)) return 'settings.' + field
          return ['settings', 'hosts', 'snippets', 'tunnels', 'identities', 'cloud', 'knownHosts'].includes(group) ? group : 'workspace'
        })
        return { outcome: { workspace, status: this.syncStatus(), conflicts }, pending: this.pendingSync, revision: result.revision }
      })
    const submit = async (document: PersistedSyncDocument, revision: number | null, replay: boolean) => {
      checkSession()
      const { endpoint, username, protocol } = prepared
      const requestId = createHash('sha256').update(JSON.stringify([this.deviceId, endpoint, username, revision, document])).digest('hex')
      const result = await exchange(endpoint, token, revision, document, requestId, protocol, signal)
      return accept(document, result, replay)
    }
    try {
      if (prepared.pull) {
        const result = await pullRevision(prepared.endpoint, token, prepared.revision, signal)
        if (result) return (await accept(prepared.document, result, false)).outcome
        return this.serialize(async () => {
          checkSession()
          const workspace = await this.commit(() => { this.syncAccount.lastSynced = new Date().toISOString() })
          return { workspace, status: this.syncStatus(), conflicts: [] }
        })
      }
      let result = await submit(prepared.document, prepared.revision, prepared.replay)
      if (result.pending) result = await submit(result.pending, result.revision, false)
      return result.outcome
    } catch (error) {
      if (!signal.aborted && (error instanceof SyncUnauthorized || error instanceof SyncRejected)) await this.clearSyncError(token, error)
      throw error
    }
  }

  private async syncVault(token: string, signal: AbortSignal, checkSession: () => void): Promise<SyncOutcome> {
    const { endpoint } = this.syncAccount
    const conflicts = new Set<string>()
    for (let attempt = 0; attempt < 4; attempt++) {
      const { revision, pending, key } = await this.serialize(async () => {
        checkSession()
        return { revision: this.syncAccount.revision, ...this.vault! }
      })
      // A pending write may already have been accepted. Replay it byte for byte
      // before pulling later edits, so a lost acknowledgement can't revive a deletion.
      const remote = pending ? undefined : await pullRevision(endpoint, token, revision ?? 0, signal)
      const prepared = await this.serialize(async () => {
        checkSession()
        const current = this.syncDocument()
        const base = this.vault!.base
        const received = remote && openWorkspace(remote.document, key)
        const merged = received ? mergeDocuments(base ?? null, current, received) : { document: current, conflicts: [] }
        for (const path of merged.conflicts) conflicts.add(path.split('.')[0])
        const clean = !pending && (received ? isDeepStrictEqual(merged.document, received) : this.syncAccount.clean)
        const payload = clean ? undefined : pending ?? sealWorkspace(merged.document, key)
        if (payload && !syncVaultSchema.safeParse(payload).success) throw new Error('加密工作区超过 20 MB 限制。')
        const workspace = await this.commit(() => {
          if (received && remote) {
            this.applySync(merged.document)
            this.syncAccount.revision = remote.revision
          }
          this.vault = { key, base: received ?? base, pending: payload }
          this.syncAccount.clean = !!clean
          if (clean) this.syncAccount.lastSynced = new Date().toISOString()
        })
        return { workspace, status: this.syncStatus(), payload }
      })
      if (!prepared.payload) return { workspace: prepared.workspace, status: prepared.status, conflicts: [...conflicts] }
      const { payload } = prepared
      const requestId = createHash('sha256').update(payload).digest('hex')
      let result: SyncResult
      try {
        result = await exchange(endpoint, token, prepared.status.revision, encryptedDocument(payload), requestId, 2, signal)
      } catch (error) {
        if (!(error instanceof RevisionConflict || error instanceof SyncRejected)) throw error
        await this.serialize(async () => {
          checkSession()
          await this.commit(() => { this.vault = { ...this.vault!, pending: undefined } })
        })
        if (error instanceof RevisionConflict) continue
        throw error
      }
      if (result.document.vault !== payload) throw new Error('服务器没有确认加密工作区。')
      const saved = await this.serialize(async () => {
        checkSession()
        const base = openWorkspace(result.document, key)
        const clean = isDeepStrictEqual(base, this.syncDocument())
        const workspace = await this.commit(() => {
          this.vault = { key, base }
          this.syncAccount.revision = result.revision
          this.syncAccount.clean = clean
          this.syncAccount.lastSynced = new Date().toISOString()
        })
        return { clean, workspace, status: this.syncStatus() }
      })
      if (saved.clean && !pending) return { workspace: saved.workspace, status: saved.status, conflicts: [...conflicts] }
    }
    throw new Error('工作区仍在变化，请稍后重试。')
  }

  private clearSyncError(token: string, error: SyncUnauthorized | SyncRejected) {
    return this.serialize(async () => {
      if (this.syncToken !== token) return
      await this.commit(() => {
        if (error instanceof SyncUnauthorized) this.syncToken = ''
        else this.pendingSync = undefined
      })
      if (error instanceof SyncUnauthorized) this.revisionStream?.close()
    })
  }
  async createIdentity(input: IdentityInput, original?: Identity): Promise<Workspace> {
    const generation = this.workspaceGeneration
    let secret: Secret = {}, fingerprint = '', publicKey = ''
    const keep = original && original.kind === input.kind && !input.password && !input.privateKey && !input.generate
    if (keep) {
      fingerprint = original.fingerprint
      publicKey = original.publicKey
    } else if (input.kind === 'password') {
      if (!input.password) throw new Error('请输入密码。')
      secret = { password: input.password }
    } else if (input.kind === 'key') {
      let privateKey = input.privateKey ?? ''
      if (input.generate) {
        const pair = await generateKey({
          type: input.keyType, bits: input.keyBits, curve: input.ecdsaCurve,
          passphrase: input.passphrase, comment: `${input.username || 'user'}@postern`
        })
        privateKey = pair.private
      }
      const key = utils.parseKey(privateKey, input.passphrase)
      if (key instanceof Error || !key.isPrivateKey()) throw new Error('无法读取私钥，请检查格式和私钥口令。')
      fingerprint = `SHA256:${createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=+$/, '')}`
      publicKey = `${key.type} ${key.getPublicSSH().toString('base64')} ${input.username || 'user'}@postern`
      secret = { privateKey, passphrase: input.passphrase }
    }
    return this.transaction(() => {
      const id = original?.id ?? randomUUID()
      const current = this.workspace.identities.find(i => i.id === id)
      if (original && (!current || !isDeepStrictEqual(current, original))) throw new Error('身份已变更，请重新打开。')
      if (keep) secret = this.secrets[id] ?? {}
      if (input.syncMode !== 'metadata' && ((input.kind === 'password' && !secret.password) || (input.kind === 'key' && !secret.privateKey))) throw new Error('请先在本机补充凭据。')
      if (current && input.syncMode !== current.syncMode && input.syncMode !== 'full') {
        // A previously queued full snapshot must not be replayed after restricting a credential.
        this.pendingSync = undefined
        if (this.vault) this.vault = { ...this.vault, pending: undefined }
      }
      const identity: Identity = { id, name: input.name, kind: input.kind, username: input.username, fingerprint, publicKey,
        createdAt: current?.createdAt ?? new Date().toISOString(), ...(input.syncMode && { syncMode: input.syncMode }),
        ...(current && { revision: randomUUID() }) }
      if (current) Object.assign(current, identity)
      else this.workspace.identities.push(identity)
      this.secrets[id] = secret
    }, generation)
  }
  async saveCloud(input: { endpoint: string; username: string; password?: string }): Promise<Workspace> {
    if (input.endpoint) cloudUrl(input.endpoint)
    return this.transaction(() => {
      const changed = input.endpoint !== this.workspace.cloud.endpoint || input.username !== this.workspace.cloud.username
      if (input.password !== undefined) this.cloudPassword = input.password
      else if (changed) this.cloudPassword = ''
      this.workspace.cloud = { endpoint: input.endpoint, username: input.username, hasPassword: !!this.cloudPassword, lastBackup: changed ? '' : this.workspace.cloud.lastBackup }
    })
  }
  credentials(): CloudCredentials {
    if (!this.workspace.cloud.endpoint || !this.cloudPassword) throw new Error('请先保存 WebDAV 地址、账号和应用密码。')
    return { endpoint: this.workspace.cloud.endpoint, username: this.workspace.cloud.username, password: this.cloudPassword }
  }
  async backupToCloud(passphrase: string): Promise<void> {
    const generation = this.workspaceGeneration
    const { config, backup } = await this.serialize(async () => ({ config: this.credentials(), backup: this.backup() }))
    const encrypted = await encryptBackup(backup, passphrase)
    const unchanged = () => generation === this.workspaceGeneration && config.endpoint === this.workspace.cloud.endpoint &&
      config.username === this.workspace.cloud.username && config.password === this.cloudPassword
    if (!unchanged()) throw new Error('WebDAV 配置已更改，已取消上传。')
    await uploadBackup(config, encrypted)
    await this.transaction(() => {
      if (!unchanged()) throw new Error('WebDAV 配置已更改，备份已上传到原目录。')
      this.workspace.cloud.lastBackup = new Date().toISOString()
    }, generation)
  }
  backup(): Backup {
    const workspace = this.snapshot()
    workspace.cloud = { endpoint: '', username: '', hasPassword: false, lastBackup: '' }
    return backupSchema.parse({ format: 'postern-vault', version: 1, createdAt: new Date().toISOString(), workspace, secrets: structuredClone(this.secrets), knownHosts: { ...this.knownHosts } })
  }
  async restore(backup: Backup): Promise<Workspace> {
    return this.transaction(async () => {
      const recoveryPath = `${this.file}.before-restore-${Date.now()}`
      try { await copyFile(this.file, recoveryPath) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      const cloud = this.workspace.cloud
      this.workspace = structuredClone(backup.workspace)
      this.workspace.cloud = cloud
      this.secrets = structuredClone(backup.secrets)
      this.knownHosts = { ...backup.knownHosts }
      this.unverifiedPins = {}
    })
  }
}
