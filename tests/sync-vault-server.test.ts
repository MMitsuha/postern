import { spawnSync } from 'node:child_process'
import { createCipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { pageSize, type Actor } from '../server/accounts'
import type { AuditRow } from '../server/audit'
import { createLogger, loadServerConfig, readSyncEnv, resolveServerConfig } from '../server/config'
import { hashPassword, hashToken, SCRYPT_PARAMS, ServerKeyring, verifyPasswordHash } from '../server/crypto'
import { CURRENT_SCHEMA_VERSION, RequestError } from '../server/database'
import { AccountLimiter, clientAddress, errorHeaders, publicError } from '../server/http'
import { SyncNotifications } from '../server/notifications'
import { SyncStore } from '../server/store'
import { adminView, auditView, historyView, layout, overviewView, sessionView, signInView } from '../server/views'
import { createWorkspace } from '../src/shared/defaults'
import type { SyncDocument } from '../src/shared/sync'

const PASSWORD = 'vault-verifier-password-123'
const CLI_BUNDLE = resolve('.cache/sync-server/sync.mjs')
const tempDirs: string[] = []

function makeTempDir(prefix = 'postern-vault-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeDoc(fontSize = 14): SyncDocument {
  const settings = { ...createWorkspace().settings, fontSize }
  return {
    settings,
    hosts: [],
    snippets: [],
    identities: [],
    knownHosts: {},
    cloud: { endpoint: '', username: '', password: '', lastBackup: '' }
  }
}

function makeEncryptedDoc(seedChar = 'A'): SyncDocument {
  return {
    ...makeDoc(),
    vault: Buffer.from(seedChar.repeat(64), 'utf8').toString('base64')
  }
}

function rawSeal(key: Buffer, plaintext: string, context: string): Buffer {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(context))
  return Buffer.concat([nonce, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()])
}

function mockRequest(remoteAddress: string, headers: Record<string, string | string[] | undefined> = {}): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress }
  } as unknown as IncomingMessage
}

class MockServerResponse extends EventEmitter {
  statusCode = 200
  headers: OutgoingHttpHeaders = {}
  headersSent = false
  writableEnded = false
  destroyed = false
  chunks: string[] = []
  writeReturns = true

  writeHead(status: number, headers?: OutgoingHttpHeaders) {
    this.statusCode = status
    this.headersSent = true
    if (headers) this.headers = { ...this.headers, ...headers }
    return this
  }

  write(chunk: string | Uint8Array): boolean {
    this.chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return this.writeReturns
  }

  end(chunk?: string | Uint8Array) {
    if (chunk !== undefined) this.write(chunk)
    this.writableEnded = true
    this.emit('close')
    return this
  }

  destroy() {
    if (this.destroyed) return this
    this.destroyed = true
    this.emit('close')
    return this
  }

  simulateDisconnect() {
    this.destroyed = true
    this.emit('close')
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('config & logger (server/config.ts)', () => {
  it('prefers POSTERN_SYNC_* over MYSSH_SYNC_* and falls back when unset or empty', () => {
    const env: NodeJS.ProcessEnv = {
      MYSSH_SYNC_DIR: '/tmp/legacy-dir',
      POSTERN_SYNC_DIR: '/tmp/postern-dir',
      MYSSH_SYNC_HOST: '0.0.0.0',
      POSTERN_SYNC_HOST: '127.0.0.2',
      MYSSH_SYNC_PORT: '9001',
      POSTERN_SYNC_PORT: '9002',
      MYSSH_SYNC_SECURE_COOKIES: 'false',
      POSTERN_SYNC_SECURE_COOKIES: 'true',
      MYSSH_SYNC_TRUST_PROXY: '0',
      POSTERN_SYNC_TRUST_PROXY: '1',
      MYSSH_SYNC_MAX_REVISIONS: '10',
      POSTERN_SYNC_MAX_REVISIONS: '25',
      MYSSH_SYNC_RECEIPT_TTL_DAYS: '7',
      POSTERN_SYNC_RECEIPT_TTL_DAYS: '14',
      MYSSH_SYNC_AUDIT_MAX_ROWS: '500',
      POSTERN_SYNC_AUDIT_MAX_ROWS: '2000',
      MYSSH_SYNC_MAX_CONNECTIONS: '64',
      POSTERN_SYNC_MAX_CONNECTIONS: '256',
      MYSSH_SYNC_MAX_SUBSCRIBERS: '100',
      POSTERN_SYNC_MAX_SUBSCRIBERS: '200',
      MYSSH_SYNC_MAX_USER_SUBSCRIBERS: '4',
      POSTERN_SYNC_MAX_USER_SUBSCRIBERS: '12',
      MYSSH_SYNC_SHUTDOWN_TIMEOUT_MS: '1000',
      POSTERN_SYNC_SHUTDOWN_TIMEOUT_MS: '5000',
      MYSSH_SYNC_LOG_LEVEL: 'error',
      POSTERN_SYNC_LOG_LEVEL: 'debug'
    }

    const cfg = loadServerConfig(env)
    expect(cfg).toEqual({
      directory: resolve('/tmp/postern-dir'),
      host: '127.0.0.2',
      port: 9002,
      secureCookies: true,
      trustProxy: true,
      maxRevisions: 25,
      receiptTtlMs: 14 * 24 * 60 * 60 * 1000,
      auditMaxRows: 2000,
      maxConnections: 256,
      maxSubscribers: 200,
      maxUserSubscribers: 12,
      shutdownTimeoutMs: 5000,
      logLevel: 'debug'
    })

    // Empty POSTERN_SYNC_* falls back to MYSSH_SYNC_*.
    expect(readSyncEnv({ POSTERN_SYNC_PORT: '', MYSSH_SYNC_PORT: '7777' }, 'PORT')).toBe('7777')
    const legacyOnly = loadServerConfig({
      MYSSH_SYNC_HOST: '0.0.0.0',
      MYSSH_SYNC_PORT: '8888',
      MYSSH_SYNC_MAX_REVISIONS: '0'
    })
    expect(legacyOnly.host).toBe('0.0.0.0')
    expect(legacyOnly.port).toBe(8888)
    expect(legacyOnly.maxRevisions).toBeNull()
  })

  it('rejects invalid ports, maxRevisions, booleans, and log levels', () => {
    for (const badPort of ['-1', '65536', '8787.5', 'abc', '999999']) {
      expect(() => loadServerConfig({ POSTERN_SYNC_PORT: badPort })).toThrow(/PORT/)
    }
    for (const badMax of ['1', '4', '-5', 'abc', '10.5']) {
      expect(() => loadServerConfig({ POSTERN_SYNC_MAX_REVISIONS: badMax })).toThrow(/MAX_REVISIONS/)
    }
    expect(loadServerConfig({ POSTERN_SYNC_MAX_REVISIONS: 'unlimited' }).maxRevisions).toBeNull()
    expect(loadServerConfig({ POSTERN_SYNC_MAX_REVISIONS: 'none' }).maxRevisions).toBeNull()
    expect(loadServerConfig({ POSTERN_SYNC_MAX_REVISIONS: '5' }).maxRevisions).toBe(5)

    expect(() => loadServerConfig({ POSTERN_SYNC_TRUST_PROXY: 'maybe' })).toThrow(/TRUST_PROXY/)
    expect(() => loadServerConfig({ POSTERN_SYNC_LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/)
    expect(() => loadServerConfig({ POSTERN_SYNC_MAX_SUBSCRIBERS: '10', POSTERN_SYNC_MAX_USER_SUBSCRIBERS: '11' }))
      .toThrow(/MAX_USER_SUBSCRIBERS/)

    expect(resolveServerConfig('/tmp/demo', { maxRevisions: 3 }).maxRevisions).toBeNull()
    expect(resolveServerConfig('/tmp/demo', { maxRevisions: 8 }).maxRevisions).toBe(8)
  })

  it('redacts sensitive fields, bearer tokens, and session cookies in structured logs', () => {
    const entries: Array<{ level: string; parsed: Record<string, unknown>; raw: string }> = []
    const logger = createLogger('debug', (line, level) => {
      entries.push({ level, parsed: JSON.parse(line) as Record<string, unknown>, raw: line })
    })

    logger.info('auth.attempt', {
      username: 'alice',
      password: 'super-secret-password',
      token: 'abcdef0123456789abcdef0123456789',
      cookie: 'postern_session=deadbeef',
      secret: 'top-secret-value',
      key: 'raw-32-byte-key',
      nested: {
        apiKey: 'ak-123456',
        serverKey: 'sk-123456',
        authorization: 'Bearer abcdef1234567890',
        safeNote: 'Bearer secretTokenValue123456 with postern_session=0123456789abcdef and postern_login=fedcba9876543210'
      },
      err: new Error('failed with Bearer topSecretToken999\ninjected')
    })

    expect(entries).toHaveLength(1)
    const { parsed, raw } = entries[0]
    expect(parsed.username).toBe('alice')
    expect(parsed.password).toBe('[REDACTED]')
    expect(parsed.token).toBe('[REDACTED]')
    expect(parsed.cookie).toBe('[REDACTED]')
    expect(parsed.secret).toBe('[REDACTED]')
    expect(parsed.key).toBe('[REDACTED]')

    const nested = parsed.nested as Record<string, unknown>
    expect(nested.apiKey).toBe('[REDACTED]')
    expect(nested.serverKey).toBe('[REDACTED]')
    expect(nested.authorization).toBe('[REDACTED]')
    expect(nested.safeNote).toContain('Bearer [REDACTED]')
    expect(nested.safeNote).toContain('postern_session=[REDACTED]')
    expect(nested.safeNote).toContain('postern_login=[REDACTED]')

    const err = parsed.err as { name: string; message: string }
    expect(err.message).toContain('Bearer [REDACTED]')
    expect(err.message).not.toContain('\n')

    for (const leaked of [
      'super-secret-password',
      'abcdef0123456789',
      'deadbeef',
      'top-secret-value',
      'raw-32-byte-key',
      'ak-123456',
      'sk-123456',
      'secretTokenValue123456',
      '0123456789abcdef',
      'fedcba9876543210',
      'topSecretToken999'
    ]) {
      expect(raw).not.toContain(leaked)
    }

    const silentEntries: string[] = []
    const silent = createLogger('silent', line => silentEntries.push(line))
    silent.error('boom')
    expect(silentEntries).toHaveLength(0)
  })
})

describe('crypto & keyring (server/crypto.ts)', () => {
  it('creates 0600 server.key, rejects missing key with existing DB, and verifies key-check', () => {
    const dir = makeTempDir('postern-keyring-')
    const dbPath = join(dir, 'sync.sqlite')
    const keyPath = join(dir, 'server.key')

    const keyring = new ServerKeyring(dir, dbPath)
    expect(existsSync(keyPath)).toBe(true)
    expect(readFileSync(keyPath).length).toBe(32)
    if (process.platform !== 'win32') {
      expect(statSync(keyPath).mode & 0o777).toBe(0o600)
    }

    const db = new DatabaseSync(dbPath)
    try {
      db.exec('CREATE TABLE metadata (name TEXT PRIMARY KEY, value BLOB NOT NULL);')
      keyring.verifyKeyCheck(db)
      // Re-verifying with the same key succeeds.
      keyring.verifyKeyCheck(db)

      // Removing server.key while sync.sqlite exists must fail.
      rmSync(keyPath)
      expect(() => new ServerKeyring(dir, dbPath)).toThrow(/server\.key/)

      // Replacing server.key with an invalid length fails.
      writeFileSync(keyPath, randomBytes(16), { mode: 0o600 })
      expect(() => new ServerKeyring(dir, dbPath)).toThrow(/server\.key/)

      // Replacing server.key with a different valid 32-byte key fails verifyKeyCheck.
      writeFileSync(keyPath, randomBytes(32), { mode: 0o600 })
      const wrongKeyring = new ServerKeyring(dir, dbPath)
      try {
        expect(() => wrongKeyring.verifyKeyCheck(db)).toThrow(/不匹配/)
      } finally {
        wrongKeyring.destroy()
      }
    } finally {
      db.close()
      keyring.destroy()
    }
  })

  it('seals/opens with AAD verification, rejects tampered ciphertext, and zeroes key on destroy', () => {
    const dir = makeTempDir('postern-seal-')
    const keyring = new ServerKeyring(dir)
    try {
      const plaintext = JSON.stringify({ note: '敏感中文配置 🔐', revision: 7 })
      const sealed = keyring.seal(plaintext, 'revision:1:7')
      expect(keyring.open(sealed, 'revision:1:7')).toBe(plaintext)

      // Wrong AAD context must fail.
      expect(() => keyring.open(sealed, 'revision:1:8')).toThrow()
      expect(() => keyring.open(sealed, 'revision:2:7')).toThrow()

      // Flipping a bit in nonce, ciphertext body, or auth tag must fail.
      for (const index of [0, 14, sealed.length - 1]) {
        const tampered = Buffer.from(sealed)
        tampered[index] ^= 0xff
        expect(() => keyring.open(tampered, 'revision:1:7')).toThrow()
      }

      // Truncated ciphertext rejected cleanly.
      expect(() => keyring.open(Buffer.alloc(16), 'revision:1:7')).toThrow(/损坏/)
    } finally {
      keyring.destroy()
    }

    expect(() => keyring.seal('after-destroy', 'ctx')).toThrow(/关闭/)
    expect(() => keyring.hmac('ctx')).toThrow(/关闭/)
  })

  it('hashes and verifies passwords with scrypt and separates desktop/web token domains', async () => {
    const salt = randomBytes(16)
    const hash = await hashPassword(PASSWORD, salt)
    expect(hash.length).toBe(32)
    expect(await verifyPasswordHash(PASSWORD, salt, hash)).toBe(true)
    expect(await verifyPasswordHash(PASSWORD + '!', salt, hash)).toBe(false)
    expect(await verifyPasswordHash(PASSWORD, randomBytes(16), hash)).toBe(false)
    expect(await verifyPasswordHash(PASSWORD, salt, hash.subarray(0, 16))).toBe(false)

    const token = 'a'.repeat(64)
    expect(hashToken(token, 'desktop').equals(hashToken(token, 'web'))).toBe(false)
  })
})

describe('migrations, maintenance & SyncStore (server/database.ts, server/store.ts)', () => {
  it('migrates v0 -> v2 in place preserving users, session hashes, encrypted revisions, and receipts', async () => {
    const dir = makeTempDir('postern-mig-v0-')
    const key = randomBytes(32)
    const salt = randomBytes(16)
    const desktopToken = randomBytes(32).toString('hex')
    const requestId = 'a'.repeat(64)
    const encDoc = makeEncryptedDoc('V')

    writeFileSync(join(dir, 'server.key'), key, { mode: 0o600 })
    const oldDb = new DatabaseSync(join(dir, 'sync.sqlite'))
    try {
      oldDb.exec(`
        CREATE TABLE metadata (name TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL);
        CREATE TABLE sessions (hash BLOB PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
        CREATE TABLE revisions (user INTEGER NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(user, revision));
        CREATE TABLE receipts (user INTEGER NOT NULL, request TEXT NOT NULL, digest BLOB NOT NULL, revision INTEGER NOT NULL, conflicts BLOB NOT NULL, PRIMARY KEY(user, request), FOREIGN KEY(user, revision) REFERENCES revisions(user, revision));
      `)
      const keyCheck = createHmac('sha256', key).update('myssh-sync-storage-v1').digest()
      oldDb.prepare('INSERT INTO metadata VALUES (?, ?)').run('key-check', keyCheck)

      const hash = scryptSync(PASSWORD, salt, 32, SCRYPT_PARAMS)
      oldDb.prepare('INSERT INTO users VALUES (42, ?, ?, ?)').run('v0alice', salt, hash)
      oldDb.prepare('INSERT INTO sessions VALUES (?, 42, ?)').run(
        createHash('sha256').update(desktopToken).digest(),
        Date.now() + 3600_000
      )
      oldDb.prepare('INSERT INTO revisions VALUES (42, 1, ?)').run(
        rawSeal(key, JSON.stringify(encDoc), 'revision:42:1')
      )
      const digest = createHmac('sha256', key).update(JSON.stringify([null, encDoc])).digest()
      oldDb.prepare('INSERT INTO receipts VALUES (42, ?, ?, 1, ?)').run(
        requestId,
        digest,
        rawSeal(key, '[]', `receipt:42:${requestId}`)
      )
      expect(Number(oldDb.prepare('PRAGMA user_version').get()?.user_version)).toBe(0)
    } finally {
      oldDb.close()
    }

    const store = new SyncStore(dir)
    try {
      expect(store.stats().schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
      const actor = store.accounts.authenticate(desktopToken, 'desktop')
      expect(actor).toMatchObject({ user: 42, username: 'v0alice', admin: false, label: '旧版客户端' })
      expect(store.accounts.findByUsername('v0alice')?.workspaceId).toMatch(/^[a-f0-9]{32}$/)
      expect(store.pull(42, 0)).toEqual({ revision: 1, document: encDoc, conflicts: [] })
      expect(store.isEncrypted(42)).toBe(true)

      // Existing v0 receipt still replays idempotently.
      const replayed = store.sync(42, { baseRevision: null, document: encDoc, requestId }, 'Desktop')
      expect(replayed).toEqual({ revision: 1, document: encDoc, conflicts: [] })

      // Verify receipt_details was backfilled and audit_logs exists.
      const verifyDb = new DatabaseSync(join(dir, 'sync.sqlite'))
      try {
        const rd = verifyDb.prepare('SELECT created FROM receipt_details WHERE user = 42 AND request = ?').get(requestId)
        expect(Number(rd?.created)).toBeGreaterThan(0)
      } finally {
        verifyDb.close()
      }
    } finally {
      store.close()
    }
  })

  it('migrates v1 -> v2 in place preserving users, web/desktop sessions, revisions, receipts, and backfilling bytes', async () => {
    const dir = makeTempDir('postern-mig-v1-')
    const key = randomBytes(32)
    const salt = randomBytes(16)
    const desktopToken = randomBytes(32).toString('hex')
    const webToken = randomBytes(32).toString('hex')
    const requestId = 'b'.repeat(64)
    const plainDoc = makeDoc(15)
    const encDoc = makeEncryptedDoc('Z')

    writeFileSync(join(dir, 'server.key'), key, { mode: 0o600 })
    const v1 = new DatabaseSync(join(dir, 'sync.sqlite'))
    let sealedRev2Len = 0
    try {
      v1.exec(`
        CREATE TABLE metadata (name TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE users (
          id INTEGER PRIMARY KEY,
          name TEXT UNIQUE NOT NULL,
          salt BLOB NOT NULL,
          hash BLOB NOT NULL,
          admin INTEGER NOT NULL DEFAULT 0,
          disabled INTEGER NOT NULL DEFAULT 0,
          workspace_id TEXT UNIQUE NOT NULL
        );
        CREATE TABLE sessions (hash BLOB PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
        CREATE TABLE session_details (
          hash BLOB PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
          public_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
          kind TEXT NOT NULL DEFAULT 'desktop',
          label TEXT NOT NULL DEFAULT '旧版客户端'
        );
        CREATE TRIGGER session_metadata AFTER INSERT ON sessions BEGIN
          INSERT INTO session_details(hash) VALUES (NEW.hash);
        END;
        CREATE TABLE revisions (user INTEGER NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(user, revision));
        CREATE TABLE revision_details (
          user INTEGER NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL, source TEXT NOT NULL,
          PRIMARY KEY(user,revision), FOREIGN KEY(user,revision) REFERENCES revisions(user,revision) ON DELETE CASCADE
        );
        CREATE TABLE receipts (user INTEGER NOT NULL, request TEXT NOT NULL, digest BLOB NOT NULL, revision INTEGER NOT NULL, conflicts BLOB NOT NULL, PRIMARY KEY(user, request), FOREIGN KEY(user, revision) REFERENCES revisions(user, revision));
        PRAGMA user_version = 1;
      `)
      const keyCheck = createHmac('sha256', key).update('myssh-sync-storage-v1').digest()
      v1.prepare('INSERT INTO metadata VALUES (?, ?)').run('key-check', keyCheck)
      v1.prepare('INSERT INTO metadata VALUES (?, ?)').run('last-user-id', 7)

      const hash = scryptSync(PASSWORD, salt, 32, SCRYPT_PARAMS)
      const wsId = 'c'.repeat(32)
      v1.prepare('INSERT INTO users VALUES (7, ?, ?, ?, 1, 0, ?)').run('v1admin', salt, hash, wsId)

      const desktopHash = createHash('sha256').update(desktopToken).digest()
      v1.prepare('INSERT INTO sessions VALUES (?, 7, ?)').run(desktopHash, Date.now() + 3600_000)
      v1.prepare('UPDATE session_details SET kind = ?, label = ? WHERE hash = ?').run('desktop', 'MacBook Pro', desktopHash)

      const webHash = createHash('sha256').update('web:' + webToken).digest()
      v1.prepare('INSERT INTO sessions VALUES (?, 7, ?)').run(webHash, Date.now() + 3600_000)
      v1.prepare('UPDATE session_details SET kind = ?, label = ? WHERE hash = ?').run('web', '网页控制台', webHash)

      const sealedRev1 = rawSeal(key, JSON.stringify(plainDoc), 'revision:7:1')
      const sealedRev2 = rawSeal(key, JSON.stringify(encDoc), 'revision:7:2')
      sealedRev2Len = sealedRev2.length
      v1.prepare('INSERT INTO revisions VALUES (7, 1, ?)').run(sealedRev1)
      v1.prepare('INSERT INTO revision_details VALUES (7, 1, ?, ?)').run(Date.now() - 5000, 'MacBook Pro')
      v1.prepare('INSERT INTO revisions VALUES (7, 2, ?)').run(sealedRev2)
      v1.prepare('INSERT INTO revision_details VALUES (7, 2, ?, ?)').run(Date.now() - 1000, 'MacBook Pro')

      const digest = createHmac('sha256', key).update(JSON.stringify([1, encDoc])).digest()
      v1.prepare('INSERT INTO receipts VALUES (7, ?, ?, 2, ?)').run(
        requestId,
        digest,
        rawSeal(key, '[]', `receipt:7:${requestId}`)
      )
    } finally {
      v1.close()
    }

    const store = new SyncStore(dir)
    try {
      expect(store.stats().schemaVersion).toBe(2)
      expect(store.accounts.authenticate(desktopToken, 'desktop')).toMatchObject({ user: 7, admin: true, label: 'MacBook Pro' })
      expect(store.accounts.authenticate(webToken, 'web')).toMatchObject({ user: 7, admin: true, label: '网页控制台' })
      expect(store.pull(7, 0)).toEqual({ revision: 2, document: encDoc, conflicts: [] })
      expect(store.isEncrypted(7)).toBe(true)

      const rows = store.history(7, 0)
      expect(rows[0]).toMatchObject({ revision: 2, bytes: sealedRev2Len, encrypted: 1 })
      expect(rows[1].revision).toBe(1)
      expect(rows[1].bytes).toBeGreaterThan(0)

      // Existing v1 receipt still replays.
      expect(store.sync(7, { baseRevision: 1, document: encDoc, requestId }, 'MacBook Pro').revision).toBe(2)
    } finally {
      store.close()
    }
  })

  it('fires receipt_details trigger on positional 5-column INSERT INTO receipts VALUES (?,?,?,?,?)', async () => {
    const dir = makeTempDir('postern-receipt-trigger-')
    const store = new SyncStore(dir)
    try {
      await store.accounts.create('alice', PASSWORD)
      const userId = store.accounts.findByUsername('alice')!.id
      store.sync(userId, { baseRevision: null, document: makeDoc(14) }, 'Desktop')

      const db = new DatabaseSync(join(dir, 'sync.sqlite'))
      try {
        db.exec('PRAGMA foreign_keys = ON;')
        const reqId = 'f'.repeat(64)
        const before = Date.now() - 1000
        db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)').run(
          userId,
          reqId,
          randomBytes(32),
          1,
          randomBytes(32)
        )
        const detail = db.prepare('SELECT created FROM receipt_details WHERE user = ? AND request = ?').get(userId, reqId)
        expect(detail).toBeDefined()
        expect(Number(detail!.created)).toBeGreaterThanOrEqual(before)

        // Cascade delete cleans receipt_details automatically.
        db.prepare('DELETE FROM receipts WHERE user = ? AND request = ?').run(userId, reqId)
        const afterDelete = db.prepare('SELECT created FROM receipt_details WHERE user = ? AND request = ?').get(userId, reqId)
        expect(afterDelete).toBeUndefined()
      } finally {
        db.close()
      }
    } finally {
      store.close()
    }
  })

  it('tracks workspace statistics and preserves current and receipt-pinned revisions during maintenance', async () => {
    const dir = makeTempDir('postern-store-maint-')
    const store = new SyncStore(dir, { auditMaxRows: 5 })
    try {
      expect(store.health()).toBe(true)
      await store.accounts.create('admin', PASSWORD, { admin: true })
      await store.accounts.create('alice', PASSWORD)
      const alice = store.accounts.findByUsername('alice')!
      await store.accounts.login('alice', PASSWORD, { kind: 'desktop', label: 'Mac Studio', ip: '198.51.100.10' })

      expect(store.isEncrypted(alice.id)).toBe(false)

      // Push 5 plaintext revisions (rev 2 pinned by receipt) and 1 encrypted head (rev 6).
      const pinnedReq = '1'.repeat(64)
      const oldReq = '2'.repeat(64)
      const r1 = store.sync(alice.id, { baseRevision: null, document: makeDoc(13), requestId: oldReq }, 'Mac Studio')
      const r2 = store.sync(alice.id, { baseRevision: r1.revision, document: makeDoc(14), requestId: pinnedReq }, 'Mac Studio')
      const r3 = store.sync(alice.id, { baseRevision: r2.revision, document: makeDoc(15) }, 'Mac Studio')
      const r4 = store.sync(alice.id, { baseRevision: r3.revision, document: makeDoc(16) }, 'Mac Studio')
      const r5 = store.sync(alice.id, { baseRevision: r4.revision, document: makeDoc(17) }, 'Mac Studio')
      const r6 = store.sync(alice.id, { baseRevision: r5.revision, document: makeEncryptedDoc('E') }, 'Mac Studio')
      expect(r6.revision).toBe(6)

      const history = store.history(alice.id, 0)
      expect(history[0]).toMatchObject({ revision: 6, encrypted: 1 })
      expect(history[0].bytes).toBeGreaterThan(0)
      expect(history[1]).toMatchObject({ revision: 5, encrypted: 0 })
      expect(history[1].bytes).toBeGreaterThan(0)

      expect(store.isEncrypted(alice.id)).toBe(true)

      for (let i = 0; i < 8; i++) {
        store.audit.record({
          user: alice.id,
          actorName: 'alice',
          action: 'sync_push',
          detail: `entry-${i}`,
          created: Date.now() - (i < 2 ? 120_000 : 1_000)
        })
      }

      const summary = store.workspaceSummary(alice.id)
      expect(summary).toMatchObject({
        revision: 6,
        encrypted: true,
        revisionCount: 6,
        activeSessions: 1,
        auditCount: 8
      })
      expect(summary.latestBytes).toBeGreaterThan(0)
      expect(summary.totalBytes).toBeGreaterThan(summary.latestBytes)

      const stats = store.stats()
      expect(stats).toMatchObject({
        schemaVersion: 2,
        users: 2,
        admins: 1,
        disabledUsers: 0,
        activeSessions: 1,
        totalRevisions: 6,
        totalAuditLogs: 8
      })
      expect(stats.dbBytes).toBeGreaterThan(0)

      // Inject 1 expired session and backdate oldReq receipt so prune cleans it while keeping pinnedReq fresh.
      const db = new DatabaseSync(join(dir, 'sync.sqlite'))
      try {
        db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(
          randomBytes(32),
          alice.id,
          Date.now() - 60_000
        )
        db.prepare('UPDATE receipt_details SET created = ? WHERE user = ? AND request = ?').run(
          Date.now() - 40 * 24 * 60 * 60 * 1000,
          alice.id,
          oldReq
        )
      } finally {
        db.close()
      }

      const pruned = store.prune({
        keepRevisions: 2,
        receiptMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
        auditMaxAgeMs: 60_000
      })
      expect(pruned.expiredSessions).toBe(1)
      expect(pruned.expiredReceipts).toBe(1)
      // Rev 1 (receipt expired), 3, 4 pruned; Rev 2 pinned by live receipt; Rev 5 & 6 kept by keepRevisions=2.
      expect(pruned.prunedRevisions).toBe(3)
      expect(pruned.prunedAuditLogs).toBe(3) // 2 aged out + 1 trimmed to auditMaxRows=5

      const remaining = store.history(alice.id, 0).map(row => row.revision)
      expect(remaining).toEqual([6, 5, 2])

      // Even keepRevisions=1 must NEVER delete head (rev 6) or receipt-pinned rev 2.
      const secondPrune = store.prune({ keepRevisions: 1 })
      expect(secondPrune.prunedRevisions).toBe(1)
      expect(store.history(alice.id, 0).map(row => row.revision)).toEqual([6, 2])

      // Hot backup produces a valid readable SQLite snapshot and refuses overwrite.
      const backupDir = makeTempDir('postern-backup-dest-')
      const backupFile = join(backupDir, 'sync.sqlite')
      store.backupTo(backupFile)
      expect(existsSync(backupFile)).toBe(true)
      if (process.platform !== 'win32') {
        expect(statSync(backupFile).mode & 0o777).toBe(0o600)
      }
      expect(() => store.backupTo(backupFile)).toThrow(/已存在/)

      // Copy server.key alongside backup and open it with SyncStore to verify full readability.
      copyFileSync(join(dir, 'server.key'), join(backupDir, 'server.key'))
      const restoredStore = new SyncStore(backupDir)
      try {
        expect(restoredStore.health()).toBe(true)
        expect(restoredStore.accounts.findByUsername('alice')?.id).toBe(alice.id)
        expect(restoredStore.revision(alice.id)).toBe(6)
        expect(restoredStore.isEncrypted(alice.id)).toBe(true)
        expect(restoredStore.history(alice.id, 0).map(r => r.revision)).toEqual([6, 2])
      } finally {
        restoredStore.close()
      }
    } finally {
      store.close()
    }
    expect(store.health()).toBe(false)
  })

  it('auto-trims old unpinned revisions when maxRevisions is configured', async () => {
    const dir = makeTempDir('postern-max-rev-')
    const store = new SyncStore(dir, { maxRevisions: 5 })
    try {
      await store.accounts.create('bob', PASSWORD)
      const bob = store.accounts.findByUsername('bob')!
      const pinnedReq = '9'.repeat(64)

      let prev: number | null = null
      for (let i = 1; i <= 8; i++) {
        const res = store.sync(
          bob.id,
          { baseRevision: prev, document: makeDoc(10 + i), requestId: i === 1 ? pinnedReq : undefined },
          'Laptop'
        )
        prev = res.revision
      }

      // Newest 5 (8,7,6,5,4) kept automatically + rev 1 preserved because of receipt FK.
      expect(store.history(bob.id, 0).map(row => row.revision)).toEqual([8, 7, 6, 5, 4, 1])
    } finally {
      store.close()
    }
  })
})

describe('accounts & audit (server/accounts.ts, server/audit.ts)', () => {
  it('persists session created/lastSeen/ip metadata, revokes other sessions, and prunes expired sessions only', async () => {
    const dir = makeTempDir('postern-accounts-')
    const store = new SyncStore(dir)
    try {
      await store.accounts.create('alice', PASSWORD)
      await store.accounts.create('bob', PASSWORD)
      const alice = store.accounts.findByUsername('alice')!
      const bob = store.accounts.findByUsername('bob')!

      const web = await store.accounts.login('alice', PASSWORD, {
        kind: 'web',
        label: '网页控制台',
        ip: '203.0.113.5\r\n'
      })
      const desk1 = await store.accounts.login('alice', PASSWORD, {
        kind: 'desktop',
        label: 'Work MacBook',
        ip: '198.51.100.7'
      })
      const desk2 = await store.accounts.login('alice', PASSWORD, {
        kind: 'desktop',
        label: 'Linux Workstation',
        ip: '2001:db8::9'
      })
      const bobSession = await store.accounts.login('bob', PASSWORD, {
        kind: 'desktop',
        label: 'Bob Laptop',
        ip: '192.0.2.8'
      })

      const aliceSessions = store.accounts.sessions(alice.id, 0)
      expect(aliceSessions).toHaveLength(3)
      const webRow = aliceSessions.find(s => s.kind === 'web')!
      expect(webRow.ip).toBe('203.0.113.5')
      expect(webRow.created).toBeGreaterThan(0)
      expect(webRow.lastSeen).toBeGreaterThanOrEqual(webRow.created!)

      // Backdate last_seen by >60s and confirm authenticate() refreshes it.
      const db = new DatabaseSync(join(dir, 'sync.sqlite'))
      try {
        const staleTs = Date.now() - 120_000
        db.prepare('UPDATE session_details SET last_seen = ? WHERE public_id = ?').run(staleTs, webRow.id)
        const actor = store.accounts.authenticate(web.token, 'web')
        const refreshed = store.accounts.sessions(alice.id, 0).find(s => s.id === actor.sessionId)!
        expect(refreshed.lastSeen!).toBeGreaterThan(staleTs)

        // Insert 2 expired sessions and verify pruneExpiredSessions deletes only expired rows.
        db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(randomBytes(32), alice.id, Date.now() - 10_000)
        db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(randomBytes(32), bob.id, Date.now() - 1)
      } finally {
        db.close()
      }

      expect(store.accounts.pruneExpiredSessions()).toBe(2)
      expect(store.accounts.countSessions(alice.id)).toBe(3)
      expect(store.accounts.countSessions(bob.id)).toBe(1)

      // revokeOthers keeps only the current web session for alice, leaves bob untouched.
      const webActor = store.accounts.authenticate(web.token, 'web')
      expect(() => store.accounts.revokeOthers(bob.id, webActor.sessionId)).toThrow(RequestError)

      const revokedCount = store.accounts.revokeOthers(alice.id, webActor.sessionId)
      expect(revokedCount).toBe(2)
      expect(store.accounts.authenticate(web.token, 'web').sessionId).toBe(webActor.sessionId)
      expect(() => store.accounts.authenticate(desk1.token, 'desktop')).toThrow(RequestError)
      expect(() => store.accounts.authenticate(desk2.token, 'desktop')).toThrow(RequestError)
      expect(store.accounts.authenticate(bobSession.token, 'desktop').user).toBe(bob.id)
    } finally {
      store.close()
    }
  })

  it('isolates AuditLog.forUser, lists recentAll with pagination, and prunes by age and maxRows', () => {
    const dir = makeTempDir('postern-audit-')
    const store = new SyncStore(dir)
    try {
      const baseTime = Date.now() - 50_000
      for (let i = 1; i <= 25; i++) {
        store.audit.record({
          user: 1,
          actorName: 'alice',
          action: 'sync_push',
          detail: `alice-event-${i}\nline2`,
          ip: '198.51.100.1',
          created: baseTime + i * 100
        })
      }
      store.audit.record({
        user: 2,
        actorName: 'bob',
        action: 'login',
        detail: 'bob-login',
        ip: '198.51.100.2',
        created: baseTime + 3000
      })
      store.audit.record({
        user: null,
        actorName: 'cli',
        action: 'maintenance_prune',
        detail: 'system-prune',
        created: baseTime + 4000
      })

      expect(store.audit.countForUser(1)).toBe(25)
      expect(store.audit.countForUser(2)).toBe(1)
      expect(store.audit.countAll()).toBe(27)

      // Isolation & descending order + control-char stripping.
      const page1 = store.audit.forUser(1, 0)
      expect(page1).toHaveLength(pageSize + 1)
      expect(page1[0].detail).toBe('alice-event-25 line2')
      expect(page1.every(row => row.user === 1)).toBe(true)

      const page2 = store.audit.forUser(1, pageSize)
      expect(page2).toHaveLength(5)
      expect(page2[4].detail).toBe('alice-event-1 line2')

      // recentAll includes system (user: null) + bob + alice in newest-first order.
      const globalPage1 = store.audit.recentAll(0, 5)
      expect(globalPage1.map(r => r.action)).toEqual(['maintenance_prune', 'login', 'sync_push', 'sync_push', 'sync_push'])
      expect(globalPage1[0].user).toBeNull()

      // Prune by maxAgeMs then maxRows.
      const oldId = store.audit.record({
        user: 1,
        actorName: 'alice',
        action: 'logout',
        detail: 'ancient',
        created: Date.now() - 10 * 24 * 60 * 60 * 1000
      })
      expect(oldId).toBeGreaterThan(0)
      const removed = store.audit.prune(5, 24 * 60 * 60 * 1000)
      expect(removed).toBe(23)
      expect(store.audit.countAll()).toBe(5)
      expect(store.audit.recentAll(0, 10).map(r => r.detail)).not.toContain('ancient')
    } finally {
      store.close()
    }
  })
})

describe('transport & notifications (server/http.ts, server/notifications.ts)', () => {
  it('parses clientAddress safely with trustProxy on/off and rejects malformed headers', () => {
    const reqV4 = mockRequest('127.0.0.1', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' })
    expect(clientAddress(reqV4, false)).toBe('127.0.0.1')
    expect(clientAddress(reqV4, true)).toBe('203.0.113.9')

    const reqV6 = mockRequest('::1', { 'x-forwarded-for': ' [2001:DB8::A] , 10.0.0.1 ' })
    expect(clientAddress(reqV6, true)).toBe('2001:db8::a')

    const reqArray = mockRequest('127.0.0.1', { 'x-forwarded-for': ['garbage, 198.51.100.42', '10.0.0.2'] })
    expect(clientAddress(reqArray, true)).toBe('198.51.100.42')

    // Malformed / control-character headers fall back to direct socket address.
    const reqControl = mockRequest('127.0.0.1', { 'x-forwarded-for': '203.0.113.9\r\nX-Injected: 1' })
    expect(clientAddress(reqControl, true)).toBe('127.0.0.1')

    const reqNull = mockRequest('127.0.0.1', { 'x-forwarded-for': '203.0.113.9\u0000' })
    expect(clientAddress(reqNull, true)).toBe('127.0.0.1')

    const reqInvalid = mockRequest('127.0.0.1', { 'x-forwarded-for': 'not-an-ip, 999.999.999.999' })
    expect(clientAddress(reqInvalid, true)).toBe('127.0.0.1')
  })

  it('enforces per-IP limit, per-account limit across distinct IPs, retryAfter, and sweep()', async () => {
    const limiter = new AccountLimiter({
      trustProxy: true,
      ipLimit: 3,
      accountLimit: 2,
      windowMs: 10_000,
      maxConcurrentHashes: 2
    })

    // Per-account limit triggers across distinct IPs (and case-insensitively).
    await limiter.run(mockRequest('10.0.0.1', { 'x-forwarded-for': '203.0.113.1' }), async () => 'ok', 'Alice')
    await limiter.run(mockRequest('10.0.0.1', { 'x-forwarded-for': '203.0.113.2' }), async () => 'ok', ' alice ')
    let accountErr: unknown
    try {
      await limiter.run(mockRequest('10.0.0.1', { 'x-forwarded-for': '203.0.113.3' }), async () => 'ok', 'ALICE')
    } catch (error) {
      accountErr = error
    }
    expect(accountErr).toBeInstanceOf(RequestError)
    expect((accountErr as RequestError).status).toBe(429)
    expect((accountErr as RequestError).retryAfter).toBeGreaterThanOrEqual(1)
    expect(errorHeaders(accountErr)).toEqual({ 'Retry-After': String((accountErr as RequestError).retryAfter) })
    expect(publicError(accountErr)).toMatchObject({ status: 429, retryAfter: (accountErr as RequestError).retryAfter })

    // Per-IP limit triggers even across distinct accounts.
    const sameIp = mockRequest('10.0.0.1', { 'x-forwarded-for': '198.51.100.50' })
    await limiter.run(sameIp, async () => 'ok', 'u1')
    await limiter.run(sameIp, async () => 'ok', 'u2')
    await limiter.run(sameIp, async () => 'ok', 'u3')
    let ipErr: unknown
    try {
      await limiter.run(sameIp, async () => 'ok', 'u4')
    } catch (error) {
      ipErr = error
    }
    expect(ipErr).toBeInstanceOf(RequestError)
    expect((ipErr as RequestError).status).toBe(429)
    expect((ipErr as RequestError).retryAfter).toBeGreaterThanOrEqual(1)

    expect(limiter.stats().trackedIps).toBe(4)
    expect(limiter.stats().trackedAccounts).toBe(4)

    // Sweeping before expiry removes nothing; sweeping past window removes all buckets.
    expect(limiter.sweep(Date.now())).toBe(0)
    expect(limiter.sweep(Date.now() + 20_000)).toBe(8)
    expect(limiter.stats()).toEqual({ activeHashes: 0, trackedIps: 0, trackedAccounts: 0 })
  })

  it('enforces per-user subscriber caps without blocking other users, tracks metrics, and emits strict SSE frames', async () => {
    const revisions = new Map<number, number>([[1, 3], [2, 1]])
    const notifications = new SyncNotifications(user => revisions.get(user) ?? 0, {
      maxSubscribers: 5,
      maxUserSubscribers: 2,
      heartbeatMs: 60_000,
      waitTimeoutMs: 60_000
    })

    const aliceActor1: Actor = { user: 1, username: 'alice', admin: false, sessionId: 's1', label: 'MacBook' }
    const aliceActor2: Actor = { user: 1, username: 'alice', admin: false, sessionId: 's2', label: 'Web' }
    const aliceActor3: Actor = { user: 1, username: 'alice', admin: false, sessionId: 's3', label: 'iPad' }
    const bobActor: Actor = { user: 2, username: 'bob', admin: false, sessionId: 'b1', label: 'Linux' }

    let alice1Valid = true
    const resA1 = new MockServerResponse()
    notifications.stream(resA1 as unknown as ServerResponse, () => {
      if (!alice1Valid) throw new RequestError(401, '登录已失效')
      return aliceActor1
    })
    expect(resA1.statusCode).toBe(200)
    expect(resA1.headers['Content-Type']).toBe('text/event-stream; charset=utf-8')
    expect(resA1.chunks).toEqual(['data: {"revision":3}\n\n'])

    const resA2 = new MockServerResponse()
    notifications.stream(resA2 as unknown as ServerResponse, () => aliceActor2)

    // 3rd subscriber for alice hits per-user cap (429).
    const resA3 = new MockServerResponse()
    expect(() => notifications.stream(resA3 as unknown as ServerResponse, () => aliceActor3)).toThrow(RequestError)

    // Bob is unaffected by alice's per-user cap; test poll waiter too.
    const resBob = new MockServerResponse()
    const bobWait = notifications.wait(resBob as unknown as ServerResponse, bobActor, 1)

    expect(notifications.metrics()).toEqual({
      totalSubscribers: 3,
      streamSubscribers: 2,
      pollWaiters: 1,
      connectedUsers: 2
    })

    // Advance alice revision and wake: both streams receive strict SSE frame.
    revisions.set(1, 4)
    notifications.wake(1)
    expect(resA1.chunks).toEqual(['data: {"revision":3}\n\n', 'data: {"revision":4}\n\n'])
    expect(resA2.chunks).toEqual(['data: {"revision":3}\n\n', 'data: {"revision":4}\n\n'])

    // No-op wake with unchanged revision emits nothing.
    notifications.wake(1)
    expect(resA1.chunks).toHaveLength(2)

    // Revoke alice session 1 -> emits strict revoked frame and closes only s1.
    alice1Valid = false
    notifications.wake(1, 's1')
    expect(resA1.chunks[2]).toBe('data: {"revoked":true}\n\n')
    expect(resA1.writableEnded).toBe(true)
    expect(resA2.writableEnded).toBe(false)

    // Wake bob poll waiter.
    revisions.set(2, 2)
    notifications.wake(2)
    await bobWait

    expect(notifications.metrics()).toEqual({
      totalSubscribers: 1,
      streamSubscribers: 1,
      pollWaiters: 0,
      connectedUsers: 1
    })

    // Disconnect remaining subscriber and close cleanly.
    resA2.simulateDisconnect()
    expect(notifications.metrics()).toEqual({
      totalSubscribers: 0,
      streamSubscribers: 0,
      pollWaiters: 0,
      connectedUsers: 0
    })

    notifications.close()
  })
})

describe('views & built CLI (server/views.ts, .cache/sync-server/sync.mjs)', () => {
  beforeAll(async () => {
    if (!existsSync(CLI_BUNDLE)) {
      const { build } = await import('vite')
      await build({ configFile: resolve('vite.sync.config.mts'), logLevel: 'silent' })
    }
  })

  it('warns about HTTP before sign-in and respects the registration policy', () => {
    const login = signInView(false, true, 'csrf', { secure: false })
    expect(login).toMatch(/明文传输[\s\S]*name="password"/)
    expect(login).toContain('href="?view=register"')
    const closed = signInView(false, false, 'csrf', { secure: true })
    expect(closed).not.toContain('明文传输')
    expect(closed).toContain('公开注册已关闭')
    expect(closed).not.toContain('href="?view=register"')
  })

  it('shows setup instructions until the first sync, then shows one revision summary and one link per page', () => {
    const actor: Actor = { user: 1, username: 'alice', admin: false, sessionId: '1'.repeat(32), label: '网页控制台' }
    const summary = { revision: 0, encrypted: false, totalBytes: 0, latestBytes: 0, revisionCount: 0, activeSessions: 1, auditCount: 0 }
    const empty = overviewView(summary)
    expect(empty).toContain('偏好设置 → 配置同步')
    expect(empty).toContain('手机端「加密同步」')
    expect(empty).not.toContain('端到端加密')

    const content = overviewView(
      { ...summary, revision: 4, encrypted: true, totalBytes: 4096, latestBytes: 2048, revisionCount: 2 },
      { revision: 4, source: 'Laptop', created: Date.now() }
    )
    expect(content).not.toContain('偏好设置 → 配置同步')
    expect(content).toContain('v4')
    expect(content).toContain('Laptop')
    expect(content).toContain('2.00 KB')
    expect(content).toContain('2 个版本，共 4.00 KB')
    expect(content.match(/端到端加密/g)).toHaveLength(1)
    const page = layout('工作区概览', content, actor, 'csrf', 'overview')
    const links = [...page.matchAll(/href="\?view=(\w+)"/g)].map(match => match[1])
    expect(links.sort()).toEqual(['audit', 'history', 'overview', 'sessions'])
  })

  it('escapes untrusted HTML across overviewView, sessionView, historyView, auditView, and adminView', () => {
    const payload = '<script>alert("xss")</script><img src=x onerror=alert(1)>'
    const escaped = '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;'
    const actor: Actor = { user: 1, username: payload, admin: true, sessionId: '0123456789abcdef0123456789abcdef', label: payload }
    const auditRow: AuditRow = {
      id: 1,
      user: 1,
      actorName: payload,
      action: 'sync_push',
      detail: payload,
      ip: '1.2.3.4" onclick="alert(1)',
      created: Date.now()
    }

    const overview = layout(
      '工作区概览',
      overviewView(
        { revision: 2, encrypted: true, totalBytes: 4096, latestBytes: 2048, revisionCount: 2, activeSessions: 2, auditCount: 1 },
        { revision: 2, source: payload, created: Date.now(), bytes: 2048, encrypted: 1 },
        [auditRow]
      ),
      actor,
      'f'.repeat(64),
      'overview'
    )
    const sessions = sessionView(
      actor,
      [{ id: '0123456789abcdef0123456789abcdef', label: payload, kind: 'desktop', expires: Date.now() + 60_000, created: Date.now(), lastSeen: Date.now(), ip: payload }],
      2,
      1,
      'f'.repeat(64)
    )
    const history = historyView(
      [{ revision: 2, source: payload, created: Date.now(), bytes: 1024, encrypted: 1 }],
      2,
      true,
      1
    )
    const audit = auditView([auditRow], 'all', true, 1)
    const admin = adminView(
      [{ id: 'a'.repeat(32), name: payload, admin: 0, disabled: 0, revision: 2, sessions: 1 }],
      true,
      1,
      'f'.repeat(64)
    )

    for (const html of [overview, sessions, history, audit, admin]) {
      expect(html).not.toContain('<script>')
      expect(html).not.toContain('<img src=x')
      expect(html).toContain(escaped)
    }
    expect(audit).not.toContain('onclick="alert(1)"')
  })

  it('renders 不可恢复（未加密） for unencrypted rows under an encrypted head and restore links otherwise', () => {
    const rows = [
      { revision: 3, source: 'MacBook Pro', created: Date.now(), bytes: 4096, encrypted: 1 },
      { revision: 2, source: 'MacBook Pro', created: Date.now() - 60_000, bytes: 3800, encrypted: 1 },
      { revision: 1, source: 'Legacy Client', created: Date.now() - 120_000, bytes: 1200, encrypted: 0 }
    ]

    const encryptedHeadHtml = historyView(rows, 3, true, 1)
    expect(encryptedHeadHtml).toContain('当前版本')
    expect(encryptedHeadHtml).not.toContain('?view=restore&amp;from=3&amp;head=3')
    expect(encryptedHeadHtml).toContain('?view=restore&amp;from=2&amp;head=3')
    expect(encryptedHeadHtml).toContain('不可恢复（未加密）')
    expect(encryptedHeadHtml).not.toContain('?view=restore&amp;from=1&amp;head=3')

    const plaintextRows = [
      { revision: 2, source: 'Legacy Client', created: Date.now(), bytes: 1500, encrypted: 0 },
      { revision: 1, source: 'Legacy Client', created: Date.now() - 60_000, bytes: 1200, encrypted: 0 }
    ]
    const plaintextHeadHtml = historyView(plaintextRows, 2, false, 1)
    expect(plaintextHeadHtml).not.toContain('不可恢复（未加密）')
    expect(plaintextHeadHtml).toContain('?view=restore&amp;from=1&amp;head=2')
  })

  it('runs the built CLI end-to-end (status, create-admin, create-user, list-users, reset-password, prune, backup)', async () => {
    expect(existsSync(CLI_BUNDLE)).toBe(true)
    const dir = makeTempDir('postern-cli-e2e-')
    const backupFile = join(makeTempDir('postern-cli-backup-'), 'snapshot.sqlite')

    function runCli(args: string[], extraEnv: Record<string, string> = {}) {
      return spawnSync(process.execPath, [CLI_BUNDLE, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          POSTERN_SYNC_DIR: dir,
          POSTERN_SYNC_PASSWORD: PASSWORD,
          ...extraEnv
        }
      })
    }

    const initialStatus = runCli(['status'])
    expect(initialStatus.status, initialStatus.stderr).toBe(0)
    const statusJson = JSON.parse(initialStatus.stdout) as Record<string, unknown>
    expect(statusJson).toMatchObject({
      directory: resolve(dir),
      healthy: true,
      schemaVersion: 2,
      users: 0,
      admins: 0,
      registrationOpen: true
    })

    const createAdmin = runCli(['create-admin', 'operator'])
    expect(createAdmin.status, createAdmin.stderr).toBe(0)
    expect(createAdmin.stdout).toContain('账号已创建')

    const createUser = runCli(['create-user', 'alice'])
    expect(createUser.status, createUser.stderr).toBe(0)
    expect(createUser.stdout).toContain('账号已创建')

    const list = runCli(['list-users'])
    expect(list.status, list.stderr).toBe(0)
    expect(list.stdout).toContain('operator')
    expect(list.stdout).toContain('admin')
    expect(list.stdout).toContain('alice')
    expect(list.stdout).toContain('user')
    expect(list.stdout).toContain('共 2 个账号')

    // Seed revisions + active & expired sessions for alice before reset-password & prune.
    let oldDesktopToken = ''
    {
      const store = new SyncStore(dir)
      try {
        const alice = store.accounts.findByUsername('alice')!
        const session = await store.accounts.login('alice', PASSWORD, { kind: 'desktop', label: 'MacBook' })
        oldDesktopToken = session.token
        let prev: number | null = null
        for (let i = 1; i <= 4; i++) {
          prev = store.sync(alice.id, { baseRevision: prev, document: makeDoc(12 + i) }, 'MacBook').revision
        }
        const db = new DatabaseSync(join(dir, 'sync.sqlite'))
        try {
          db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(
            randomBytes(32),
            alice.id,
            Date.now() - 5_000
          )
        } finally {
          db.close()
        }
      } finally {
        store.close()
      }
    }

    const newPassword = 'new-reset-password-456'
    const reset = runCli(['reset-password', 'alice'], { POSTERN_SYNC_PASSWORD: newPassword })
    expect(reset.status, reset.stderr).toBe(0)
    expect(reset.stdout).toContain('密码已重置')

    // Re-add one expired session so prune reports expiredSessions >= 1 as well as prunedRevisions.
    {
      const store = new SyncStore(dir)
      try {
        const alice = store.accounts.findByUsername('alice')!
        expect(() => store.accounts.authenticate(oldDesktopToken, 'desktop')).toThrow(RequestError)
        const relogin = await store.accounts.login('alice', newPassword, { kind: 'desktop', label: 'MacBook' })
        expect(store.accounts.authenticate(relogin.token, 'desktop').user).toBe(alice.id)
        const db = new DatabaseSync(join(dir, 'sync.sqlite'))
        try {
          db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(
            randomBytes(32),
            alice.id,
            Date.now() - 5_000
          )
        } finally {
          db.close()
        }
      } finally {
        store.close()
      }
    }

    const prune = runCli(['prune', '--keep', '2'])
    expect(prune.status, prune.stderr).toBe(0)
    const pruneJson = JSON.parse(prune.stdout) as {
      expiredSessions: number
      expiredReceipts: number
      prunedRevisions: number
      prunedAuditLogs: number
    }
    expect(pruneJson.expiredSessions).toBe(1)
    expect(pruneJson.prunedRevisions).toBe(2)

    const backup = runCli(['backup', backupFile])
    expect(backup.status, backup.stderr).toBe(0)
    expect(backup.stdout).toContain('数据库热备份已完成')
    expect(backup.stdout).toContain('server.key')
    expect(existsSync(backupFile)).toBe(true)

    const verifyDb = new DatabaseSync(backupFile, { readOnly: true })
    try {
      const users = verifyDb.prepare('SELECT name, admin FROM users ORDER BY id').all() as Array<{ name: string; admin: number }>
      expect(users).toEqual([
        { name: 'operator', admin: 1 },
        { name: 'alice', admin: 0 }
      ])
      const revisions = verifyDb.prepare('SELECT revision FROM revisions ORDER BY revision').all() as Array<{ revision: number }>
      expect(revisions.map(r => r.revision)).toEqual([3, 4])
    } finally {
      verifyDb.close()
    }
  })
})
