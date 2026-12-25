import { inheritHost } from './groups'
import { z } from 'zod'
import { hostSchema, workspaceSchema, type Host, type Workspace } from './schema'

const changes = hostSchema.pick({
  username: true, port: true, identityId: true, group: true, favorite: true, note: true
}).partial().strict().refine(value => Object.values(value).some(field => field !== undefined), '请选择需要修改的字段。')
export const hostBatchSchema = z.strictObject({
  hosts: z.array(hostSchema).min(1).max(5000),
  action: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('edit'), changes }),
    z.strictObject({ kind: z.literal('delete') })
  ])
})
export type HostMutation = z.infer<typeof hostBatchSchema>['action']
export type HostBatchAction = HostMutation | { kind: 'connect' }

export function checkSelection(current: Host[], hosts: Host[]) {
  const byId = new Map(current.map(h => [h.id, h]))
  const selected = new Set<string>()
  for (const original of hosts) {
    const host = byId.get(original.id)
    if (!host || selected.has(original.id) || Object.keys(hostSchema.shape).some(k => JSON.stringify(host[k as keyof Host]) !== JSON.stringify(original[k as keyof Host]))) {
      throw new Error(`主机“${original.name}”已更改或移除，请重新选择。`)
    }
    selected.add(original.id)
  }
  return selected
}

export function applyHostBatch(workspace: Workspace, originals: Host[], action: HostMutation) {
  const selected = checkSelection(workspace.hosts, originals)
  const others = workspace.hosts.filter(item => !selected.has(item.id))
  if (action.kind === 'delete') {
    const dependent = others.find(h => selected.has(h.proxyJumpId))
    if (dependent) throw new Error(`“${dependent.name}”仍在使用所选跳板机，请先修改其连接路径。`)
    const tunnel = workspace.tunnels?.find(t => selected.has(t.hostId))
    if (tunnel) throw new Error(`隧道“${tunnel.name}”仍在使用所选主机，请先修改或删除规则。`)
    workspace.hosts = others
    return
  }
  const patch = changes.parse(action.changes)
  const hosts = workspace.hosts.map(h => selected.has(h.id) ? inheritHost({ ...h, ...patch, ...(h.inherit && { inherit: h.inherit.filter(k => !Object.hasOwn(patch, k)) }) }, workspace.groups) : h)
  const valid = workspaceSchema.safeParse({ ...workspace, hosts })
  if (!valid.success) throw new Error(valid.error.issues[0].message)
  workspace.hosts = valid.data.hosts
}
