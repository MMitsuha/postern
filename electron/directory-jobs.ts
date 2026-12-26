import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { directoryJobSchema, type DirectoryJob, type DirectoryOptions, type DirectoryPair } from '../src/shared/directory'
import { protect, reveal } from './private-files'

export function directoryScope(host: { id: string; username: string; identityId: string; proxyJumpId?: string }, endpoint: string) {
  // transferScope includes the live route, login, proxy and host key for every hop.
  return createHash('sha256').update(JSON.stringify([host.id, host.username, host.identityId, host.proxyJumpId, endpoint])).digest('hex')
}

const label = 'directory-jobs/v1'
const records = z.array(directoryJobSchema).max(128)

// Read on demand so that a locked or damaged store never prevents ordinary SFTP use.
// Mutations are short, synchronous read/replace operations shared by every window.
export class DirectoryJobs {
  constructor(private path: string, private key?: Buffer) {}

  private read(): DirectoryJob[] {
    if (!this.key) throw new Error('保存传输任务需要系统密钥库，请先解锁。')
    try {
      const data = reveal(this.key, label, readFileSync(this.path, 'utf8'))
      return records.parse(JSON.parse(data))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('无法读取本机的传输任务，原有记录已保留。')
    }
  }

  private write(jobs: DirectoryJob[]) {
    if (jobs.length > 128) throw new Error('本机最多保存 128 个传输任务。')
    const temporary = this.path + '.' + randomUUID() + '.tmp'
    writeFileSync(temporary, protect(this.key!, label, JSON.stringify(jobs)), { flag: 'wx', mode: 0o600, flush: true })
    try { renameSync(temporary, this.path) }
    catch (error) { try { unlinkSync(temporary) } catch { /* preserve write error */ } throw error }
  }

  list(scope: string) { return this.read().filter(job => job.pair.scope === scope) }

  save(name: string, pair: DirectoryPair, options: DirectoryOptions, id?: string) {
    const all = this.read()
    const next = directoryJobSchema.parse({ id: id ?? randomUUID(), name, pair, options })
    const index = all.findIndex(job => job.id === id && job.pair.scope === pair.scope)
    if (id && index < 0) throw new Error('任务已移除或连接已变化。')
    if (all.some(job => job.name === next.name && job.pair.scope === pair.scope && job.id !== id)) {
      throw new Error('已有同名任务，请换一个名称。')
    }
    if (index < 0) all.push(next)
    else all[index] = next
    this.write(all)
    return next
  }

  remove(scope: string, id: string) {
    const all = this.read()
    const selected = all.findIndex(job => job.pair.scope === scope && job.id === id)
    if (selected < 0) throw new Error('任务已移除或连接已变化。')
    all.splice(selected, 1)
    this.write(all)
  }
}
