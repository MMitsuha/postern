import { contextBridge, ipcRenderer } from 'electron'
import { terminalInputLimit } from '../src/shared/terminal-input'
import type { PosternAPI, SessionEvent, SyncEvent, TransferEvent, UpdateProgress } from '../src/shared/api'

const api: PosternAPI = {
  initialize: () => ipcRenderer.invoke('app:initialize'),
  openLocal: input => ipcRenderer.invoke('local:open', input),
  saveHost: (host, original) => ipcRenderer.invoke('host:save', { host, original }),
  deleteHost: id => ipcRenderer.invoke('host:delete', id),
  saveSnippet: (snippet, original) => ipcRenderer.invoke('snippet:save', { snippet, original }),
  deleteSnippet: id => ipcRenderer.invoke('snippet:delete', id),
  runSnippet: input => ipcRenderer.invoke('snippet:run', input),
  cancelSnippet: (sessionId, requestId) => ipcRenderer.invoke('snippet:cancel', { sessionId, requestId }),
  createIdentity: input => ipcRenderer.invoke('identity:create', input),
  renameIdentity: (id, name) => ipcRenderer.invoke('identity:rename', { id, name }),
  deleteIdentity: (id, original) => ipcRenderer.invoke('identity:delete', { id, original }),
  pickPrivateKey: () => ipcRenderer.invoke('identity:pick'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  syncInspect: endpoint => ipcRenderer.invoke('sync:inspect', endpoint),
  syncStatus: () => ipcRenderer.invoke('sync:status'),
  syncLogin: input => ipcRenderer.invoke('sync:login', input),
  syncRegister: input => ipcRenderer.invoke('sync:register', input),
  syncRun: () => ipcRenderer.invoke('sync:run'),
  syncLogout: () => ipcRenderer.invoke('sync:logout'),
  onSyncEvent: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: SyncEvent) => callback(event)
    ipcRenderer.on('sync:event', listener)
    return () => { ipcRenderer.removeListener('sync:event', listener) }
  },
  saveCloud: config => ipcRenderer.invoke('cloud:save', config),
  testCloud: () => ipcRenderer.invoke('cloud:test'),
  backup: input => ipcRenderer.invoke('backup:create', input),
  restore: input => ipcRenderer.invoke('backup:restore', input),
  connect: input => ipcRenderer.invoke('ssh:connect', input),
  disconnect: id => ipcRenderer.invoke('ssh:disconnect', id),
  write: (sessionId, data) => {
    for (let start = 0; start < data.length;) {
      let end = Math.min(start + terminalInputLimit, data.length)
      // SSH encodes each IPC message separately. Keep UTF-16 surrogate pairs together.
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
      ipcRenderer.send('ssh:write', { sessionId, data: data.slice(start, end) })
      start = end
    }
  },
  resize: (sessionId, cols, rows) => ipcRenderer.send('ssh:resize', { sessionId, cols, rows }),
  onSession: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: SessionEvent) => callback(event)
    ipcRenderer.on('ssh:event', listener)
    return () => { ipcRenderer.removeListener('ssh:event', listener) }
  },
  answerKeyboardPrompt: (sessionId, requestId, responses) => ipcRenderer.invoke('ssh:prompt-answer', { sessionId, requestId, responses }),
  cancelKeyboardPrompt: (sessionId, requestId) => ipcRenderer.invoke('ssh:prompt-cancel', { sessionId, requestId }),
  startSessionLog: sessionId => ipcRenderer.invoke('session:log-start', sessionId),
  stopSessionLog: sessionId => ipcRenderer.invoke('session:log-stop', sessionId),
  homeDirectory: sessionId => ipcRenderer.invoke('sftp:home', sessionId),
  listFiles: (sessionId, path) => ipcRenderer.invoke('sftp:list', { sessionId, path }),
  upload: (sessionId, path) => ipcRenderer.invoke('sftp:upload', { sessionId, path }),
  download: (sessionId, paths) => ipcRenderer.invoke('sftp:download', { sessionId, paths }),
  createDirectory: (sessionId, path) => ipcRenderer.invoke('sftp:mkdir', { sessionId, path }),
  rename: (sessionId, from, to) => ipcRenderer.invoke('sftp:rename', { sessionId, from, to }),
  remove: (sessionId, paths) => ipcRenderer.invoke('sftp:remove', { sessionId, paths }),
  cancelTransfer: transferId => ipcRenderer.invoke('sftp:cancel-transfer', transferId),
  onTransfer: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: TransferEvent) => callback(event)
    ipcRenderer.on('sftp:transfer', listener)
    return () => { ipcRenderer.removeListener('sftp:transfer', listener) }
  },
  startForward: input => ipcRenderer.invoke('forward:start', input),
  saveTunnel: (rule, original) => ipcRenderer.invoke('tunnel:save', { rule, original }),
  deleteTunnel: rule => ipcRenderer.invoke('tunnel:delete', rule),
  startTunnel: (sessionId, rule) => ipcRenderer.invoke('tunnel:start', { sessionId, rule }),
  stopForward: id => ipcRenderer.invoke('forward:stop', id),
  knownHosts: () => ipcRenderer.invoke('known-hosts:list'),
  forgetKnownHost: host => ipcRenderer.invoke('known-hosts:forget', host),
  importSshConfig: () => ipcRenderer.invoke('import:ssh-config'),
  importKnownHosts: () => ipcRenderer.invoke('import:known-hosts'),
  readClipboard: () => ipcRenderer.invoke('app:read-clipboard'),
  openExternal: url => ipcRenderer.invoke('app:open-external', url),
  openDataFolder: () => ipcRenderer.invoke('app:open-data'),
  openLogFolder: () => ipcRenderer.invoke('app:open-logs'),
  openLicensesFolder: () => ipcRenderer.invoke('app:open-licenses'),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  revealUpdate: () => ipcRenderer.invoke('update:reveal'),
  cancelUpdate: () => ipcRenderer.invoke('update:cancel'),
  onUpdateProgress: callback => {
    const listener = (_: Electron.IpcRendererEvent, progress: UpdateProgress) => callback(progress)
    ipcRenderer.on('update:progress', listener)
    return () => { ipcRenderer.removeListener('update:progress', listener) }
  },
  logError: message => ipcRenderer.send('app:log-error', message),
  window: action => ipcRenderer.send('window:action', action)
}
contextBridge.exposeInMainWorld('postern', api)
// Menu commands are separate from the typed workspace API so they remain a one-way channel.
contextBridge.exposeInMainWorld('posternCommands', {
  onCommand: (callback: (command: string) => void) => {
    const listener = (_: Electron.IpcRendererEvent, command: string) => callback(command)
    ipcRenderer.on('app:command', listener)
    return () => { ipcRenderer.removeListener('app:command', listener) }
  }
})
