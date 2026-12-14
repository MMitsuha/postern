import { z } from 'zod'
import { maxChainLength, sameConnectionTarget, type Host } from '../shared/schema'
import type { Session } from './types'

export type SplitLayout = { ids: [string, string]; direction?: 'rows' | 'columns' }
type Layout = { sessions: Session[]; active?: string; split: SplitLayout | null }
export const layoutKey = 'postern.session-layout.v1'
export const restorePreference = 'postern.restore-tabs'

const index = z.number().int().min(0).max(19)
const layoutSchema = z.strictObject({
  version: z.literal(1),
  tabs: z.array(z.strictObject({
    hostId: z.string().min(1).max(100), target: z.string().regex(/^[0-9a-f]{64}$/),
    tool: z.enum(['files', 'forwards']).optional()
  })).max(20),
  active: index.optional(),
  split: z.strictObject({ ids: z.tuple([index, index]), direction: z.enum(['rows', 'columns']).optional() }).optional()
})

// Compare the entire route on restart without persisting addresses or commands.
async function signature(host: Host, byId: Map<string, Host>) {
  const chain = []
  let current: Host | undefined = host
  while (current) {
    if (chain.length >= maxChainLength) return
    const { address, port, username, identityId, proxyJumpId, agentForward, startupCommand } = current
    chain.push([address, port, username, identityId, proxyJumpId, agentForward, startupCommand])
    if (!proxyJumpId) break
    current = byId.get(proxyJumpId)
    if (!current) return
  }
  const bytes = new TextEncoder().encode(JSON.stringify(chain))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function captureLayout(sessions: Session[], hosts: Host[], active: string, split: SplitLayout | null) {
  const byId = new Map(hosts.map(host => [host.id, host]))
  const entries = await Promise.all(sessions.map(async session => {
    const host = byId.get(session.host.id)
    if (session.host.temporary || !host || !sameConnectionTarget(host, session.host)) return
    const target = await signature(host, byId)
    if (target) return { id: session.id, tab: { hostId: host.id, target, tool: session.tool } }
  }))
  const saved = entries.filter(item => item !== undefined)
  if (!saved.length) return null
  const positions = new Map(saved.map((item, i) => [item.id, i]))
  const pair = split?.ids.map(id => positions.get(id))
  return JSON.stringify({
    version: 1, tabs: saved.map(item => item.tab), active: positions.get(active),
    split: pair && !pair.includes(undefined) ? { ids: pair, direction: split?.direction } : undefined
  })
}

export async function restoreLayout(text: string | null, hosts: Host[]): Promise<Layout> {
  const empty: Layout = { sessions: [], split: null }
  if (!text || text.length > 32000) return empty
  let data: unknown
  try { data = JSON.parse(text) } catch { return empty }
  const parsed = layoutSchema.safeParse(data)
  if (!parsed.success) return empty
  const { tabs, active, split } = parsed.data
  const byId = new Map(hosts.map(host => [host.id, host]))
  const rows = await Promise.all(tabs.map(async (tab): Promise<Session | undefined> => {
    const host = byId.get(tab.hostId)
    if (!host || await signature(host, byId) !== tab.target) return
    return { id: crypto.randomUUID(), host, tool: tab.tool, status: 'restored' }
  }))
  const sessions = rows.filter(item => item !== undefined)
  const a = split && rows[split.ids[0]], b = split && rows[split.ids[1]]
  return {
    sessions, active: active === undefined ? undefined : (rows[active] ?? sessions[0])?.id,
    split: a && b && a !== b && !a.tool && !b.tool ? { ids: [a.id, b.id], direction: split?.direction } : null
  }
}

export function canResumeTogether(session: Session, hosts: Host[]) {
  const host = session.host
  if (session.status !== 'restored' || host.temporary || !host.identityId || host.proxyJumpId || host.agentForward || host.startupCommand.trim()) return false
  return hosts.some(item => item.id === host.id && sameConnectionTarget(item, host))
}
