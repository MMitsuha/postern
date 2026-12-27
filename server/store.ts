import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  persistedSyncDocumentSchema,
  syncResultSchema,
  upgradeSyncDocument,
  type SyncDocument,
  type SyncResult
} from '../src/shared/sync'
import { mergeDocuments } from '../src/shared/sync-merge'
import { documentLimit, syncRequestSchema } from '../src/shared/sync-protocol'
import { Teams } from './teams'
import { Projects } from './projects'
import { Accounts, pageSize } from './accounts'
import { AuditLog } from './audit'
import { ServerKeyring } from './crypto'
import {
  checkDatabaseHealth,
  getDatabaseStats,
  migrate,
  RequestError,
  transaction,
  vacuumBackup,
  type DatabaseStats
} from './database'

export type HistoryRow = {
  revision: number
  source: string | null
  created: number | null
  bytes?: number | null
  encrypted?: number | null
}

export type SyncStoreOptions = {
  maxRevisions?: number | null
  auditMaxRows?: number
}

export type WorkspaceSummary = {
  revision: number
  encrypted: boolean
  totalBytes: number
  latestBytes: number
  revisionCount: number
  activeSessions: number
  auditCount: number
}

export type PruneOptions = {
  keepRevisions?: number
  receiptMaxAgeMs?: number
  auditMaxAgeMs?: number
}

export type PruneResult = {
  expiredSessions: number
  expiredReceipts: number
  prunedRevisions: number
  prunedAuditLogs: number
}

const DEFAULT_RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_AUDIT_MAX_ROWS = 5000

function encodeDocument(document: SyncDocument) {
  const encoded = JSON.stringify(document)
  // Leave room for the request ID and base revision when a client sends it back.
  if (Buffer.byteLength(encoded) + 128 > documentLimit) throw new RequestError(413, '工作区超过大小限制。')
  return encoded
}

export class SyncStore {
  readonly accounts: Accounts
  readonly projects: Projects
  readonly audit: AuditLog
  readonly teams: Teams
  private readonly db: DatabaseSync
  private readonly keyring: ServerKeyring
  private readonly databasePath: string
  private readonly maxRevisions: number | null
  private readonly auditMaxRows: number
  private closed = false

  constructor(directory: string, options: SyncStoreOptions = {}) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.databasePath = join(directory, 'sync.sqlite')
    this.maxRevisions = options.maxRevisions !== undefined && options.maxRevisions !== null && Number.isInteger(options.maxRevisions) && options.maxRevisions >= 5
      ? options.maxRevisions
      : null
    this.auditMaxRows = options.auditMaxRows !== undefined && Number.isInteger(options.auditMaxRows) && options.auditMaxRows >= 0
      ? options.auditMaxRows
      : DEFAULT_AUDIT_MAX_ROWS
    this.keyring = new ServerKeyring(directory, this.databasePath)
    this.db = new DatabaseSync(this.databasePath)
    this.accounts = new Accounts(this.db)
    this.audit = new AuditLog(this.db, this.auditMaxRows)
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
      this.keyring.verifyKeyCheck(this.db)
      migrate(this.db)
      this.teams = new Teams(this.db)
      this.projects = new Projects(this.db)
    } catch (error) {
      this.close()
      throw error
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } finally {
      this.keyring.destroy()
    }
  }

  health(): boolean {
    if (this.closed) return false
    return checkDatabaseHealth(this.db)
  }

  stats(): DatabaseStats {
    return getDatabaseStats(this.db, this.databasePath)
  }

  backupTo(destPath: string): void {
    vacuumBackup(this.db, destPath)
  }

  csrfToken(secret: string) {
    return this.keyring.csrfToken(secret)
  }

  revision(user: number): number {
    const head = this.db.prepare('SELECT MAX(revision) AS rev FROM revisions WHERE user = ?').get(user)
    return Number(head?.rev ?? 0)
  }

  private loadRevision(user: number, revision: number): SyncDocument {
    const row = this.db.prepare('SELECT data FROM revisions WHERE user = ? AND revision = ?').get(user, revision)
    if (!row) throw new RequestError(409, '同步基准版本不存在，请检查服务器和账号。')
    const saved = JSON.parse(this.keyring.open(row.data as Uint8Array, `revision:${user}:${revision}`))
    return upgradeSyncDocument(persistedSyncDocumentSchema.parse(saved))
  }

  isEncrypted(user: number): boolean {
    const head = this.revision(user)
    if (!head) return false
    const detail = this.db.prepare('SELECT encrypted FROM revision_details WHERE user = ? AND revision = ?').get(user, head)
    if (detail && Number(detail.encrypted) === 1) return true
    const encrypted = Boolean(this.loadRevision(user, head).vault)
    if (encrypted && detail) {
      try {
        this.db.prepare('UPDATE revision_details SET encrypted = 1 WHERE user = ? AND revision = ?').run(user, head)
      } catch {
        // Ignore transient write failures while lazily backfilling v1 encryption metadata.
      }
    }
    return encrypted
  }

  workspaceSummary(user: number): WorkspaceSummary {
    const head = this.revision(user)
    const totals = this.db.prepare(
      'SELECT COUNT(*) AS count, COALESCE(SUM(length(data)), 0) AS totalBytes FROM revisions WHERE user = ?'
    ).get(user)
    const latest = head
      ? this.db.prepare('SELECT length(data) AS bytes FROM revisions WHERE user = ? AND revision = ?').get(user, head)
      : undefined
    return {
      revision: head,
      encrypted: this.isEncrypted(user),
      totalBytes: Number(totals?.totalBytes ?? 0),
      latestBytes: Number(latest?.bytes ?? 0),
      revisionCount: Number(totals?.count ?? 0),
      activeSessions: this.accounts.countSessions(user),
      auditCount: this.audit.countForUser(user)
    }
  }

  history(user: number, offset: number): HistoryRow[] {
    const rows = this.db.prepare(`SELECT r.revision, d.source, d.created, d.bytes, d.encrypted
      FROM revisions r LEFT JOIN revision_details d USING (user, revision)
      WHERE r.user = ? ORDER BY r.revision DESC LIMIT ? OFFSET ?`)
      .all(user, pageSize + 1, offset) as Array<{
        revision: number
        source: string | null
        created: number | null
        bytes: number | null
        encrypted: number | null
      }>
    return rows.map(row => {
      const entry: HistoryRow = {
        revision: Number(row.revision),
        source: row.source,
        created: row.created === null ? null : Number(row.created)
      }
      if (row.bytes !== null) entry.bytes = Number(row.bytes)
      if (row.encrypted !== null) entry.encrypted = Number(row.encrypted)
      return entry
    })
  }

  pull(user: number, previous: number): SyncResult | undefined {
    const revision = this.revision(user)
    if (previous > revision) throw new RequestError(409, '服务器版本早于本机同步基准，请检查服务器数据。')
    if (previous !== revision) return { revision, document: this.loadRevision(user, revision), conflicts: [] }
  }

  private trimUserRevisions(user: number, keepRevisions: number): number {
    const keep = Math.max(1, Math.floor(keepRevisions))
    const result = this.db.prepare(`
      DELETE FROM revisions
      WHERE user = ?
        AND revision < (SELECT COALESCE(MAX(revision), 0) FROM revisions WHERE user = ?)
        AND revision NOT IN (
          SELECT revision FROM revisions WHERE user = ? ORDER BY revision DESC LIMIT ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM receipts rc WHERE rc.user = revisions.user AND rc.revision = revisions.revision
        )
    `).run(user, user, user, keep)
    return Number(result.changes)
  }

  private saveRevision(user: number, revision: number, encoded: string, source: string, encrypted: boolean) {
    const sealed = this.keyring.seal(encoded, `revision:${user}:${revision}`)
    this.db.prepare('INSERT INTO revisions(user,revision,data) VALUES (?,?,?)').run(user, revision, sealed)
    this.db.prepare('INSERT INTO revision_details(user,revision,created,source,bytes,encrypted) VALUES (?,?,?,?,?,?)')
      .run(user, revision, Date.now(), source, sealed.length, encrypted ? 1 : 0)
    if (this.maxRevisions !== null) {
      this.trimUserRevisions(user, this.maxRevisions)
    }
  }

  restore(user: number, from: number, expected: number) {
    return transaction(this.db, () => {
      const head = this.revision(user)
      if (head !== expected || from >= head) throw new RequestError(409, '当前版本已变更，请刷新版本历史后重试。')
      const document = this.loadRevision(user, from)
      if (!document.vault && this.loadRevision(user, head).vault) {
        throw new RequestError(409, '不能将加密工作区恢复为旧版未加密数据。')
      }
      this.saveRevision(user, head + 1, encodeDocument(document), `网页恢复 · 版本 ${from}`, Boolean(document.vault))
      return head + 1
    })
  }

  sync(user: number, request: z.infer<typeof syncRequestSchema>, source: string): SyncResult {
    return transaction(this.db, () => this.merge(user, request, source))
  }

  private merge(user: number, { baseRevision, document, requestId }: z.infer<typeof syncRequestSchema>, source: string): SyncResult {
    const receiptContext = `receipt:${user}:${requestId}`
    const digest = requestId ? this.keyring.hmac('', JSON.stringify([baseRevision, document])) : undefined
    if (requestId && digest) {
      const previous = this.db.prepare('SELECT * FROM receipts WHERE user = ? AND request = ?').get(user, requestId)
      if (previous) {
        if (!Buffer.from(previous.digest as Uint8Array).equals(digest)) {
          throw new RequestError(409, '请求标识已用于其他更改。')
        }
        const revision = Number(previous.revision)
        const conflicts = JSON.parse(this.keyring.open(previous.conflicts as Uint8Array, receiptContext))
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
    if (changed) this.saveRevision(user, revision, encoded, source, Boolean(merged.document.vault))
    // A poll with an unchanged base must still observe a later revision on its next run.
    if (requestId && digest && revision !== baseRevision) {
      this.db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)').run(
        user,
        requestId,
        digest,
        revision,
        this.keyring.seal(JSON.stringify(result.data.conflicts), receiptContext)
      )
    }
    return result.data
  }

  prune(options: PruneOptions = {}): PruneResult {
    const result = transaction(this.db, () => {
      const now = Date.now()
      const expiredSessions = this.accounts.pruneExpiredSessions(now)
      const receiptMaxAgeMs = options.receiptMaxAgeMs ?? DEFAULT_RECEIPT_TTL_MS
      const receiptCutoff = now - Math.max(0, receiptMaxAgeMs)
      const expiredReceipts = Number(
        this.db.prepare(`
          DELETE FROM receipts
          WHERE EXISTS (
            SELECT 1 FROM receipt_details rd
            WHERE rd.user = receipts.user AND rd.request = receipts.request AND rd.created <= ?
          )
        `).run(receiptCutoff).changes
      )
      const keepTarget = options.keepRevisions ?? this.maxRevisions
      let prunedRevisions = 0
      if (keepTarget !== null && keepTarget !== undefined) {
        const users = this.db.prepare('SELECT DISTINCT user FROM revisions').all() as Array<{ user: number }>
        for (const { user } of users) {
          prunedRevisions += this.trimUserRevisions(Number(user), keepTarget)
        }
      }
      const prunedAuditLogs = this.audit.prune(this.auditMaxRows, options.auditMaxAgeMs)
      return { expiredSessions, expiredReceipts, prunedRevisions, prunedAuditLogs }
    })
    this.db.exec('PRAGMA optimize')
    return result
  }
}
