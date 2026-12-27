import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maxTextBytes } from './sftp-remote'

type Draft = {
  sessionId: string
  owner?: object
  directory: string
  timer?: NodeJS.Timeout
  snapshot?: Promise<string>
}

// A fixed .txt extension prevents a remote filename from selecting an executable handler.
export class ExternalEdits {
  private drafts = new Map<string, Draft>()
  private generation = 0
  constructor(private launch: (path: string) => Promise<string>) {}
  async start(sessionId: string, text: string, changed?: (id: string) => void, owner?: object) {
    if (Buffer.byteLength(text) > maxTextBytes || text.includes('\0')) throw new Error('仅支持 1 MiB 以内的文本。')
    const generation = this.generation
    const directory = await mkdtemp(join(tmpdir(), 'postern-edit-'))
    const path = join(directory, 'draft.txt'),
      id = randomUUID()
    const entry: Draft = { directory, sessionId, owner }
    const current = () => generation === this.generation && this.drafts.get(id) === entry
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
          if (!current()) return
          if (now && now !== previous) {
            previous = now
            changed(id)
          }
          entry.timer = setTimeout(check, 500).unref()
        }
        entry.timer = setTimeout(check, 500).unref()
      }
      if (!current()) throw new Error('外部编辑已取消。')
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
    if (draft.snapshot) return draft.snapshot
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
  // IPC reads are disabled while locked. Capture the latest validated text in
  // memory before deleting the plaintext file, even between watcher ticks.
  async lock() {
    this.generation++
    await Promise.all([...this.drafts].map(async ([id, draft]) => {
      clearTimeout(draft.timer)
      if (draft.snapshot) return
      draft.snapshot = this.read(draft.sessionId, id)
      // An editor may be midway through an atomic replacement or UTF-8 write.
      // Keep the private copy for retry instead of deleting the only saved text.
      try { await draft.snapshot } catch { draft.snapshot = undefined; return }
      await rm(draft.directory, { recursive: true, force: true }).catch(() => {})
    }))
  }
  sessionFor(id: string) {
    return this.drafts.get(id)?.sessionId
  }
  belongsTo(id: string, owner: object) {
    return this.drafts.get(id)?.owner === owner
  }
  clearOwner(owner: object) {
    for (const [id, entry] of this.drafts) {
      if (entry.owner === owner) void this.close(id).catch(() => {})
    }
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
