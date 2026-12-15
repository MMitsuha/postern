// A deliberately small OpenSSH config reader. It covers the host fields Postern
// can represent and reports every construct it cannot import instead of guessing.

export type OpenSshHost = {
  alias: string
  address: string
  port: number
  username: string
  identityFile: string
  proxyJump: string
  unsupportedProxy?: boolean
  proxyIssue?: string
}

export type OpenSshConfig = { hosts: OpenSshHost[]; warnings: string[] }

type Directives = {
  alias: string
  hostName?: string
  port?: number
  user?: string
  identityFile?: string
  proxyJump?: string
  proxyCommandNone?: boolean
  proxyIssue?: string
}

function tokens(line: string): string[] {
  const result: string[] = []
  let current = '', quote = '', escaped = false
  for (const character of line) {
    if (escaped) { current += character; escaped = false; continue }
    if (character === '\\' && quote !== "'") { escaped = true; continue }
    if (quote) { if (character === quote) quote = ''; else current += character; continue }
    if (character === '"' || character === "'") { quote = character; continue }
    if (/\s/.test(character)) { if (current) { result.push(current); current = '' } continue }
    current += character
  }
  if (current) result.push(current)
  return result
}

function stripComment(line: string): string {
  let quote = '', escaped = false
  for (let index = 0; index < line.length; index++) {
    const character = line[index]
    if (escaped) { escaped = false; continue }
    if (character === '\\' && quote !== "'") { escaped = true; continue }
    if (quote) { if (character === quote) quote = ''; continue }
    if (character === '"' || character === "'") { quote = character; continue }
    if (character === '#' && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index)
  }
  return line
}

function parsePort(value: string | undefined, warnings: string[], line: number): number | undefined {
  if (value === undefined) return undefined
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    warnings.push(`第 ${line} 行端口“${value}”无效，已改用 22。`)
    return 22
  }
  return port
}

function isConcrete(alias: string): boolean {
  return !alias.startsWith('!') && !/[*?]/.test(alias)
}

// Host accepts just * and ?. Backtrack to the last star without turning
// untrusted patterns into regular expressions.
function matchesPattern(host: string, pattern: string): boolean {
  let h = 0, p = 0, star = -1, retry = 0
  while (h < host.length) {
    if (pattern[p] === '*') { star = p++; retry = h }
    else if (pattern[p] === '?' || pattern[p] === host[h]) { p++; h++ }
    else if (star >= 0) { p = star + 1; h = ++retry }
    else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

function matchesHost(host: string, patterns: string[]): boolean {
  let matched = false
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchesPattern(host, pattern.slice(1))) return false
    } else if (matchesPattern(host, pattern)) matched = true
  }
  return matched
}

function possibleMatchTargets(hosts: Directives[], parts: string[]): Directives[] {
  // Only narrow the affected set for a static hostname condition. Never
  // evaluate Match exec or guess the result of runtime predicates.
  const condition = parts[0]?.toLowerCase()
  if (parts.length !== 2 || (condition !== 'host' && condition !== 'originalhost')) return hosts
  const patterns = parts[1].toLowerCase().split(',')
  return hosts.filter(({ alias, hostName }) =>
    matchesHost((condition === 'host' ? hostName ?? alias : alias).toLowerCase(), patterns))
}

export function parseSshConfig(text: string, options: { defaultUsername?: string } = {}): OpenSshConfig {
  const warnings: string[] = []
  const aliases = new Map<string, Directives>()
  const lines: { keyword: string; parts: string[]; number: number }[] = []

  // Collect literal aliases first: a wildcard can precede or follow them.
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = stripComment(raw).trim()
    if (!line) return
    const prefix = /^([^\s=]+)\s*=?/.exec(line)
    if (!prefix) return
    const keyword = prefix[1].toLowerCase()
    const parts = tokens(line.slice(prefix[0].length))
    lines.push({ keyword, parts, number: index + 1 })
    if (keyword === 'host') {
      const exclusions = parts.filter(part => part.startsWith('!'))
      for (const alias of parts.filter(isConcrete)) {
        if (exclusions.some(pattern => matchesPattern(alias, pattern.slice(1)))) continue
        if (aliases.has(alias)) warnings.push(`主机别名“${alias}”重复出现，仅补充未指定的字段。`)
        else aliases.set(alias, { alias })
      }
    }
  })

  const all = Array.from(aliases.values())
  let targets = all, inMatch = false
  for (const { keyword, parts, number } of lines) {
    if (keyword === 'host') {
      inMatch = false
      if (parts.every(isConcrete)) targets = parts.map(alias => aliases.get(alias)!)
      else {
        targets = all.filter(({ alias }) => matchesHost(alias, parts))
        if (!targets.length && parts.some(part => part !== '*')) {
          warnings.push(`第 ${number} 行的通配主机“${parts.join(' ')}”未匹配任何明确的主机别名。`)
        }
      }
      continue
    }
    if (keyword === 'match') {
      inMatch = true
      targets = possibleMatchTargets(all, parts)
      warnings.push(`第 ${number} 行的 Match 条件块未执行，无法确定代理路径的主机将跳过。`)
      continue
    }
    const value = parts.join(' ')
    if (keyword === 'include' || keyword === 'proxycommand' || keyword === 'proxyjump') {
      const none = value.toLowerCase() === 'none'
      if (keyword === 'include') warnings.push(`第 ${number} 行的 Include 未展开，无法确定代理路径的主机将跳过。`)
      if (keyword === 'proxycommand' && !none) warnings.push(`第 ${number} 行的 ProxyCommand 不受支持，依赖该命令的主机将跳过。`)
      if (keyword === 'proxyjump' && !value) warnings.push(`第 ${number} 行的 ProxyJump 缺少跳板机。`)
      for (const target of targets) {
        if (target.proxyIssue || target.proxyCommandNone || target.proxyJump) continue
        if (keyword === 'proxyjump' && target.proxyJump !== undefined) continue
        if (keyword === 'include') target.proxyIssue = 'Include 未展开'
        else if (inMatch) target.proxyIssue = '无法确定 Match 条件下的代理路径'
        else if (keyword === 'proxycommand') {
          if (none) target.proxyCommandNone = true
          else target.proxyIssue = '不支持 ProxyCommand'
        } else if (!value) target.proxyIssue = 'ProxyJump 缺少跳板机'
        else target.proxyJump = none ? '' : value
      }
      continue
    }
    if (inMatch || !targets.length) continue
    const port = keyword === 'port' ? parsePort(value, warnings, number) : undefined
    for (const target of targets) {
      if (keyword === 'hostname' && value) target.hostName ??= value.replace(/%%|%h/g, token => token === '%%' ? '%' : target.alias)
      else if (keyword === 'user' && value) target.user ??= value
      else if (keyword === 'identityfile' && value) target.identityFile ??= value
      else if (port !== undefined) target.port ??= port
    }
  }

  const hosts = all.map(directives => ({
    alias: directives.alias, address: directives.hostName || directives.alias, port: directives.port ?? 22,
    username: directives.user || options.defaultUsername || 'root',
    identityFile: directives.identityFile ?? '', proxyJump: directives.proxyJump ?? '',
    ...(directives.proxyIssue && { unsupportedProxy: true, proxyIssue: directives.proxyIssue })
  }))
  if (hosts.some(host => host.identityFile)) warnings.push('部分主机引用了 IdentityFile；私钥需要单独导入。')
  return { hosts, warnings }
}
