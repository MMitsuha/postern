import { contextBridge, ipcRenderer } from 'electron'
import type { PosternAPI, SessionEvent } from '../src/shared/api'

const api: PosternAPI = {
  initialize: () => ipcRenderer.invoke('app:initialize'),
  saveHost: host => ipcRenderer.invoke('host:save', host),
  deleteHost: id => ipcRenderer.invoke('host:delete', id),
  saveSnippet: snippet => ipcRenderer.invoke('snippet:save', snippet),
  deleteSnippet: id => ipcRenderer.invoke('snippet:delete', id),
  createIdentity: input => ipcRenderer.invoke('identity:create', input),
  deleteIdentity: id => ipcRenderer.invoke('identity:delete', id),
  pickPrivateKey: () => ipcRenderer.invoke('identity:pick'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  saveCloud: config => ipcRenderer.invoke('cloud:save', config),
  testCloud: () => ipcRenderer.invoke('cloud:test'),
  backup: input => ipcRenderer.invoke('backup:create', input),
  restore: input => ipcRenderer.invoke('backup:restore', input),
  connect: input => ipcRenderer.invoke('ssh:connect', input),
  disconnect: id => ipcRenderer.invoke('ssh:disconnect', id),
  write: (sessionId, data) => ipcRenderer.send('ssh:write', { sessionId, data }),
  resize: (sessionId, cols, rows) => ipcRenderer.send('ssh:resize', { sessionId, cols, rows }),
  onSession: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: SessionEvent) => callback(event)
    ipcRenderer.on('ssh:event', listener)
    return () => { ipcRenderer.removeListener('ssh:event', listener) }
  },
  listFiles: (sessionId, path) => ipcRenderer.invoke('sftp:list', { sessionId, path }),
  upload: (sessionId, path) => ipcRenderer.invoke('sftp:upload', { sessionId, path }),
  download: (sessionId, path) => ipcRenderer.invoke('sftp:download', { sessionId, path }),
  startForward: input => ipcRenderer.invoke('forward:start', input),
  stopForward: id => ipcRenderer.invoke('forward:stop', id),
  window: action => ipcRenderer.send('window:action', action)
}
contextBridge.exposeInMainWorld('postern', api)
