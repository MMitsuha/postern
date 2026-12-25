import { dialog, type BrowserWindow } from 'electron'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'
import { z } from 'zod'
import { maxFileSelection } from '../src/shared/schema'
import type { SSHService } from './ssh'
import type { Transfers } from './transfers'
import { safeDownloadName } from './download-paths'
import { LocalFolders, localChild } from './sftp-local'
import { chmod, maxTextBytes, readRemoteText, remoteInfo, saveRemoteText } from './sftp-remote'
import { transferFiles, validRemoteName } from './sftp-transfer'

const idSchema = z.string().min(1).max(100)
const remotePath = z.string().min(1).max(4096).refine(value => value.startsWith('/') && !value.includes('\0'))
const pathInput = z.object({ sessionId: idSchema, path: remotePath })
const pathsInput = z.object({ sessionId: idSchema, paths: z.array(remotePath).min(1).max(maxFileSelection) })
const local = z.object({ rootId: idSchema, path: z.string().max(4096) })
const conflict = z.enum(['skip', 'rename', 'overwrite']).optional()
const cancelled = { names: [], failed: [], cancelled: true }

async function canonicalParent(path: string) {
  return join(await realpath(dirname(path)), basename(path))
}

type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void

export function registerSftp(handle: Register, window: () => BrowserWindow, ssh: SSHService, transfers: Transfers) {
  const folders = new LocalFolders()
  handle('sftp:home', idSchema, id => ssh.homeDirectory(id))
  handle('sftp:list', pathInput, async input => {
    const files = await ssh.listFiles(input.sessionId, input.path)
    return files.filter(file => validRemoteName(file.name))
  })
  handle('sftp:choose-local', idSchema, async sessionId => {
    const sftp = await ssh.getSftp(sessionId)
    const result = await dialog.showOpenDialog(window(), { title: '选择本地文件夹', properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    return folders.choose(sftp, result.filePaths[0])
  })
  handle('sftp:list-local', z.object({ sessionId: idSchema, local }), async input =>
    folders.list(await ssh.getSftp(input.sessionId), input.local))

  handle('sftp:upload', pathInput.extend({ conflict, folder: z.boolean().optional() }), async input => {
    const to = await ssh.getSftp(input.sessionId)
    const result = await dialog.showOpenDialog(window(), {
      title: input.folder ? '上传文件夹' : '上传文件', properties: [input.folder ? 'openDirectory' : 'openFile', 'multiSelections']
    })
    if (result.canceled || !result.filePaths.length) return cancelled
    if (result.filePaths.length > maxFileSelection) throw new Error('单次最多选择 ' + maxFileSelection + ' 项。')
    const paths = await Promise.all(result.filePaths.map(canonicalParent))
    return transferFiles(transfers, input.sessionId, { direction: 'upload', from: null, to, endpoint:ssh.transferScope(input.sessionId) }, paths, input.path, input.conflict)
  })
  handle('sftp:drop', pathInput.extend({
    conflict, sources: z.array(z.string().max(32768).refine(isAbsolute)).min(1).max(maxFileSelection)
  }), async input => {
    const to = await ssh.getSftp(input.sessionId)
    const paths = await Promise.all(input.sources.map(canonicalParent))
    return transferFiles(transfers, input.sessionId, { direction: 'upload', from: null, to, endpoint:ssh.transferScope(input.sessionId) }, paths, input.path, input.conflict)
  })
  handle('sftp:upload-local', pathInput.extend({
    conflict, local, names: z.array(z.string().min(1).max(255)).min(1).max(maxFileSelection)
  }), async input => {
    const to = await ssh.getSftp(input.sessionId)
    const directory = await folders.directory(to, input.local)
    const paths = input.names.map(name => localChild(directory, name))
    return transferFiles(transfers, input.sessionId, { direction: 'upload', from: null, to, endpoint:ssh.transferScope(input.sessionId) }, paths, input.path, input.conflict)
  })
  handle('sftp:download', pathsInput.extend({ conflict, local: local.optional() }), async input => {
    const from = await ssh.getSftp(input.sessionId)
    const endpoint = ssh.transferScope(input.sessionId)
    const route = { direction: 'download' as const, from, to: null, endpoint }
    let destination: string
    if (input.local) destination = await folders.directory(from, input.local)
    else if (input.paths.length === 1 && (await remoteInfo(from, input.paths[0])).isFile()) {
      const result = await dialog.showSaveDialog(window(), { title: '下载文件', defaultPath: safeDownloadName(input.paths[0]) || 'download' })
      if (result.canceled || !result.filePath) return cancelled
      return transferFiles(transfers, input.sessionId, route, input.paths, await canonicalParent(result.filePath), input.conflict ?? 'overwrite', true)
    } else {
      const result = await dialog.showOpenDialog(window(), { title: '选择下载文件夹', properties: ['openDirectory', 'createDirectory'] })
      if (result.canceled || !result.filePaths[0]) return cancelled
      destination = await realpath(result.filePaths[0])
    }
    return transferFiles(transfers, input.sessionId, route, input.paths, destination, input.conflict)
  })
  handle('sftp:copy', pathsInput.extend({ conflict, path: remotePath, targetSessionId: idSchema }), async input => {
    if (input.sessionId === input.targetSessionId) throw new Error('请选择其他会话。')
    const [from, to] = await Promise.all([ssh.getSftp(input.sessionId), ssh.getSftp(input.targetSessionId)])
    return transferFiles(transfers, input.sessionId, { direction: 'copy', from, to, targetSessionId: input.targetSessionId },
      input.paths, input.path, input.conflict)
  })
  handle('sftp:chmod', pathInput.extend({ mode: z.number().int().min(0).max(0o777) }), async input =>
    chmod(await ssh.getSftp(input.sessionId), input.path, input.mode))
  handle('sftp:read-text', pathInput, async input => readRemoteText(await ssh.getSftp(input.sessionId), input.path))
  handle('sftp:save-text', pathInput.extend({
    file: z.object({ text: z.string().max(maxTextBytes), revision: z.string().length(64) })
  }), async input => saveRemoteText(await ssh.getSftp(input.sessionId), input.path, input.file))

  handle('sftp:mkdir', pathInput, input => ssh.createDirectory(input.sessionId, input.path))
  handle('sftp:rename', z.object({ sessionId: idSchema, from: remotePath, to: remotePath }), input => {
    if (posix.normalize(input.from) === '/' || posix.normalize(input.to) === '/') throw new Error('不能重命名根目录。')
    return ssh.rename(input.sessionId, input.from, input.to)
  })
  handle('sftp:remove', pathsInput, input => ssh.remove(input.sessionId, input.paths))
  handle('sftp:cancel-transfer', idSchema, id => transfers.cancel(id))
  handle('sftp:list-transfers', idSchema, sessionId => transfers.list(sessionId))
  handle('sftp:pause-transfer', z.object({ id: idSchema, paused: z.boolean() }), input => transfers.pause(input.id, input.paused))
  handle('sftp:retry-transfer', idSchema, id => transfers.retry(id))
}
