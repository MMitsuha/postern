import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { protect, reveal } from './private-files'
import { z } from 'zod'

const record = z.object({
  key: z.string(),
  path: z.string().regex(/\.postern-[a-f0-9-]{36}\.part$/),
  expires: z.number(),
  local: z.object({ identity: z.string(), destination: z.string(), revision: z.string() }).optional()
})
type Entry = z.infer<typeof record>
export const lifetime = 24 * 3600 * 1000
// Only persist the random staging path and its binding. On recovery both directions
// must compare the entire existing prefix before using any bytes.
export class TransferIndex {
  private entries = new Map<string, Entry>()
  constructor(
    private path: string,
    private key: Buffer,
    private warn: (e: unknown) => void = () => {}
  ) {
    try {
      const items = z.array(record).parse(JSON.parse(reveal(key, 'transfer-index/v1', readFileSync(path, 'utf8'))))
      for (const item of items) this.entries.set(item.key, item)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.warn(e)
    }
  }
  list() {
    return [...this.entries.values()]
  }
  put(item: Entry) {
    this.entries.set(item.key, item)
    this.flush()
  }
  drop(key: string, path: string) {
    if (this.entries.get(key)?.path === path) {
      this.entries.delete(key)
      this.flush()
    }
  }
  clear() {
    this.entries.clear()
    this.flush()
  }
  private flush() {
    try {
      const temporary = this.path + '.' + randomUUID() + '.tmp'
      writeFileSync(temporary, protect(this.key, 'transfer-index/v1', JSON.stringify(this.list())), {
        mode: 0o600,
        flag: 'wx',
        flush: true
      })
      renameSync(temporary, this.path)
    } catch (e) {
      this.warn(e)
    }
  }
}
