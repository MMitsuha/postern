import {validEnvironment} from './environment'
import { z } from 'zod'
import { removeLegacyExamples } from './migrations'

export const maxFileSelection = 100
export const maxChainLength = 6
const id = z.string().min(1).max(100)
export const addressPattern = /^[a-zA-Z0-9.:%_\-]+$/
const address = z.string().trim().min(1).max(253).regex(addressPattern, '请输入主机名或 IP 地址')
const localPort = z.number().int().min(1024).max(65535)
const servicePort = z.number().int().min(1).max(65535)
export const syncMode = z.enum(['full', 'metadata', 'local'])
export const groupFields = ['username', 'port', 'identityId', 'proxyJumpId','proxy','environment'] as const
const fontFamilySchema=z.enum(['plex', 'menlo', 'consolas', 'jetbrains', 'fira-code', 'source-code-pro', 'system'])
const hexColor = z.string().regex(/^#[a-f0-9]{6}$/i)
const terminalThemeSchema = z.enum(['obsidian', 'termius', 'ink', 'dracula', 'nord', 'tokyo-night', 'paper', 'solarized-light', 'custom'])
export const hostSchema = z.object({
  id, name: z.string().trim().min(1).max(100),
  address,
  port: z.number().int().min(1).max(65535), username: z.string().trim().min(1).max(100).refine(value => !/\p{Cc}/u.test(value), '用户名不能包含控制字符'),
  group: z.string().trim().max(60), identityId: z.string().max(100),
  cloudId: z.string().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(24).optional(),
  inherit: z.array(z.enum(groupFields)).max(groupFields.length).optional(),
  environment:z.string().max(8192).refine(validEnvironment,'环境变量应为每行一个 NAME=value，不能重名。').optional(),
  appearance:z.strictObject({
    terminalTheme:terminalThemeSchema.optional(),
    terminalColors:z.object({foreground:hexColor,background:hexColor,cursor:hexColor}).optional(),
    fontSize:z.number().int().min(11).max(22).optional(),fontFamily:fontFamilySchema.optional()
  }).optional(),
  note: z.string().max(2000), favorite: z.boolean(),
  proxyJumpId: z.string().max(100).default(''),
  routeReview: z.literal(true).optional(),
  transport: z.enum(['certificate','fido2','mosh']).optional(),
  retryNetwork: z.boolean().optional(),
  proxy: z.strictObject({ kind: z.enum(['http','socks5']), address, port: servicePort,
    user: z.string().max(255).regex(/^[^:\r\n]*$/) }).optional(),
  startupCommand: z.string().max(4000).default(''),
  agentForward: z.boolean().default(false)
})
export const groupSchema = hostSchema.pick({ username: true, port: true, identityId: true, proxyJumpId: true, proxy:true, environment:true })
  .partial().extend({ proxyJumpId: z.string().max(100).optional(), id: z.string().trim().min(1).max(60).refine(path => path.split('/').every(part => part && part === part.trim()), '分组路径各层不能为空或有首尾空格') }).strict()
export type Group = z.infer<typeof groupSchema>
export const groupsSchema = z.array(groupSchema).max(5000).refine(rows => new Set(rows.map(r => r.id)).size === rows.length, '分组重复').optional()
export const identitySchema = z.object({
  syncMode: syncMode.optional(), revision: z.string().uuid().optional(),
  id, name: z.string().trim().min(1).max(100), kind: z.enum(['key', 'password', 'agent']),
  username: z.string().max(100), fingerprint: z.string().max(200), publicKey: z.string().max(20000),
  createdAt: z.string().max(50)
})
export const snippetSchema = z.object({ id, name: z.string().trim().min(1).max(100), command: z.string().min(1).max(100000), group: z.string().max(60) })
export const settingsSchema = z.object({
  appearance: z.enum(['system', 'light', 'dark']).default('system'),
  uiFontFamily: z.enum(['system', 'serif', 'mono', 'inter', 'noto-sans-sc']).default('system'),
  terminalTheme: terminalThemeSchema.default('obsidian'),
  terminalColors: z.object({ foreground: hexColor, background: hexColor, cursor: hexColor }).nullable().default(null),
  fontSize: z.number().int().min(11).max(22).default(14),
  cursorStyle: z.enum(['block', 'bar', 'underline']).default('bar'),
  keepaliveInterval: z.number().int().min(5).max(120).default(30),
  confirmClose: z.boolean().default(true),
  fontFamily: fontFamilySchema.default('plex'),
  lineHeight: z.number().min(1).max(2).default(1.65),
  scrollback: z.number().int().min(1000).max(100000).default(10000),
  copyOnSelect: z.boolean().default(false),
  pasteConfirm: z.boolean().default(true),
  terminalBell: z.boolean().default(false),
  rightClickAction: z.enum(['menu', 'paste']).default('menu')
})
export const cloudSchema = z.object({
  endpoint: z.string().max(2000), username: z.string().max(300), hasPassword: z.boolean(), lastBackup: z.string().max(50)
})

// Each host has at most one outgoing jump. Visit each chain once, even for
// large imports where many hosts share the same sequence of gateways.
export function invalidProxyJumps(hosts: ReadonlyArray<{ id: string; proxyJumpId: string }>) {
  const targets = new Map(hosts.map(host => [host.id, host.proxyJumpId]))
  const missing = hosts.filter(host => host.proxyJumpId && !targets.has(host.proxyJumpId)).map(host => host.id)
  const visited = new Set<string>(), cycles: string[][] = []
  for (const host of hosts) {
    if (visited.has(host.id)) continue
    const chain = new Set<string>()
    let id: string | undefined = host.id
    while (id && !visited.has(id)) {
      chain.add(id)
      visited.add(id)
      id = targets.get(id)
    }
    if (id && chain.has(id)) {
      const path = [...chain]
      cycles.push(path.slice(path.indexOf(id)))
    }
  }
  return { missing, cycles }
}

const localRoute = z.strictObject({ kind: z.literal('local'), localPort, remoteHost: address, remotePort: servicePort })
const remoteRoute = z.strictObject({
  kind: z.literal('remote'), bindAddress: address.default('127.0.0.1'), bindPort: servicePort,
  targetHost: address.default('127.0.0.1'), targetPort: servicePort
})
const dynamicRoute = z.strictObject({ kind: z.literal('dynamic'), localPort })
export const tunnelRouteSchema = z.discriminatedUnion('kind', [localRoute, remoteRoute, dynamicRoute])
export const tunnelSchema = z.strictObject({
  id, hostId: id, name: z.string().trim().min(1).max(100), favorite: z.boolean(), route: tunnelRouteSchema
})
export type Tunnel = z.infer<typeof tunnelSchema>
export const tunnelsSchema = z.array(tunnelSchema).max(2000).refine(
  rules => new Set(rules.map(item => item.id)).size === rules.length, '隧道标识重复。'
).optional()
export function validTunnelHosts(data: { hosts: { id: string }[]; tunnels?: Tunnel[] }) {
  const hosts = new Set(data.hosts.map(item => item.id))
  return data.tunnels?.every(rule => hosts.has(rule.hostId)) ?? true
}

export const workspaceSchema = z.preprocess(removeLegacyExamples, z.object({
  groups: groupsSchema, version: z.literal(1), hosts: z.array(hostSchema).max(5000), identities: z.array(identitySchema).max(1000),
  snippets: z.array(snippetSchema).max(2000), settings: settingsSchema, cloud: cloudSchema, tunnels: tunnelsSchema
}).superRefine((workspace, context) => {
  if (!validTunnelHosts(workspace)) context.addIssue({ code: 'custom', path: ['tunnels'], message: '隧道引用的主机不存在。' })
  for (const key of ['hosts', 'identities', 'snippets'] as const) {
    const ids = workspace[key].map(item => item.id)
    if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: [key], message: '工作区中存在重复标识。' })
  }
  const identities = new Set(workspace.identities.map(i => i.id))
  if (workspace.hosts.some(h => h.identityId && !identities.has(h.identityId))) context.addIssue({ code: 'custom', path: ['hosts'], message: '主机引用的身份不存在。' })
  const hostIds = new Set(workspace.hosts.map(h => h.id))
  for (const group of workspace.groups ?? []) {
    if (group.identityId && !workspace.identities.some(i => i.id === group.identityId && i.syncMode !== 'local')) context.addIssue({ code: 'custom', message: '分组需要可同步的身份，请先修改分组设置。' })
    if (group.proxyJumpId && !hostIds.has(group.proxyJumpId)) context.addIssue({ code: 'custom', message: '分组仍关联此跳板机，请先修改分组设置。' })
  }
  const jumps = invalidProxyJumps(workspace.hosts)
  if (jumps.missing.length) context.addIssue({ code: 'custom', path: ['hosts'], message: '引用的跳板机不存在。' })
  if (jumps.cycles.length) context.addIssue({ code: 'custom', path: ['hosts'], message: '跳板机链路存在循环。' })
}))
export const secretSchema = z.object({ password: z.string().max(10000).optional(), privateKey: z.string().max(100000).optional(), passphrase: z.string().max(10000).optional() })
export const backupSchema = z.object({
  format: z.literal('postern-vault'), version: z.literal(1), createdAt: z.string(),
  workspace: workspaceSchema, secrets: z.record(id, secretSchema), knownHosts: z.record(z.string().max(400), z.string().max(20000))
}).superRefine((backup, context) => {
  for (const identity of backup.workspace.identities) {
    if (identity.syncMode === 'metadata') continue
    const secret = backup.secrets[identity.id]
    if ((identity.kind === 'key' && !secret?.privateKey) || (identity.kind === 'password' && !secret?.password)) context.addIssue({ code: 'custom', path: ['secrets'], message: '备份缺少身份凭据。' })
  }
})
export const identityInputSchema = z.object({
  syncMode: syncMode.optional(),
  name: z.string().trim().min(1).max(100), kind: z.enum(['key', 'password', 'agent']),
  username: z.string().max(100), password: z.string().max(10000).optional(),
  privateKey: z.string().max(100000).optional(), passphrase: z.string().max(10000).optional(), generate: z.boolean().optional(),
  keyType: z.enum(['ed25519', 'rsa', 'ecdsa']).default('ed25519'),
  keyBits: z.number().int().min(2048).max(8192).optional(),
  ecdsaCurve: z.union([z.literal(256), z.literal(384), z.literal(521)]).optional()
})
const targetSchema = hostSchema.pick({ address: true, port: true, username: true, identityId: true, proxyJumpId: true, agentForward: true, startupCommand: true, routeReview: true, transport: true, proxy: true, retryNetwork: true, environment:true })
type ConnectionTarget = z.infer<typeof targetSchema>
export function sameConnectionTarget(a: ConnectionTarget, b: ConnectionTarget) {
  return a.address === b.address && a.port === b.port && a.username === b.username && a.identityId === b.identityId &&
    a.proxyJumpId === b.proxyJumpId && a.agentForward === b.agentForward && a.startupCommand === b.startupCommand && a.routeReview === b.routeReview &&
    (a.environment??'')===(b.environment??'') && a.transport === b.transport && a.retryNetwork === b.retryNetwork &&
    a.proxy?.address === b.proxy?.address && a.proxy?.kind === b.proxy?.kind &&
    a.proxy?.port === b.proxy?.port && a.proxy?.user === b.proxy?.user
}
const hostname = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i
const ipv4 = z.ipv4(), ipv6 = z.ipv6()
export const quickTargetSchema = z.strictObject({
  address: address.refine(value => {
    if (value.includes(':')) return ipv6.safeParse(value).success
    if (/^[\d.]+$/.test(value)) return ipv4.safeParse(value).success
    return value.replace(/\.$/, '').split('.').every(label => hostname.test(label))
  }, '请输入有效的主机名或 IP 地址。'),
  port: servicePort, username: hostSchema.shape.username, identityId: hostSchema.shape.identityId
})
export type QuickTarget = z.infer<typeof quickTargetSchema>
const sessionFields = {
  sessionId: id, password: z.string().max(10000).optional(),
  cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300)
}
export const connectSchema = z.union([
  z.strictObject({ ...sessionFields, hostId: id, transportOnly: z.boolean().optional(), expectedTarget: targetSchema.optional(),
    expectedRoute: z.array(targetSchema.extend({ id })).max(maxChainLength - 1).optional() }),
  z.strictObject({ ...sessionFields, quickTarget: quickTargetSchema })
])
export const forwardSchema = z.discriminatedUnion('kind', [
  localRoute.extend({ sessionId: id }), remoteRoute.extend({ sessionId: id }), dynamicRoute.extend({ sessionId: id })
])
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
