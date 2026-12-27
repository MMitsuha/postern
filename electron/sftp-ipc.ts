import { app, dialog, type BrowserWindow } from 'electron'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { z } from 'zod'
import { maxFileSelection } from '../src/shared/schema'
import { isTrashPath, trashFolder, trashPathError } from '../src/shared/remote-trash'
import { directoryJobName, directoryOptionsSchema, directoryPairSchema, directoryPathSchema, maxDirectoryEntries } from '../src/shared/directory'
import type { SSHService } from './ssh'
import type { Transfers } from './transfers'
import { safeDownloadName } from './download-paths'
import { LocalFolders, localChild } from './sftp-local'
import { chmod, maxTextBytes, readRemoteText, remoteAction, remoteInfo, remoteWriteGuard, saveRemoteText } from './sftp-remote'
import { checkRemoteFolder, remoteChildNames, transferFiles, validRemoteName } from './sftp-transfer'
import { DirectoryPlans, makeDirectoryPair } from './directory-plans'
import { DirectoryJobs, directoryScope } from './directory-jobs'
import { FileHistory } from './file-history'
import { assertRemoteDirectory } from './directory-scan'
import { registerRemotePreview } from './remote-preview'
import { approvedReplacement, searchSaveSchema } from './remote-search'
import { batchName, privateDirectory } from './remote-trash'

const idSchema = z.string().min(1).max(100)
const remotePath = z.string().min(1).max(4096).refine(value => value.startsWith('/') && !value.includes('\0'))
  .refine(path => !isTrashPath(path), trashPathError)
const remoteDirectory = directoryPathSchema.refine(path => !isTrashPath(path), trashPathError)
const pathInput = z.object({ sessionId: idSchema, path: remotePath })
const pathsInput = z.object({ sessionId: idSchema, paths: z.array(remotePath).min(1).max(maxFileSelection) })
const local = z.object({ rootId: idSchema, path: z.string().max(4096) })
const conflict = z.enum(['skip', 'rename', 'overwrite']).optional()
const cancelled = { names: [], failed: [], cancelled: true }

async function canonicalParent(path: string) {
  return join(await realpath(dirname(path)), basename(path))
}

// Inspect the entire selection before any permanent deletion, then use only
// those names. A newly created trash directory must never enter a second walk.
async function removeSelection(sftp: SFTPWrapper, paths: string[], check: () => void) {
  const plan = new Map<string, boolean>()
  const emptyBins: string[] = []
  async function visit(path: string, depth: number) {
    check()
    if (depth > 64) throw new Error('目录层级过深，已停止删除。')
    if (plan.has(path)) return
    const info = await remoteInfo(sftp, path)
    if (info.isDirectory()) {
      for (const name of await remoteChildNames(sftp, path)) {
        const child = posix.join(path, name)
        if (isTrashPath(name)) {
          // Restoring the last item can leave the private container empty.
          // Never recurse into it or remove any contents, even on failure.
          const bin = await remoteInfo(sftp, child)
          const retained = '无法永久删除，' + path + ' 中有远程回收站。请先检查并恢复其中的项目。'
          if (name !== trashFolder || !Number.isSafeInteger(bin.uid) || !privateDirectory(bin, info.uid)) {
            throw new Error(retained)
          }
          // A disconnect after mkdir but before the first rename may leave a
          // private empty batch. Never unlink any entry from a trash container.
          for (const batch of await remoteChildNames(sftp, child)) {
            check()
            const directory = posix.join(child, batch)
            if (!batchName.test(batch) || !privateDirectory(await remoteInfo(sftp, directory), info.uid) ||
                (await remoteChildNames(sftp, directory)).length) throw new Error(retained)
            emptyBins.push(directory)
          }
          emptyBins.push(child)
        } else await visit(child, depth + 1)
      }
    }
    plan.set(path, info.isDirectory())
  }
  for (const path of paths) {
    if (posix.normalize(path) === '/') throw new Error('不能删除根目录。')
    if (path.split('/').some(part => part === '.' || part === '..')) throw new Error('删除路径无效。')
    const target = posix.normalize(path).replace(/\/$/, '')
    await assertRemoteDirectory(sftp, posix.dirname(target), check)
    await visit(target, 0)
  }
  // RMDIR refuses a container that gained a new batch since the review.
  for (const path of emptyBins) {
    await assertRemoteDirectory(sftp, posix.dirname(path), check)
    check()
    await remoteAction(done => sftp.rmdir(path, done))
  }
  for (const [path, directory] of plan) {
    await assertRemoteDirectory(sftp, posix.dirname(path), check)
    check()
    await remoteAction(done => directory ? sftp.rmdir(path, done) : sftp.unlink(path, done))
  }
  return plan.size
}

type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void

export function registerSftp(register: Register, window: () => BrowserWindow, ssh: SSHService, transfers: Transfers, privateKey?: Buffer) {
  const folders = new LocalFolders()
  async function checkFolders(sessionId: string, ...paths: string[]) {
    const unique = new Set(paths.filter(path => path !== '/'))
    const check = remoteWriteGuard()
    if (!unique.size) return
    const sftp = await ssh.getSftp(sessionId)
    for (const folder of unique) await checkRemoteFolder(sftp, folder)
    if (await ssh.getSftp(sessionId) !== sftp) throw new Error('连接已变化，请重试。')
    check()
  }
  // Single-path operations include the separately registered chunk reader.
  // Multi-path transfers validate their source and destination channels in
  // transferTree, including on retry. Deletion checks every ancestor itself.
  const handle: Register = (channel, schema, action) => register(channel, schema, async input => {
    if (input && typeof input === 'object' && 'path' in input && !('paths' in input)) {
      const location = pathInput.safeParse(input)
      if (!location.success) throw new Error(trashPathError)
      const { sessionId, path } = location.data
      const folder = channel === 'sftp:list' ? path : posix.dirname(path)
      if (folder !== '/') await checkFolders(sessionId, folder)
    }
    return action(input)
  })
  registerRemotePreview(handle, ssh)
  const plans = new DirectoryPlans(folders, transfers)
  const jobs = new DirectoryJobs(join(app.getPath('userData'), 'directory-jobs.bin'), privateKey)
  const history = new FileHistory(join(app.getPath('userData'), 'file-history'), privateKey)
  const pairInput = z.strictObject({ sessionId: idSchema, local, remote: remoteDirectory })
  const jobInput = pairInput.extend({ options: directoryOptionsSchema })
  function scope(sessionId: string, requireSaved = false) {
    const host = ssh.describe(sessionId)
    if (!host) throw new Error('连接已关闭。')
    if (requireSaved && 'temporary' in host) throw new Error('请连接已保存的主机后再使用传输任务。')
    return directoryScope(host, ssh.transferScope(sessionId))
  }
  handle('sftp:pair', pairInput, async input =>
    makeDirectoryPair(folders, await ssh.getSftp(input.sessionId), input.local, input.remote, scope(input.sessionId)))
  handle('sftp:authorize-pair', z.strictObject({ sessionId: idSchema, pair: directoryPairSchema.extend({ remote: remoteDirectory }) }), async ({ sessionId, pair }) => {
    const sftp = await ssh.getSftp(sessionId)
    if (scope(sessionId) !== pair.scope) throw new Error('主机、登录身份或连接线路已变化，请重新配对。')
    await assertRemoteDirectory(sftp, pair.remote)
    const result = await dialog.showOpenDialog(window(), {
      title: '重新授权原文件夹 · ' + pair.local, properties: ['openDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    if (await ssh.getSftp(sessionId) !== sftp || scope(sessionId) !== pair.scope) throw new Error('连接已变化，请重试。')
    await assertRemoteDirectory(sftp, pair.remote)
    return folders.choose(sftp, result.filePaths[0], pair.identity)
  })
  handle('sftp:compare', jobInput.extend({ scanId: idSchema }), async input => plans.compare(await ssh.getSftp(input.sessionId), input))
  handle('sftp:cancel-scan', z.strictObject({ sessionId: idSchema, scanId: idSchema }), async input =>
    plans.cancel(await ssh.getSftp(input.sessionId), input.scanId))
  handle('sftp:transfer-directory', z.strictObject({
    sessionId: idSchema, id: idSchema, overwrite: z.boolean(),
    rows: z.array(z.number().int().min(0).max(maxDirectoryEntries - 1)).min(1).max(maxDirectoryEntries)
  }), async input => plans.transfer(await ssh.getSftp(input.sessionId), ssh.transferScope(input.sessionId), input))
  handle('sftp:jobs', z.strictObject({ sessionId: idSchema }), input => jobs.list(scope(input.sessionId, true)))
  handle('sftp:save-job', jobInput.extend({ name: directoryJobName, id: idSchema.optional() }), async input => {
    const sftp = await ssh.getSftp(input.sessionId)
    const pair = await makeDirectoryPair(folders, sftp, input.local, input.remote, scope(input.sessionId, true))
    if (await ssh.getSftp(input.sessionId) !== sftp || scope(input.sessionId, true) !== pair.scope) throw new Error('连接已变化，请重试。')
    return jobs.save(input.name, pair, input.options, input.id)
  })
  handle('sftp:remove-job', z.strictObject({ sessionId: idSchema, id: idSchema }), input =>
    jobs.remove(scope(input.sessionId, true), input.id))
  handle('sftp:home', idSchema, async id => {
    const home = await ssh.homeDirectory(id)
    if (isTrashPath(home)) throw new Error(trashPathError)
    return home
  })
  handle('sftp:list', pathInput, async input => {
    const files = await ssh.listFiles(input.sessionId, input.path)
    return files.filter(file => validRemoteName(file.name) && !isTrashPath(file.name))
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
  async function historyScope(sessionId: string) {
    await ssh.getSftp(sessionId)
    return scope(sessionId)
  }
  function canKeepHistory(sessionId: string) {
    const host = ssh.describe(sessionId)
    return !!host && !('temporary' in host) && !('team' in host) && !('sharedCredential' in host) &&
      ssh.personalConnection?.(sessionId) !== false
  }
  handle('sftp:file-history', pathInput, async ({ sessionId, path }) => history.list(await historyScope(sessionId), path))
  handle('sftp:set-file-history', pathInput.extend({ enabled: z.boolean() }), async ({ sessionId, path, enabled }) => {
    const owner = await historyScope(sessionId)
    if (enabled && !canKeepHistory(sessionId)) throw new Error('仅可为已保存的个人主机启用本机历史。')
    return history.setEnabled(owner, path, enabled)
  })
  handle('sftp:read-file-version', pathInput.extend({ id: z.string().uuid() }), async ({ sessionId, path, id }) =>
    history.read(await historyScope(sessionId), path, id))
  handle('sftp:clear-file-history', pathInput, async ({ sessionId, path }) => history.clear(await historyScope(sessionId), path))
  // Capture lock generation before any asynchronous path or channel checks.
  // Both write handlers run the same folder checks inside their own guard.
  async function save(sessionId: string, path: string, file: Parameters<typeof saveRemoteText>[2],
    approved?: (channel: SFTPWrapper) => void) {
    const unlocked = remoteWriteGuard()
    const owner = scope(sessionId), endpoint = ssh.transferScope(sessionId)
    const sftp = await ssh.getSftp(sessionId)
    function check() {
      unlocked()
      approved?.(sftp)
      if (scope(sessionId) !== owner) throw new Error('连接已变化，请重试。')
    }
    async function verify() {
      check()
      await checkRemoteFolder(sftp, posix.dirname(path))
      await assertRemoteDirectory(sftp, posix.dirname(path), check)
      if (await ssh.getSftp(sessionId) !== sftp) throw new Error('连接已变化，请重试。')
      check()
    }
    return saveRemoteText(sftp, path, file, current => {
      if (canKeepHistory(sessionId)) history.capture(owner, path, current.text)
    }, { endpoint, check, verify })
  }
  register('sftp:save-text', pathInput.extend({
    file: z.strictObject({ text: z.string().max(maxTextBytes), revision: z.string().length(64) })
  }).strict(), ({ sessionId, path, file }) => save(sessionId, path, file))
  register('sftp:save-search-file', searchSaveSchema, async input => {
    const edit = approvedReplacement(input)
    await save(input.sessionId, input.path, edit.file, edit.check)
    edit.finish()
  })

  handle('sftp:mkdir', pathInput, input => ssh.createDirectory(input.sessionId, input.path))
  handle('sftp:rename', z.object({ sessionId: idSchema, from: remotePath, to: remotePath }), async input => {
    if (posix.normalize(input.from) === '/' || posix.normalize(input.to) === '/') throw new Error('不能重命名根目录。')
    await checkFolders(input.sessionId, posix.dirname(input.from), posix.dirname(input.to))
    return ssh.rename(input.sessionId, input.from, input.to)
  })
  handle('sftp:remove', pathsInput, async input => {
    const check = remoteWriteGuard()
    return removeSelection(await ssh.getSftp(input.sessionId), input.paths, check)
  })
  handle('sftp:cancel-transfer', idSchema, id => transfers.cancel(id))
  handle('sftp:list-transfers', idSchema, sessionId => transfers.list(sessionId))
  handle('sftp:pause-transfer', z.object({ id: idSchema, paused: z.boolean() }), input => transfers.pause(input.id, input.paused))
  handle('sftp:retry-transfer', idSchema, id => transfers.retry(id))
}
