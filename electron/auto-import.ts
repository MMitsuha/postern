import { safeStorage } from 'electron'
import { readFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  providerSchema,
  type Provider,
  type ImportState,
  type Finding,
  type CloudAction
} from '../src/shared/integrations'
import { inventory, importCandidates, regions, sourcePrefix } from './integrations'
import { atomicWriteFile } from './file-transfer'
import type { Store } from './store'

const schedule = z.object({
  id: z
    .string()
    .uuid()
    .default(() => randomUUID()),
  provider: providerSchema,
  scope: z.string(),
  seen: z.array(z.string())
})
type Job = z.infer<typeof schedule>
export class AutoImport {
  private jobs: Job[] = []
  private running = false
  private note = ''
  private results = new Map<string, { note: string; findings: Finding[]; next: number }>()
  constructor(
    private path: string,
    private store: Store,
    private unlocked: () => boolean,
    private updated: () => void
  ) {}
  async load() {
    try {
      const bytes = await readFile(this.path)
      if (!this.store.secureStorage) throw new Error()
      const { result } = await safeStorage.decryptStringAsync(bytes)
      const data = JSON.parse(result)
      this.jobs = z.array(schedule).parse(Array.isArray(data) ? data : [data])
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.note = '无法读取自动导入设置，请检查系统密钥库。'
    }
  }
  private scope() {
    const s = this.store.syncStatus()
    return s.endpoint ? (s.loggedIn ? this.store.teamSession().workspace : '') : 'local'
  }
  state(): ImportState {
    const jobs = this.jobs
      .filter((j) => j.scope === this.scope())
      .map((j) => {
        const p = j.provider,
          result = this.results.get(j.id)
        return {
          id: j.id,
          label: [
            p.account || '默认账号',
            p.provider,
            p.provider === 'digitalocean' ? '全部区域' : p.region,
            p.privateIp ? '内网' : '公网'
          ].join(' · '),
          note: result?.note ?? '',
          findings: result?.findings ?? []
        }
      })
    return { enabled: !!jobs.length, note: this.note, jobs }
  }
  private async save(jobs: Job[]) {
    if (!jobs.length)
      await unlink(this.path).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    else await atomicWriteFile(this.path, await safeStorage.encryptStringAsync(JSON.stringify(jobs)))
    this.jobs = jobs
  }
  async configure(provider: Provider | null) {
    if (this.running || this.note) throw new Error(this.note || '正在检查，请稍后重试。')
    this.running = true
    try {
      const scope = this.scope()
      if (!scope || !this.store.secureStorage) throw new Error('请先解锁系统密钥库，并确认当前同步账号。')
      let jobs = this.jobs.filter((j) => provider || j.scope !== scope)
      if (provider) {
        for (const region of regions(provider)) {
          const config = { ...provider, region }
          const existing = jobs.find((j) => j.scope === scope && sourcePrefix(j.provider) === sourcePrefix(config))
          if (existing) {
            if (existing.provider.accessId !== config.accessId && !config.account)
              throw new Error('多个账户请填写不同的账号别名。')
            jobs = jobs.filter((j) => j !== existing)
            this.results.delete(existing.id)
          }
          jobs.push({ id: existing?.id ?? randomUUID(), scope, provider: config, seen: existing?.seen ?? [] })
        }
      }
      await this.save(jobs)
      return this.state()
    } finally {
      this.running = false
    }
  }
  async preview(provider: Provider) {
    const states = new Map<string, string>(),
      rows = await inventory(provider, states)
    const findings = this.findings(provider, states, rows)
    return { rows, findings }
  }
  private findings(provider: Provider, states: Map<string, string>, rows: Awaited<ReturnType<typeof inventory>>) {
    const found = new Map(rows.map((r) => [r.sourceId, r.address]))
    const prefixes = regions(provider).map((region) => sourcePrefix({ ...provider, region }))
    const findings: Finding[] = []
    for (const h of this.store.workspace.hosts) {
      if (!h.cloudId || !prefixes.some((p) => h.cloudId!.startsWith(p))) continue
      const after = found.get(h.cloudId)
      if (after === h.address) continue
      findings.push({
        host: h.id,
        name: h.name,
        before: h.address,
        after,
        status: after ? '地址变化' : states.get(h.cloudId) || '清单中未找到，请核对实例和访问权限'
      })
    }
    return findings
  }
  async apply(provider: Provider, change: Pick<Finding, 'host' | 'before' | 'after'>) {
    const scope = this.scope(),
      rows = await inventory(provider)
    const workspace = await this.store.transaction(() => {
      const host = this.store.workspace.hosts.find((h) => h.id === change.host)
      if (
        !host ||
        !change.after ||
        host.address !== change.before ||
        !rows.some((r) => r.sourceId === host.cloudId && r.address === change.after) ||
        !this.unlocked() ||
        scope !== this.scope()
      )
        throw new Error('云实例或本地记录已变化，请刷新。')
      host.address = change.after
    })
    this.updated()
    return workspace
  }
  async action(a: CloudAction) {
    const job = this.jobs.find((j) => j.scope === this.scope() && j.id === a.id)
    if (!job || !this.unlocked() || this.running) throw new Error('来源不可用或正在检查，请稍后刷新。')
    if (a.op === 'check') return this.tick(true, a.id)
    this.running = true
    try {
      if (a.op === 'remove') {
        await this.save(this.jobs.filter((j) => j !== job))
        this.results.delete(job.id)
      } else {
        const finding = this.results
          .get(a.id)
          ?.findings.find((f) => f.host === a.host && f.before === a.before && f.after === a.after)
        if (!finding) throw new Error('变更已过期，请重新检查。')
        await this.apply(job.provider, a)
        const state = this.results.get(job.id)!
        state.findings = state.findings.filter((f) => f !== finding)
      }
      return this.state()
    } finally {
      this.running = false
    }
  }
  async tick(force = false, id?: string) {
    if (this.running || !this.unlocked()) return this.state()
    this.running = true
    try {
      for (const job of this.jobs) {
        if (
          !this.unlocked() ||
          job.scope !== this.scope() ||
          (id && job.id !== id) ||
          (!force && (this.results.get(job.id)?.next ?? 0) > Date.now())
        )
          continue
        const next = Date.now() + 1800000
        try {
          const states = new Map<string, string>()
          const rows = await inventory(job.provider, states)
          const seen = new Set(job.seen),
            fresh = rows.filter((r) => !seen.has(r.sourceId))
          let count = 0
          if (!this.unlocked() || job.scope !== this.scope()) break
          if (fresh.length) {
            await this.store.transaction(() => {
              if (!this.unlocked() || job.scope !== this.scope()) throw new Error('工作区已改变。')
              count = importCandidates(this.store.workspace, fresh)
            })
            if (count) this.updated()
            await this.save(
              this.jobs.map((j) =>
                j === job ? { ...job, seen: [...new Set([...job.seen, ...rows.map((r) => r.sourceId)])] } : j
              )
            )
          }
          const findings = this.findings(job.provider, states, rows)
          this.results.set(job.id, {
            next,
            findings,
            note: '上次检查 ' + new Date().toLocaleString('zh-CN') + '，新增 ' + count + ' 台。'
          })
        } catch {
          this.results.set(job.id, { next, findings: [], note: '检查失败，请检查授权与网络。本次不判断实例失效。' })
        }
      }
    } finally {
      this.running = false
    }
    return this.state()
  }
}
