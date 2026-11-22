import { createHash } from 'node:crypto'

export type KnownHostEntry = { host: string; fingerprint: string }
export type ParsedKnownHosts = { entries: KnownHostEntry[]; skipped: number }

// OpenSSH stores ports only when they are not 22; Postern always pins
// [address]:port so both spellings normalize to one key.
function hostKey(name: string, port: number): string {
  const host = name.startsWith('[') && name.includes(']') ? name.replace(/^\[|\]$/g, '') : name
  return `[${host}]:${port}`
}

function splitHosts(value: string): { name: string; port: number }[] {
  const result: { name: string; port: number }[] = []
  let current = '', bracketed = false
  const flush = () => {
    if (!current) return
    const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(current)
    if (match) result.push({ name: match[1], port: match[2] ? Number(match[2]) : 22 })
    else result.push({ name: current, port: 22 })
    current = ''
  }
  for (const character of value) {
    if (character === '[') bracketed = true
    if (character === ']') { bracketed = false; current += character; continue }
    if (character === ',' && !bracketed) { flush(); continue }
    current += character
  }
  flush()
  return result
}

export function parseKnownHosts(text: string): ParsedKnownHosts {
  const entries: KnownHostEntry[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts[0].startsWith('@')) { skipped++; continue }
    if (parts.length < 3) { skipped++; continue }
    const [names, keyType, encoded] = parts
    if (keyType.startsWith('#') || !/^ssh-|^ecdsa-|^sk-/.test(keyType)) { skipped++; continue }
    if (names.startsWith('|1|')) { skipped++; continue }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) { skipped++; continue }
    let blob: Buffer
    try { blob = Buffer.from(encoded, 'base64') } catch { skipped++; continue }
    if (!blob.length) { skipped++; continue }
    const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
    for (const { name, port } of splitHosts(names)) {
      if (!name || name.length > 400 || /[*?!]/.test(name) || port < 1 || port > 65535) { skipped++; continue }
      const host = hostKey(name, port)
      const key = `${host}\0${fingerprint}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ host, fingerprint })
    }
  }
  return { entries, skipped }
}
