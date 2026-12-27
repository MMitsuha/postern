import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import {
  directoryPathSchema, maxDirectoryDepth, maxDirectoryEntries, maxVerifyFile, maxVerifyTotal,
  type DirectoryInfo, type DirectoryOptions, type DirectoryRow
} from '../src/shared/directory'
import { trashFolder } from '../src/shared/remote-trash'
import { safeDownloadName } from './download-paths'
import { checkLocalDirectory, downloadParts } from './sftp-local'
import { remoteAction, remoteInfo } from './sftp-remote'
import { validRemoteName } from './sftp-transfer'

type Check = () => void
type Snapshot = DirectoryInfo & { revision: string; digest?: string }
export type ComparedEntry = { local?: Snapshot; remote?: Snapshot }
export type Comparison = { rows: DirectoryRow[]; entries: Map<string, ComparedEntry>; excluded: number }

export async function assertRemoteDirectory(sftp: SFTPWrapper, path: string, check?: Check) {
  const parts = directoryPathSchema.parse(path).split('/').slice(1)
  if (parts.length > 64) throw new Error('远程目录层级过深。')
  let current = ''
  for (const name of parts) {
    check?.()
    current += '/' + name
    if (!(await remoteInfo(sftp, current)).isDirectory()) throw new Error('远程路径包含符号链接或非目录。')
  }
}

function kind(info: { isFile(): boolean; isDirectory(): boolean }): DirectoryInfo['kind'] {
  return info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'unsupported'
}

export async function snapshot(sftp: SFTPWrapper | null, path: string): Promise<Snapshot | undefined> {
  try {
    if (sftp) {
      const info = await remoteInfo(sftp, path), type = kind(info)
      const revision = [info.mode, info.uid, info.gid]
      if (type === 'file') revision.push(info.size, info.mtime)
      return { kind: type, size: info.size, modified: info.mtime || 0, revision: JSON.stringify(revision) }
    }
    const info = await lstat(path), type = kind(info)
    const revision = [info.dev, info.ino, info.birthtimeMs, info.mode]
    if (type === 'file') revision.push(info.size, info.mtimeMs, info.ctimeMs)
    return { kind: type, size: info.size, modified: Math.floor(info.mtimeMs / 1000), revision: JSON.stringify(revision) }
  } catch (error) {
    if ((error as { code?: string | number }).code === (sftp ? 2 : 'ENOENT')) return undefined
    throw error
  }
}

function display(info?: Snapshot): DirectoryInfo | undefined {
  if (info) return { kind: info.kind, size: info.size, modified: info.modified }
}

async function digest(sftp: SFTPWrapper | null, path: string, expected: Snapshot, check: Check) {
  const file = sftp ? undefined : await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const hash = createHash('sha256')
  let size = 0
  try {
    if (file && !(await file.stat()).isFile()) throw new Error('本地文件已变化。')
    const stream = sftp ? sftp.createReadStream(path, { start: 0, end: expected.size }) : file!.createReadStream({ autoClose: false })
    for await (const chunk of stream) {
      check()
      if ((size += chunk.length) > expected.size) throw new Error('校验时文件已变化。')
      hash.update(chunk)
    }
    check()
    if (size !== expected.size || (await snapshot(sftp, path))?.revision !== expected.revision) throw new Error('校验时文件已变化。')
    return hash.digest('hex')
  } finally { await file?.close() }
}

export async function verifySnapshot(sftp: SFTPWrapper | null, path: string, expected: Snapshot | undefined, check: Check) {
  check()
  const current = await snapshot(sftp, path)
  if (current?.kind !== expected?.kind || current?.revision !== expected?.revision ||
      (expected?.digest && await digest(sftp, path, expected, check) !== expected.digest)) {
    throw new Error('文件或目录已变化，请重新比较。')
  }
}

export async function* directoryNames(sftp: SFTPWrapper | null, path: string, check: Check) {
  if (!sftp) {
    await checkLocalDirectory(path)
    for await (const entry of await opendir(path)) yield entry.name
    return
  }
  // Use the handle form: readdir(path) would first buffer the full directory.
  const handle = await new Promise<Buffer>((resolve, reject) => sftp.opendir(path, (err, value) => err ? reject(err) : resolve(value)))
  try {
    for (let count = 0; count <= maxDirectoryEntries; count++) {
      check()
      const page = await new Promise<{ filename: string }[] | false>((resolve, reject) =>
        sftp.readdir(handle, (err, list) => {
          // ssh2 v1.17 reports SSH_FX_EOF (1) on a handle. Also accept false from compatible clients.
          if ((err as { code?: number })?.code === 1) resolve(false)
          else if (err) reject(err)
          else resolve(list)
        }))
      if (!page) return
      for (const item of page) yield item.filename
    }
    throw new Error('远程目录读取次数超出限制。')
  } finally { await remoteAction(done => sftp.close(handle, done)) }
}

function matches(rule: string, name: string, path: string) {
  const pattern = rule.replace(/\/$/, ''), value = pattern.includes('/') ? path : name
  const star = pattern.indexOf('*')
  return star < 0 ? value === pattern :
    value.length >= pattern.length - 1 && value.startsWith(pattern.slice(0, star)) && value.endsWith(pattern.slice(star + 1))
}

function status(local?: Snapshot, remote?: Snapshot): DirectoryRow['status'] {
  if (!local) return 'remote-only'
  if (!remote) return 'local-only'
  if (local.kind !== remote.kind) return 'conflict'
  if (local.kind === 'file' && local.size === 0 && remote.size === 0) return 'same'
  if (local.digest && local.digest === remote.digest) return 'same'
  if (local.modified && remote.modified && local.modified !== remote.modified) {
    return local.modified > remote.modified ? 'local-newer' : 'remote-newer'
  }
  if (local.size === remote.size && !local.digest) return local.modified && remote.modified ? 'same' : 'uncertain'
  return 'different'
}

function action(state: DirectoryRow['status'], options: DirectoryOptions): DirectoryRow['action'] {
  const upload = options.direction === 'upload'
  if (state === 'local-only' || state === 'remote-only') return (state === 'local-only') === upload ? 'create' : 'skip'
  if (state === 'different' || state === 'local-newer' || state === 'remote-newer') {
    if (options.policy === 'manual' || (options.policy === 'newer' && state === (upload ? 'local-newer' : 'remote-newer'))) return 'overwrite'
  }
  return 'skip'
}

const internal = /^\.postern-[0-9a-f-]{36}\.(part|tmp)$/
const invalid = (info?: Snapshot) => info?.kind === 'unsupported' ||
  (info?.kind === 'file' && (!Number.isSafeInteger(info.size) || info.size < 0))

export async function compareTree(sftp: SFTPWrapper, root: string, remoteRoot: string, options: DirectoryOptions, check: Check) {
  const result: Comparison = { rows: [], entries: new Map(), excluded: 0 }
  let count = 0, pathBytes = 0, verified = 0
  async function walk(parent: string, hasLocal: boolean, hasRemote: boolean, depth: number): Promise<void> {
    check()
    const all = new Map<string, { local?: boolean; remote?: boolean }>(), folded = new Map<string, number>()
    const left = join(root, parent), right = posix.join(remoteRoot, parent)
    async function collect(side: 'local' | 'remote') {
      const local = side === 'local'
      for await (const name of directoryNames(local ? null : sftp, local ? left : right, check)) {
        check()
        if (!validRemoteName(name) || name.length > 255 || /\p{Cc}/u.test(name) || all.get(name)?.[side]) {
          throw new Error('目录包含无效或重复的文件名。')
        }
        if (++count > maxDirectoryEntries || depth > maxDirectoryDepth) {
          throw new Error(`单次比较最多 ${maxDirectoryEntries} 项、${maxDirectoryDepth} 层，请缩小范围。`)
        }
        if (!all.has(name)) {
          const key = name.normalize('NFC').toLowerCase()
          folded.set(key, (folded.get(key) ?? 0) + 1)
        }
        all.set(name, { ...all.get(name), [side]: true })
      }
    }
    if (hasLocal) await collect('local')
    if (hasRemote) await collect('remote')
    for (const name of [...all.keys()].sort()) {
      check()
      const path = parent ? parent + '/' + name : name
      const leftPath = join(left, name), rightPath = posix.join(right, name)
      if (rightPath.length > 4096 || leftPath.length > 32768 || (pathBytes += Buffer.byteLength(path)) > 4 * 1024 * 1024) {
        throw new Error('目录路径过长，请选择更小的子目录。')
      }
      if (internal.test(name) || name.toLowerCase() === trashFolder || downloadParts.has(leftPath) ||
          options.exclude.some(rule => matches(rule, name, path))) {
        result.excluded++
        continue
      }
      if (safeDownloadName(name) !== name || folded.get(name.normalize('NFC').toLowerCase())! > 1) {
        result.rows.push({ path, status: 'unsafe', action: 'skip' })
        continue
      }
      const found = all.get(name)!
      const local = found.local ? await snapshot(null, leftPath) : undefined
      const remote = found.remote ? await snapshot(sftp, rightPath) : undefined
      if ((found.local && !local) || (found.remote && !remote)) throw new Error('目录已变化，请重新比较。')
      result.entries.set(path, { local, remote })
      const localDir = local?.kind === 'folder', remoteDir = remote?.kind === 'folder'
      let state: DirectoryRow['status']
      if (invalid(local) || invalid(remote)) state = 'unsafe'
      else if (options.verify && local?.kind === 'file' && remote?.kind === 'file' && local.size && local.size === remote.size) {
        if (local.size > maxVerifyFile || verified + local.size > maxVerifyTotal) state = 'unverified'
        else {
          verified += local.size
          local.digest = await digest(null, leftPath, local, check)
          remote.digest = await digest(sftp, rightPath, remote, check)
          state = status(local, remote)
        }
      } else state = status(local, remote)
      if (!(localDir && remoteDir)) {
        result.rows.push({ path, status: state, action: action(state, options), local: display(local), remote: display(remote) })
      }
      if ((localDir || remoteDir) && state !== 'conflict' && state !== 'unsafe') {
        await walk(path, localDir, remoteDir, depth + 1)
      }
    }
  }
  await walk('', true, true, 1)
  return result
}
