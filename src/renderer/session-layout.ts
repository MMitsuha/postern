import {validDirectory} from '../shared/shell'
import { z } from 'zod'
import { gatewayRoute, matchesRoute } from '../shared/connection-route'
import { maxChainLength, sameConnectionTarget, type Host } from '../shared/schema'
import { localHost, type Session } from './types'
import { profileIdSchema, type LocalProfile } from '../shared/local-terminal'
import { paneIds, prunePanes, type SplitLayout, type SplitNode } from './split-layout'
import { endpoint } from './preview'
import { directoryPairSchema, type DirectoryPair } from '../shared/directory'

type Layout = { sessions: Session[]; active?: string; split: SplitLayout | null }
export const layoutKey = 'postern.session-layout.v1'
export const restorePreference = 'postern.restore-tabs'
export const maxLayoutLength = 32000

const index = z.number().int().min(0).max(19)
const direction = z.enum(['rows', 'columns'])
const branch = z.strictObject({ direction, ratio: z.number().gt(0).lt(1) })
export const launchSchema=z.strictObject({
  cwd:z.string().refine(s=>!s||validDirectory(s),'请使用绝对目录路径'),
  command:z.string().max(2000).regex(/^[^\p{Cc}\p{Cf}]*$/u,'仅支持单行启动命令'),
  shell:z.enum(['Bash','Zsh','Fish','PowerShell'])
}).refine(v=>!v.cwd||v.shell==='PowerShell'||v.cwd.startsWith('/'),'请为 Windows 目录选择 PowerShell。')
export type LaunchConfig=z.infer<typeof launchSchema>
const projectPortSchema = z.strictObject({
  name: z.string().regex(/^[^\p{Cc}\p{Cf}]*$/u, '端口名称不能包含控制字符。').trim()
    .min(1, '请填写端口名称。').max(100, '端口名称最多 100 个字符。'),
  port: z.number().int('端口必须是整数。').min(1, '端口范围为 1–65535。').max(65535, '端口范围为 1–65535。'),
  protocol: z.enum(['http', 'https']),
  host: z.enum(['127.0.0.1', '::1'])
})
export type ProjectPort = z.infer<typeof projectPortSchema>
const projectPortsSchema = z.array(projectPortSchema).superRefine((ports, context) => {
  const seen = new Set<string>()
  for (const [index, port] of ports.entries()) {
    const address = endpoint(port)
    if (seen.has(address)) context.addIssue({ code: 'custom', path: [index], message: `${address} 重复，请移除或修改该端口。` })
    seen.add(address)
  }
})

export function supportsProjectPorts({ host, tool }: Pick<Session, 'host' | 'tool'>) {
  return !tool && !host.local && !host.temporary && !host.transport && !host.peripheral && !host.team && !host.sharedCredential
}

export function supportsDirectoryPair({ host, tool }: Pick<Session, 'host' | 'tool'>) {
  return tool !== 'forwards' && supportsProjectPorts({ host })
}

const layoutFields = {
  tabs: z.array(z.union([z.strictObject({ local: profileIdSchema,launch:launchSchema.optional() }), z.strictObject({
    hostId: z.string().min(1).max(100), target: z.string().regex(/^[0-9a-f]{64}$/),
    launch:launchSchema.optional(), tool: z.enum(['files', 'forwards']).optional(), projectPorts: projectPortsSchema.optional(),
    directoryPair: directoryPairSchema.optional()
  })])).max(20),
  active: index.optional()
}
const layoutSchema = z.union([
  z.strictObject({ ...layoutFields, version: z.literal(1), split: z.strictObject({ ids: z.tuple([index, index]), direction: direction.optional() }).optional() }),
  z.strictObject({ ...layoutFields, version: z.literal(2), split: z.array(z.union([index, branch])).max(39).optional() })
])

// Postorder keeps the saved format bounded: 20 tabs and at most 19 dividers.
type Token = number | z.infer<typeof branch>
function encode(node: SplitNode, positions: Map<string, number>): Token[] {
  if (typeof node === 'string') return [positions.get(node)!]
  return [...encode(node.first, positions), ...encode(node.second, positions), { direction: node.direction, ratio: node.ratio }]
}

function decode(tokens: Token[], rows: (Session | undefined)[]): SplitLayout | null {
  const seen = new Set<number>()
  const stack: (SplitNode | null)[] = []
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (seen.has(token) || token >= rows.length) return null
      seen.add(token)
      const session = rows[token]
      stack.push(session && !session.tool ? session.id : null)
    } else {
      if (stack.length < 2) return null
      const second = stack.pop()!, first = stack.pop()!
      stack.push(first && second ? { ...token, first, second } : first ?? second)
    }
  }
  return stack.length === 1 && typeof stack[0] !== 'string' ? stack[0] : null
}

// Compare the entire route on restart without persisting addresses or commands.
async function signature(host: Host, byId: Map<string, Host>) {
  const chain = []
  let current: Host | undefined = host
  while (current) {
    if (current.routeReview || chain.length >= maxChainLength) return
    const { address, port, username, identityId, proxyJumpId, agentForward, startupCommand } = current
    chain.push([address, port, username, identityId, proxyJumpId, agentForward, startupCommand,
      ...(current.proxy || current.transport || current.retryNetwork ? [current.proxy, current.transport, current.retryNetwork] : []),...(current.environment?[current.environment]:[])])
    if (!proxyJumpId) break
    current = byId.get(proxyJumpId)
    if (!current) return
  }
  const bytes = new TextEncoder().encode(JSON.stringify(chain))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

// Only named templates supply actions. Never infer them from the current sessions on restart.
export async function captureLayout(
  sessions: Session[], hosts: Host[], active: string, split: SplitLayout | null,
  launches: Record<string, LaunchConfig> = {}, projectPorts: Record<string, ProjectPort[]> = {},
  pairs: Record<string, DirectoryPair> = {}
) {
  const byId = new Map(hosts.map(host => [host.id, host]))
  const entries = await Promise.all(sessions.map(async (session, index) => {
    const ports = projectPorts[session.id]
    const launch = launches[session.id]
    const options: Pick<Session, 'launch' | 'projectPorts' | 'directoryPair'> = {}
    const pair = pairs[session.id]
    if (pair) {
      if (!supportsDirectoryPair(session)) throw new Error(`标签 ${index + 1} 不支持保存目录配对。`)
      options.directoryPair = directoryPairSchema.parse(pair)
    }
    if (launch && (launch.cwd || launch.command.trim())) options.launch = launchSchema.parse(launch)
    if (ports?.length) {
      if (!supportsProjectPorts(session)) throw new Error(`标签 ${index + 1} 无法设置项目端口，请选择已保存的 SSH 终端。`)
      const parsed = projectPortsSchema.safeParse(ports)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const row = typeof issue.path[0] === 'number' ? `第 ${issue.path[0] + 1} 项 · ` : ''
        throw new Error(`标签 ${index + 1} · ${session.host.name} · ${row}${issue.message}`)
      }
      options.projectPorts = parsed.data
    }
    if (session.host.local) return { id: session.id, tab: { local: session.host.local.id, ...options } }
    const host = byId.get(session.host.id)
    if (session.host.temporary || !host || !matchesRoute(session.host, session.route, hosts)) {
      if (pair) throw new Error(`标签 ${index + 1} 的连接配置已变化，请重新配对目录。`)
      if (ports?.length) throw new Error(`标签 ${index + 1} 的连接配置已变化，请重新连接后保存项目端口。`)
      return
    }
    const target = await signature(host, byId)
    if (target) return { id: session.id, tab: { hostId: host.id, target, tool: session.tool, ...options } }
  }))
  const saved = entries.filter(item => item !== undefined)
  if (!saved.length) return null
  const positions = new Map(saved.map((item, i) => [item.id, i]))
  const root = split && prunePanes(split, id => positions.has(id))
  const tree = root && typeof root !== 'string' ? root : null
  const focus = positions.get(active) ?? (root && split && paneIds(split).includes(active) ? positions.get(paneIds(root)[0]) : undefined)
  const text = JSON.stringify({
    version: 2, tabs: saved.map(item => item.tab), active: focus,
    split: tree ? encode(tree, positions) : undefined
  })
  if (text.length > maxLayoutLength) throw new Error('模板过大，请减少标签、启动命令或项目端口后重试。')
  return text
}

function readLayout(text: string | null) {
  if (!text || text.length > maxLayoutLength) return
  let data: unknown
  try { data = JSON.parse(text) } catch { return }
  return layoutSchema.safeParse(data).data
}

export function projectPortCount(text: string) {
  return readLayout(text)?.tabs.reduce((sum, tab) => sum + ('local' in tab ? 0 : tab.projectPorts?.length ?? 0), 0) ?? 0
}

export async function restoreLayout(text: string | null, hosts: Host[], profiles: LocalProfile[] = []): Promise<Layout> {
  const saved = readLayout(text)
  if (!saved) return { sessions: [], split: null }
  const { tabs, active } = saved
  const byId = new Map(hosts.map(host => [host.id, host]))
  const rows = await Promise.all(tabs.map(async (tab): Promise<Session | undefined> => {
    const launch=tab.launch?{launch:tab.launch}:{}
    if ('local' in tab) {
      const profile = profiles.find(item => item.id === tab.local)
      return profile ? { id: crypto.randomUUID(), host: localHost(profile),...launch, status: 'restored' } : undefined
    }
    const host = byId.get(tab.hostId)
    if (!host || await signature(host, byId) !== tab.target) return
    if (tab.projectPorts && !supportsProjectPorts({ host, tool: tab.tool })) return
    if (tab.directoryPair && !supportsDirectoryPair({ host, tool: tab.tool })) return
    const pair = tab.directoryPair ? { directoryPair: tab.directoryPair } : {}
    const ports = tab.projectPorts ? { projectPorts: tab.projectPorts } : {}
    return { id: crypto.randomUUID(), host, route: gatewayRoute(host, hosts), tool: tab.tool,...launch,...ports,...pair,status: 'restored' }
  }))
  const sessions = rows.filter(item => item !== undefined)
  const tokens = saved.version === 2 ? saved.split : saved.split && [
    ...saved.split.ids, { direction: saved.split.direction ?? 'columns' as const, ratio: 0.5 }
  ]
  const split = tokens ? decode(tokens, rows) : null
  return {
    sessions, active: active === undefined ? undefined : rows[active]?.id ?? (split ? paneIds(split)[0] : sessions[0]?.id),
    split
  }
}

export function canResumeTogether(session: Session, hosts: Host[]) {
  const host = session.host
  if (session.status !== 'restored' || host.temporary || host.transport || host.routeReview || !host.identityId || host.proxyJumpId || host.agentForward || host.startupCommand.trim()) return false
  return hosts.some(item => item.id === host.id && sameConnectionTarget(item, host))
}
