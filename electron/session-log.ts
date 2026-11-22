import { createWriteStream, type WriteStream } from 'node:fs'

type Entry = { stream: WriteStream; path: string }

export class SessionLogs {
  private entries = new Map<string, Entry>()
  async start(sessionId: string, path: string, header: string): Promise<string> {
    if (this.entries.has(sessionId)) throw new Error('此会话已经在记录日志。')
    return new Promise((resolve, reject) => {
      const stream = createWriteStream(path, { flags: 'w', mode: 0o600 })
      const fail = (error: Error) => { this.entries.delete(sessionId); reject(error) }
      stream.once('error', fail)
      stream.once('open', () => {
        stream.off('error', fail)
        stream.on('error', () => this.stop(sessionId))
        this.entries.set(sessionId, { stream, path })
        stream.write(`# Postern session log\r\n# ${header}\r\n# 此文件可能包含终端内容与敏感信息，请妥善保管。\r\n\r\n`)
        resolve(path)
      })
    })
  }
  write(sessionId: string, data: string): void {
    this.entries.get(sessionId)?.stream.write(data)
  }
  path(sessionId: string): string | null { return this.entries.get(sessionId)?.path ?? null }
  async stop(sessionId: string): Promise<string | null> {
    const entry = this.entries.get(sessionId)
    if (!entry) return null
    this.entries.delete(sessionId)
    await new Promise<void>(resolve => entry.stream.end(() => resolve()))
    return entry.path
  }
  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map(id => this.stop(id)))
  }
}
