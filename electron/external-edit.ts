import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maxTextBytes } from './sftp-remote'

// A fixed .txt extension prevents a remote filename from selecting an executable handler.
export class ExternalEdits {
  private drafts = new Map<string, { sessionId: string; directory: string; timer?: NodeJS.Timeout }>()
  constructor(private launch: (path: string) => Promise<string>) {}
  async start(sessionId: string, text: string, changed?: (id: string) => void) {
    if (Buffer.byteLength(text) > maxTextBytes || text.includes('\0')) throw new Error('仅支持 1 MiB 以内的文本。')
    const directory = await mkdtemp(join(tmpdir(), 'postern-edit-'))
    const path = join(directory, 'draft.txt'),
      id = randomUUID()
    const entry: { sessionId: string; directory: string; timer?: NodeJS.Timeout } = { directory, sessionId }
    this.drafts.set(id, entry)
    try {
      await writeFile(path, text, { flag: 'wx', mode: 0o600 })
      if (changed) {
        // Compare the path rather than watching an inode. Editors often replace files atomically.
        const version = async () => {
          const info = await lstat(path, { bigint: true })
          return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
        }
        let previous = await version()
        const check = async () => {
          const now = await version().catch(() => undefined)
          if (!this.drafts.has(id)) return
          if (now && now !== previous) {
            previous = now
            changed(id)
          }
          entry.timer = setTimeout(check, 500).unref()
        }
        entry.timer = setTimeout(check, 500).unref()
      }
      const error = await this.launch(path)
      if (error) throw new Error(error)
      return id
    } catch (e) {
      await this.close(id)
      throw e
    }
  }
  async read(sessionId: string, id: string) {
    const draft = this.drafts.get(id)
    if (!draft || draft.sessionId !== sessionId) throw new Error('外部草稿已关闭。')
    const file = await open(
      join(draft.directory, 'draft.txt'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      const info = await file.stat()
      if (!info.isFile() || info.nlink !== 1 || info.size > maxTextBytes)
        throw new Error('请使用 1 MiB 以内的普通文件。')
      const buffer = Buffer.alloc(info.size + 1)
      const { bytesRead } = await file.read(buffer)
      if (bytesRead !== info.size) throw new Error('外部草稿仍在写入，请稍后重试。')
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytesRead))
      if (text.includes('\0')) throw new Error('不能导入二进制内容。')
      return text
    } finally {
      await file.close()
    }
  }
  sessionFor(id: string) {
    return this.drafts.get(id)?.sessionId
  }
  async close(id: string) {
    const draft = this.drafts.get(id)
    if (!draft) return
    this.drafts.delete(id)
    clearTimeout(draft.timer)
    await rm(draft.directory, { recursive: true, force: true })
  }
  clear(sessionId?: string) {
    for (const [id, d] of this.drafts) if (!sessionId || sessionId === d.sessionId) void this.close(id).catch(() => {})
  }
}
