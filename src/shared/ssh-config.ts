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
}

export type OpenSshConfig = { hosts: OpenSshHost[]; warnings: string[] }

type Directives = { hostName?: string; port?: number; user?: string; identityFile?: string; proxyJump?: string; unsupportedProxy?: boolean }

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
  const aliases = new Map<string, { alias: string; directives: Directives }>()
  let targets: Directives[] = [defaults]

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = stripComment(raw).trim()
    if (!line) return
    const prefix = /^([^\s=]+)\s*=?/.exec(line)
    if (!prefix) return
    const keyword = prefix[1].toLowerCase()
    const parts = tokens(line.slice(prefix[0].length))
    if (keyword === 'host') {
      const patterns = parts.filter(alias => !isConcrete(alias) && alias !== '*')
      if (patterns.length) warnings.push(`第 ${index + 1} 行的通配主机“${patterns.join(', ')}”不会被导入。`)
      targets = []
      for (const alias of parts.filter(isConcrete)) {
        const key = alias.toLowerCase()
        if (aliases.has(key)) warnings.push(`主机别名“${alias}”重复出现，仅补充未指定的字段。`)
        else aliases.set(key, { alias, directives: { ...defaults } })
        targets.push(aliases.get(key)!.directives)
      }
      if (parts.includes('*') && !patterns.length) targets = [defaults, ...Array.from(aliases.values(), entry => entry.directives)]
      return
    }
    if (keyword === 'match') { targets = []; warnings.push(`第 ${index + 1} 行的 Match 条件块不会被导入。`); return }
    if (!targets.length) return
    if (keyword === 'include') { warnings.push(`第 ${index + 1} 行的 Include 未被展开，请单独导入该文件。`); return }
    if (keyword === 'proxycommand') {
      const unsupported = parts.join(' ').toLowerCase() !== 'none'
      if (unsupported) warnings.push(`第 ${index + 1} 行的 ProxyCommand 不受支持，相关主机将跳过。`)
      for (const target of targets) {
        if (target.proxyJump !== undefined) continue
        target.proxyJump = ''
        target.unsupportedProxy = unsupported
      }
      return
    }
    const value = parts.join(' ')
    const target: Directives = {}
    if (keyword === 'hostname' && value) target.hostName = value
    else if (keyword === 'user' && value) target.user = value
    else if (keyword === 'identityfile' && value) target.identityFile = value
    else if (keyword === 'proxyjump' && value) target.proxyJump = value.toLowerCase() === 'none' ? '' : value
    else if (keyword === 'port') {
      const port = parsePort(value, warnings, index + 1)
      if (port !== undefined) target.port = port
    }
    // OpenSSH uses the first matching value, including globals before a Host block.
    for (const destination of targets) {
      Object.assign(destination, { ...target, ...destination })
    }
  })

  const hosts = Array.from(aliases.values(), ({ alias, directives }) => ({
    alias, address: directives.hostName || alias, port: directives.port ?? 22,
    username: directives.user || options.defaultUsername || 'root',
    identityFile: directives.identityFile ?? '', proxyJump: directives.proxyJump ?? '',
    ...(directives.unsupportedProxy && { unsupportedProxy: true })
  }))
  if (defaults.identityFile) warnings.push('IdentityFile 不会自动导入；请随后在“身份管理”中添加私钥。')
  else if (hosts.some(host => host.identityFile)) warnings.push('部分主机引用了 IdentityFile；私钥需要单独导入。')
  return { hosts, warnings }
}
