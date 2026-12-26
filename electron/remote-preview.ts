import type { SFTPWrapper, Stats } from 'ssh2'
import { z } from 'zod'
import { previewChunkBytes, type PreviewChunk } from '../src/shared/remote-preview'
import type { SSHService } from './ssh'
import { remoteAction, remoteInfo } from './sftp-remote'

const input = z.strictObject({
  sessionId: z.string().min(1).max(100),
  path: z.string().max(4096).refine(value => value.startsWith('/') && !value.includes('\0')),
  offset: z.union([z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), z.literal('tail')])
})
type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void

export function registerRemotePreview(handle: Register, ssh: Pick<SSHService, 'getSftp'>) {
  handle('sftp:read-chunk', input, async ({ sessionId, path, offset }) =>
    readRemoteChunk(await ssh.getSftp(sessionId), path, offset))
}

function checkFile(stats: Stats) {
  if (!stats.isFile()) throw new Error('只能预览普通文件，不能预览目录或符号链接。')
  if (!Number.isSafeInteger(stats.size) || stats.size < 0) throw new Error('无法确定远程文件大小。')
}

export async function readRemoteChunk(sftp: SFTPWrapper, path: string, offset: number | 'tail'): Promise<PreviewChunk> {
  if (offset !== 'tail' && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error('字节偏移量无效。')
  checkFile(await remoteInfo(sftp, path))
  const handle = await new Promise<Buffer>((resolve, reject) =>
    sftp.open(path, 'r', (error, value) => error ? reject(error) : resolve(value)))
  try {
    // A log can rotate between lstat and open. Use the size of this handle.
    const stats = await new Promise<Stats>((resolve, reject) =>
      sftp.fstat(handle, (error, value) => error ? reject(error) : resolve(value)))
    checkFile(stats)
    const size = stats.size
    const requested = offset === 'tail' || offset >= size ? Math.max(0, size - previewChunkBytes) : offset
    // A byte jump can land on any of the three continuation bytes of a UTF-8 character.
    const base = Math.max(0, requested - 3)
    const data = Buffer.alloc(requested - base + Math.min(previewChunkBytes, size - requested))
    for (let filled = 0; filled < data.length;) {
      const length = data.length - filled
      const bytes = await new Promise<number>((resolve, reject) =>
        sftp.read(handle, data, filled, length, base + filled, (error, count) => error ? reject(error) : resolve(count)))
      if (!Number.isInteger(bytes) || bytes <= 0 || bytes > length) throw new Error('读取时文件已变化，请重试。')
      filled += bytes
    }
    let first = requested - base
    while (first > 0 && (data[first] & 0xc0) === 0x80) first--
    // Leave an unfinished final character for the next page or a later log append.
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(first), { stream: true }) }
    catch { throw new Error('只能预览有效的 UTF-8 文本。') }
    if (text.includes('\0')) throw new Error('无法预览二进制文件。')
    const start = base + first, end = start + Buffer.byteLength(text)
    const incomplete = base + data.length === size && end < size
    return { start, end, size, text, incomplete }
  } finally {
    await remoteAction(callback => sftp.close(handle, callback))
  }
}
