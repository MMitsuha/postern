import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { maxHistoryMiB, maxVersionsPerFile, type FileHistoryState } from '../src/shared/file-history'
import { protect, reveal } from './private-files'

const label = 'file-history/v1'
const maxFiles = 256, maxVersions = 512
const indexSchema = z.object({
  enabled: z.array(z.string().length(64)).max(maxFiles),
  versions: z.array(z.object({
    file: z.string().length(64), id: z.string().uuid(), savedAt: z.number().int(), bytes: z.number().int().nonnegative()
  })).max(maxVersions)
})
type Index = z.infer<typeof indexSchema>

function identity(scope: string, path: string) {
  return createHash('sha256').update(JSON.stringify([scope, path])).digest('hex')
}

function describe(index: Index, file: string): FileHistoryState {
  return {
    enabled: index.enabled.includes(file),
    versions: index.versions.filter(item => item.file === file).map(({ id, savedAt, bytes }) => ({ id, savedAt, bytes }))
  }
}

// One small encrypted index is atomically replaced in the main process. Version
// bodies are independently authenticated, so listing never decrypts file text.
export class FileHistory {
  constructor(private folder: string, private key?: Buffer) {}

  private master() {
    if (!this.key) throw new Error('本机历史需要系统密钥库，请先解锁。')
    return this.key
  }

  private load(): Index {
    try {
      const encoded = readFileSync(join(this.folder, 'index.bin'), 'utf8')
      return indexSchema.parse(JSON.parse(reveal(this.master(), label, encoded)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: [], versions: [] }
      throw new Error('无法读取本机历史，请检查密钥库和本机存储。原有记录已保留。')
    }
  }

  private commit(index: Index) {
    const temporary = join(this.folder, randomUUID() + '.tmp')
    try {
      const data = protect(this.master(), label, JSON.stringify(index))
      mkdirSync(this.folder, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temporary, join(this.folder, 'index.bin'))
    } catch {
      try { unlinkSync(temporary) } catch { /* no temporary file */ }
      throw new Error('无法写入本机历史，请检查可用空间和目录权限。')
    }
    // Reclaim evicted versions and interrupted writes only after the new
    // index is durable. A failed cleanup can be retried at the next change.
    const keep = new Set(index.versions.map(version => version.id + '.bin'))
    let names: string[]
    try { names = readdirSync(this.folder) } catch { return }
    for (const name of names) {
      if (/^[a-f0-9-]{36}\.(bin|tmp)$/.test(name) && !keep.has(name)) {
        try { unlinkSync(join(this.folder, name)) } catch { /* retry later */ }
      }
    }
  }

  list(scope: string, path: string) {
    this.master()
    return describe(this.load(), identity(scope, path))
  }

  setEnabled(scope: string, path: string, enabled: boolean) {
    this.master()
    const file = identity(scope, path), index = this.load()
    index.enabled = index.enabled.filter(id => id !== file)
    if (enabled) {
      if (index.enabled.length >= maxFiles) throw new Error('本机最多为 ' + maxFiles + ' 个文件启用历史。')
      index.enabled.push(file)
    }
    this.commit(index)
    return describe(index, file)
  }

  clear(scope: string, path: string) {
    this.master()
    const file = identity(scope, path), index = this.load()
    index.versions = index.versions.filter(version => version.file !== file)
    this.commit(index)
    return describe(index, file)
  }

  read(scope: string, path: string, id: string) {
    const file = identity(scope, path)
    if (!this.load().versions.some(version => version.id === id && version.file === file)) {
      throw new Error('该版本已移除，或当前主机、身份、文件路径与记录不符。')
    }
    try {
      return reveal(this.master(), [label, file, id].join('/'), readFileSync(join(this.folder, id + '.bin'), 'utf8'))
    } catch { throw new Error('无法读取此版本，请检查密钥库和本机存储。') }
  }

  capture(scope: string, path: string, text: string) {
    const file = identity(scope, path), index = this.load()
    if (!index.enabled.includes(file)) return
    const id = randomUUID(), bytes = Buffer.byteLength(text)
    index.versions.unshift({ id, file, bytes, savedAt: Date.now() })
    let count = 0, total = 0
    index.versions = index.versions.filter(version => {
      if (version.file === file && ++count > maxVersionsPerFile) return false
      total += version.bytes
      return total <= maxHistoryMiB * 1024 ** 2
    }).slice(0, maxVersions)
    const destination = join(this.folder, id + '.bin')
    try {
      const data = protect(this.master(), [label, file, id].join('/'), text)
      writeFileSync(destination, data, { flag: 'wx', mode: 0o600, flush: true })
      this.commit(index)
    } catch {
      try { unlinkSync(destination) } catch { /* no version written */ }
      throw new Error('无法保留本机历史，本次保存已停止。请检查可用空间和目录权限。')
    }
  }
}
