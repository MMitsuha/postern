import type { DatabaseSync } from 'node:sqlite'
import { pageSize } from './accounts'

export type AuditAction =
  | 'login'
  | 'login_failed'
  | 'register'
  | 'logout'
  | 'sync_push'
  | 'revision_restore'
  | 'session_revoke'
  | 'sessions_revoke_other'
  | 'password_change'
  | 'admin_create_user'
  | 'admin_disable_user'
  | 'admin_enable_user'
  | 'admin_revoke_all'
  | 'admin_reset_password'
  | 'admin_remove_user'
  | 'admin_registration_policy'
  | 'maintenance_prune'

export type AuditRow = {
  id: number
  user: number | null
  actorName: string
  action: AuditAction
  detail: string
  ip: string
  created: number
}

export type AuditRecordInput = {
  user: number | null
  actorName: string
  action: AuditAction
  detail?: string
  ip?: string
  created?: number
}

function cleanText(value: string | undefined, maxLength: number): string {
  if (!value) return ''
  return value.replace(/[\r\n\0]/g, ' ').trim().slice(0, maxLength)
}

function mapRow(row: Record<string, unknown>): AuditRow {
  return {
    id: Number(row.id),
    user: row.user === null || row.user === undefined ? null : Number(row.user),
    actorName: String(row.actorName),
    action: String(row.action) as AuditAction,
    detail: String(row.detail ?? ''),
    ip: String(row.ip ?? ''),
    created: Number(row.created)
  }
}

export class AuditLog {
  constructor(
    private readonly db: DatabaseSync,
    private readonly defaultMaxRows = 5000
  ) {}

  record(entry: AuditRecordInput): number {
    const result = this.db.prepare(
      'INSERT INTO audit_logs(user, actor_name, action, detail, ip, created) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      entry.user,
      cleanText(entry.actorName, 120),
      entry.action,
      cleanText(entry.detail, 500),
      cleanText(entry.ip, 64),
      entry.created ?? Date.now()
    )
    return Number(result.lastInsertRowid)
  }

  forUser(user: number, offset = 0, limit = pageSize + 1): AuditRow[] {
    const rows = this.db.prepare(`
      SELECT id, user, actor_name AS actorName, action, detail, ip, created
      FROM audit_logs
      WHERE user = ?
      ORDER BY created DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(user, limit, offset) as Array<Record<string, unknown>>
    return rows.map(mapRow)
  }

  recentAll(offset = 0, limit = pageSize + 1): AuditRow[] {
    const rows = this.db.prepare(`
      SELECT id, user, actor_name AS actorName, action, detail, ip, created
      FROM audit_logs
      ORDER BY created DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(limit, offset) as Array<Record<string, unknown>>
    return rows.map(mapRow)
  }

  countForUser(user: number): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user = ?').get(user)?.n ?? 0)
  }

  countAll(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()?.n ?? 0)
  }

  prune(maxRows = this.defaultMaxRows, maxAgeMs?: number): number {
    let removed = 0
    if (maxAgeMs !== undefined && maxAgeMs >= 0) {
      const cutoff = Date.now() - maxAgeMs
      removed += Number(this.db.prepare('DELETE FROM audit_logs WHERE created <= ?').run(cutoff).changes)
    }
    if (maxRows !== undefined && maxRows >= 0) {
      const keep = Math.floor(maxRows)
      removed += Number(
        this.db.prepare(
          'DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT ?)'
        ).run(keep).changes
      )
    }
    return removed
  }
}
