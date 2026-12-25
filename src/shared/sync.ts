import { z } from 'zod'
import { cloudUrl } from './cloud-url'
import { cloudSchema, groupsSchema, hostSchema, identitySchema, invalidProxyJumps, secretSchema, settingsSchema, snippetSchema, tunnelsSchema, validTunnelHosts } from './schema'

// Defaults are appropriate for migrating local files. On the wire, an omitted
// field must not turn into an edit that resets a setting on every other device.
const setting = settingsSchema.shape
const syncSettingsSchema = z.strictObject({
  appearance: setting.appearance,
  uiFontFamily: setting.uiFontFamily.removeDefault(),
  terminalTheme: setting.terminalTheme.removeDefault(),
  terminalColors: setting.terminalColors.removeDefault(),
  fontSize: setting.fontSize.removeDefault(),
  cursorStyle: setting.cursorStyle.removeDefault(),
  keepaliveInterval: setting.keepaliveInterval.removeDefault(),
  confirmClose: setting.confirmClose.removeDefault(),
  fontFamily: setting.fontFamily.removeDefault(),
  lineHeight: setting.lineHeight.removeDefault(),
  scrollback: setting.scrollback.removeDefault(),
  copyOnSelect: setting.copyOnSelect.removeDefault(),
  pasteConfirm: setting.pasteConfirm.removeDefault(),
  terminalBell: setting.terminalBell.removeDefault(),
  rightClickAction: setting.rightClickAction.removeDefault()
})

export function normalizeKnownHostPins(pins: string) {
  return [...new Set(pins.split(/\r?\n/).map(pin => pin.trim()).filter(Boolean))].sort().join('\n')
}

const syncIdentitySchema = identitySchema.extend({ secret: secretSchema.strict() }).strict()
const syncCloudSchema = cloudSchema.omit({ hasPassword: true }).extend({
  endpoint: cloudSchema.shape.endpoint.refine(value => {
    if (!value) return true
    try { cloudUrl(value); return true } catch { return false }
  }, 'WebDAV 目录地址无效。'),
  password: z.string().max(10000)
}).strict()

export const syncVaultSchema = z.string().min(40).max(20 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/)
export const syncDocumentSchema = z.strictObject({
  vault: syncVaultSchema.optional(),
  groups: groupsSchema, tunnels: tunnelsSchema,
  settings: syncSettingsSchema,
  hosts: z.array(hostSchema.strict()).max(5000),
  identities: z.array(syncIdentitySchema).max(1000),
  snippets: z.array(snippetSchema.strict()).max(2000),
  knownHosts: z.record(z.string().min(1).max(400), z.string().max(20000).transform(normalizeKnownHostPins)),
  cloud: syncCloudSchema
}).superRefine((doc, ctx) => {
  if (!validTunnelHosts(doc)) ctx.addIssue({ code: 'custom', path: ['tunnels'], message: '隧道引用的主机不存在。' })
  if (doc.vault && (doc.groups?.length || doc.tunnels?.length || doc.hosts.length || doc.identities.length || doc.snippets.length || Object.keys(doc.knownHosts).length ||
      doc.cloud.password || doc.cloud.endpoint || doc.cloud.username || doc.cloud.lastBackup)) {
    ctx.addIssue({ code: 'custom', message: '加密工作区不能同时包含明文记录。' })
  }
  for (const key of ['hosts', 'identities', 'snippets'] as const) {
    if (new Set(doc[key].map(row => row.id)).size !== doc[key].length) {
      ctx.addIssue({ code: 'custom', path: [key], message: '同步数据中存在重复标识。' })
    }
  }
  const identities = new Set(doc.identities.map(row => row.id))
  if (doc.hosts.some(host => host.identityId && !identities.has(host.identityId))) {
    ctx.addIssue({ code: 'custom', path: ['hosts'], message: '同步数据引用了缺失的身份。' })
  }
  const hostIds = new Set(doc.hosts.map(h => h.id))
  for (const group of doc.groups ?? []) {
    if ((group.identityId && !identities.has(group.identityId)) || (group.proxyJumpId && !hostIds.has(group.proxyJumpId))) {
      ctx.addIssue({ code: 'custom', path: ['groups'], message: '分组引用的身份或跳板机不存在。' })
    }
  }
  const jumps = invalidProxyJumps(doc.hosts)
  if (jumps.missing.length || jumps.cycles.length) ctx.addIssue({ code: 'custom', path: ['hosts'], message: '同步数据的跳板机链路无效。' })
  if (doc.identities.some(identity => identity.syncMode === 'local' || (identity.syncMode === 'metadata'
    ? Object.keys(identity.secret).length > 0 : (identity.kind === 'key' && !identity.secret.privateKey) ||
    (identity.kind === 'password' && !identity.secret.password)))) {
    ctx.addIssue({ code: 'custom', path: ['identities'], message: '同步数据缺少身份凭据。' })
  }
})

export const syncResultSchema = z.strictObject({
  revision: z.number().int().positive(),
  document: syncDocumentSchema,
  conflicts: z.array(z.string().max(160))
})

export type SyncDocument = z.infer<typeof syncDocumentSchema>
export type SyncResult = z.infer<typeof syncResultSchema>

// Pending requests retain their original serialized shape until acknowledged.
// Request IDs and server receipts both authenticate that representation.
export const legacySyncDocumentSchema = z.strictObject({
  settings: syncSettingsSchema.pick({ terminalTheme: true, fontSize: true, cursorStyle: true, keepaliveInterval: true, confirmClose: true }).extend({
    terminalTheme: z.enum(['paper', 'ink'])
  }),
  hosts: z.array(hostSchema.omit({ proxyJumpId: true, startupCommand: true, agentForward: true }).strict()).max(5000),
  identities: syncDocumentSchema.shape.identities,
  snippets: syncDocumentSchema.shape.snippets,
  knownHosts: z.record(z.string().min(1).max(400), z.string().max(200)),
  cloud: syncCloudSchema
})
export const persistedSyncDocumentSchema = z.union([syncDocumentSchema, legacySyncDocumentSchema])
export type PersistedSyncDocument = z.infer<typeof persistedSyncDocumentSchema>

export function upgradeSyncDocument(document: PersistedSyncDocument, base?: SyncDocument | null): SyncDocument {
  if ('uiFontFamily' in document.settings) return document as SyncDocument
  const before = new Map(base?.hosts.map(host => [host.id, host]))
  return syncDocumentSchema.parse({
    ...document,
    hosts: document.hosts.map(host => ({ ...before.get(host.id), ...host })),
    settings: { ...(base?.settings ?? settingsSchema.parse({})), ...document.settings }
  })
}
