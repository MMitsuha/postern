import { maxFileSelection } from '../shared/schema'
import { validDirectory, type ShellName } from '../shared/shell'
import { terminalInputLimit } from '../shared/terminal-input'
import type { Session } from './types'

export type FileTarget = { path: string; line?: number; column?: number }

export function validRemotePath(path: string) {
  return path.startsWith('/') && validDirectory(path)
}

function validPaths(paths: string[]) {
  return paths.length > 0 && paths.length <= maxFileSelection && paths.every(validRemotePath)
}

export function quoteRemotePaths(paths: string[], shell: ShellName): string {
  if (!validPaths(paths)) throw new Error('请选择有效的远程绝对路径，路径中不能包含控制字符。')
  const input = paths.map(path => {
    if (shell === 'PowerShell') {
      // PowerShell also recognizes typographic apostrophes as delimiters.
      if (/[\u2018-\u201b]/u.test(path)) throw new Error('PowerShell 路径中不能包含弯单引号。')
      return "'" + path.replaceAll("'", "''") + "'"
    }
    const escaped = shell === 'Fish' ? path.replaceAll('\\', '\\\\').replaceAll("'", "\\'") : path.replaceAll("'", "'\\''")
    return "'" + escaped + "'"
  }).join(' ')
  if (input.length > terminalInputLimit) throw new Error('所选路径过长，请减少选择数量。')
  return input
}

export const remoteDragType = 'application/x-postern-remote-paths'
// Only a one-use token leaves this renderer. Never accept path text from the drop.
let activeDrag: { token: string; id: string; attempt?: number; paths: readonly string[] } | undefined

export function isRemoteTerminal({ status, host, tool }: Session) {
  return status === 'connected' && !tool && !host.local && !host.transport && !host.peripheral && host.team?.kind !== 'room'
}

export function beginRemoteDrag(data: DataTransfer, session: Session, paths: string[]) {
  if (!isRemoteTerminal(session) || !validPaths(paths)) return
  const token = crypto.randomUUID()
  data.setData(remoteDragType, token)
  activeDrag = { token, id: session.id, attempt: session.attempt, paths: [...paths] }
  return () => { if (activeDrag?.token === token) activeDrag = undefined }
}

export function takeRemoteDrag(data: DataTransfer, session: Session): string[] | undefined {
  const drag = activeDrag
  if (!drag || data.getData(remoteDragType) !== drag.token) return
  activeDrag = undefined
  if (!isRemoteTerminal(session) || session.id !== drag.id || session.attempt !== drag.attempt) return
  return [...drag.paths]
}
