import type { Workspace } from './schema'

export function createWorkspace(): Workspace {
  return {
    version: 1,
    hosts: [],
    identities: [],
    snippets: [],
    settings: { terminalTheme: 'paper', fontSize: 14, cursorStyle: 'bar', keepaliveInterval: 30, confirmClose: true },
    cloud: { endpoint: '', username: '', hasPassword: false, lastBackup: '' }
  }
}
