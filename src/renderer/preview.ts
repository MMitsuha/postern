import type { Forward } from '../shared/api'
import type { ProjectPort } from './session-layout'

export type PreviewTarget = Omit<ProjectPort, 'name'>
export type PreviewListener = Extract<Forward, { kind: 'local' }>
export type PreviewService = ProjectPort & { source: '项目模板' | '终端发现' | '手动添加' | '已有转发' }
type PreviewRow = { service: PreviewService; live?: PreviewListener }

export function endpoint({ host, port }: PreviewTarget) {
  return `${host === '::1' ? '[::1]' : host}:${port}`
}

export function matchesPreview(item: Forward, sessionId: string, target: PreviewTarget): item is PreviewListener {
  return item.sessionId === sessionId && item.kind === 'local' && item.remotePort === target.port &&
    (item.remoteHost === target.host || (target.host === '127.0.0.1' && item.remoteHost.toLowerCase() === 'localhost'))
}

// The shared list owns all live state, including listeners created or stopped on the forwarding page.
export function previewRows(services: PreviewService[], forwards: Forward[], sessionId: string): PreviewRow[] {
  const rows = new Map<string, PreviewRow>(services.map(service => [endpoint(service), { service }]))
  for (const live of forwards) {
    if (live.sessionId !== sessionId || live.kind !== 'local') continue
    const host = live.remoteHost.toLowerCase() === 'localhost' ? '127.0.0.1' : live.remoteHost
    if (host !== '127.0.0.1' && host !== '::1') continue
    const port = live.remotePort
    const service: PreviewService = { host, port, protocol: port === 443 ? 'https' : 'http', name: '', source: '已有转发' }
    const key = endpoint(service)
    const row = rows.get(key)
    if (!row) rows.set(key, { service, live })
    else if (!row.live) row.live = live
  }
  return [...rows.values()]
}

// Return endpoint metadata only. Paths, queries and fragments belong to one click.
export function parsePreviewLink(value: string): PreviewTarget | 'external' | 'unsupported' | undefined {
  if (value.length > 2000 || !/^https?:\/\//i.test(value) || /[\s\p{Cc}\\]/u.test(value)) return
  let url: URL
  try { url = new URL(value) } catch { return }
  if (url.username || url.password || url.port === '0') return
  const host = url.hostname.replace(/\.$/, '')
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    // Keep other local targets out of the ordinary browser path. URL normalizes
    // short IPv4 literals and writes IPv4-mapped IPv6 addresses in hexadecimal.
    if (host.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(host) ||
      /^\[::(?:ffff:)?7f[\da-f]{2}:[\da-f]+\]$/.test(host) ||
      ['0.0.0.0', '[::]', '[::ffff:0:0]', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback'].includes(host)) {
      return 'unsupported'
    }
    return 'external'
  }
  const protocol = url.protocol === 'https:' ? 'https' : 'http'
  const port = Number(url.port) || (protocol === 'https' ? 443 : 80)
  return { host: host === '[::1]' ? '::1' : '127.0.0.1', port, protocol }
}

export function localPreviewUrl(target: PreviewTarget, localPort: number, value?: string) {
  const url = new URL(value ?? `${target.protocol}://127.0.0.1/`)
  url.hostname = '127.0.0.1'
  url.port = String(localPort)
  return url.href
}
