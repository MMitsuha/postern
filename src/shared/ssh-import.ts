import { maxChainLength, hostSchema, type Host } from './schema'
import type { OpenSshHost } from './ssh-config'

export type ImportPlan = { hosts: Host[]; warnings: string[]; skipped: number }

function jumpTarget(first: string): { host: string; username: string; port: number | undefined } | null {
  if (!first) return null
  let username = '', rest = first
  const at = rest.lastIndexOf('@')
  if (at >= 0) { username = rest.slice(0, at); rest = rest.slice(at + 1) }
  let host = rest, port: number | undefined
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']')
    if (end < 0) return null
    host = rest.slice(1, end)
    if (rest.length > end + 1 && rest[end + 1] !== ':') return null
    if (rest[end + 1] === ':') port = Number(rest.slice(end + 2))
  } else {
    const colon = rest.lastIndexOf(':')
    if (colon > 0 && rest.indexOf(':') === colon) { host = rest.slice(0, colon); port = Number(rest.slice(colon + 1)) }
  }
  if (!host || (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))) return null
  return { host, username, port }
}

export function planSshImport(entries: OpenSshHost[], existing: Host[], idFactory: () => string): ImportPlan {
  const warnings: string[] = []
  const hosts: Host[] = []
  const imported: { host: Host; source: OpenSshHost }[] = []
  const unavailableAliases = new Set<string>()
  let skipped = 0
  for (const entry of entries) {
    if (entry.unsupportedProxy) {
      warnings.push(`已跳过主机“${entry.alias}”：${entry.proxyIssue ?? '不支持 ProxyCommand'}。`)
      unavailableAliases.add(entry.alias.toLowerCase())
      skipped++
      continue
    }
    if (existing.some(host => host.name === entry.alias && host.address === entry.address && host.port === entry.port)) {
      // A duplicate endpoint does not guarantee its stored route matches the file.
      if (entry.proxyJump) {
        unavailableAliases.add(entry.alias.toLowerCase())
        warnings.push(`主机“${entry.alias}”已存在，无法确认其 ProxyJump 路径一致，未复用该跳板机。`)
      }
      skipped++
      continue
    }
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
      unavailableAliases.add(entry.alias.toLowerCase())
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
  const routes = new Map(imported.map(({ host, source }) => [host.id, source.proxyJump]))
  const byId = new Map(candidates.map(host => [host.id, host]))
  const intermediate = new Map<string, Host>()
  const accepted: Host[] = []

  function resolve(segment: string) {
    const target = jumpTarget(segment.trim())
    if (!target || unavailableAliases.has(target.host.toLowerCase())) return
    const named = aliases.get(target.host.toLowerCase())
    const port = named ? target.port : target.port ?? 22
    const matches = (named ?? candidates).filter(candidate =>
      (named || candidate.address === target.host) && (port === undefined || candidate.port === port) &&
      (!target.username || candidate.username === target.username))
    if (matches.length === 1) return matches[0]
  }

  // Resolve the route before creating any derived hosts. A failed dependency
  // invalidates the whole route, never just the missing link.
  for (const { host, source } of imported) {
    const seen = new Set([host.id])
    const hops: { host: Host; explicitParent: boolean }[] = []
    let cursor: Host | undefined = host
    let error = ''
    while (cursor && !error) {
      const jump = routes.get(cursor.id)
      const next: Array<Host | undefined> = jump ? jump.split(',').map(resolve)
        : cursor.proxyJumpId ? [byId.get(cursor.proxyJumpId)] : []
      if (!next.length) break
      for (const [index, hop] of next.reverse().entries()) {
        if (!hop) { error = '无法唯一匹配跳板机'; break }
        if (seen.has(hop.id)) { error = '跳板链路形成循环'; break }
        if (seen.size >= maxChainLength) { error = '超过跳板层数限制'; break }
        seen.add(hop.id)
        hops.push({ host: hop, explicitParent: index < next.length - 1 })
      }
      cursor = next.at(-1)
    }
    if (error) {
      warnings.push(`已跳过主机“${host.name}”：ProxyJump “${source.proxyJump}”${error}。`)
      skipped++
      continue
    }
    let previous: Host | undefined
    for (const { host: hop, explicitParent } of hops.reverse()) {
      // Keep standalone gateway profiles intact when a route requires a different parent.
      if (explicitParent && previous && hop.proxyJumpId !== previous.id) {
        const key = JSON.stringify([hop.id, previous.id])
        let via = intermediate.get(key)
        if (!via) {
          via = { ...hop, id: idFactory(), name: `${hop.name} (via ${previous.name})`.slice(0, 100), proxyJumpId: previous.id }
          intermediate.set(key, via)
        }
        previous = via
      } else previous = hop
    }
    host.proxyJumpId = previous?.id ?? ''
    accepted.push(host)
  }
  return { hosts: [...accepted, ...intermediate.values()], warnings, skipped }
}
