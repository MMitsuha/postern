import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { terminalInputLimit } from '../src/shared/terminal-input'
import { directoryBridge } from './directory-bridge'
import { fileHistoryBridge } from './file-history-bridge'
import { remoteSearchBridge } from './remote-search-bridge'
import { remoteTrashBridge } from './remote-trash-bridge'
import { tmuxBridge } from './tmux-bridge'
import type { PosternAPI, SessionEvent, SyncEvent, TransferEvent, UpdateProgress } from '../src/shared/api'

const api: PosternAPI = {
  ...directoryBridge,
  ...fileHistoryBridge,
  ...remoteSearchBridge,
  ...remoteTrashBridge,
  ...tmuxBridge,
  editorDirty: dirty => ipcRenderer.send('edit:dirty', dirty),
  onAccountReset: callback => {
    const reset = () => callback()
    ipcRenderer.on('sync:account-reset', reset)
    return () => { ipcRenderer.removeListener('sync:account-reset', reset) }
  },
  deviceNotes: (sessionId, workspaceId) => ipcRenderer.invoke('handoff:list', { sessionId, workspaceId }),
  sendDeviceNote: (sessionId, item, workspaceId) => ipcRenderer.invoke('handoff:send', { sessionId, item, workspaceId }),
  loadProjects: () => ipcRenderer.invoke('projects:load'),
  saveProjects: input => ipcRenderer.invoke('projects:save', input),
  readRemoteChunk: (sessionId, path, offset) => ipcRenderer.invoke('sftp:read-chunk', { sessionId, path, offset }),
  outputAlert: (sessionId, kind) => ipcRenderer.invoke('terminal:alert', { sessionId, kind }),
  sendPreview: input => ipcRenderer.invoke('preview:send', input),
  taskDone:(id,exit)=>ipcRenderer.invoke('terminal:done',{id,exit}),
  team:action=>ipcRenderer.invoke('team:action',action),
  openTeam:input=>ipcRenderer.invoke('team:open',input),
  stopSharing:id=>ipcRenderer.invoke('team:stop',id),
  generateCommand:input=>ipcRenderer.invoke('tools:model',input),
  schedule:input=>ipcRenderer.invoke('tools:schedule',input),
  readArchive:name=>ipcRenderer.invoke('archive:read',name),
  applyCloud:input=>ipcRenderer.invoke('tools:address',input),
  inventory:input=>ipcRenderer.invoke('tools:cloud',input),
  importCloud:rows=>ipcRenderer.invoke('tools:import',rows),
  serialPorts:()=>ipcRenderer.invoke('tools:ports'),
  openPeripheral:(id,target,cols,rows)=>ipcRenderer.invoke('tools:open',{id,target,cols,rows}),
  desktopOptions: input => ipcRenderer.invoke('desktop:options',input),
  searchArchive: query => ipcRenderer.invoke('archive:search',query),
  revealArchive: name => ipcRenderer.invoke('archive:reveal',name),
  lockStatus: () => ipcRenderer.invoke('lock:status'),
  lockNow: () => ipcRenderer.invoke('lock:now'),
  unlock: pin => ipcRenderer.invoke('lock:unlock', pin),
  configureLock: change => ipcRenderer.invoke('lock:settings', change),
  onLock: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('lock:event', listener)
    return () => { ipcRenderer.removeListener('lock:event', listener) }
  },
  history: input => ipcRenderer.invoke('history:run', input),
  newWindow:()=>ipcRenderer.invoke('window:new'),
  onWorkspace:cb=>{
    const listener=(_:Electron.IpcRendererEvent,event:Parameters<typeof cb>[0])=>cb(event)
    ipcRenderer.on('workspace:changed',listener)
    return ()=>{ipcRenderer.removeListener('workspace:changed',listener)}
  },
  initialize: () => ipcRenderer.invoke('app:initialize'),
  batchHosts: (hosts, action) => ipcRenderer.invoke('host:batch', { hosts, action }),
  openLocal: input => ipcRenderer.invoke('local:open', input),
  editGroup: (group, original, remove, apply) => ipcRenderer.invoke('group:edit', { group, original, remove, apply }),
  saveHost: (host, original) => ipcRenderer.invoke('host:save', { host, original }),
  deleteHost: id => ipcRenderer.invoke('host:delete', id),
  saveSnippet: (snippet, original) => ipcRenderer.invoke('snippet:save', { snippet, original }),
  deleteSnippet: id => ipcRenderer.invoke('snippet:delete', id),
  runSnippet: input => ipcRenderer.invoke('snippet:run', input),
  cancelSnippet: (sessionId, requestId) => ipcRenderer.invoke('snippet:cancel', { sessionId, requestId }),
  createIdentity: (input, original) => original ? ipcRenderer.invoke('identity:update', { input, original }) : ipcRenderer.invoke('identity:create', input),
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
  chooseLocalFolder: sessionId => ipcRenderer.invoke('sftp:choose-local', sessionId),
  listLocalFiles: (sessionId, local) => ipcRenderer.invoke('sftp:list-local', { sessionId, local }),
  upload: (sessionId, path, conflict, folder) => ipcRenderer.invoke('sftp:upload', { sessionId, path, conflict, folder }),
  uploadLocal: (sessionId, path, local, names, conflict) => ipcRenderer.invoke('sftp:upload-local', { sessionId, path, local, names, conflict }),
  uploadDropped: async (sessionId, path, files, conflict) => {
    const sources = files.map(file => webUtils.getPathForFile(file))
    if (sources.some(source => !source)) throw new Error('请拖入本机文件或文件夹。')
    return ipcRenderer.invoke('sftp:drop', { sessionId, path, sources, conflict })
  },
  download: (sessionId, paths, conflict, local) => ipcRenderer.invoke('sftp:download', { sessionId, paths, conflict, local }),
  copyRemote: (sessionId, paths, targetSessionId, path, conflict) => ipcRenderer.invoke('sftp:copy', { sessionId, paths, targetSessionId, path, conflict }),
  onExternalChange:callback=>{
    const listener=(_:Electron.IpcRendererEvent,id:string)=>callback(id)
    ipcRenderer.on('edit:changed',listener)
    return ()=>{ipcRenderer.removeListener('edit:changed',listener)}
  },
  editExternally:(sessionId,text)=>ipcRenderer.invoke('edit:external',{sessionId,text}),
  readExternal:(sessionId,id)=>ipcRenderer.invoke('edit:read',{sessionId,id}),
  closeExternal:id=>ipcRenderer.invoke('edit:close',id),
  readRemoteText: (sessionId, path) => ipcRenderer.invoke('sftp:read-text', { sessionId, path }),
  saveRemoteText: (sessionId, path, file) => ipcRenderer.invoke('sftp:save-text', { sessionId, path, file }),
  chmod: (sessionId, path, mode) => ipcRenderer.invoke('sftp:chmod', { sessionId, path, mode }),
  createDirectory: (sessionId, path) => ipcRenderer.invoke('sftp:mkdir', { sessionId, path }),
  rename: (sessionId, from, to) => ipcRenderer.invoke('sftp:rename', { sessionId, from, to }),
  remove: (sessionId, paths) => ipcRenderer.invoke('sftp:remove', { sessionId, paths }),
  cancelTransfer: transferId => ipcRenderer.invoke('sftp:cancel-transfer', transferId),
  listTransfers: sessionId => ipcRenderer.invoke('sftp:list-transfers', sessionId),
  pauseTransfer: (id, paused) => ipcRenderer.invoke('sftp:pause-transfer', { id, paused }),
  retryTransfer: id => ipcRenderer.invoke('sftp:retry-transfer', id),
  onTransfer: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: TransferEvent) => callback(event)
    ipcRenderer.on('sftp:transfer', listener)
    return () => { ipcRenderer.removeListener('sftp:transfer', listener) }
  },
  startForward: input => ipcRenderer.invoke('forward:start', input),
  startPreview: (sessionId, remoteHost, remotePort) => ipcRenderer.invoke('forward:preview', { sessionId, remoteHost, remotePort }),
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
