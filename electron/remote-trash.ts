import { randomUUID } from 'node:crypto'
import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import { z } from 'zod'
import type { RemoteFile } from '../src/shared/api'
import { maxDirectoryEntries } from '../src/shared/directory'
import {
  trashableName, trashDirectory, trashFolder, trashSelection, type RemoteTrashItem, type TrashReview
} from '../src/shared/remote-trash'
import { assertRemoteDirectory, directoryNames } from './directory-scan'
import { remoteAction, remoteInfo } from './sftp-remote'
import type { SSHService } from './ssh'

type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void
type Check = () => Promise<void>
type Stored = { batch: string; file: RemoteFile }
type Review = {
  sessionId: string; directory: string; reviewId: string; owner: number
  selection?: RemoteFile[]; stored: Map<string, Stored>
}
const location = z.strictObject({ sessionId: z.string().min(1).max(100), directory: trashDirectory })
const confirmed = location.extend({ reviewId: z.string().uuid() })
export const batchName = /^(\d{13})-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const listInput = location.extend({ items: trashSelection.optional(), before: z.string().regex(batchName).optional() })
  .refine(input => !(input.items && input.before))
const batchesPerPage = 12
const stale = '连接或目录已变化，请重新打开回收站。'
// A session ID may survive a reconnect, an SFTP channel cannot. Keep one
// pending request or completed review per channel, until consumed or locked.
let reviews = new WeakMap<SFTPWrapper, Review | symbol>()

export function cancelRemoteTrash() {
  reviews = new WeakMap()
}

async function lookup(sftp: SFTPWrapper, path: string) {
  try { return await remoteInfo(sftp, path) }
  catch (error) {
    if ((error as { code?: number }).code === 2) return undefined
    throw error
  }
}

export function privateDirectory(info: Stats, owner: number) {
  return info.isDirectory() && info.uid === owner && (info.mode & 0o7777) === 0o700
}

async function inspect(sftp: SFTPWrapper, directory: string, expectedOwner?: number) {
  await assertRemoteDirectory(sftp, directory)
  const parent = await remoteInfo(sftp, directory)
  // Do not put recoverable data in a directory another user can replace.
  if (!parent.isDirectory() || !Number.isSafeInteger(parent.uid) || (parent.mode & 0o322) !== 0o300) {
    throw new Error('此目录不支持回收站。需要所有者可写且其他用户不可写的目录。')
  }
  if (expectedOwner !== undefined && parent.uid !== expectedOwner) throw new Error(stale)
  const root = directory + '/' + trashFolder
  const existing = await lookup(sftp, root)
  if (existing && !privateDirectory(existing, parent.uid)) {
    throw new Error('回收站路径已被占用，或目录所有者、权限不符合要求。')
  }
  return { root, exists: !!existing, owner: parent.uid }
}

function asFile(name: string, info: Stats): RemoteFile | undefined {
  if (!trashableName(name) || (!info.isFile() && !info.isDirectory()) ||
    !Number.isSafeInteger(info.size) || info.size < 0 || !Number.isSafeInteger(info.mtime)) return
  return { name, size: info.size, modified: info.mtime, mode: info.mode & 0o7777,
    isDirectory: info.isDirectory(), isSymlink: false }
}

async function verify(sftp: SFTPWrapper, directory: string, file: RemoteFile) {
  const info = await lookup(sftp, directory + '/' + file.name)
  const now = info && asFile(file.name, info)
  if (!now || file.isDirectory !== now.isDirectory || file.size !== now.size ||
    file.mode !== now.mode || file.modified !== now.modified) {
    throw new Error('“' + file.name + '”已变化或不支持移动，请刷新后重试。')
  }
}

async function readBatch(sftp: SFTPWrapper, path: string) {
  const list = await new Promise<FileEntryWithStats[]>((resolve, reject) =>
    sftp.readdir(path, (error, entries) => error ? reject(error) : resolve(entries)))
  if (list.length > maxDirectoryEntries) throw new Error('回收站项目过多，请在远程主机上检查。')
  return list.filter(item => item.filename !== '.' && item.filename !== '..')
}

async function browse(sftp: SFTPWrapper, root: string, review: Review, current: () => void, before?: string) {
  const entries: RemoteTrashItem[] = []
  const batches: string[] = []
  let skipped = 0, more = false
  // Keep only the most recent page of batch names, then open those batches.
  // The cursor is a sort key, never a caller-supplied path to read.
  for await (const name of directoryNames(sftp, root, current)) {
    if (!batchName.test(name)) { skipped++; continue }
    if (before && name >= before) continue
    batches.push(name)
    batches.sort().reverse()
    if (batches.length > batchesPerPage) { batches.pop(); more = true }
  }
  for (const filename of batches) {
    const batch = root + '/' + filename
    current()
    const folder = await lookup(sftp, batch)
    if (!folder || !privateDirectory(folder, review.owner)) { skipped++; continue }
    current()
    for (const entry of await readBatch(sftp, batch)) {
      const file = asFile(entry.filename, entry.attrs)
      if (!file) { skipped++; continue }
      if (entries.length >= maxDirectoryEntries) throw new Error('回收站项目过多，请在远程主机上检查。')
      const id = randomUUID()
      review.stored.set(id, { batch, file })
      entries.push({ id, name: file.name, size: file.size, isDirectory: file.isDirectory, movedAt: Number(filename.slice(0, 13)) })
    }
  }
  entries.sort((a, b) => b.movedAt - a.movedAt || a.name.localeCompare(b.name))
  return { entries, skipped, earlier: more ? batches.at(-1) : undefined }
}

async function makePrivate(sftp: SFTPWrapper, path: string, owner: number, check: Check) {
  await check()
  await remoteAction(done => sftp.mkdir(path, { mode: 0o700 }, done)).catch(() => {
    throw new Error('无法创建私有回收站目录，请检查服务器权限和同名项目。')
  })
  if (!privateDirectory(await remoteInfo(sftp, path), owner)) throw new Error('服务器未创建私有回收站目录。')
}

async function discardEmptyBatch(sftp: SFTPWrapper, review: Review, batch: string, check: Check) {
  try {
    await check()
    if (!(await inspect(sftp, review.directory, review.owner)).exists ||
        !privateDirectory(await remoteInfo(sftp, batch), review.owner)) return
    await check()
    // Only remove the app's own empty container. Never recurse or unlink.
    await remoteAction(done => sftp.rmdir(batch, done))
  } catch { /* A nonempty batch, permission change or disconnect leaves it in place. */ }
}

async function move(sftp: SFTPWrapper, review: Review, batch: string, file: RemoteFile, restoring: boolean, check: Check) {
  const { directory, owner } = review
  const { exists } = await inspect(sftp, directory, owner)
  if (!exists || !privateDirectory(await remoteInfo(sftp, batch), owner)) throw new Error(stale)
  const from = restoring ? batch : directory
  const to = (restoring ? directory : batch) + '/' + file.name
  await verify(sftp, from, file)
  if (await lookup(sftp, to)) throw new Error('目标位置已有“' + file.name + '”，已停止移动。')
  await check()
  // Use the non-replacing SFTP v3 operation only. Never retry with POSIX
  // rename, copy/unlink, or the permanent deletion handler.
  await remoteAction(done => sftp.rename(from + '/' + file.name, to, done)).catch(() => {
    throw new Error('无法移动“' + file.name + '”。请检查同名项目、权限和服务器的移动支持。')
  })
}

export function registerRemoteTrash(handle: Register, ssh: Pick<SSHService, 'getSftp'>, unlocked: () => boolean) {
  async function channel(sessionId: string) {
    const scope = reviews
    const sftp = await ssh.getSftp(sessionId)
    const check = async () => {
      if (await ssh.getSftp(sessionId) !== sftp) throw new Error(stale)
      if (scope !== reviews || !unlocked()) throw new Error('应用已锁定，操作已停止。')
    }
    await check()
    return { sftp, check }
  }
  handle('sftp:trash-list', listInput, async ({ sessionId, directory, items, before }) => {
    const { sftp, check } = await channel(sessionId)
    const pending = Symbol()
    reviews.set(sftp, pending)
    const current = () => {
      if (reviews.get(sftp) !== pending || !unlocked()) throw new Error(stale)
    }
    const { root, exists, owner } = await inspect(sftp, directory)
    const review: Review = { sessionId, directory, reviewId: randomUUID(), owner, selection: items, stored: new Map() }
    if (items) {
      for (const file of items) {
        current()
        await verify(sftp, directory, file)
      }
    }
    const result = exists && !items ? await browse(sftp, root, review, current, before) : { entries: [], skipped: 0 }
    await check()
    current()
    reviews.set(sftp, review)
    return { reviewId: review.reviewId, ...result } satisfies TrashReview
  })
  async function consume({ sessionId, directory, reviewId }: z.infer<typeof confirmed>) {
    const { sftp, check } = await channel(sessionId)
    const review = reviews.get(sftp)
    if (!review || typeof review === 'symbol' || review.sessionId !== sessionId ||
        review.directory !== directory || review.reviewId !== reviewId) throw new Error(stale)
    reviews.delete(sftp)
    return { sftp, check, review }
  }
  handle('sftp:trash-move', confirmed, async input => {
    const { sftp, check, review } = await consume(input)
    const { selection, directory, owner } = review
    if (!selection) throw new Error(stale)
    const { root, exists } = await inspect(sftp, directory, owner)
    if (!exists) await makePrivate(sftp, root, owner, check)
    // Keep original names intact, including 255-byte names. No metadata file
    // needs a second write between moving an item and making it recoverable.
    const batch = root + '/' + Date.now() + '-' + randomUUID()
    await makePrivate(sftp, batch, owner, check)
    let moved = 0
    try {
      for (const file of selection) {
        await move(sftp, review, batch, file, false, check)
        moved++
      }
      return moved
    } catch (error) {
      if (!moved) {
        await discardEmptyBatch(sftp, review, batch, check)
        throw error
      }
      throw new Error('已移入 ' + moved + ' 项，其余操作已停止。' + (error instanceof Error ? error.message : '请刷新目录。'))
    }
  })
  handle('sftp:trash-restore', confirmed.extend({ itemId: z.string().uuid() }), async input => {
    const { sftp, check, review } = await consume(input)
    const item = review.stored.get(input.itemId)
    if (!item) throw new Error(stale)
    await move(sftp, review, item.batch, item.file, true, check)
    await discardEmptyBatch(sftp, review, item.batch, check)
  })
}
