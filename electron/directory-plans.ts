import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { LocalLocation, UploadResult } from '../src/shared/api'
import {
  directoryPairSchema, type DirectoryReview, type DirectoryRow, type DirectoryScan, type DirectoryTransfer
} from '../src/shared/directory'
import { assertRemoteDirectory, compareTree, snapshot, verifySnapshot, type Comparison } from './directory-scan'
import { TransferCancelled } from './file-transfer'
import { folderIdentity, type LocalFolders } from './sftp-local'
import { remoteAction } from './sftp-remote'
import { transferReviewedFile } from './sftp-transfer'
import type { Transfers } from './transfers'

export async function makeDirectoryPair(folders: LocalFolders, sftp: SFTPWrapper, local: LocalLocation, remote: string, scope: string) {
  await assertRemoteDirectory(sftp, remote)
  const root = await folders.directory(sftp, local)
  return directoryPairSchema.parse({ local: basename(root) || '根目录', identity: await folderIdentity(root), remote, scope })
}

type Plan = Comparison & {
  id: string; expires: number; root: string; identity: string; input: DirectoryScan
}

function parents(path: string) {
  const paths: string[] = []
  for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) paths.push(path.slice(0, end))
  return paths
}

function validate(plan: Plan, { rows, overwrite }: DirectoryTransfer) {
  const selected = new Set(rows), paths = new Set<string>()
  const destination = plan.input.options.direction === 'upload' ? 'remote' : 'local'
  if (!rows.length || selected.size !== rows.length) throw new Error('请选择需要传输的项目。')
  // Review order is always parent first, regardless of checkbox click order.
  const items = plan.rows.filter((_row, i) => selected.has(i))
  if (items.length !== selected.size) throw new Error('所选项目不在清单中。')
  for (const row of items) {
    if (row.action === 'skip') throw new Error('不能传输已跳过的项目。')
    if (row.action === 'overwrite' && !overwrite) throw new Error('请先确认覆盖所选文件。')
    for (const parent of parents(row.path)) {
      if (!plan.entries.get(parent)?.[destination] && !paths.has(parent)) throw new Error('请同时勾选需要创建的上级目录。')
    }
    paths.add(row.path)
  }
  return items
}

// Keep only the reviewed path and its ancestors in retry closures, never the whole tree.
function reviewedStep(folders: LocalFolders, transfers: Transfers, sftp: SFTPWrapper, endpoint: string, plan: Plan, row: DirectoryRow) {
  const { root, identity, input: { sessionId, remote, local, options } } = plan
  const entry = plan.entries.get(row.path)!
  const ancestors = parents(row.path).map(path => ({ path, entry: plan.entries.get(path)! }))
  const upload = options.direction === 'upload'
  const source = upload ? entry.local! : entry.remote!
  const left = join(root, row.path), right = posix.join(remote, row.path)
  const target = upload ? right : left

  async function verify(signal?: AbortSignal) {
    const check = () => signal?.throwIfAborted()
    check()
    if (await folders.directory(sftp, local) !== root || await folderIdentity(root) !== identity) {
      throw new Error('本地目录已变化，请重新比较。')
    }
    await assertRemoteDirectory(sftp, remote)
    for (const ancestor of ancestors) {
      if (!ancestor.entry.local || !ancestor.entry.remote) throw new Error('上级目录尚未创建。')
      await verifySnapshot(null, join(root, ancestor.path), ancestor.entry.local, check)
      await verifySnapshot(sftp, posix.join(remote, ancestor.path), ancestor.entry.remote, check)
    }
    await verifySnapshot(null, left, entry.local, check)
    await verifySnapshot(sftp, right, entry.remote, check)
    check()
  }

  if (source.kind === 'folder') {
    return transfers.run(options.direction, sessionId, row.path, 0, async progress => {
      await progress.checkpoint?.()
      await verify(progress.signal)
      if (upload) await remoteAction(done => sftp.mkdir(target, { mode: 0o700 }, done))
      else await mkdir(target, { mode: 0o700 })
      const created = await snapshot(upload ? sftp : null, target)
      if (created?.kind !== 'folder') throw new Error('目标目录已变化，请重新比较。')
      entry[upload ? 'remote' : 'local'] = created
    })
  }

  return transferReviewedFile(transfers, sessionId,
    upload ? { direction: 'upload', from: null, to: sftp, endpoint } : { direction: 'download', from: sftp, to: null, endpoint },
    { name: row.path, source: upload ? left : right, target, bytes: source.size, overwrite: row.action === 'overwrite' }, verify)
}

type Scan = { scanId: string; plan?: Plan; interrupt?: (reason: string) => void }
export class DirectoryPlans {
  private scans = new WeakMap<SFTPWrapper, Scan>()
  constructor(private folders: LocalFolders, private transfers: Transfers) {}

  cancel(sftp: SFTPWrapper, scanId: string) {
    const active = this.scans.get(sftp)
    if (active?.scanId !== scanId) return
    this.scans.delete(sftp)
    active.interrupt?.('比较已取消。')
  }

  async compare(sftp: SFTPWrapper, input: DirectoryScan): Promise<DirectoryReview> {
    const active: Scan = { scanId: input.scanId }
    this.scans.get(sftp)?.interrupt?.('比较已取消。')
    this.scans.set(sftp, active)
    // Release the IPC call even if a remote operation is stalled. A late
    // reply may close its handle, but it can never publish a stale review.
    const interrupted = new Promise<never>((_, reject) => {
      active.interrupt = message => reject(new Error(message))
    })
    const timeout = setTimeout(() => active.interrupt?.('比较超时，请缩小范围。'), 5 * 60 * 1000)
    const check = () => {
      if (this.scans.get(sftp) !== active) throw new Error('比较已取消。')
    }
    const read = async () => {
      const root = await this.folders.directory(sftp, input.local)
      check()
      const identity = await folderIdentity(root)
      await assertRemoteDirectory(sftp, input.remote)
      const comparison = await compareTree(sftp, root, input.remote, input.options, check)
      check()
      if (await this.folders.directory(sftp, input.local) !== root || identity !== await folderIdentity(root)) {
        throw new Error('本地目录已变化，请重新比较。')
      }
      return { ...comparison, root, identity }
    }
    try {
      const comparison = await Promise.race([read(), interrupted])
      check()
      const id = randomUUID()
      active.plan = { ...comparison, id, input, expires: Date.now() + 10 * 60 * 1000 }
      return { id, rows: comparison.rows, excluded: comparison.excluded }
    } catch (error) {
      if (this.scans.get(sftp) === active) this.scans.delete(sftp)
      throw error
    } finally {
      clearTimeout(timeout)
      active.interrupt = undefined
    }
  }

  async transfer(sftp: SFTPWrapper, endpoint: string, input: DirectoryTransfer): Promise<UploadResult> {
    const plan = this.scans.get(sftp)?.plan
    if (!plan || plan.id !== input.id || plan.input.sessionId !== input.sessionId || plan.expires < Date.now()) {
      throw new Error('清单已失效，请重新比较。')
    }
    const items = validate(plan, input)
    this.scans.delete(sftp)
    await this.folders.directory(sftp, plan.input.local)
    const result: UploadResult = { names: [], failed: [], cancelled: false }
    for (const item of items) {
      try {
        await reviewedStep(this.folders, this.transfers, sftp, endpoint, plan, item)
        result.names.push(item.path)
      } catch (error) {
        if (error instanceof TransferCancelled) { result.cancelled = true; break }
        result.failed.push({ name: item.path, error: error instanceof Error ? error.message : String(error) })
        // Stop before submitting dependent or stale work, keeping this item retryable in the queue.
        break
      }
    }
    return result
  }
}
