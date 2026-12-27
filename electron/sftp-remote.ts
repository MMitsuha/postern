import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { Readable } from 'node:stream'
import type { Callback, SFTPWrapper, Stats } from 'ssh2'
import type { RemoteText } from '../src/shared/api'
import { writeRemoteStream } from './file-transfer'

export const maxTextBytes = 1024 * 1024

let generation = 0
const pending = new Map<string, Promise<void>>()

export function cancelRemoteWrites() { generation++ }

// Capture this before the first await, including SFTP channel acquisition.
export function remoteWriteGuard() {
  const started = generation
  return () => {
    if (started !== generation) throw new Error('应用已锁定或连接已关闭，写入已取消。')
  }
}

type SaveGuard = { endpoint: string; check: () => void; verify: () => Promise<void> }
type Edit = RemoteText | { revision: string; replace: (current: string) => string }

export function remoteAction(action: (callback: Callback) => void): Promise<void> {
  return new Promise((resolve, reject) => action(error => error ? reject(error) : resolve()))
}

export function remoteInfo(sftp: SFTPWrapper, path: string): Promise<Stats> {
  return new Promise((resolve, reject) => sftp.lstat(path, (error, stats) => error ? reject(error) : resolve(stats)))
}

export async function chmod(sftp: SFTPWrapper, path: string, mode: number): Promise<void> {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) throw new Error('权限值必须在 000 到 777 之间。')
  const info = await remoteInfo(sftp, path)
  if (!info.isFile() && !info.isDirectory()) throw new Error('只能修改普通文件和目录的权限。')
  await remoteAction(callback => sftp.chmod(path, mode, callback))
}

// Stage replacements beside the original. Never emulate rename by deleting
// the user's file first, even on servers without OpenSSH POSIX rename.
export async function replaceRemote(sftp: SFTPWrapper, path: string, original: Stats,
  write: (temporary: string) => Promise<void>, verify: () => Promise<void>, publish?: () => void): Promise<void> {
  if (!original.isFile() || (original.mode & 0o7000)) throw new Error('无法安全替换此文件。')
  const temporary = posix.join(posix.dirname(path), '.postern-' + randomUUID() + '.tmp')
  await write(temporary)
  try {
    const staged = await remoteInfo(sftp, temporary)
    if (!staged.isFile()) throw new Error('临时文件已变化，请重新保存。')
    if (staged.uid !== original.uid || staged.gid !== original.gid) {
      await remoteAction(callback => sftp.chown(temporary, original.uid, original.gid, callback))
    }
    await remoteAction(callback => sftp.chmod(temporary, original.mode & 0o777, callback))
    await verify()
    await remoteAction(callback => {
      // The last validity check and dispatch must run in the same turn.
      publish?.()
      try { sftp.ext_openssh_rename(temporary, path, callback) }
      catch { sftp.rename(temporary, path, callback) }
    })
  } catch (error) {
    await remoteAction(callback => sftp.unlink(temporary, callback)).catch(() => {})
    throw error
  }
}

function checkSize(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxTextBytes) throw new Error('仅支持编辑不超过 1 MB 的 UTF-8 文本。')
}

function revision(info: Stats, data: Buffer): string {
  return createHash('sha256').update([info.uid, info.gid, info.mode, ''].join(':')).update(data).digest('hex')
}

async function readText(sftp: SFTPWrapper, path: string, info: Stats, onChunk?: (bytes: number) => void): Promise<RemoteText> {
  if (!info.isFile()) throw new Error('只能编辑普通文件，不能编辑目录或符号链接。')
  checkSize(info.size)
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of sftp.createReadStream(path)) {
    const data = Buffer.from(chunk)
    onChunk?.(data.length)
    bytes += data.length
    checkSize(bytes)
    chunks.push(data)
  }
  if (bytes !== info.size) throw new Error('文件大小发生变化，请重新打开。')
  const data = Buffer.concat(chunks)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) }
  catch { throw new Error('文件不是有效的 UTF-8 文本。') }
  if (text.includes('\0')) throw new Error('不能编辑二进制文件。')
  return { text, revision: revision(info, data) }
}

export async function readRemoteText(sftp: SFTPWrapper, path: string, onChunk?: (bytes: number) => void): Promise<RemoteText> {
  return readText(sftp, path, await remoteInfo(sftp, path), onChunk)
}

export async function saveRemoteText(sftp: SFTPWrapper, path: string, file: Edit,
  beforeReplace?: (current: RemoteText) => void, guard?: SaveGuard): Promise<RemoteText> {
  // Serialize the full read/check/rename cycle. Two tabs may have different
  // host IDs or channels while writing through the same verified route.
  const key = JSON.stringify([guard?.endpoint, posix.normalize(path)])
  const check = guard?.check ?? remoteWriteGuard()
  const previous = pending.get(key)
  let release!: () => void
  const done = new Promise<void>(resolve => { release = resolve })
  pending.set(key, done)
  try {
    await previous
    check()
    return await writeText(sftp, path, file, check, guard?.verify, beforeReplace)
  } finally {
    if (pending.get(key) === done) pending.delete(key)
    release()
  }
}

async function writeText(sftp: SFTPWrapper, path: string, file: Edit, check: () => void,
  verify?: () => Promise<void>, beforeReplace?: (current: RemoteText) => void) {
  await verify?.()
  const info = await remoteInfo(sftp, path)
  const current = await readText(sftp, path, info, check)
  check()
  const stale = '远程文件已被修改，请比较远端后再保存。'
  if (current.revision !== file.revision) throw new Error(stale)
  const draft = 'replace' in file ? file.replace(current.text) : file.text
  // Browser textareas normalize CRLF to LF on the first edit.
  const text = current.text.includes('\r\n') && !current.text.replaceAll('\r\n', '').includes('\n')
    ? draft.replace(/\r?\n/g, '\r\n') : draft
  const data = Buffer.from(text)
  checkSize(data.length)
  if (text.includes('\0') || data.toString() !== text) throw new Error('只能保存有效的 UTF-8 文本。')
  await verify?.()
  check()
  if (current.text === text) return current
  await replaceRemote(sftp, path, info,
    temporary => writeRemoteStream(sftp, temporary, () => Readable.from([data]), { total: data.length }),
    async () => {
      await verify?.()
      if ((await readRemoteText(sftp, path, check)).revision !== current.revision) throw new Error(stale)
      await verify?.()
    }, () => {
      check()
      // Capture only a verified preimage. A local history failure aborts the
      // replacement and replaceRemote removes the staged temporary file.
      beforeReplace?.(current)
      check()
    })
  return { text, revision: revision(info, data) }
}
