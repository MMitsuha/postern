import { z } from 'zod'
import type { Actor } from './accounts'
import { RequestError } from './database'

const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({
    op: z.literal('send'), id: z.uuid(), expiresAt: z.number().int(),
    box: z.string().min(40).max(4096).pipe(z.base64())
  })
])

type Entry = { sender: string; item: { id: string; expiresAt: number; box: string } }

// Invitations are transient. They never enter the vault, its history or the audit trail.
export class PreviewInbox {
  private readonly inboxes = new Map<number, Entry[]>()

  sweep(now = Date.now()) {
    for (const [user, rows] of this.inboxes) {
      const current = rows.filter(row => row.item.expiresAt > now)
      if (!current.length) this.inboxes.delete(user)
      else if (current.length !== rows.length) this.inboxes.set(user, current)
    }
  }

  run(actor: Actor, body: unknown, active: (sender: string) => boolean) {
    const input = request.parse(body)
    const now = Date.now()
    const rows = (this.inboxes.get(actor.user) ?? []).filter(row => row.item.expiresAt > now && active(row.sender))
    if (input.op === 'list') {
      if (rows.length) this.inboxes.set(actor.user, rows)
      else this.inboxes.delete(actor.user)
      return { items: rows.map(row => row.item) }
    }
    const { id, expiresAt, box } = input
    if (expiresAt <= now || expiresAt > now + 31 * 60_000) throw new RequestError(400, '预览邀请的有效期无效。')
    if (!rows.length && this.inboxes.size >= 1024) {
      this.sweep(now)
      if (this.inboxes.size >= 1024 && !this.inboxes.has(actor.user)) throw new RequestError(429, '预览邀请过多，请稍后再试。')
    }
    const next = rows.filter(row => row.item.id !== id)
    next.unshift({ sender: actor.sessionId, item: { id, expiresAt, box } })
    this.inboxes.set(actor.user, next.slice(0, 16))
    return { id }
  }
}
