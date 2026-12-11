import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { syncRegistrationSchema } from '../src/shared/sync-auth'
import { RequestError, transaction } from './database'

const day = 24 * 60 * 60 * 1000
const dummySalt = randomBytes(16), dummyHash = randomBytes(32)
type Kind = 'desktop' | 'web'
type SessionInput = { kind: Kind; label: string }
type IssuedSession = { token: string; workspaceId: string }
type Provision = { admin?: boolean; authorize?: () => void }
export type Actor = { user: number; username: string; admin: boolean; sessionId: string; label: string }
export type AccountRow = { id: string; name: string; admin: number; disabled: number; revision: number; sessions: number }
export type SessionRow = { id: string; label: string; kind: Kind; expires: number }
export const pageSize = 20

function passwordHash(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, hash) => err ? reject(err) : resolve(hash))
  })
}
function digest(token: string, kind: Kind) { return createHash('sha256').update(kind === 'web' ? 'web:' + token : token).digest() }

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
  create(username: string, password: string, options: { session: SessionInput }): Promise<IssuedSession>
  create(username: string, password: string, options?: Provision): Promise<void>
  async create(username: string, password: string, options: Provision & { session?: SessionInput } = {}): Promise<IssuedSession | void> {
    const credentials = syncRegistrationSchema.safeParse({ username, password })
    if (!credentials.success) throw new RequestError(400, credentials.error.issues[0].message)
    if (options.session) this.checkRegistration()
    const salt = randomBytes(16), hash = await passwordHash(password, salt)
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
    const hash = await passwordHash(password, user ? user.salt as Uint8Array : dummySalt)
    if (!timingSafeEqual(hash, user ? user.hash as Uint8Array : dummyHash) || !user) throw new RequestError(401, '用户名或密码错误，或账号已停用。')
    return { id: user.id, workspaceId: String(user.workspace_id), hash }
  }
  async login(username: string, password: string, session: SessionInput) {
    const user = await this.verifyPassword(username, password)
    return transaction(this.db, () => {
      // Password reset or account suspension might have raced the password hash.
      if (!this.db.prepare('SELECT 1 FROM users WHERE id = ? AND hash = ? AND disabled = 0').get(user.id, user.hash)) throw new RequestError(401, '请检查账号状态并重新登录。')
      return { token: this.issue(Number(user.id), session), workspaceId: user.workspaceId }
    })
  }
  private issue(user: number, { kind, label }: SessionInput) {
    const token = randomBytes(32).toString('hex')
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
    const hash = digest(token, kind)
    this.db.prepare('INSERT INTO sessions(hash,user,expires) VALUES (?,?,?)').run(hash, user, Date.now() + (kind === 'web' ? day : 30 * day))
    this.db.prepare('UPDATE session_details SET kind = ?, label = ? WHERE hash = ?').run(kind, label, hash)
    return token
  }
  authenticate(token: string | undefined, kind: Kind): Actor {
    const row = token && /^[a-f0-9]{64}$/.test(token) && this.db.prepare(`SELECT u.id, u.name, u.admin, d.public_id, d.label
      FROM sessions s JOIN session_details d USING (hash) JOIN users u ON u.id = s.user
      WHERE s.hash = ? AND d.kind = ? AND s.expires > ? AND u.disabled = 0`).get(digest(token, kind), kind, Date.now())
    if (!row) throw new RequestError(401, '登录已失效，请重新登录。')
    return { user: Number(row.id), username: String(row.name), admin: !!row.admin, sessionId: String(row.public_id), label: String(row.label) }
  }
  sessions(user: number, offset: number) {
    return this.db.prepare(`SELECT public_id AS id, label, kind, expires FROM sessions JOIN session_details USING (hash) WHERE user = ? AND expires > ?
      ORDER BY expires DESC, public_id LIMIT ? OFFSET ?`).all(user, Date.now(), pageSize + 1, offset) as SessionRow[]
  }
  countSessions(user: number) {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user = ? AND expires > ?').get(user, Date.now())!.n)
  }
  revoke(user: number, sessionId: string) {
    if (!this.db.prepare('DELETE FROM sessions WHERE user = ? AND hash = (SELECT hash FROM session_details WHERE public_id = ?)').run(user, sessionId).changes) throw new RequestError(404, '会话不存在或已退出。')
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
    const salt = randomBytes(16), hash = await passwordHash(password, salt)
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
