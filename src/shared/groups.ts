import { groupFields, groupSchema, workspaceSchema, type Group, type Host, type Workspace } from './schema'

export function ancestors(path: string) {
  const parts = path.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).filter(Boolean)
}

export function groupPaths(workspace: Workspace) {
  return [...new Set([...workspace.hosts.map(h => h.group), ...(workspace.groups ?? []).map(g => g.id)].flatMap(ancestors))].sort((a,b) => a.localeCompare(b, 'zh-CN'))
}

export function defaultsFor(path: string, groups: Group[] = []) {
  const index = new Map(groups.map(g => [g.id, g]))
  const result: Partial<Group> = {}
  for (const key of ancestors(path)) Object.assign(result, index.get(key))
  return result
}

// Persist the effective values so previews, jump checks and mobile clients use the same target.
export function inheritHost(host: Host, groups?: Group[]): Host {
  if (!host.inherit?.length) return host
  const defaults = defaultsFor(host.group, groups)
  const next = { ...host }
  for (const key of host.inherit) {
    if (defaults[key] !== undefined) Object.assign(next, { [key]: defaults[key] })
  }
  return next
}

export function editGroup(workspace: Workspace, group: Group, original?: Group, remove = false, apply = false) {
  const next = groupSchema.parse(group)
  const current = workspace.groups?.find(g => g.id === group.id)
  if (!!current !== !!original || groupFields.some(field => current?.[field] !== original?.[field])) throw new Error('分组已更改，请重新打开。')
  if (next.identityId && workspace.identities.some(i => i.id === next.identityId && i.syncMode === 'local')) throw new Error('仅本机身份请在单台主机中指定。')
  const groups = (workspace.groups ?? []).filter(g => g.id !== next.id)
  if (!remove) groups.push(next)
  const hosts = workspace.hosts.map(h => {
    if (h.group !== next.id && !h.group.startsWith(next.id + '/')) return h
    const inherit = apply && !remove ? [...new Set([...(h.inherit ?? []), ...groupFields.filter(k => next[k] !== undefined)])] : h.inherit
    return inheritHost(inherit ? { ...h, inherit } : h, groups)
  })
  const parsed = workspaceSchema.parse({ ...workspace, groups, hosts })
  workspace.hosts = parsed.hosts
  workspace.groups = parsed.groups
}
