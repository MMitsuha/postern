import { ipcRenderer } from 'electron'
import type { DirectoryAPI } from '../src/shared/directory'

export const directoryBridge: DirectoryAPI = {
  pairDirectories: (sessionId, local, remote) => ipcRenderer.invoke('sftp:pair', { sessionId, local, remote }),
  authorizeDirectory: (sessionId, pair) => ipcRenderer.invoke('sftp:authorize-pair', { sessionId, pair }),
  compareDirectories: input => ipcRenderer.invoke('sftp:compare', input),
  cancelDirectoryScan: (sessionId, scanId) => ipcRenderer.invoke('sftp:cancel-scan', { sessionId, scanId }),
  transferDirectory: input => ipcRenderer.invoke('sftp:transfer-directory', input),
  directoryJobs: sessionId => ipcRenderer.invoke('sftp:jobs', { sessionId }),
  saveDirectoryJob: input => ipcRenderer.invoke('sftp:save-job', input),
  removeDirectoryJob: (sessionId, id) => ipcRenderer.invoke('sftp:remove-job', { sessionId, id })
}
