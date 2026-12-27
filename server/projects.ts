import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import { RequestError, transaction } from './database'

const input = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('load') }),
  z.strictObject({ op: z.literal('save'), revision: z.number().int().nonnegative(),
    box: z.string().min(40).max(2 * 1024 * 1024).pipe(z.base64()) })
])

// Kept outside the main revision log so older clients never discard project metadata.
export class Projects {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS projects (
      user INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, box TEXT NOT NULL
    )`)
  }
  run(user: number, body: unknown) {
    const payload = input.parse(body)
    if (payload.op === 'load') {
      return this.db.prepare('SELECT revision, box FROM projects WHERE user = ?').get(user) ?? { revision: 0 }
    }
    return transaction(this.db, () => {
      const head = this.db.prepare('SELECT revision FROM projects WHERE user = ?').get(user)
      if ((head?.revision ?? 0) !== payload.revision) throw new RequestError(409, '另一台设备已更新项目，请重新加载。')
      const revision = payload.revision + 1
      this.db.prepare(`INSERT INTO projects(user, revision, box) VALUES(?, ?, ?)
        ON CONFLICT(user) DO UPDATE SET revision=excluded.revision, box=excluded.box`).run(user, revision, payload.box)
      return { revision }
    })
  }
}
