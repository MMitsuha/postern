import { ipcRenderer } from 'electron'
import type { RemoteTrashAPI } from '../src/shared/remote-trash'

export const remoteTrashBridge: RemoteTrashAPI = {
  listRemoteTrash: (sessionId, directory, items, before) => ipcRenderer.invoke('sftp:trash-list', { sessionId, directory, items, before }),
  moveToRemoteTrash: (sessionId, directory, reviewId) => ipcRenderer.invoke('sftp:trash-move', { sessionId, directory, reviewId }),
  restoreRemoteTrash: (sessionId, directory, reviewId, itemId) =>
    ipcRenderer.invoke('sftp:trash-restore', { sessionId, directory, reviewId, itemId })
}
