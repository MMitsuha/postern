import { ipcRenderer } from 'electron'
import type { RemoteSearchAPI } from '../src/shared/remote-search'

export const remoteSearchBridge: RemoteSearchAPI = {
  searchRemoteDirectory: input => ipcRenderer.invoke('sftp:search-directory', input),
  cancelRemoteSearch: (sessionId, searchId) => ipcRenderer.invoke('sftp:cancel-search', { sessionId, searchId }),
  readRemoteSearchFile: (sessionId, path, revision, searchId) => ipcRenderer.invoke('sftp:read-search-file', { sessionId, path, revision, searchId }),
  saveRemoteSearchFile: input => ipcRenderer.invoke('sftp:save-search-file', input)
}
