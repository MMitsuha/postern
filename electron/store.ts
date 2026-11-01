import { app, safeStorage } from 'electron'
import { mkdir, readFile, rename, writeFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { utils } from 'ssh2'
import { z } from 'zod'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, workspaceSchema, secretSchema, type Backup, type IdentityInput, type Secret, type Workspace } from '../src/shared/schema'
import { cloudUrl, type CloudCredentials } from './cloud'

const diskSchema = z.object({ workspace: workspaceSchema, sealed: z.string(), knownHosts: z.record(z.string(), z.string()) })
const privateSchema = z.object({ identities: z.record(z.string(), secretSchema), cloudPassword: z.string() })

export class Store {
  workspace: Workspace = createWorkspace()
  secrets: Record<string, Secret> = {}
  knownHosts: Record<string, string> = {}
  cloudPassword = ''
  secureStorage = false
  private sealed = ''
  private queue: Promise<unknown> = Promise.resolve()
  private file: string
  constructor(directory = app.getPath('userData')) { this.file = join(directory, 'workspace.json') }

  async load(): Promise<void> {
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
    this.sealed = parsed.sealed
    if (this.sealed) {
      if (!this.secureStorage) throw new Error('系统密钥库不可用，无法解锁保存的凭据。请解锁系统密钥库后重新启动。')
      const result = await safeStorage.decryptStringAsync(Buffer.from(this.sealed, 'base64'))
      const privateData = privateSchema.parse(JSON.parse(result.result))
      this.secrets = privateData.identities
      this.cloudPassword = privateData.cloudPassword
    }
    if (JSON.stringify(stored.workspace) !== JSON.stringify(this.workspace)) await this.persist()
  }

  snapshot(): Workspace { return structuredClone(this.workspace) }
  async transaction(action: () => void | Promise<void>): Promise<Workspace> {
    const operation = this.queue.then(async () => {
      const previous = { workspace: this.snapshot(), secrets: structuredClone(this.secrets), knownHosts: { ...this.knownHosts }, cloudPassword: this.cloudPassword }
      try { await action(); await this.persist(); return this.snapshot() }
      catch (error) { Object.assign(this, previous); throw error }
    })
    this.queue = operation.catch(() => {})
    return operation
  }
  private async persist(): Promise<void> {
    workspaceSchema.parse(this.workspace)
    const hasSecrets = Object.values(this.secrets).some(s => s.password || s.privateKey || s.passphrase) || !!this.cloudPassword
    if (hasSecrets && !this.secureStorage) throw new Error('系统密钥库不可用。请启用 Keychain、凭据管理器或 Secret Service 后保存凭据。')
    const sealed = hasSecrets ? (await safeStorage.encryptStringAsync(JSON.stringify({ identities: this.secrets, cloudPassword: this.cloudPassword }))).toString('base64') : ''
    await mkdir(join(this.file, '..'), { recursive: true })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify({ workspace: this.workspace, knownHosts: this.knownHosts, sealed }, null, 2), { mode: 0o600 })
    await rename(temporary, this.file)
    this.sealed = sealed
  }
  async createIdentity(input: IdentityInput): Promise<Workspace> {
    let secret: Secret = {}, fingerprint = '', publicKey = ''
    if (input.kind === 'password') {
      if (!input.password) throw new Error('请输入密码。')
      secret = { password: input.password }
    } else if (input.kind === 'key') {
      let privateKey = input.privateKey ?? ''
      if (input.generate) {
        const pair = await new Promise<{ private: string; public: string }>((resolve, reject) => {
          utils.generateKeyPair('ed25519', { comment: `${input.username || 'user'}@postern`, ...(input.passphrase ? { passphrase: input.passphrase, cipher: 'aes256-ctr' } : {}) }, (error, keys) => error ? reject(error) : resolve(keys))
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
      const id = randomUUID()
      this.workspace.identities.push({ id, name: input.name, kind: input.kind, username: input.username, fingerprint, publicKey, createdAt: new Date().toISOString() })
      this.secrets[id] = secret
    })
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
    })
  }
}
