import { createReadStream, createWriteStream } from 'node:fs'
import { link, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'

export type TransferOptions = { signal?: AbortSignal; total?: number | null; onProgress?: (transferred: number, total: number) => void }
export class TransferCancelled extends Error {
  constructor() { super('传输已取消。'); this.name = 'TransferCancelled' }
}

function temporaryPath(target: string): string {
  return join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
}

async function removeTemporary(path: string): Promise<void> {
  try { await unlink(path) } catch { /* The original failure is more useful to the caller. */ }
}

function progressStream(total: number, onProgress?: (transferred: number, total: number) => void): Transform {
  let transferred = 0, last = 0, reported = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      transferred += chunk.length
      const now = Date.now()
      if (onProgress && (now - last > 100 || transferred === total)) {
        last = now
        reported = transferred
        onProgress(transferred, total)
      }
      callback(null, chunk)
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

export async function downloadFile(sftp: SFTPWrapper, source: string, target: string, options: TransferOptions & { overwrite?: boolean } = {}): Promise<void> {
  const temporary = temporaryPath(target)
  const total = options.total === undefined ? await downloadSize(sftp, source) : options.total
  try {
    const input = sftp.createReadStream(source)
    const output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 })
    await pipeline(input, progressStream(total ?? 0, options.onProgress), output, { signal: options.signal })
    if (total !== null && output.bytesWritten !== total) {
      throw new Error(`下载大小不符：预期 ${total} 字节，实际收到 ${output.bytesWritten} 字节。`)
    }
    if (options.overwrite === false) {
      // Publish the completed file only if the name is still unused.
      await link(temporary, target)
      await removeTemporary(temporary)
    } else {
      await rename(temporary, target)
    }
  } catch (error) {
    await removeTemporary(temporary)
    if (options.signal?.aborted) throw new TransferCancelled()
    throw error
  }
}

export async function uploadFile(sftp: SFTPWrapper, source: string, target: string, options: TransferOptions = {}): Promise<void> {
  const total = options.total ?? (await stat(source)).size
  const output = sftp.createWriteStream(target, { flags: 'wx', mode: 0o600 })
  let opened = false
  output.once('open', () => { opened = true })
  try {
    await pipeline(createReadStream(source), progressStream(total, options.onProgress), output, { signal: options.signal })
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
