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
  initialize: async () => ({ workspace: structuredClone(preview), platform: 'browser', secureStorage: false, version: '0.1.0' }),
  saveHost: async host => { const i = preview.hosts.findIndex(h => h.id === host.id); if (i < 0) preview.hosts.push(host); else preview.hosts[i] = host; return save() },
  deleteHost: async id => { preview.hosts = preview.hosts.filter(h => h.id !== id); return save() },
  saveSnippet: async input => { const snippet = snippetSchema.parse(input); const i = preview.snippets.findIndex(s => s.id === snippet.id); if (i < 0) preview.snippets.push(snippet); else preview.snippets[i] = snippet; return save() },
  deleteSnippet: async id => { preview.snippets = preview.snippets.filter(s => s.id !== id); return save() },
  saveSettings: async settings => { preview.settings = settings; return save() },
  createIdentity: async () => desktop(), deleteIdentity: async () => desktop(), pickPrivateKey: async () => desktop(),
  saveCloud: async () => desktop(), testCloud: async () => desktop(), backup: async () => desktop(), restore: async () => desktop(),
  connect: async () => desktop(), disconnect: async () => {}, write: () => {}, resize: () => {}, onSession: () => () => {},
  listFiles: async () => desktop(), upload: async () => desktop(), download: async () => desktop(),
  startForward: async () => desktop(), stopForward: async () => desktop(), window: () => {}
}
export const api = window.postern ?? browserAPI
export const isDesktop = !!window.postern
export function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
