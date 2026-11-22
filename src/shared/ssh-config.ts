// A deliberately small OpenSSH config reader. It covers the host fields Postern
// can represent and reports every construct it cannot import instead of guessing.

export type OpenSshHost = {
  alias: string
  address: string
  port: number
  username: string
  identityFile: string
  proxyJump: string
}

export type OpenSshConfig = { hosts: OpenSshHost[]; warnings: string[] }

type Directives = { hostName?: string; port?: number; user?: string; identityFile?: string; proxyJump?: string }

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
  return !/[*?!]/.test(alias)
}

export function parseSshConfig(text: string, options: { defaultUsername?: string } = {}): OpenSshConfig {
  const warnings: string[] = []
  const defaults: Directives = {}
  const wildcardDefaults: Directives = {}
  const blocks: { aliases: string[]; directives: Directives; line: number }[] = []
  let current: { aliases: string[]; directives: Directives; line: number } | null = null
  let skipMatch = false

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = stripComment(raw).trim()
    if (!line) return
    const parts = tokens(line)
    let keyword = parts.shift()?.toLowerCase()
    if (!keyword) return
    if (keyword.includes('=')) {
      const [name, ...rest] = keyword.split('=')
      keyword = name
      if (rest.length) parts.unshift(rest.join('='))
    }
    const value = parts.join(' ')
    if (keyword === 'host') {
      skipMatch = false
      if (!value) { current = null; return }
      const aliases = tokens(value).filter(isConcrete)
      const wildcards = tokens(value).filter(alias => !isConcrete(alias))
      const universal = wildcards.length === 1 && wildcards[0] === '*'
      if (wildcards.length && !universal) warnings.push(`第 ${index + 1} 行的通配主机“${wildcards.join(', ')}”不会被导入。`)
      current = aliases.length
        ? { aliases, directives: {}, line: index + 1 }
        : universal ? { aliases: [], directives: wildcardDefaults, line: index + 1 } : null
      if (current?.aliases.length) blocks.push(current)
      return
    }
    if (keyword === 'match') { current = null; skipMatch = true; warnings.push(`第 ${index + 1} 行的 Match 条件块不会被导入。`); return }
    if (skipMatch) return
    if (keyword === 'include') { warnings.push(`第 ${index + 1} 行的 Include 未被展开，请单独导入该文件。`); return }
    if (keyword === 'proxycommand') { warnings.push(`第 ${index + 1} 行的 ProxyCommand 不受支持，导入后需要手动设置跳板机。`); return }
    const target = current?.directives ?? defaults
    if (keyword === 'hostname' && value) target.hostName = value
    else if (keyword === 'user' && value) target.user = value
    else if (keyword === 'identityfile' && value) target.identityFile = value
    else if (keyword === 'proxyjump' && value) target.proxyJump = value.toLowerCase() === 'none' ? '' : value
    else if (keyword === 'port') {
      const port = parsePort(value, warnings, index + 1)
      if (port !== undefined) target.port = port
    }
  })

  const hosts: OpenSshHost[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    for (const alias of block.aliases) {
      if (seen.has(alias.toLowerCase())) { warnings.push(`主机别名“${alias}”重复出现，只保留第一条。`); continue }
      seen.add(alias.toLowerCase())
      const merged = { ...defaults, ...wildcardDefaults, ...block.directives }
      hosts.push({
        alias,
        address: merged.hostName || alias,
        port: merged.port ?? 22,
        username: merged.user || options.defaultUsername || 'root',
        identityFile: merged.identityFile ?? '',
        proxyJump: merged.proxyJump ?? ''
      })
    }
  }
  if (defaults.identityFile) warnings.push('IdentityFile 不会自动导入；请随后在“身份管理”中添加私钥。')
  else if (hosts.some(host => host.identityFile)) warnings.push('部分主机引用了 IdentityFile；私钥需要单独导入。')
  return { hosts, warnings }
}
