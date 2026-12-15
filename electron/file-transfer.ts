import { constants, createWriteStream } from 'node:fs'
import { link, open, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'

export type TransferOptions = {
  signal?: AbortSignal
  total?: number | null
  onProgress?: (transferred: number, total: number) => void
  checkpoint?: () => Promise<void>
  onDiscard?: (discard: () => void) => void
}
export class TransferCancelled extends Error {
  constructor() { super('传输已取消。'); this.name = 'TransferCancelled' }
}

function temporaryPath(target: string): string {
  return join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
}

async function removeTemporary(path: string): Promise<void> {
  try { await unlink(path) } catch { /* The original failure is more useful to the caller. */ }
}

function progressStream(total: number, { onProgress, checkpoint }: TransferOptions): Transform {
  let transferred = 0, last = 0, reported = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const pass = () => {
        transferred += chunk.length
        const now = Date.now()
        if (onProgress && (now - last > 100 || transferred === total)) {
          last = now
          reported = transferred
          onProgress(transferred, total)
        }
        callback(null, chunk)
      }
      if (checkpoint) void checkpoint().then(pass, callback)
      else pass()
    },
    flush(callback) {
      if (reported !== transferred) onProgress?.(transferred, total)
      callback()
    }
  })
}

export async function atomicWriteFile(path: string, data: string | Uint8Array): Promise<void> {
  const temporary = temporaryPath(path)
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await removeTemporary(temporary)
    throw error
  }
}

export function downloadSize(sftp: SFTPWrapper, source: string): Promise<number | null> {
  return new Promise<number | null>(resolve => {
    sftp.stat(source, (error, stats) => {
      const size = stats?.size
      resolve(!error && Number.isSafeInteger(size) && size >= 0 ? size : null)
    })
  }).catch(() => null)
}

export type DownloadStage = { path: string; file: FileHandle; offset: number; verify: () => Promise<void> }

export async function downloadFile(sftp: SFTPWrapper, source: string, target: string, options: TransferOptions & { overwrite?: boolean; stage?: DownloadStage } = {}): Promise<void> {
  const { stage } = options
  const temporary = stage?.path ?? temporaryPath(target)
  const offset = stage?.offset ?? 0
  const total = options.total === undefined ? await downloadSize(sftp, source) : options.total
  try {
    if (offset) options.onProgress?.(offset, total ?? 0)
    const input = sftp.createReadStream(source, { start: offset })
    const output = stage ? stage.file.createWriteStream({ start: offset }) : createWriteStream(temporary, { flags: 'wx', mode: 0o600 })
    const monitor = progressStream(total === null ? 0 : total - offset, {
      ...options, onProgress: count => options.onProgress?.(offset + count, total ?? 0)
    })
    await pipeline(input, monitor, output, { signal: options.signal })
    await options.checkpoint?.()
    if (total !== null && offset + output.bytesWritten !== total) {
      throw new Error(`下载大小不符：预期 ${total} 字节，实际收到 ${offset + output.bytesWritten} 字节。`)
    }
    await stage?.verify()
    options.signal?.throwIfAborted()
    if (options.overwrite === false) {
      // Publish the completed file only if the name is still unused.
      await link(temporary, target)
      await removeTemporary(temporary)
    } else {
      await rename(temporary, target)
    }
  } catch (error) {
    if (!stage) await removeTemporary(temporary)
    if (options.signal?.aborted) throw new TransferCancelled()
    throw error
  }
}

export async function uploadFile(sftp: SFTPWrapper, source: string, target: string, options: TransferOptions = {}): Promise<void> {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new Error('只能上传普通文件。')
    await writeRemoteStream(sftp, target, () => file.createReadStream({ autoClose: false }), { ...options, total: options.total ?? info.size })
  } finally { await file.close() }
}

export async function writeRemoteStream(sftp: SFTPWrapper, target: string, input: () => Readable, options: TransferOptions): Promise<void> {
  const output = sftp.createWriteStream(target, { flags: 'wx', mode: 0o600 })
  let opened = false
  output.once('open', () => { opened = true })
  try {
    let bytes = 0
    const monitor = progressStream(options.total ?? 0, { ...options, onProgress: (count, total) => {
      bytes = count
      options.onProgress?.(count, total)
    } })
    await pipeline(input(), monitor, output, { signal: options.signal })
    await options.checkpoint?.()
    if (options.total != null && bytes !== options.total) throw new Error('传输大小与源文件不符，已停止写入。')
  } catch (error) {
    // An asynchronous exclusive-open failure must never unlink an existing remote file.
    if (opened) {
      await new Promise<void>(resolve => {
        try { sftp.unlink(target, () => resolve()) } catch { resolve() }
      })
    }
    if (options.signal?.aborted) throw new TransferCancelled()
    throw error
  }
}
