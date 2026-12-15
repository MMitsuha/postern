import type { Host } from '../shared/schema'
import type { LocalProfile } from '../shared/local-terminal'
export type View = 'workspace' | 'identities' | 'snippets' | 'files' | 'forwards' | 'backup' | 'settings'
export type Tool = 'files' | 'forwards'
export type Session = { id: string; route?: Host[]; tool?: Tool; attempt?: number; host: Host & { temporary?: true; local?: LocalProfile }; password?: string; status: 'restored' | 'connecting' | 'connected' | 'closed' | 'error'; error?: string }
export function localHost(profile: LocalProfile): Session['host'] {
  return {
    id: 'local:' + profile.id, local: profile, temporary: true, name: profile.label, address: '', username: '', port: 0,
    identityId: '', proxyJumpId: '', startupCommand: '', agentForward: false, group: '', favorite: false, note: ''
  }
}
export function sessionEndpoint({ host }: Pick<Session, 'host'>) {
  if (host.local) return '本地终端'
  return `${host.username}@${host.address.includes(':') ? '[' + host.address + ']' : host.address}:${host.port}`
}
export type Notify = (message: string, type?: 'success' | 'error') => void
