import type { Session } from './types'

function endpoint({ address, port, username }: Session['host']) {
  let name = address.trim().toLowerCase().replace(/\.$/, '')
  if (name.includes(':')) {
    const [ip, zone] = address.trim().split('%', 2)
    const url = `http://[${ip}]`
    if (URL.canParse(url)) name = new URL(url).hostname + (zone ? '%' + zone : '')
  }
  return [name, port, username]
}

// Saved aliases and quick connections can reach the same endpoint. A different
// gateway chain may lead to an entirely different private network.
export function distinctTargets(selection: Session[]) {
  const seen = new Set<string>()
  return selection.filter(({ host, route }) => {
    const gateways = route?.map(endpoint) ?? (host.proxyJumpId || [])
    const key = JSON.stringify([gateways, endpoint(host)])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function canBroadcast(group: Session[], sessions: Session[], active: string) {
  return group.length > 1 && group.some(item => item.id === active) && group.every(item =>
    sessions.some(s => s.id === item.id && s.attempt === item.attempt && s.status === 'connected' && !s.tool && !s.host.local && !s.host.peripheral && s.host.team?.kind!=='room'))
}

// xterm also emits cursor, focus, and device reports through onData. Only
// mirror control sequences paired with an actual key event. IME text can
// arrive without a key event.
export function isUserInput(data: string, key: string | undefined) {
  return data === key || (data.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(data))
}

export type Paste = (text: string, focus?: boolean) => void
export type Broadcast = { targets: Session[]; paste: (text: string, sourceId: string) => void }
