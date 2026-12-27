import type { Peripheral } from '../shared/integrations'
import type { DirectoryPair } from '../shared/directory'
import type { TeamTarget } from '../shared/team'
import type { Host } from '../shared/schema'
import type { LocalProfile } from '../shared/local-terminal'
import type { LaunchConfig, ProjectPort } from './session-layout'
export type View = 'workspace' | 'identities' | 'snippets' | 'files' | 'forwards' | 'backup' | 'settings'
export type Tool = 'files' | 'forwards'
export type Session = {
  tabName?: string
  shell?: import('../shared/shell').ShellStatus
  launch?: LaunchConfig
  projectPorts?: ProjectPort[]
  projectSnippetIds?: string[]
  directoryPair?: DirectoryPair
  id: string
  route?: Host[]
  tool?: Tool
  attempt?: number
  host: Host & { temporary?: true; local?: LocalProfile; peripheral?: Peripheral; team?: TeamTarget; sharedCredential?: boolean }
  password?: string
  status: 'restored' | 'connecting' | 'connected' | 'closed' | 'error'
  error?: string
}
export function sessionLabel({ tabName, host }: Session) {
  return tabName ? `${tabName} · ${host.name}` : host.name
}
export function localHost(profile: LocalProfile): Session['host'] {
  return {
    id: 'local:' + profile.id, local: profile, temporary: true, name: profile.label, address: '', username: '', port: 0,
    identityId: '', proxyJumpId: '', startupCommand: '', agentForward: false, group: '', favorite: false, note: ''
  }
}
export function sessionEndpoint({ host }: Pick<Session, 'host'>) {
  if (host.local) return '本地终端'
  if(host.peripheral?.kind==='serial')return host.peripheral.path+' · '+host.peripheral.baudRate
  if(host.peripheral?.kind==='telnet')return 'Telnet · '+host.address+':'+host.port
  if(host.team?.kind==='room')return '实时协作 · '+host.team.id.slice(0,6)
  return `${host.username}@${host.address.includes(':') ? '[' + host.address + ']' : host.address}:${host.port}`
}
export type Notify = (message: string, type?: 'success' | 'error') => void
