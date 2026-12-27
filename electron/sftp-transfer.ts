import { lstat, mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { ConflictPolicy, UploadResult } from '../src/shared/api'
import { isTrashPath, trashPathError } from '../src/shared/remote-trash'
import { planDownloadTargets, type DownloadTarget } from './download-paths'
import { TransferCancelled, uploadFile, writeRemoteStream, type TransferOptions } from './file-transfer'
import { checkLocalDirectory, downloadParts, localChild } from './sftp-local'
import { remoteAction, remoteInfo, replaceRemote } from './sftp-remote'
import type { Transfers } from './transfers'

type Route =
  | { direction: 'upload'; from: null; to: SFTPWrapper; endpoint?: string }
  | { direction: 'download'; from: SFTPWrapper; to: null; endpoint?: string }
  | { direction: 'copy'; from: SFTPWrapper; to: SFTPWrapper; targetSessionId: string }

type Entry = { source: string; name: string; bytes: number; children?: Entry[] }

export function validRemoteName(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && !/[\/\0]/.test(name)
}

// The user can type a path below a symlink without navigating through its
// parent listing. Check where the server actually resolves that directory.
export async function checkRemoteFolder(sftp: SFTPWrapper, path: string) {
  if (path === '/') return
  if (isTrashPath(path)) throw new Error(trashPathError)
  const resolved = await new Promise<string | undefined>((resolve, reject) =>
    sftp.realpath(path, (error, value) => {
      if ((error as { code?: number })?.code === 8) resolve(undefined)
      else if (error) reject(error)
      else resolve(value)
    }))
  if (resolved) {
    if (isTrashPath(resolved)) throw new Error(trashPathError)
    return
  }
  // If REALPATH is unsupported, ordinary directories remain usable but
  // links cannot be resolved safely.
  let current = ''
  for (const part of path.split('/').filter(Boolean)) {
    current += '/' + part
    if (!(await remoteInfo(sftp, current)).isDirectory()) throw new Error('无法核对远程目录，请使用不含符号链接的路径。')
  }
}

export async function remoteChildNames(from: SFTPWrapper, source: string): Promise<string[]> {
  const names = await new Promise<string[]>((resolve, reject) => from.readdir(source, (error, items) =>
    error ? reject(error) : resolve(items.map(item => item.filename).filter(name => name !== '.' && name !== '..'))))
  if (!names.every(validRemoteName)) throw new Error('远程目录包含无效文件名。')
  return names
}

async function children(from: SFTPWrapper | null, source: string): Promise<string[]> {
  if (!from) {
    await checkLocalDirectory(source)
    return (await readdir(source)).filter(name => !isTrashPath(name))
      .map(name => localChild(source, name)).filter(path => !downloadParts.has(path))
  }
  // Skip the entire reserved subtree before inspecting any of its children.
  return (await remoteChildNames(from, source)).filter(name => !isTrashPath(name)).map(name => posix.join(source, name))
}

function targets(route: Route, paths: string[], directory: string, single = false): DownloadTarget[] {
  if ((route.from && paths.some(isTrashPath)) || (route.to && isTrashPath(directory))) throw new Error(trashPathError)
  if (!route.to) {
    const plan = planDownloadTargets(paths, directory, single)
    if (plan.skipped.length) throw new Error(plan.skipped[0].error)
    if (single) plan.targets[0].name = basename(directory)
    return plan.targets
  }
  return paths.map(source => {
    const name = route.from ? posix.basename(source) : basename(source)
    if (isTrashPath(name)) throw new Error(trashPathError)
    if (!validRemoteName(name)) throw new Error('无法传输根目录或无效文件名。')
    return { source, name, target: posix.join(directory, name) }
  })
}

// Snapshot the tree before writing. A destination on the same server must
// never become a new source while the walk is in progress.
async function scan(route: Route, root: DownloadTarget, options: TransferOptions): Promise<Entry> {
  let count = 0
  async function visit({ name, source }: DownloadTarget, depth: number): Promise<Entry> {
    await options.checkpoint?.()
    if (depth > 64 || ++count > 10000) throw new Error('每个目录最多传输 10000 项、64 层。')
    if (!route.from) await checkLocalDirectory(dirname(source))
    if (!route.from && downloadParts.has(source)) throw new Error('不能上传下载中的临时文件。')
    const info = route.from ? await remoteInfo(route.from, source) : await lstat(source)
    if (info.isFile() && Number.isSafeInteger(info.size) && info.size >= 0) return { source, name, bytes: info.size }
    if (!info.isDirectory()) throw new Error('不支持传输符号链接或特殊文件：' + name)
    const entries: Entry[] = []
    const paths = await children(route.from, source)
    if (paths.length + count > 10000) throw new Error('每个目录最多传输 10000 项。')
    for (const child of targets(route, paths, '.')) entries.push(await visit(child, depth + 1))
    return { source, name, children: entries, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) }
  }
  return visit(root, 0)
}

async function destinationInfo(to: SFTPWrapper | null, path: string) {
  try {
    return to ? await remoteInfo(to, path) : await lstat(path)
  } catch (error) {
    const code = (error as { code?: string | number }).code
    if (to ? code === 2 : code === 'ENOENT') return null
    throw error
  }
}

type TreeOptions = TransferOptions & { transfers: Transfers; sessionId: string; verifyReview?: () => Promise<void> }

async function copyFile(route: Route, source: string, path: string, existing: boolean, options: TreeOptions): Promise<void> {
  if (!route.to) {
    await options.transfers.downloads.download(route.endpoint ?? options.sessionId, route.from, source, path, existing, options, options.verifyReview)
    return
  }
  const write = async (target: string) => {
    if (route.direction === 'copy') {
      await writeRemoteStream(route.to, target, () => route.from.createReadStream(source), options)
    } else {
      await checkLocalDirectory(dirname(source))
      if ((options.total ?? 0) >= 256 * 1024) {
        await options.transfers.uploads.upload(route.endpoint ?? options.sessionId, route.to, source, path, target, options,
          existing ? undefined : options.verifyReview)
      } else await uploadFile(route.to, source, target, options)
    }
  }
  if (!existing) return write(path)
  const to = route.to
  const original = await remoteInfo(to, path)
  await replaceRemote(to, path, original, write, async () => {
    await options.checkpoint?.()
    await options.verifyReview?.()
    const current = await remoteInfo(to, path)
    if (current.mode !== original.mode || current.mtime !== original.mtime || current.size !== original.size ||
      current.uid !== original.uid || current.gid !== original.gid) {
      throw new Error('目标文件已变化，未覆盖。')
    }
  })
}

// A reviewed selection is a fixed list of individual files. Never rescan a
// selected directory here: a retry must not include new or excluded children.
export async function transferReviewedFile(transfers: Transfers, sessionId: string, route: Exclude<Route, { direction: 'copy' }>,
  file: { name: string; source: string; target: string; bytes: number; overwrite: boolean },
  verify: (signal?: AbortSignal) => Promise<void>) {
  if (isTrashPath(route.from ? file.source : file.target)) throw new Error(trashPathError)
  await transfers.run(route.direction, sessionId, file.name, file.bytes, async options => {
    await options.checkpoint?.()
    const verifyReview = () => verify(options.signal)
    await verifyReview()
    options.signal?.throwIfAborted()
    await copyFile(route, file.source, file.target, file.overwrite, { ...options, transfers, sessionId, verifyReview })
  })
}

async function transferTree(route: Route, root: DownloadTarget, conflict: ConflictPolicy, options: TreeOptions) {
  if (route.from) await checkRemoteFolder(route.from, posix.dirname(root.source))
  if (route.to) await checkRemoteFolder(route.to, posix.dirname(root.target))
  const tree = await scan(route, root, options)
  let done = 0, total = tree.bytes, skipped = 0
  options.onProgress?.(done, total)
  const joinPath = route.to ? posix.join : join
  const parent = route.to ? posix.dirname : dirname
  async function visit(entry: Entry, target: string): Promise<string | null> {
    await options.checkpoint?.()
    const directory = parent(target)
    if (!route.to) await checkLocalDirectory(directory)
    let existing = await destinationInfo(route.to, target)
    if (existing && conflict === 'rename') {
      const extension = entry.children ? '' : posix.extname(entry.name)
      const stem = entry.name.slice(0, entry.name.length - extension.length)
      for (let index = 2; existing; index++) {
        if (index > 1000) throw new Error('无法生成不重名的文件名。')
        await options.checkpoint?.()
        target = joinPath(directory, stem + ' (' + index + ')' + extension)
        existing = await destinationInfo(route.to, target)
      }
    }
    if (existing && conflict === 'skip' && !(entry.children && existing.isDirectory())) {
      skipped++
      total -= entry.bytes
      options.onProgress?.(done, total)
      return null
    }
    if (entry.children) {
      if (existing && !existing.isDirectory()) throw new Error('目标不是普通目录：' + entry.name)
      if (!existing) {
        const to = route.to
        if (to) await remoteAction(callback => to.mkdir(target, { mode: 0o700 }, callback))
        else await mkdir(target, { mode: 0o700 })
      }
      for (const child of entry.children) await visit(child, joinPath(target, child.name))
    } else {
      if (existing && !existing.isFile()) throw new Error('目标不是普通文件：' + entry.name)
      await copyFile(route, entry.source, target, !!existing, {
        ...options, total: entry.bytes, onProgress: bytes => options.onProgress?.(done + bytes, total)
      })
      done += entry.bytes
    }
    return route.to ? posix.basename(target) : basename(target)
  }
  const name = await visit(tree, root.target)
  return { name, skipped }
}

export async function transferFiles(transfers: Transfers, sessionId: string, route: Route, paths: string[],
  directory: string, conflict: ConflictPolicy = 'skip', single = false): Promise<UploadResult> {
  const result: UploadResult = { names: [], failed: [], cancelled: false }
  for (const root of targets(route, paths, directory, single)) {
    try {
      await transfers.run(route.direction, sessionId, root.name, null, async options => {
        const { name, skipped } = await transferTree(route, root, conflict, { ...options, transfers, sessionId })
        if (name) result.names.push(name)
        if (skipped) result.skipped = (result.skipped ?? 0) + skipped
      }, route.direction === 'copy' ? route.targetSessionId : undefined)
    } catch (error) {
      if (error instanceof TransferCancelled) { result.cancelled = true; break }
      result.failed.push({ name: root.name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}
