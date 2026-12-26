import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { syncRegistrationSchema } from '../src/shared/sync-auth'
import { hashPassword, hashToken, type TokenKind } from './crypto'
import { RequestError, transaction } from './database'

const day = 24 * 60 * 60 * 1000
const lastSeenThrottleMs = 60_000
const dummySalt = randomBytes(16), dummyHash = randomBytes(32)

export type SessionKind = TokenKind
export type SessionInput = { kind: SessionKind; label: string; ip?: string }
export type IssuedSession = { token: string; workspaceId: string }
export type Provision = { admin?: boolean; authorize?: () => void }
export type Actor = { user: number; username: string; admin: boolean; sessionId: string; label: string }
export type AccountRow = { id: string; name: string; admin: number; disabled: number; revision: number; sessions: number }
export type SessionRow = {
  id: string
  label: string
  kind: SessionKind
  expires: number
  created?: number
  lastSeen?: number
  ip?: string
}
export type AccountLookup = {
  id: number
  username: string
  workspaceId: string
  admin: boolean
  disabled: boolean
}
export const pageSize = 20

function cleanIp(ip?: string): string {
  return ip ? ip.replace(/[\r\n\0]/g, '').trim().slice(0, 64) : ''
}

export class Accounts {
  constructor(private db: DatabaseSync) {}

  registrationOpen() {
    return this.db.prepare("SELECT 1 FROM metadata WHERE name = 'registration-closed'").get() === undefined
  }
  setRegistration(open: boolean) {
    if (open) this.db.exec("DELETE FROM metadata WHERE name = 'registration-closed'")
    else this.db.exec("INSERT OR IGNORE INTO metadata VALUES ('registration-closed', 1)")
  }
  private checkRegistration() {
    if (!this.registrationOpen()) throw new RequestError(403, '服务器已关闭公开注册，请联系管理员创建账号。')
  }

  findByUsername(username: string): AccountLookup | undefined {
    const normalized = username.trim()
    if (!normalized) return undefined
    const row = this.db.prepare('SELECT id, name, workspace_id, admin, disabled FROM users WHERE name = ?').get(normalized)
    if (!row) return undefined
    return {
      id: Number(row.id),
      username: String(row.name),
      workspaceId: String(row.workspace_id),
      admin: !!row.admin,
      disabled: !!row.disabled
    }
  }

  findByWorkspaceId(workspaceId: string): AccountLookup | undefined {
    const row = this.db.prepare('SELECT id, name, workspace_id, admin, disabled FROM users WHERE workspace_id = ?').get(workspaceId)
    if (!row) return undefined
    return {
      id: Number(row.id),
      username: String(row.name),
      workspaceId: String(row.workspace_id),
      admin: !!row.admin,
      disabled: !!row.disabled
    }
  }

  create(username: string, password: string, options: { session: SessionInput }): Promise<IssuedSession>
  create(username: string, password: string, options?: Provision): Promise<void>
  async create(username: string, password: string, options: Provision & { session?: SessionInput } = {}): Promise<IssuedSession | void> {
    const credentials = syncRegistrationSchema.safeParse({ username, password })
    if (!credentials.success) throw new RequestError(400, credentials.error.issues[0].message)
    if (options.session) this.checkRegistration()
    const salt = randomBytes(16), hash = await hashPassword(password, salt)
    return transaction(this.db, () => {
      options.authorize?.()
      if (options.session) this.checkRegistration()
      const workspaceId = randomBytes(16).toString('hex')
      // Retire deleted user IDs: an in-flight request must never address a new account.
      const result = this.db.prepare(`INSERT INTO users(id,name,salt,hash,admin,workspace_id)
        VALUES ((SELECT value + 1 FROM metadata WHERE name = 'last-user-id'),?,?,?,?,?) ON CONFLICT(name) DO NOTHING`)
        .run(credentials.data.username, salt, hash, Number(!!options.admin), workspaceId)
      if (!result.changes) throw new RequestError(409, '该用户名已存在。')
      if (options.session) return { token: this.issue(Number(result.lastInsertRowid), options.session), workspaceId }
    })
  }

  private async verifyPassword(username: string, password: string) {
    const user = this.db.prepare('SELECT id,salt,hash,workspace_id FROM users WHERE name = ?').get(username)
    const hash = await hashPassword(password, user ? user.salt as Uint8Array : dummySalt)
    if (!timingSafeEqual(hash, user ? user.hash as Uint8Array : dummyHash) || !user) {
      throw new RequestError(401, '用户名或密码错误，或账号已停用。')
    }
    return { id: user.id, workspaceId: String(user.workspace_id), hash }
  }

  async login(username: string, password: string, session: SessionInput) {
    const user = await this.verifyPassword(username, password)
    return transaction(this.db, () => {
      // Password reset or account suspension might have raced the password hash.
      if (!this.db.prepare('SELECT 1 FROM users WHERE id = ? AND hash = ? AND disabled = 0').get(user.id, user.hash)) {
        throw new RequestError(401, '请检查账号状态并重新登录。')
      }
      return { token: this.issue(Number(user.id), session), workspaceId: user.workspaceId }
    })
  }

  private issue(user: number, { kind, label, ip }: SessionInput) {
    const now = Date.now()
    const token = randomBytes(32).toString('hex')
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    const hash = hashToken(token, kind)
    this.db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(hash, user, now + (kind === 'web' ? day : 30 * day))
    this.db.prepare('UPDATE session_details SET kind = ?, label = ?, created = ?, last_seen = ?, ip = ? WHERE hash = ?')
      .run(kind, label, now, now, cleanIp(ip), hash)
    return token
  }

  authenticate(token: string | undefined, kind: SessionKind): Actor {
    const now = Date.now()
    const tokenHash = token && /^[a-f0-9]{64}$/.test(token) ? hashToken(token, kind) : undefined
    const row = tokenHash && this.db.prepare(`SELECT u.id, u.name, u.admin, d.public_id, d.label, d.last_seen
      FROM sessions s JOIN session_details d USING (hash) JOIN users u ON u.id = s.user
      WHERE s.hash = ? AND d.kind = ? AND s.expires > ? AND u.disabled = 0`).get(tokenHash, kind, now)
    if (!row) throw new RequestError(401, '登录已失效，请重新登录。')
    const lastSeen = Number(row.last_seen ?? 0)
    if (now - lastSeen > lastSeenThrottleMs) {
      try {
        this.db.prepare('UPDATE session_details SET last_seen = ? WHERE hash = ?').run(now, tokenHash)
      } catch {
        // Best-effort throttled update so reads never fail on transient SQLite locks.
      }
    }
    return {
      user: Number(row.id),
      username: String(row.name),
      admin: !!row.admin,
      sessionId: String(row.public_id),
      label: String(row.label)
    }
  }

  deviceActive(user: number, sessionId: string) {
    return !!this.db.prepare(`SELECT 1 FROM sessions s JOIN session_details d USING (hash)
      WHERE s.user = ? AND d.public_id = ? AND d.kind = 'desktop' AND s.expires > ?`).get(user, sessionId, Date.now())
  }

  sessions(user: number, offset: number): SessionRow[] {
    return this.db.prepare(`SELECT public_id AS id, label, kind, expires, created, last_seen AS lastSeen, ip
      FROM sessions JOIN session_details USING (hash) WHERE user = ? AND expires > ?
      ORDER BY expires DESC, public_id LIMIT ? OFFSET ?`).all(user, Date.now(), pageSize + 1, offset) as SessionRow[]
  }

  countSessions(user: number) {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user = ? AND expires > ?').get(user, Date.now())!.n)
  }

  revoke(user: number, sessionId: string) {
    if (!this.db.prepare('DELETE FROM sessions WHERE user = ? AND hash = (SELECT hash FROM session_details WHERE public_id = ?)').run(user, sessionId).changes) {
      throw new RequestError(404, '会话不存在或已退出。')
    }
  }

  revokeOthers(user: number, keepSessionId: string): number {
    return transaction(this.db, () => {
      const keep = this.db.prepare(
        'SELECT s.hash FROM sessions s JOIN session_details d USING (hash) WHERE s.user = ? AND d.public_id = ?'
      ).get(user, keepSessionId)
      if (!keep) throw new RequestError(404, '会话不存在或已退出。')
      const result = this.db.prepare('DELETE FROM sessions WHERE user = ? AND hash != ?').run(user, keep.hash as Uint8Array)
      return Number(result.changes)
    })
  }

  pruneExpiredSessions(now = Date.now()): number {
    const result = this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    return Number(result.changes)
  }

  list(offset: number) {
    return this.db.prepare(`SELECT workspace_id AS id, name, admin, disabled,
      (SELECT coalesce(max(revision), 0) FROM revisions WHERE user = users.id) AS revision,
      (SELECT count(*) FROM sessions WHERE user = users.id AND expires > ?) AS sessions
      FROM users ORDER BY users.id LIMIT ? OFFSET ?`).all(Date.now(), pageSize + 1, offset) as AccountRow[]
  }

  private manageable(workspaceId: string) {
    const target = this.db.prepare('SELECT id, name, admin FROM users WHERE workspace_id = ?').get(workspaceId)
    if (!target) throw new RequestError(404, '账号不存在。')
    if (target.admin) throw new RequestError(403, '管理员账号请在服务器本机维护。')
    return { id: Number(target.id), name: String(target.name) }
  }

  setDisabled(workspaceId: string, disabled: boolean) {
    return transaction(this.db, () => {
      const { id } = this.manageable(workspaceId)
      this.db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(Number(disabled), id)
      if (disabled) this.db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
      return id
    })
  }

  revokeAll(workspaceId: string) {
    return transaction(this.db, () => {
      const { id } = this.manageable(workspaceId)
      this.db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
      return id
    })
  }

  remove(workspaceId: string, confirmation: string) {
    return transaction(this.db, () => {
      const { id, name } = this.manageable(workspaceId)
      if (confirmation !== name) throw new RequestError(400, '请输入完整用户名以确认删除。')
      this.db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
      this.db.prepare('DELETE FROM receipts WHERE user = ?').run(id)
      this.db.prepare('DELETE FROM revisions WHERE user = ?').run(id)
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id)
      return id
    })
  }

  async resetPassword(username: string, password: string, authorize?: () => void) {
    const credentials = syncRegistrationSchema.safeParse({ username, password })
    if (!credentials.success) throw new RequestError(400, credentials.error.issues[0].message)
    const salt = randomBytes(16), hash = await hashPassword(password, salt)
    return transaction(this.db, () => {
      authorize?.()
      const row = this.db.prepare('UPDATE users SET salt = ?, hash = ? WHERE name = ? RETURNING id').get(salt, hash, credentials.data.username)
      if (!row) throw new RequestError(404, '账号不存在。')
      this.db.prepare('DELETE FROM sessions WHERE user = ?').run(row.id)
      return Number(row.id)
    })
  }

  async changePassword(username: string, current: string, password: string, authorize: () => void) {
    await this.verifyPassword(username, current)
    return this.resetPassword(username, password, authorize)
  }

  resetManagedPassword(workspaceId: string, password: string, authorize: () => void) {
    const { name } = this.manageable(workspaceId)
    return this.resetPassword(name, password, () => {
      authorize()
      this.manageable(workspaceId) // A deleted username may have been registered again during hashing.
    })
  }
}
