import { lifetime, type TransferIndex } from './transfer-index'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'
import { remoteAction, remoteInfo } from './sftp-remote'
import { TransferCancelled, type TransferOptions } from './file-transfer'

type Part = { path: string; expires: number; cleanup: () => void }

async function matches(file: FileHandle, sftp: SFTPWrapper, path: string, size: number, options: TransferOptions) {
  if (!size) return true
  const local = createHash('sha256'),
    remote = createHash('sha256')
  for await (const data of file.createReadStream({ start: 0, end: size - 1, autoClose: false })) {
    await options.checkpoint?.()
    local.update(data)
  }
  let bytes = 0
  for await (const data of sftp.createReadStream(path, { start: 0, end: size - 1 })) {
    await options.checkpoint?.()
    bytes += data.length
    if (bytes > size) return false
    remote.update(data)
  }
  return bytes === size && local.digest('hex') === remote.digest('hex')
}

export class UploadCache {
  private parts = new Map<string, Part>()
  constructor(private index?: TransferIndex) {
    for (const { key, local, path, expires } of index?.list() ?? []) {
      if (local) continue
      if (expires <= Date.now() || posix.dirname(path) !== posix.dirname(JSON.parse(key)[2])) {
        index?.drop(key, path)
        continue
      }
      this.parts.set(key, { path, expires, cleanup: () => {} })
    }
  }
  private forget(key: string) {
    const part = this.parts.get(key)
    this.parts.delete(key)
    if (part) this.index?.drop(key, part.path)
    part?.cleanup()
  }
  clear() {
    for (const key of this.parts.keys()) this.forget(key)
  }
  async upload(
    scope: string,
    sftp: SFTPWrapper,
    source: string,
    destination: string,
    publish: string,
    options: TransferOptions,
    beforePublish?: () => Promise<void>
  ) {
    const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size !== options.total) throw new Error('本地源文件已变化。')
      const key = JSON.stringify([scope, source, destination, info.dev, info.ino, info.size, info.mtimeMs])
      for (const [name, part] of this.parts) if (part.expires < Date.now()) this.forget(name)
      const prior = this.parts.get(key)
      this.parts.delete(key)
      let path = prior?.path ?? '',
        offset = 0,
        owned = false
      const remove = (p: string) => void remoteAction((cb) => sftp.unlink(p, cb)).catch(() => {})
      if (prior) {
        const remote = await remoteInfo(sftp, path).catch((e) => {
          if (e.code !== 2) throw e
          return null
        })
        if (
          remote?.isFile() &&
          remote.size > 0 &&
          remote.size <= info.size &&
          (await matches(file, sftp, path, remote.size, options))
        ) {
          offset = remote.size
          owned = true
        } else if (remote?.isFile()) remove(path)
      }
      if (!offset) path = posix.join(posix.dirname(destination), '.postern-' + randomUUID() + '.part')
      let discarded = false
      options.onDiscard?.(() => {
        discarded = true
        if (this.parts.get(key)?.path === path) this.forget(key)
      })
      try {
        let done = offset
        options.onProgress?.(offset, info.size)
        if (offset < info.size) {
          const output = sftp.createWriteStream(path, { flags: offset ? 'r+' : 'wx', start: offset, mode: 0o600 })
          output.once('open', () => {
            owned = true
            this.index?.put({ key, path, expires: Date.now() + lifetime })
          })
          const monitor = new Transform({
            transform(chunk: Buffer, _, cb) {
              Promise.resolve(options.checkpoint?.()).then(() => {
                done += chunk.length
                options.onProgress?.(done, info.size)
                cb(null, chunk)
              }, cb)
            }
          })
          await pipeline(file.createReadStream({ start: offset, autoClose: false }), monitor, output, {
            signal: options.signal
          })
        }
        await options.checkpoint?.()
        const final = await file.stat(),
          staged = await remoteInfo(sftp, path)
        if (
          done !== info.size ||
          final.size !== info.size ||
          final.mtimeMs !== info.mtimeMs ||
          !staged.isFile() ||
          staged.size !== info.size
        )
          throw new Error('上传过程中源文件或临时文件发生变化。')
        await beforePublish?.()
        options.signal?.throwIfAborted()
        await remoteAction((cb) => sftp.rename(path, publish, cb))
        this.index?.drop(key, path)
      } catch (error) {
        if (owned) {
          if (discarded || options.signal?.reason === 'cancelled') {
            this.index?.drop(key, path)
            remove(path)
          } else {
            this.forget(key)
            if (this.parts.size >= 10) this.forget(this.parts.keys().next().value!)
            const expires = Date.now() + (this.index ? lifetime : 1800000)
            this.index?.put({ key, path, expires })
            this.parts.set(key, { path, expires, cleanup: () => remove(path) })
          }
        }
        if (options.signal?.aborted) throw new TransferCancelled()
        throw error
      }
    } finally {
      await file.close()
    }
  }
}
