import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { legacySyncDocumentSchema, persistedSyncDocumentSchema, syncDocumentSchema, syncResultSchema, upgradeSyncDocument, type SyncDocument, type SyncResult } from '../src/shared/sync'
import { syncRegistrationSchema } from '../src/shared/sync-auth'
import { mergeDocuments } from '../src/shared/sync-merge'

const currentRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive().nullable(),
  document: syncDocumentSchema,
  requestId: z.string().regex(/^[\da-f]{64}$/).optional()
})
export const syncRequestSchema = z.union([currentRequestSchema, currentRequestSchema.extend({
  document: legacySyncDocumentSchema,
  requestId: currentRequestSchema.shape.requestId.unwrap()
})])
export class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
export const documentLimit = 20 * 1024 * 1024
const sessionLifetime = 30 * 24 * 60 * 60 * 1000
const dummySalt = randomBytes(16)
const dummyHash = randomBytes(32)

function passwordHash(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, hash) => err ? reject(err) : resolve(hash))
  })
}
function digestToken(token: string) { return createHash('sha256').update(token).digest() }

function storageKey(directory: string, databasePath: string) {
  const path = join(directory, 'server.key')
  if (!existsSync(path)) {
    if (existsSync(databasePath)) throw new Error('已有同步数据库缺少 server.key，请从同一份备份恢复密钥。')
    try { writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  const key = readFileSync(path)
  if (key.length !== 32) throw new Error('server.key 无效。')
  return key
}

export class SyncStore {
  private readonly db: DatabaseSync
  private readonly key: Buffer
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const databasePath = join(directory, 'sync.sqlite')
    this.key = storageKey(directory, databasePath)
    this.db = new DatabaseSync(databasePath)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (hash BLOB PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS expiry ON sessions(expires);
        CREATE TABLE IF NOT EXISTS revisions (user INTEGER NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(user, revision));
        CREATE TABLE IF NOT EXISTS receipts (user INTEGER NOT NULL, request TEXT NOT NULL, digest BLOB NOT NULL, revision INTEGER NOT NULL, conflicts BLOB NOT NULL, PRIMARY KEY(user, request), FOREIGN KEY(user, revision) REFERENCES revisions(user, revision));
      `)
      const check = createHmac('sha256', this.key).update('myssh-sync-storage-v1').digest()
      this.db.prepare('INSERT OR IGNORE INTO metadata VALUES (?, ?)').run('key-check', check)
      const saved = this.db.prepare('SELECT value FROM metadata WHERE name = ?').get('key-check')
      if (!Buffer.from(saved!.value as Uint8Array).equals(check)) throw new Error('server.key 与此同步数据库不匹配。')
    } catch (error) { this.close(); throw error }
  }

  close() { this.db.close(); this.key.fill(0) }

  async createUser(username: string, password: string, { issueSession = false } = {}) {
    const credentials = syncRegistrationSchema.safeParse({ username, password })
    if (!credentials.success) throw new RequestError(400, credentials.error.issues[0].message)
    const salt = randomBytes(16)
    const hash = await passwordHash(password, salt)
    return this.transaction(() => {
      const result = this.db.prepare('INSERT INTO users(name,salt,hash) VALUES (?,?,?) ON CONFLICT(name) DO NOTHING').run(credentials.data.username, salt, hash)
      if (!result.changes) throw new RequestError(409, '该用户名已存在。')
      if (issueSession) return this.createSession(result.lastInsertRowid)
    })
  }

  async login(username: string, password: string) {
    const user = this.db.prepare('SELECT id,salt,hash FROM users WHERE name = ?').get(username)
    const hash = await passwordHash(password, user ? user.salt as Uint8Array : dummySalt)
    if (!timingSafeEqual(hash, user ? user.hash as Uint8Array : dummyHash) || !user) throw new RequestError(401, '用户名或密码错误。')
    return this.createSession(Number(user.id))
  }

  private createSession(userId: number | bigint) {
    const token = randomBytes(32).toString('hex')
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digestToken(token), userId, Date.now() + sessionLifetime)
    return { token }
  }

  authenticate(auth: string | undefined) {
    const token = /^Bearer ([0-9a-f]{64})$/i.exec(auth ?? '')?.[1]
    const user = token && this.db.prepare('SELECT user FROM sessions WHERE hash = ? AND expires > ?').get(digestToken(token), Date.now())
    if (!user || !token) throw new RequestError(401, '请重新登录同步服务器。')
    return { user: Number(user.user), token }
  }
  logout(token: string) { this.db.prepare('DELETE FROM sessions WHERE hash = ?').run(digestToken(token)) }

  revision(user: number): number {
    const head = this.db.prepare('SELECT MAX(revision) AS rev FROM revisions WHERE user = ?').get(user)
    return Number(head?.rev)
  }

  private encrypt(text: string, context: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(context))
    return Buffer.concat([nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }
  private decrypt(data: Uint8Array, context: string) {
    const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(data.subarray(-16))
    return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8')
  }
  private loadRevision(user: number, revision: number): SyncDocument {
    const row = this.db.prepare('SELECT data FROM revisions WHERE user = ? AND revision = ?').get(user, revision)
    if (!row) throw new RequestError(409, '同步基准版本不存在，请检查服务器和账号。')
    const saved = JSON.parse(this.decrypt(row.data as Uint8Array, `revision:${user}:${revision}`))
    return upgradeSyncDocument(persistedSyncDocumentSchema.parse(saved))
  }

  sync(user: number, request: z.infer<typeof syncRequestSchema>): SyncResult {
    return this.transaction(() => this.merge(user, request))
  }

  private transaction<Result>(operation: () => Result): Result {
    // The transaction also serializes another service process using this database.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.db.exec('COMMIT')
      return result
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private merge(user: number, { baseRevision, document, requestId }: z.infer<typeof syncRequestSchema>): SyncResult {
    const receiptContext = `receipt:${user}:${requestId}`
    const digest = requestId ? createHmac('sha256', this.key).update(JSON.stringify([baseRevision, document])).digest() : undefined
    if (requestId && digest) {
      const previous = this.db.prepare('SELECT * FROM receipts WHERE user = ? AND request = ?').get(user, requestId)
      if (previous) {
        if (!Buffer.from(previous.digest as Uint8Array).equals(digest)) throw new RequestError(409, '请求标识已用于其他更改。')
        const revision = Number(previous.revision)
        const conflicts = JSON.parse(this.decrypt(previous.conflicts as Uint8Array, receiptContext))
        return { revision, document: this.loadRevision(user, revision), conflicts }
      }
    }
    let revision = this.revision(user)
    const remote = revision ? this.loadRevision(user, revision) : null
    const base = baseRevision === null ? null : baseRevision === revision ? remote : this.loadRevision(user, baseRevision)
    const merged = mergeDocuments(base, upgradeSyncDocument(document, base), remote)
    const encoded = JSON.stringify(merged.document)
    // Reserve the requestId and base revision envelope so this document can be sent back.
    if (Buffer.byteLength(encoded) + 128 > documentLimit) throw new RequestError(413, '合并后的工作区超过大小限制。')
    const changed = !remote || encoded !== JSON.stringify(remote)
    if (changed) revision++
    const result = syncResultSchema.safeParse({ ...merged, revision })
    if (!result.success) throw new RequestError(422, '合并后的工作区超出配置范围。')
    if (Buffer.byteLength(JSON.stringify(result.data)) > documentLimit) throw new RequestError(413, '合并结果超过大小限制。')
    if (changed) {
      const sealed = this.encrypt(encoded, `revision:${user}:${revision}`)
      this.db.prepare('INSERT INTO revisions VALUES (?,?,?)').run(user, revision, sealed)
    }
    // A poll with an unchanged base must still observe a later revision on its next run.
    if (requestId && digest && revision !== baseRevision) {
      this.db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)').run(user, requestId, digest, revision, this.encrypt(JSON.stringify(result.data.conflicts), receiptContext))
    }
    return result.data
  }
}
