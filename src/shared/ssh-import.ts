import { hostSchema, type Host } from './schema'
import type { OpenSshHost } from './ssh-config'

export type ImportPlan = { hosts: Host[]; warnings: string[]; skipped: number }

function jumpTarget(value: string, warnings: string[], alias: string): { host: string; username: string; port: number | undefined } | null {
  const segments = value.split(',').map(segment => segment.trim()).filter(Boolean)
  if (segments.length > 1) warnings.push(`主机“${alias}”的 ProxyJump 包含多段跳转，只导入了第一段。`)
  const first = segments[0]
  if (!first) return null
  let username = '', rest = first
  const at = rest.lastIndexOf('@')
  if (at >= 0) { username = rest.slice(0, at); rest = rest.slice(at + 1) }
  let host = rest, port: number | undefined
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']')
    if (end < 0) return null
    host = rest.slice(1, end)
    if (rest[end + 1] === ':') port = Number(rest.slice(end + 2))
  } else {
    const colon = rest.lastIndexOf(':')
    if (colon > 0 && rest.indexOf(':') === colon) { host = rest.slice(0, colon); port = Number(rest.slice(colon + 1)) }
  }
  if (!host || (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))) return null
  return { host, username, port }
}

// Converts parsed OpenSSH entries into Postern hosts, resolving ProxyJump
// aliases against both newly imported and existing hosts. Unresolvable jumps
// are dropped with a warning rather than silently changing the route.
export function planSshImport(entries: OpenSshHost[], existing: Host[], idFactory: () => string): ImportPlan {
  const warnings: string[] = []
  const hosts: Host[] = []
  const imported: { host: Host; source: OpenSshHost }[] = []
  let skipped = 0
  for (const entry of entries) {
    if (existing.some(host => host.name === entry.alias && host.address === entry.address && host.port === entry.port)) { skipped++; continue }
    const host: Host = {
      id: idFactory(),
      name: entry.alias,
      address: entry.address,
      port: entry.port,
      username: entry.username,
      group: 'OpenSSH 导入',
      identityId: '',
      note: entry.identityFile ? `原 IdentityFile：${entry.identityFile.slice(0, 500)}` : '',
      favorite: false,
      proxyJumpId: '',
      startupCommand: '',
      agentForward: false
    }
    const parsed = hostSchema.safeParse(host)
    if (!parsed.success) {
      warnings.push(`主机“${entry.alias}”无法导入：${parsed.error.issues[0]?.message ?? '字段无效'}`)
      skipped++
      continue
    }
    hosts.push(parsed.data)
    imported.push({ host: parsed.data, source: entry })
  }
  const candidates = [...existing, ...hosts]
  const aliases = new Map<string, Host[]>()
  for (const host of candidates) {
    const key = host.name.toLowerCase()
    const matches = aliases.get(key)
    if (matches) matches.push(host)
    else aliases.set(key, [host])
  }
  for (const { host, source } of imported) {
    if (!source.proxyJump) continue
    const target = jumpTarget(source.proxyJump, warnings, source.alias)
    if (!target) { warnings.push(`主机“${source.alias}”的 ProxyJump “${source.proxyJump}”无法解析，已忽略跳板设置，连接时将直连目标主机。`); continue }
    const named = aliases.get(target.host.toLowerCase())
    // A bare alias inherits its configured port; a literal address defaults to 22.
    const port = named ? target.port : target.port ?? 22
    const match = (named ?? candidates).find(candidate =>
      (named || candidate.address === target.host) &&
      (port === undefined || candidate.port === port) &&
      (!target.username || candidate.username === target.username))
    if (!match) { warnings.push(`主机“${source.alias}”的 ProxyJump “${source.proxyJump}”未匹配到跳板机，连接时将直连目标主机。`); continue }
    if (match.id === host.id) { warnings.push(`主机“${source.alias}”的跳板机指向自身，已忽略。`); continue }
    host.proxyJumpId = match.id
  }
  const byId = new Map(candidates.map(host => [host.id, host]))
  for (const host of hosts) {
    if (!host.proxyJumpId) continue
    const seen = new Set([host.id])
    let cursor: Host | undefined = byId.get(host.proxyJumpId)
    while (cursor) {
      if (seen.has(cursor.id)) {
        warnings.push(`主机“${host.name}”的跳板链路形成循环，已忽略此跳板设置。`)
        host.proxyJumpId = ''
        break
      }
      seen.add(cursor.id)
      cursor = cursor.proxyJumpId ? byId.get(cursor.proxyJumpId) : undefined
    }
  }
  return { hosts, warnings, skipped }
}
