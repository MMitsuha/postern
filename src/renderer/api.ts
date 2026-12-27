import type { PosternAPI } from '../shared/api'
import { createWorkspace } from '../shared/defaults'
import { editGroup } from '../shared/groups'
import { applyHostEdit, applySnippetEdit } from '../shared/edit'
import { applyHostBatch } from '../shared/host-batch'
import { editTunnel, removeTunnel } from '../shared/tunnels'
import { hostSchema, snippetSchema, workspaceSchema } from '../shared/schema'

// Browser previews store only non-secret workspace metadata. Native features stay in Electron.
const storageKey = 'postern.preview.v1'
function initial() {
  try {
    const text = localStorage.getItem(storageKey)
    if (!text) return createWorkspace()
    const workspace = workspaceSchema.parse(JSON.parse(text))
    const updated = JSON.stringify(workspace)
    if (updated !== text) localStorage.setItem(storageKey, updated)
    return workspace
  }
  catch { return createWorkspace() }
}
let preview = initial()
function save() { localStorage.setItem(storageKey, JSON.stringify(preview)); return structuredClone(preview) }
function desktop(): never { throw new Error('请在 Postern 桌面应用中使用此功能。') }
const browserAPI: PosternAPI = {
  editorDirty: () => {},
  fileHistory: async () => desktop(), setFileHistory: async () => desktop(),
  readFileVersion: async () => desktop(), clearFileHistory: async () => desktop(),
  searchRemoteDirectory: async () => desktop(), cancelRemoteSearch: async () => desktop(), readRemoteSearchFile: async () => desktop(),
  saveRemoteSearchFile: async () => desktop(),
  listRemoteTrash: async () => desktop(), moveToRemoteTrash: async () => desktop(), restoreRemoteTrash: async () => desktop(),
  tmux: async () => desktop(), onTmux: () => () => {},
  deviceNotes: async () => desktop(), sendDeviceNote: async () => desktop(), onAccountReset: () => () => {},
  loadProjects: async () => desktop(), saveProjects: async () => desktop(),
  outputAlert: async () => desktop(), sendPreview: async () => desktop(), readRemoteChunk: async () => desktop(),
  pairDirectories: async () => desktop(), authorizeDirectory: async () => desktop(),
  compareDirectories: async () => desktop(), cancelDirectoryScan: async () => desktop(),
  transferDirectory: async () => desktop(), directoryJobs: async () => desktop(),
  saveDirectoryJob: async () => desktop(), removeDirectoryJob: async () => desktop(),
  taskDone:async()=>{},
  team:async()=>desktop(),openTeam:async()=>desktop(),stopSharing:async()=>desktop(),
  schedule:async()=>desktop(),readArchive:async()=>desktop(),applyCloud:async()=>desktop(),generateCommand:async()=>desktop(),inventory:async()=>desktop(),importCloud:async()=>desktop(),serialPorts:async()=>desktop(),openPeripheral:async()=>desktop(),
  desktopOptions:async input=> input ?? {autoLog:false,shortcuts:{}}, searchArchive:async()=>[], revealArchive:async()=>desktop(),
  lockStatus: async () => desktop(), lockNow: async () => desktop(), unlock: async () => desktop(),
  configureLock: async () => desktop(), onLock: () => () => {},
  history: async () => ({ enabled: false, commands: [] }),
  newWindow:async()=>desktop(),onWorkspace:()=>()=>{},
  initialize: async () => ({ workspace: structuredClone(preview), platform: 'browser', secureStorage: false, version: '1.0.0', localProfiles: [] }),
  openLocal: async () => desktop(),
  editGroup: async (group, original, remove, apply) => { editGroup(preview, group, original, remove, apply); return save() },
  saveHost: async (host, original) => {
    applyHostEdit(preview, hostSchema.parse(host), hostSchema.optional().parse(original))
    return save()
  },
  batchHosts: async (hosts, action) => { applyHostBatch(preview, hosts, action); return save() },
  deleteHost: async id => {
    if (preview.tunnels?.some(rule => rule.hostId === id)) throw new Error('请先移除或修改关联的隧道规则。')
    if (preview.hosts.some(host => host.proxyJumpId === id)) throw new Error('此主机正被其他主机用作跳板机，请先修改这些主机。')
    preview.hosts = preview.hosts.filter(host => host.id !== id)
    return save()
  },
  saveSnippet: async (snippet, original) => {
    applySnippetEdit(preview, snippetSchema.parse(snippet), snippetSchema.optional().parse(original))
    return save()
  },
  deleteSnippet: async id => { preview.snippets = preview.snippets.filter(s => s.id !== id); return save() },
  runSnippet: async () => desktop(), cancelSnippet: async () => desktop(),
  saveSettings: async settings => { preview.settings = settings; return save() },
  syncInspect: async () => desktop(),
  syncStatus: async () => desktop(), syncLogin: async () => desktop(), syncRegister: async () => desktop(),
  syncRun: async () => desktop(), syncLogout: async () => desktop(), onSyncEvent: () => () => {},
  createIdentity: async () => desktop(), renameIdentity: async () => desktop(), deleteIdentity: async () => desktop(), pickPrivateKey: async () => desktop(),
  saveCloud: async () => desktop(), testCloud: async () => desktop(), backup: async () => desktop(), restore: async () => desktop(),
  connect: async () => desktop(), disconnect: async () => {}, write: () => {}, resize: () => {}, onSession: () => () => {},
  answerKeyboardPrompt: async () => desktop(), cancelKeyboardPrompt: async () => desktop(),
  startSessionLog: async () => desktop(), stopSessionLog: async () => null,
  homeDirectory: async () => '/', listFiles: async () => desktop(), upload: async () => desktop(), download: async () => desktop(),
  chooseLocalFolder: async () => desktop(), listLocalFiles: async () => desktop(),
  uploadLocal: async () => desktop(), uploadDropped: async () => desktop(), copyRemote: async () => desktop(),
  onExternalChange:()=>()=>{},editExternally:async()=>desktop(),readExternal:async()=>desktop(),closeExternal:async()=>desktop(),
  readRemoteText: async () => desktop(), saveRemoteText: async () => desktop(), chmod: async () => desktop(),
  createDirectory: async () => desktop(), rename: async () => desktop(), remove: async () => desktop(),
  listTransfers: async () => [], pauseTransfer: async () => desktop(), retryTransfer: async () => desktop(),
  cancelTransfer: async () => {}, onTransfer: () => () => {},
  startForward: async () => desktop(), startPreview: async () => desktop(), stopForward: async () => desktop(),
  saveTunnel: async (rule, original) => { editTunnel(preview, rule, original); return save() },
  deleteTunnel: async rule => { removeTunnel(preview, rule); return save() },
  startTunnel: async () => desktop(),
  knownHosts: async () => [], forgetKnownHost: async () => desktop(),
  importSshConfig: async () => desktop(), importKnownHosts: async () => desktop(),
  readClipboard: async () => navigator.clipboard.readText(), openExternal: async url => { window.open(url, '_blank', 'noopener') },
  openDataFolder: async () => desktop(), openLogFolder: async () => desktop(), openLicensesFolder: async () => desktop(),
  updateStatus: async () => ({ configured: false, currentVersion: '1.0.0', target: 'browser' }),
  checkForUpdates: async () => desktop(), downloadUpdate: async () => desktop(), revealUpdate: async () => desktop(),
  cancelUpdate: async () => {}, onUpdateProgress: () => () => {},
  logError: text => console.error(text), window: () => {}
}
export const api = window.postern ?? browserAPI
export const isDesktop = !!window.postern
export function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
