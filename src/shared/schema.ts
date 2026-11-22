import { z } from 'zod'
import { removeLegacyExamples } from './migrations'

const id = z.string().min(1).max(100)
export const hostSchema = z.object({
  id, name: z.string().trim().min(1).max(100),
  address: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.:%_\-]+$/, '请输入主机名或 IP 地址'),
  port: z.number().int().min(1).max(65535), username: z.string().trim().min(1).max(100).refine(value => !/\p{Cc}/u.test(value), '用户名不能包含控制字符'),
  group: z.string().trim().max(60), identityId: z.string().max(100),
  note: z.string().max(2000), favorite: z.boolean()
})
export const identitySchema = z.object({
  id, name: z.string().trim().min(1).max(100), kind: z.enum(['key', 'password', 'agent']),
  username: z.string().max(100), fingerprint: z.string().max(200), publicKey: z.string().max(20000),
  createdAt: z.string().max(50)
})
export const snippetSchema = z.object({ id, name: z.string().trim().min(1).max(100), command: z.string().min(1).max(100000), group: z.string().max(60) })
export const settingsSchema = z.object({
  terminalTheme: z.enum(['paper', 'ink']).default('paper'),
  fontSize: z.number().int().min(11).max(22).default(14),
  cursorStyle: z.enum(['block', 'bar', 'underline']).default('bar'),
  keepaliveInterval: z.number().int().min(5).max(120).default(30),
  confirmClose: z.boolean().default(true)
})
export const cloudSchema = z.object({
  endpoint: z.string().max(2000), username: z.string().max(300), hasPassword: z.boolean(), lastBackup: z.string().max(50)
})
export const workspaceSchema = z.preprocess(removeLegacyExamples, z.object({
  version: z.literal(1), hosts: z.array(hostSchema).max(5000), identities: z.array(identitySchema).max(1000),
  snippets: z.array(snippetSchema).max(2000), settings: settingsSchema, cloud: cloudSchema
}).superRefine((workspace, context) => {
  for (const key of ['hosts', 'identities', 'snippets'] as const) {
    const ids = workspace[key].map(item => item.id)
    if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: [key], message: '工作区中存在重复标识。' })
  }
  const identities = new Set(workspace.identities.map(i => i.id))
  if (workspace.hosts.some(h => h.identityId && !identities.has(h.identityId))) context.addIssue({ code: 'custom', path: ['hosts'], message: '主机引用的身份不存在。' })
}))
export const secretSchema = z.object({ password: z.string().max(10000).optional(), privateKey: z.string().max(100000).optional(), passphrase: z.string().max(10000).optional() })
export const backupSchema = z.object({
  format: z.literal('postern-vault'), version: z.literal(1), createdAt: z.string(),
  workspace: workspaceSchema, secrets: z.record(id, secretSchema), knownHosts: z.record(z.string().max(400), z.string().max(200))
}).superRefine((backup, context) => {
  for (const identity of backup.workspace.identities) {
    const secret = backup.secrets[identity.id]
    if ((identity.kind === 'key' && !secret?.privateKey) || (identity.kind === 'password' && !secret?.password)) context.addIssue({ code: 'custom', path: ['secrets'], message: '备份缺少身份凭据。' })
  }
})
export const identityInputSchema = z.object({
  name: z.string().trim().min(1).max(100), kind: z.enum(['key', 'password', 'agent']),
  username: z.string().max(100), password: z.string().max(10000).optional(),
  privateKey: z.string().max(100000).optional(), passphrase: z.string().max(10000).optional(), generate: z.boolean().optional()
})
export const connectSchema = z.object({ sessionId: id, hostId: id, password: z.string().max(10000).optional(), cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300) })
export const forwardSchema = z.object({
  sessionId: id, localPort: z.number().int().min(1024).max(65535),
  remoteHost: z.string().min(1).max(253).regex(/^[a-zA-Z0-9.:%_\-]+$/), remotePort: z.number().int().min(1).max(65535)
})
export type Host = z.infer<typeof hostSchema>
export type Identity = z.infer<typeof identitySchema>
export type Snippet = z.infer<typeof snippetSchema>
export type Settings = z.infer<typeof settingsSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type Secret = z.infer<typeof secretSchema>
export type Backup = z.infer<typeof backupSchema>
export type IdentityInput = z.infer<typeof identityInputSchema>
export type ConnectInput = z.infer<typeof connectSchema>
export type ForwardInput = z.infer<typeof forwardSchema>
