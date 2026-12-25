import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export const CURRENT_SCHEMA_VERSION = 2

export type DatabaseStats = {
  schemaVersion: number
  users: number
  admins: number
  disabledUsers: number
  activeSessions: number
  totalRevisions: number
  totalAuditLogs: number
  dbBytes: number
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfter?: number
  ) {
    super(message)
    this.name = 'RequestError'
  }
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Only add management metadata. Existing revision numbers, ciphertext, session
// hashes and request receipts must keep their original meaning across upgrades.
export function migrate(db: DatabaseSync) {
  transaction(db, () => {
    let version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version === CURRENT_SCHEMA_VERSION) return
    if (version < 0 || version > CURRENT_SCHEMA_VERSION) {
      throw new Error('同步数据库版本较新，请升级服务器。')
    }
    if (version === 0) {
      db.exec(`
        ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN workspace_id TEXT;
        UPDATE users SET workspace_id = lower(hex(randomblob(16)));
        CREATE UNIQUE INDEX workspace_id ON users(workspace_id);
        INSERT INTO metadata SELECT 'last-user-id', coalesce(max(id), 0) FROM users;
        CREATE TRIGGER user_metadata AFTER INSERT ON users BEGIN
          UPDATE metadata SET value = max(value, NEW.id) WHERE name = 'last-user-id';
          UPDATE users SET workspace_id = lower(hex(randomblob(16))) WHERE id = NEW.id AND workspace_id IS NULL;
        END;

        -- Earlier binaries use positional INSERTs for sessions, revisions, and receipts.
        -- Keep their table shapes so a rolling upgrade or image rollback can still write.
        CREATE TABLE session_details (
          hash BLOB PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
          public_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
          kind TEXT NOT NULL DEFAULT 'desktop', label TEXT NOT NULL DEFAULT '旧版客户端'
        );
        INSERT INTO session_details(hash) SELECT hash FROM sessions;
        CREATE TRIGGER session_metadata AFTER INSERT ON sessions BEGIN
          INSERT INTO session_details(hash) VALUES (NEW.hash);
        END;
        CREATE INDEX account_sessions ON sessions(user, expires);
        CREATE TABLE revision_details (
          user INTEGER NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL, source TEXT NOT NULL,
          PRIMARY KEY(user,revision), FOREIGN KEY(user,revision) REFERENCES revisions(user,revision) ON DELETE CASCADE
        );
        PRAGMA user_version = 1;
      `)
      version = 1
    }
    if (version === 1) {
      db.exec(`
        ALTER TABLE session_details ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE session_details ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE session_details ADD COLUMN ip TEXT NOT NULL DEFAULT '';
        ALTER TABLE revision_details ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE revision_details ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
        UPDATE revision_details
          SET bytes = coalesce((SELECT length(r.data) FROM revisions r WHERE r.user = revision_details.user AND r.revision = revision_details.revision), 0)
          WHERE bytes = 0;

        -- Keep receipts' exact 5-column positional layout; store timestamps in receipt_details.
        CREATE TABLE receipt_details (
          user INTEGER NOT NULL,
          request TEXT NOT NULL,
          created INTEGER NOT NULL,
          PRIMARY KEY(user, request),
          FOREIGN KEY(user, request) REFERENCES receipts(user, request) ON DELETE CASCADE
        );
        CREATE INDEX receipt_details_created ON receipt_details(created);
        INSERT OR IGNORE INTO receipt_details(user, request, created)
          SELECT user, request, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM receipts;
        CREATE TRIGGER receipt_metadata AFTER INSERT ON receipts BEGIN
          INSERT OR IGNORE INTO receipt_details(user, request, created)
            VALUES (NEW.user, NEW.request, CAST(unixepoch('subsec') * 1000 AS INTEGER));
        END;

        CREATE TABLE audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user INTEGER,
          actor_name TEXT NOT NULL,
          action TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          ip TEXT NOT NULL DEFAULT '',
          created INTEGER NOT NULL
        );
        CREATE INDEX audit_user_created ON audit_logs(user, created DESC);
        CREATE INDEX audit_created ON audit_logs(created DESC);
        PRAGMA user_version = 2;
      `)
    }
  })
}

export function checkDatabaseHealth(db: DatabaseSync): boolean {
  try {
    const row = db.prepare('SELECT 1 AS ok').get()
    return Number(row?.ok) === 1
  } catch {
    return false
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

export function getDatabaseStats(db: DatabaseSync, dbPath: string): DatabaseStats {
  const now = Date.now()
  const schemaVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
  const usersRow = db.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN admin != 0 THEN 1 ELSE 0 END), 0) AS admins,
      COALESCE(SUM(CASE WHEN disabled != 0 THEN 1 ELSE 0 END), 0) AS disabled
    FROM users
  `).get()
  const activeSessions = Number(
    db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires > ?').get(now)?.n ?? 0
  )
  const totalRevisions = Number(
    db.prepare('SELECT COUNT(*) AS n FROM revisions').get()?.n ?? 0
  )
  const totalAuditLogs = Number(
    db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()?.n ?? 0
  )
  let dbBytes = fileSize(dbPath) + fileSize(dbPath + '-wal')
  if (dbBytes === 0) {
    const pageCount = Number(db.prepare('PRAGMA page_count').get()?.page_count ?? 0)
    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size ?? 0)
    dbBytes = pageCount * pageSize
  }
  return {
    schemaVersion,
    users: Number(usersRow?.total ?? 0),
    admins: Number(usersRow?.admins ?? 0),
    disabledUsers: Number(usersRow?.disabled ?? 0),
    activeSessions,
    totalRevisions,
    totalAuditLogs,
    dbBytes
  }
}

export function vacuumBackup(db: DatabaseSync, destPath: string): void {
  if (!destPath || destPath.includes('\0')) {
    throw new Error('备份路径无效。')
  }
  const target = resolve(destPath)
  if (existsSync(target)) {
    throw new Error('备份目标文件已存在，请指定新的路径。')
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  db.prepare('VACUUM INTO ?').run(target)
  try {
    chmodSync(target, 0o600)
  } catch {
    // Ignore permission adjustments on filesystems that do not support POSIX modes.
  }
}
