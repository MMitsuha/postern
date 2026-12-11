import type { PosternAPI } from '../shared/api'
import { createWorkspace } from '../shared/defaults'
import { snippetSchema, workspaceSchema } from '../shared/schema'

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
  initialize: async () => ({ workspace: structuredClone(preview), platform: 'browser', secureStorage: false, version: '1.0.0' }),
  saveHost: async host => {
    const hosts = preview.hosts.some(item => item.id === host.id) ? preview.hosts.map(item => item.id === host.id ? host : item) : [...preview.hosts, host]
    if (host.identityId && !preview.identities.some(identity => identity.id === host.identityId)) throw new Error('所选身份已不存在。')
    if (host.proxyJumpId) {
      if (host.proxyJumpId === host.id) throw new Error('主机不能以自身作为跳板机。')
      const byId = new Map(hosts.map(item => [item.id, item]))
      if (!byId.has(host.proxyJumpId)) throw new Error('所选跳板机已不存在。')
      const seen = new Set([host.id])
      let cursor = byId.get(host.proxyJumpId)
      while (cursor) {
        if (seen.has(cursor.id)) throw new Error('跳板机链路存在循环，请重新选择。')
        seen.add(cursor.id)
        cursor = cursor.proxyJumpId ? byId.get(cursor.proxyJumpId) : undefined
      }
    }
    preview.hosts = hosts
    return save()
  },
  deleteHost: async id => {
    if (preview.hosts.some(host => host.proxyJumpId === id)) throw new Error('此主机正被其他主机用作跳板机，请先修改这些主机。')
    preview.hosts = preview.hosts.filter(host => host.id !== id)
    return save()
  },
  saveSnippet: async input => { const snippet = snippetSchema.parse(input); const i = preview.snippets.findIndex(s => s.id === snippet.id); if (i < 0) preview.snippets.push(snippet); else preview.snippets[i] = snippet; return save() },
  deleteSnippet: async id => { preview.snippets = preview.snippets.filter(s => s.id !== id); return save() },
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
  createDirectory: async () => desktop(), rename: async () => desktop(), remove: async () => desktop(),
  cancelTransfer: async () => {}, onTransfer: () => () => {},
  startForward: async () => desktop(), stopForward: async () => desktop(),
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
