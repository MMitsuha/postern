import { app } from 'electron'
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

let file = ''
let queue: Promise<unknown> = Promise.resolve()
let enabled = true

function stamp(): string { return new Date().toISOString() }

export async function initLogging(): Promise<void> {
  const directory = join(app.getPath('userData'), 'logs')
  file = join(directory, 'postern.log')
  try {
    await mkdir(directory, { recursive: true })
    const info = await stat(file)
    if (info.size > 2 * 1024 * 1024) {
      await rm(`${file}.1`, { force: true })
      await rename(file, `${file}.1`)
    }
  } catch { /* first launch or an unreadable old log: start a new one */ }
  log('info', `Postern ${app.getVersion()} starting on ${process.platform} ${process.arch}`)
}
export function logPath(): string { return file }
export function setLoggingEnabled(value: boolean): void { enabled = value }
export function log(level: 'info' | 'warn' | 'error', message: string): void {
  const line = `${stamp()} [${level.toUpperCase()}] ${message}\n`
  if (level === 'error') console.error(line.trimEnd())
  else if (level === 'warn') console.warn(line.trimEnd())
  else console.log(line.trimEnd())
  if (!file || !enabled) return
  queue = queue.then(() => appendFile(file, line, { mode: 0o600 })).catch(() => { /* disk errors must not break the app */ })
}
export function logError(context: string, error: unknown): void {
  const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  log('error', `${context}: ${detail}`)
}
