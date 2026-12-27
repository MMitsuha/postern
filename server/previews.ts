import { z } from 'zod'
import type { Actor } from './accounts'
import { RequestError } from './database'

const request = (maxBytes: number) => z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({
    op: z.literal('send'), id: z.uuid(), expiresAt: z.number().int(),
    box: z.string().min(40).max(maxBytes).pipe(z.base64())
  })
])

type Entry = { sender: string; item: { id: string; expiresAt: number; box: string } }

// Invitations are transient. They never enter the vault, its history or the audit trail.
export class PreviewInbox {
  private readonly inboxes = new Map<number, Entry[]>()
  private readonly schema
  constructor(private readonly purpose: 'preview' | 'handoff' = 'preview') {
    this.schema = request(purpose === 'preview' ? 4096 : 32768)
  }

  sweep(now = Date.now()) {
    for (const [user, rows] of this.inboxes) {
      const current = rows.filter(row => row.item.expiresAt > now)
      if (!current.length) this.inboxes.delete(user)
      else if (current.length !== rows.length) this.inboxes.set(user, current)
    }
  }

  run(actor: Actor, body: unknown, active: (sender: string) => boolean) {
    const input = this.schema.parse(body)
    const now = Date.now()
    const rows = (this.inboxes.get(actor.user) ?? []).filter(row => row.item.expiresAt > now && active(row.sender))
    if (input.op === 'list') {
      if (rows.length) this.inboxes.set(actor.user, rows)
      else this.inboxes.delete(actor.user)
      return { items: rows.map(row => row.item) }
    }
    const { id, expiresAt, box } = input
    const lifetime = this.purpose === 'preview' ? 31 : 16
    const capacity = this.purpose === 'preview' ? 1024 : 128
    if (expiresAt <= now || expiresAt > now + lifetime * 60_000) throw new RequestError(400, '邀请的有效期无效。')
    if (!rows.length && this.inboxes.size >= capacity) {
      this.sweep(now)
      if (this.inboxes.size >= capacity && !this.inboxes.has(actor.user)) throw new RequestError(429, '邀请过多，请稍后再试。')
    }
    const next = rows.filter(row => row.item.id !== id)
    next.unshift({ sender: actor.sessionId, item: { id, expiresAt, box } })
    this.inboxes.set(actor.user, next.slice(0, 16))
    return { id }
  }
}
