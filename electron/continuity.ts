import { createHmac, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Host } from '../src/shared/schema'
import { deviceItemSchema, deviceNoteSchema, handoffDuration, hostRef, projectDocument,
  type DeviceItem, type DeviceNote, type SyncedProject } from '../src/shared/continuity'
import { openSyncPayload, sealSyncPayload } from './crypto'
import { continuityRequest } from './sync'
import type { Store } from './store'

type Source = ReturnType<Store['teamSession']>
function withKey<T>(source: Source, domain: 'handoff' | 'projects', action: (key: Buffer) => T): T {
  const key = createHmac('sha256', Buffer.from(source.key, 'hex'))
    .update('postern/' + domain + '/v1/' + source.workspace).digest()
  try { return action(key) } finally { key.fill(0) }
}
const envelope = z.strictObject({ id: z.uuid(), expiresAt: z.number().int(), box: z.string().max(32768) })

export async function sendDeviceNote(source: Source, host: Host, input: DeviceItem) {
  const item = deviceItemSchema.parse(input)
  const id = randomUUID()
  const expiresAt = Date.now() + handoffDuration
  const box = withKey(source, 'handoff', key =>
    sealSyncPayload({ version: 1, id, expiresAt, ...hostRef(host), item }, key))
  const result = await continuityRequest(source.endpoint, source.token, '/v2/handoffs', { op: 'send', id, expiresAt, box })
  if (!z.object({ id: z.literal(id) }).safeParse(result).success) throw new Error('同步服务未确认接力内容。')
  return expiresAt
}

export async function deviceNotes(source: Source): Promise<DeviceNote[]> {
  const raw = await continuityRequest(source.endpoint, source.token, '/v2/handoffs', { op: 'list' })
  const result = z.object({ items: z.array(z.unknown()).max(16) }).safeParse(raw)
  if (!result.success) throw new Error('同步服务返回的接力列表无效。')
  const now = Date.now()
  return withKey(source, 'handoff', key => {
    const items: DeviceNote[] = []
    for (const row of result.data.items) {
      try {
        const { id, expiresAt, box } = envelope.parse(row)
        if (expiresAt <= now || expiresAt > now + handoffDuration + 60000) continue
        const note = deviceNoteSchema.parse(openSyncPayload(box, key))
        if (note.id !== id || note.expiresAt !== expiresAt) continue
        const { hostId, address, sshPort, username } = note
        items.push({ id, expiresAt, hostId, address, sshPort, username, ...note.item })
      } catch { /* Other valid items must remain available. */ }
    }
    return items
  })
}

export async function loadProjects(source: Source) {
  const raw = await continuityRequest(source.endpoint, source.token, '/v2/projects', { op: 'load' })
  if (z.strictObject({ revision: z.literal(0) }).safeParse(raw).success) return { revision: 0, items: [] }
  try {
    const { revision, box } = z.strictObject({ revision: z.number().int().positive(), box: z.string() }).parse(raw)
    const doc = withKey(source, 'projects', key => projectDocument.parse(openSyncPayload(box, key)))
    if (revision === doc.revision) return doc
  } catch { /* Suppress decoded project contents in error messages. */ }
  throw new Error('同步口令有误或项目数据已损坏。未替换任何项目。')
}

export async function saveProjects(source: Source, revision: number, items: SyncedProject[]) {
  const next = projectDocument.parse({ revision: revision + 1, items })
  const box = withKey(source, 'projects', key => sealSyncPayload(next, key))
  if (box.length > 2 * 1024 * 1024) throw new Error('项目数据过大，请精简后再试。')
  const result = await continuityRequest(source.endpoint, source.token, '/v2/projects', { op: 'save', revision, box })
  if (!z.object({ revision: z.literal(next.revision) }).safeParse(result).success) throw new Error('项目同步未确认，请重新加载。')
  return next.revision
}
