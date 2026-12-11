import type { DatabaseSync } from 'node:sqlite'

export class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

// Only add management metadata. Existing revision numbers, ciphertext, session
// hashes and request receipts must keep their original meaning across upgrades.
export function migrate(db: DatabaseSync) {
  transaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version === 1) return
    if (version !== 0) throw new Error('同步数据库版本较新，请升级服务器。')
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

      -- Earlier binaries use positional INSERTs for sessions and revisions.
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
  })
}
