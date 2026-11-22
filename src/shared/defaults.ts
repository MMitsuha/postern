import type { Workspace } from './schema'

export function createWorkspace(): Workspace {
  return {
    version: 1,
    hosts: [],
    identities: [],
    snippets: [],
    settings: {
      terminalTheme: 'paper', fontSize: 14, cursorStyle: 'bar', keepaliveInterval: 30, confirmClose: true,
      fontFamily: 'plex', lineHeight: 1.65, scrollback: 10000, copyOnSelect: false, pasteConfirm: true,
      terminalBell: false, rightClickAction: 'menu'
    },
    cloud: { endpoint: '', username: '', hasPassword: false, lastBackup: '' }
  }
}
