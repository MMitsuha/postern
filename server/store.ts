import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { persistedSyncDocumentSchema, syncResultSchema, upgradeSyncDocument, type SyncDocument, type SyncResult } from '../src/shared/sync'
import { documentLimit, syncRequestSchema } from '../src/shared/sync-protocol'
import { Teams } from './teams'
import { Accounts, pageSize } from './accounts'
import { migrate, transaction, RequestError } from './database'
import { mergeDocuments } from '../src/shared/sync-merge'

export type HistoryRow = { revision: number; source: string | null; created: number | null }

function encodeDocument(document: SyncDocument) {
  const encoded = JSON.stringify(document)
  // Leave room for the request ID and base revision when a client sends it back.
  if (Buffer.byteLength(encoded) + 128 > documentLimit) throw new RequestError(413, '工作区超过大小限制。')
  return encoded
}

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
  readonly accounts: Accounts
  readonly teams: Teams
  private readonly db: DatabaseSync
  private readonly key: Buffer
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const databasePath = join(directory, 'sync.sqlite')
    this.key = storageKey(directory, databasePath)
    this.db = new DatabaseSync(databasePath)
    this.accounts = new Accounts(this.db)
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
      migrate(this.db)
      this.teams=new Teams(this.db)
    } catch (error) { this.close(); throw error }
  }

  close() { this.db.close(); this.key.fill(0) }

  csrfToken(secret: string) {
    return createHmac('sha256', this.key).update('web-csrf:' + secret).digest('hex')
  }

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

  history(user: number, offset: number) {
    return this.db.prepare(`SELECT revision, source, created FROM revisions LEFT JOIN revision_details USING (user, revision)
      WHERE user = ? ORDER BY revision DESC LIMIT ? OFFSET ?`)
      .all(user, pageSize + 1, offset) as HistoryRow[]
  }

  pull(user: number, previous: number): SyncResult | undefined {
    const revision = this.revision(user)
    if (previous > revision) throw new RequestError(409, '服务器版本早于本机同步基准，请检查服务器数据。')
    if (previous !== revision) return { revision, document: this.loadRevision(user, revision), conflicts: [] }
  }

  private saveRevision(user: number, revision: number, encoded: string, source: string) {
    const sealed = this.encrypt(encoded, `revision:${user}:${revision}`)
    this.db.prepare('INSERT INTO revisions(user,revision,data) VALUES (?,?,?)').run(user, revision, sealed)
    this.db.prepare('INSERT INTO revision_details(user,revision,created,source) VALUES (?,?,?,?)').run(user, revision, Date.now(), source)
  }

  restore(user: number, from: number, expected: number) {
    return transaction(this.db, () => {
      const head = this.revision(user)
      if (head !== expected || from >= head) throw new RequestError(409, '当前版本已变更，请刷新版本历史后重试。')
      const document = this.loadRevision(user, from)
      if (!document.vault && this.loadRevision(user, head).vault) throw new RequestError(409, '不能将加密工作区恢复为旧版未加密数据。')
      this.saveRevision(user, head + 1, encodeDocument(document), `网页恢复 · 版本 ${from}`)
      return head + 1
    })
  }

  sync(user: number, request: z.infer<typeof syncRequestSchema>, source: string): SyncResult {
    return transaction(this.db, () => this.merge(user, request, source))
  }

  private merge(user: number, { baseRevision, document, requestId }: z.infer<typeof syncRequestSchema>, source: string): SyncResult {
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
    const current = upgradeSyncDocument(document, base)
    if (remote?.vault && !current.vault) throw new RequestError(409, '工作区已加密，请升级并重新登录。')
    if (current.vault && (baseRevision ?? 0) !== revision) throw new RequestError(409, '工作区已更新，请重新合并。')
    const merged = current.vault ? { document: current, conflicts: [] } : mergeDocuments(base, current, remote)
    const encoded = encodeDocument(merged.document)
    const changed = !remote || encoded !== JSON.stringify(remote)
    if (changed) revision++
    const result = syncResultSchema.safeParse({ ...merged, revision })
    if (!result.success) throw new RequestError(422, '合并后的工作区超出配置范围。')
    if (Buffer.byteLength(JSON.stringify(result.data)) > documentLimit) throw new RequestError(413, '合并结果超过大小限制。')
    if (changed) this.saveRevision(user, revision, encoded, source)
    // A poll with an unchanged base must still observe a later revision on its next run.
    if (requestId && digest && revision !== baseRevision) {
      this.db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)').run(user, requestId, digest, revision, this.encrypt(JSON.stringify(result.data.conflicts), receiptContext))
    }
    return result.data
  }
}
