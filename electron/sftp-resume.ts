import {lifetime,type TransferIndex} from './transfer-index'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, unlinkSync, type Stats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SFTPWrapper, Stats as RemoteStats } from 'ssh2'
import { downloadFile, type TransferOptions } from './file-transfer'
import { checkLocalDirectory, downloadParts } from './sftp-local'
import { remoteInfo } from './sftp-remote'

type Part = {
  path: string
  identity: string
  destination: string
  revision: string
  bytes: number
  digest: string
  uncertainTime: boolean
  timer?: NodeJS.Timeout
}

function revision(info: RemoteStats) {
  return JSON.stringify([info.size, info.mtime, info.mode, info.uid, info.gid])
}

function identity(info: Stats) {
  if (!info.isFile() || info.nlink !== 1) throw new Error('本地临时文件已变化。')
  return JSON.stringify([info.dev, info.ino, info.birthtimeMs])
}

function remove(part: Part) {
  downloadParts.delete(part.path)
  try {
    if (identity(lstatSync(part.path)) === part.identity) unlinkSync(part.path)
  } catch { /* Never remove another file that took the same name. */ }
}

async function destination(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile()) throw new Error('本地目标不是普通文件。')
    return JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

async function digest(file: FileHandle, bytes: number, options?: TransferOptions) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  for (let start = 0; start < bytes;) {
    await options?.checkpoint?.()
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, bytes - start), start)
    if (!bytesRead) throw new Error('本地断点已损坏。')
    hash.update(buffer.subarray(0, bytesRead))
    start += bytesRead
  }
  return hash.digest('hex')
}

// SFTP v3 does not expose a server-side checksum. Compare the whole prefix
// when timestamps are uncertain; otherwise check four distributed windows.
async function matches(sftp: SFTPWrapper, source: string, file: FileHandle, part: Part, info: RemoteStats, options: TransferOptions) {
  if (part.revision !== revision(info) || part.bytes !== (await file.stat()).size) return false
  if (part.digest && await digest(file, part.bytes, options) !== part.digest) return false
  const sample = 64 * 1024
  const full = part.bytes <= 1024 * 1024 || part.uncertainTime
  const length = full ? part.bytes : sample
  const starts = full ? [0] : [0, 1, 2, 3].map(n => Math.floor((part.bytes - sample) * n / 3))
  for (const start of starts) {
    let offset = start
    for await (const chunk of sftp.createReadStream(source, { start, end: start + length - 1 })) {
      await options.checkpoint?.()
      if (offset + chunk.length > start + length) return false
      const local = Buffer.allocUnsafe(chunk.length)
      const { bytesRead } = await file.read(local, 0, local.length, offset)
      if (bytesRead !== chunk.length || !local.equals(chunk)) return false
      offset += bytesRead
    }
    if (offset !== start + length) return false
  }
  return true
}

export class DownloadCache {
  private pending = new Map<string, Part>()
  private generation = 0
  constructor(private index?:TransferIndex){
    for(const record of index?.list()??[]){
      if(!record.local)continue
      const {key,path,local,expires}=record
      const part:Part={...local,path,uncertainTime:true,bytes:0,digest:''}
      try{
        const stat=lstatSync(path)
        if(identity(stat)!==part.identity || dirname(path)!==dirname(JSON.parse(key)[2]))throw new Error()
        if(expires<=Date.now()||!stat.size){remove(part);throw new Error()}
        part.bytes=stat.size
        downloadParts.add(path)
        this.pending.set(key,part)
        part.timer=setTimeout(()=>this.discard(key),expires-Date.now()).unref()
      }catch{index?.drop(key,path)}
    }
  }
  private remember(key:string,part:Part){
    const {identity,destination,revision,path}=part
    this.index?.put({key,path,expires:Date.now()+lifetime,local:{identity,destination,revision}})
  }

  private take(key: string) {
    const part = this.pending.get(key)
    if (part) {
      clearTimeout(part.timer)
      this.pending.delete(key)
    }
    return part
  }

  private discard(key: string) {
    const part = this.take(key)
    if (part) {this.index?.drop(key,part.path);remove(part)}
  }

  clear() {
    this.generation++
    for (const key of this.pending.keys()) this.discard(key)
  }

  async download(scope: string, sftp: SFTPWrapper, source: string, target: string, overwrite: boolean, options: TransferOptions,
    beforePublish?: () => Promise<void>) {
    const generation = this.generation
    const key = JSON.stringify([scope, source, target])
    const info = await remoteInfo(sftp, source)
    if (!info.isFile() || info.size !== options.total) throw new Error('远程文件已变化。')
    await checkLocalDirectory(dirname(target))
    const original = await destination(target)
    const old = this.take(key)
    let file: FileHandle | undefined, part: Part | undefined
    if (old) {
      try {
        if (old.destination !== original) throw new Error('本地目标已变化，未覆盖。')
        if (identity(await lstat(old.path)) !== old.identity) throw new Error('本地断点已变化。')
        file = await open(old.path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        if (identity(await file.stat()) !== old.identity) throw new Error('本地断点已变化。')
        if (old.bytes < info.size && await matches(sftp, source, file, old, info, options)) part = old
      } finally {
        if (!part) { await file?.close(); this.index?.drop(key,old.path); remove(old) }
      }
    }
    if (!part || !file) {
      const path = join(dirname(target), '.postern-' + randomUUID() + '.part')
      file = await open(path, 'wx+', 0o600)
      const uncertainTime = !info.mtime || Number(info.mtime) * 1000 >= Date.now() - 2000
      part = { path, identity: identity(await file.stat()), revision: revision(info), destination: original, bytes: 0, digest: '', uncertainTime }
      downloadParts.add(path)
    }
    const active = part
    this.remember(key,active)
    try {
      await downloadFile(sftp, source, target, {
        ...options, overwrite,
        stage: { path: active.path, file, offset: active.bytes, verify: async () => {
          await beforePublish?.()
          if (revision(await remoteInfo(sftp, source)) !== active.revision) throw new Error('远程文件已变化，下载未保存。')
          await checkLocalDirectory(dirname(target))
          const local = await lstat(active.path)
          if (identity(local) !== active.identity || local.size !== info.size || await destination(target) !== original) {
            throw new Error('本地文件已变化，下载未保存。')
          }
        } }
      })
      this.index?.drop(key,active.path)
      downloadParts.delete(active.path)
    } catch (error) {
      await file.close()
      let retained = false
      const resumable = () => generation === this.generation && (!options.signal?.aborted || options.signal.reason === 'disconnected')
      try {
        if (resumable()) {
          const local = await lstat(active.path)
          if (identity(local) === active.identity && local.size > 0 && local.size < info.size) {
            const handle = await open(active.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
            try {
              if (identity(await handle.stat()) !== active.identity) throw new Error('本地断点已变化。')
              active.digest = await digest(handle, local.size)
            } finally { await handle.close() }
            if (!resumable()) throw error
            active.bytes = local.size
            this.discard(key)
            if (this.pending.size >= 10) this.discard(this.pending.keys().next().value!)
            const discard = () => { if (this.pending.get(key) === active) this.discard(key) }
            this.remember(key,active)
            active.timer = setTimeout(discard, this.index?lifetime:30 * 60 * 1000).unref()
            this.pending.set(key, active)
            options.onDiscard?.(discard)
            retained = true
          }
        }
      } catch { /* A checkpoint is optional; report the original transfer failure. */ }
      if (!retained) {this.index?.drop(key,active.path);remove(active)}
      throw error
    } finally { await file.close() }
  }
}
