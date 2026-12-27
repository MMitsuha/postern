import { ipcRenderer } from 'electron'
import type { TmuxAPI, TmuxEvent } from '../src/shared/tmux'

export const tmuxBridge: TmuxAPI = {
  tmux: request => ipcRenderer.invoke('tmux:action', request),
  onTmux: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: TmuxEvent) => callback(event)
    ipcRenderer.on('tmux:event', listener)
    return () => { ipcRenderer.removeListener('tmux:event', listener) }
  }
}
