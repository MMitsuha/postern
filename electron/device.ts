import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { safeStorage, systemPreferences } from 'electron'
import { z } from 'zod'
import { safeCommand } from '../src/shared/commands'
import { atomicWriteFile } from './file-transfer'

const derive = promisify(scrypt)
const lockSchema = z.object({
  salt: z.string().length(32), hash: z.string().length(64), minutes: z.number().int().min(1).max(120),
  biometric: z.boolean()
})
export const configureLock = z.object({
  current: z.string().max(128), pin: z.string().max(128), minutes: z.number().int().min(1).max(120),
  biometric: z.boolean(), disable: z.boolean()
})
export class DeviceLock {
  private config?: z.infer<typeof lockSchema>
  private busy = false
  private failures = 0
  private retry = 0
  private version = 0
  locked = false
  constructor(private directory: string, private notify: () => void) {}
  private get path() { return join(this.directory, 'device-lock.json') }
  async load() {
    let data: string
    try { data = await readFile(this.path, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    this.config = lockSchema.nullable().parse(JSON.parse(data)) ?? undefined
    this.locked = !!this.config
  }
  status() {
    return { enabled: !!this.config, locked: this.locked, minutes: this.config?.minutes ?? 5, biometric: !!this.config?.biometric,
      available: process.platform === 'darwin' && systemPreferences.canPromptTouchID() }
  }
  idle(seconds: number) {
    if (!this.locked && this.config && seconds >= this.config.minutes * 60) this.lock()
  }
  lock() {
    if (!this.config) return
    this.version++
    this.locked = true
    this.notify()
  }
  private async verify(pin: string) {
    if (!this.config) return
    if (Date.now() < this.retry) throw new Error('尝试过于频繁，请稍后重试。')
    const key = await derive(pin, this.config.salt, 32) as Buffer
    if (!timingSafeEqual(key, Buffer.from(this.config.hash, 'hex'))) {
      this.retry = Date.now() + Math.min(60000, 500 * 2 ** this.failures++)
      throw new Error('解锁密码不正确。')
    }
    this.failures = this.retry = 0
  }
  async authenticate(pin: string | null, change?: z.infer<typeof configureLock>) {
    if (this.busy) throw new Error('正在验证，请稍后再试。')
    this.busy = true
    const version = this.version
    try {
      if (pin === null) {
        if (!this.config?.biometric || !this.status().available || change) throw new Error('Touch ID 不可用。')
        await systemPreferences.promptTouchID('解锁 Postern')
      } else await this.verify(pin)
      if (change) {
        if (this.locked) throw new Error('请先解锁。')
        if (!change.disable && change.pin.length < 6) throw new Error('解锁密码至少 6 位。')
        const salt = randomBytes(16).toString('hex')
        const next = change.disable ? undefined : lockSchema.parse({
          salt, hash: (await derive(change.pin, salt, 32) as Buffer).toString('hex'),
          minutes: change.minutes, biometric: change.biometric && this.status().available
        })
        if (version !== this.version) throw new Error('锁定状态已改变。')
        await atomicWriteFile(this.path, JSON.stringify(next ?? null))
        this.config = next
      }
      if (version !== this.version && this.config) throw new Error('请重试解锁。')
      this.locked = false
      this.notify()
      return this.status()
    } finally { this.busy = false }
  }
}

const records = z.array(z.object({ host: z.string(), command: z.string() })).max(500)
export const historyRequest = z.object({
  host: z.string().max(500), command: z.string().max(1024).optional(), clear: z.boolean().optional(), enabled: z.boolean().optional()
})
export class CommandHistory {
  private queue = Promise.resolve()
  constructor(private directory: string, private secure: boolean) {}
  run(input: z.infer<typeof historyRequest>) {
    const result = this.queue.then(async () => {
      const path = join(this.directory, 'command-history.json')
      let data = ''
      try { data = await readFile(path, 'utf8') }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
      const enabled = input.enabled ?? !!data
      if (enabled && !this.secure) throw new Error('系统密钥库不可用。')
      let list: z.infer<typeof records> = []
      if (data && enabled && !input.clear) {
        const plaintext = await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))
        list = records.parse(JSON.parse(plaintext.result))
      }
      const { host, command } = input
      if (enabled && command && safeCommand(command)) {
        list = [{ host, command }, ...list.filter(row => row.host !== host || row.command !== command)].slice(0, 500)
      }
      if (input.clear || input.enabled !== undefined || (enabled && command)) {
        const sealed = enabled ? (await safeStorage.encryptStringAsync(JSON.stringify(list))).toString('base64') : ''
        await atomicWriteFile(path, sealed)
      }
      return { enabled, commands: list.filter(row => row.host === host).map(row => row.command) }
    })
    this.queue = result.then(() => {}, () => {})
    return result
  }
}
