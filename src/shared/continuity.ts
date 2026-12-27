import { z } from 'zod'
import { hostSchema, type Host } from './schema'
import { workspaceIdSchema } from './sync-protocol'
import { validTmuxName } from './tmux'
import { allowsMobilePreview } from './preview-invite'
import { directoryPathSchema } from './directory'
import { isTrashPath } from './remote-trash'

const id = hostSchema.shape.id
const port = hostSchema.shape.port
const target = z.strictObject({
  hostId: id, address: hostSchema.shape.address, sshPort: port, username: hostSchema.shape.username
})
export type HostRef = z.infer<typeof target>
export function hostRef(host: Host): HostRef {
  return { hostId: host.id, address: host.address, sshPort: host.port, username: host.username }
}
export function matchesHostRef(host: Host, ref: HostRef) {
  return host.id === ref.hostId && host.username === ref.username && host.address === ref.address &&
    host.port === ref.sshPort && allowsMobilePreview(host)
}
const plainText = (limit: number) => z.string().min(1).max(limit).refine(s =>
  !!s.trim() && !/[\p{Cc}\u2028\u2029]/u.test(s), '请填写不含控制字符的单行内容。')
export const deviceItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tmux'), name: z.string().refine(validTmuxName) }),
  z.strictObject({ kind: z.literal('file'), path: directoryPathSchema.refine(s => s !== '/' && !isTrashPath(s)), line: z.number().int().min(1).max(100000000) }),
  z.strictObject({ kind: z.literal('command'), text: plainText(4096) })
])
export const deviceNoteSchema = target.extend({
  version: z.literal(1), id: z.uuid(), expiresAt: z.number().int(), item: deviceItemSchema
})
export type DeviceItem = z.infer<typeof deviceItemSchema>
export type DeviceNote = HostRef & DeviceItem & { id: string; expiresAt: number }
export const handoffDuration = 15 * 60_000

const projectPort = z.strictObject({
  name: plainText(100), host: z.enum(['127.0.0.1','::1']), port, protocol: z.enum(['http','https'])
})
const entry = target.extend({
  cwd: z.union([z.literal(''), directoryPathSchema.refine(s => !isTrashPath(s))]),
  ports: z.array(projectPort).max(16).refine(ports => new Set(ports.map(p => p.host + ':' + p.port)).size === ports.length, '请移除重复端口。')
})
const project = z.strictObject({
  id: z.uuid(), name: plainText(64), entries: z.array(entry).min(1).max(20),
  snippetIds: z.array(id).max(100).refine(ids => new Set(ids).size === ids.length)
})
export const projectsSchema = z.array(project).max(40).refine(items => new Set(items.map(p => p.id)).size === items.length)
export const projectDocument = z.strictObject({ revision: z.number().int().nonnegative(), items: projectsSchema })
export const projectUpdate = projectDocument.extend({ workspaceId: workspaceIdSchema })
export type SyncedProject = z.infer<typeof project>
export type ProjectList = z.infer<typeof projectUpdate>
export interface ContinuityAPI {
  onAccountReset(callback: () => void): () => void
  deviceNotes(sessionId: string, workspaceId: string): Promise<DeviceNote[]>
  sendDeviceNote(sessionId: string, item: DeviceItem, workspaceId: string): Promise<number>
  loadProjects(): Promise<ProjectList>
  saveProjects(input: ProjectList): Promise<number>
}
