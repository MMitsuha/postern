import { ipcRenderer } from 'electron'
import type { FileHistoryAPI } from '../src/shared/file-history'

export const fileHistoryBridge: FileHistoryAPI = {
  fileHistory: (sessionId, path) => ipcRenderer.invoke('sftp:file-history', { sessionId, path }),
  setFileHistory: (sessionId, path, enabled) => ipcRenderer.invoke('sftp:set-file-history', { sessionId, path, enabled }),
  readFileVersion: (sessionId, path, id) => ipcRenderer.invoke('sftp:read-file-version', { sessionId, path, id }),
  clearFileHistory: (sessionId, path) => ipcRenderer.invoke('sftp:clear-file-history', { sessionId, path })
}
