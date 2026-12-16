import { basename, dirname, join } from 'node:path'
import { logName } from './archive'
import { protect } from './private-files'
import { createWriteStream, type WriteStream } from 'node:fs'

type Protection = { key: Buffer; limit: number; cleanup: () => void }
type Entry = { stream: WriteStream; path: string; protection?: Protection; index: number; size: number; header: string }

export class SessionLogs {
  private entries = new Map<string, Entry>()
  paths() {
    return new Set([...this.entries.values()].map((entry) => entry.path))
  }
  async start(sessionId: string, path: string, header: string, protection?: Protection): Promise<string> {
    if (this.entries.has(sessionId)) throw new Error('此会话已经在记录日志。')
    return new Promise((resolve, reject) => {
      const stream = createWriteStream(path, { flags: protection ? 'wx' : 'w', mode: 0o600 })
      const fail = (error: Error) => {
        this.entries.delete(sessionId)
        reject(error)
      }
      stream.once('error', fail)
      stream.once('open', () => {
        stream.off('error', fail)
        stream.on('error', () => this.stop(sessionId))
        this.entries.set(sessionId, { stream, path, protection, index: 0, size: 0, header })
        this.write(
          sessionId,
          `# Postern session log\r\n# ${header}\r\n# 此文件可能包含终端内容与敏感信息，请妥善保管。\r\n\r\n`
        )
        resolve(path)
      })
    })
  }
  write(sessionId: string, data: string): void {
    const entry = this.entries.get(sessionId)
    if (!entry) return
    const p = entry.protection
    if (!p) {
      entry.stream.write(data)
      return
    }
    if (entry.size >= p.limit) {
      const old = entry.stream
      entry.path = join(dirname(entry.path), logName())
      entry.stream = createWriteStream(entry.path, { flags: 'wx', mode: 0o600 })
      entry.stream.on('error', () => {
        if (this.entries.get(sessionId) === entry) this.entries.delete(sessionId)
      })
      entry.index = 0
      entry.size = 0
      old.end(p.cleanup)
      this.write(sessionId, '# Postern session log\r\n# ' + entry.header + '\r\n')
    }
    const encrypted = protect(p.key, 'archive/' + basename(entry.path) + '/' + entry.index++, data) + '\n'
    entry.size += encrypted.length
    entry.stream.write(encrypted)
  }
  path(sessionId: string): string | null {
    return this.entries.get(sessionId)?.path ?? null
  }
  async stop(sessionId: string): Promise<string | null> {
    const entry = this.entries.get(sessionId)
    if (!entry) return null
    this.entries.delete(sessionId)
    await new Promise<void>((resolve) => entry.stream.end(() => resolve()))
    entry.protection?.cleanup()
    return entry.path
  }
  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)))
  }
}
