import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug'
export type LogFields = Record<string, unknown>

export interface Logger {
  readonly level: LogLevel
  error(event: string, fields?: LogFields): void
  warn(event: string, fields?: LogFields): void
  info(event: string, fields?: LogFields): void
  debug(event: string, fields?: LogFields): void
}

export interface ServerConfig {
  directory: string
  host: string
  port: number
  secureCookies: boolean
  trustProxy: boolean
  maxRevisions: number | null
  receiptTtlMs: number
  auditMaxRows: number
  maxConnections: number
  maxSubscribers: number
  maxUserSubscribers: number
  shutdownTimeoutMs: number
  logLevel: LogLevel
}

export type ServerOptions = Partial<ServerConfig>

const DAY_MS = 24 * 60 * 60 * 1000
const LOG_PRIORITY: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4
}

export const defaultServerConfig: Omit<ServerConfig, 'directory'> = {
  host: '127.0.0.1',
  port: 8787,
  secureCookies: false,
  trustProxy: false,
  maxRevisions: null,
  receiptTtlMs: 30 * DAY_MS,
  auditMaxRows: 5000,
  maxConnections: 128,
  maxSubscribers: 256,
  maxUserSubscribers: 16,
  shutdownTimeoutMs: 10_000,
  logLevel: 'info'
}

function readEnvEntry(env: NodeJS.ProcessEnv, suffix: string): { name: string; value: string } | undefined {
  const preferredName = `POSTERN_SYNC_${suffix}`
  const preferred = env[preferredName]
  if (preferred !== undefined && preferred !== '') return { name: preferredName, value: preferred }
  const legacyName = `MYSSH_SYNC_${suffix}`
  const legacy = env[legacyName]
  if (legacy !== undefined && legacy !== '') return { name: legacyName, value: legacy }
  return undefined
}

export function readSyncEnv(env: NodeJS.ProcessEnv, suffix: string): string | undefined {
  return readEnvEntry(env, suffix)?.value
}

function parseBoolean(entry: { name: string; value: string } | undefined, fallback: boolean): boolean {
  if (!entry) return fallback
  const normalized = entry.value.trim().toLowerCase()
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false
  throw new Error(`${entry.name} 无效，请使用 1/0 或 true/false。`)
}

function parseInteger(
  entry: { name: string; value: string } | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!entry) return fallback
  const raw = entry.value.trim()
  if (!/^-?\d+$/.test(raw)) throw new Error(`${entry.name} 无效。`)
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${entry.name} 无效。`)
  }
  return parsed
}

function parseMaxRevisions(entry: { name: string; value: string } | undefined): number | null {
  if (!entry) return defaultServerConfig.maxRevisions
  const normalized = entry.value.trim().toLowerCase()
  if (normalized === '0' || normalized === 'unlimited' || normalized === 'none') return null
  if (!/^\d+$/.test(normalized)) throw new Error(`${entry.name} 必须为不小于 5 的整数，或 0 表示不限制。`)
  const parsed = Number(normalized)
  if (!Number.isSafeInteger(parsed) || parsed < 5) {
    throw new Error(`${entry.name} 必须为不小于 5 的整数，或 0 表示不限制。`)
  }
  return parsed
}

function parseLogLevel(entry: { name: string; value: string } | undefined, fallback: LogLevel): LogLevel {
  if (!entry) return fallback
  const normalized = entry.value.trim().toLowerCase()
  if (normalized in LOG_PRIORITY) return normalized as LogLevel
  throw new Error(`${entry.name} 无效，可选值：silent, error, warn, info, debug。`)
}

export function resolveServerConfig(directory: string, options: ServerOptions = {}): ServerConfig {
  const maxRevisions = options.maxRevisions === undefined
    ? defaultServerConfig.maxRevisions
    : options.maxRevisions === null
      ? null
      : (Number.isInteger(options.maxRevisions) && options.maxRevisions >= 5 ? options.maxRevisions : null)

  return {
    directory: resolve(options.directory ?? directory),
    host: options.host ?? defaultServerConfig.host,
    port: options.port ?? defaultServerConfig.port,
    secureCookies: options.secureCookies ?? defaultServerConfig.secureCookies,
    trustProxy: options.trustProxy ?? defaultServerConfig.trustProxy,
    maxRevisions,
    receiptTtlMs: options.receiptTtlMs ?? defaultServerConfig.receiptTtlMs,
    auditMaxRows: options.auditMaxRows ?? defaultServerConfig.auditMaxRows,
    maxConnections: options.maxConnections ?? defaultServerConfig.maxConnections,
    maxSubscribers: options.maxSubscribers ?? defaultServerConfig.maxSubscribers,
    maxUserSubscribers: options.maxUserSubscribers ?? defaultServerConfig.maxUserSubscribers,
    shutdownTimeoutMs: options.shutdownTimeoutMs ?? defaultServerConfig.shutdownTimeoutMs,
    logLevel: options.logLevel ?? defaultServerConfig.logLevel
  }
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dirEntry = readEnvEntry(env, 'DIR')
  const hostEntry = readEnvEntry(env, 'HOST')
  const port = parseInteger(readEnvEntry(env, 'PORT'), defaultServerConfig.port, 0, 65535)
  const secureCookies = parseBoolean(readEnvEntry(env, 'SECURE_COOKIES'), defaultServerConfig.secureCookies)
  const trustProxy = parseBoolean(readEnvEntry(env, 'TRUST_PROXY'), defaultServerConfig.trustProxy)
  const maxRevisions = parseMaxRevisions(readEnvEntry(env, 'MAX_REVISIONS'))
  const receiptTtlDays = parseInteger(readEnvEntry(env, 'RECEIPT_TTL_DAYS'), 30, 1, 3650)
  const auditMaxRows = parseInteger(readEnvEntry(env, 'AUDIT_MAX_ROWS'), defaultServerConfig.auditMaxRows, 100, 1_000_000)
  const maxConnections = parseInteger(readEnvEntry(env, 'MAX_CONNECTIONS'), defaultServerConfig.maxConnections, 1, 100_000)
  const maxSubscribers = parseInteger(readEnvEntry(env, 'MAX_SUBSCRIBERS'), defaultServerConfig.maxSubscribers, 1, 100_000)
  const maxUserSubscribers = parseInteger(
    readEnvEntry(env, 'MAX_USER_SUBSCRIBERS'),
    defaultServerConfig.maxUserSubscribers,
    1,
    maxSubscribers
  )
  const shutdownTimeoutMs = parseInteger(
    readEnvEntry(env, 'SHUTDOWN_TIMEOUT_MS'),
    defaultServerConfig.shutdownTimeoutMs,
    0,
    600_000
  )
  const logLevel = parseLogLevel(readEnvEntry(env, 'LOG_LEVEL'), defaultServerConfig.logLevel)

  return {
    directory: resolve(dirEntry?.value ?? join(homedir(), '.myssh-sync')),
    host: hostEntry?.value.trim() || defaultServerConfig.host,
    port,
    secureCookies,
    trustProxy,
    maxRevisions,
    receiptTtlMs: receiptTtlDays * DAY_MS,
    auditMaxRows,
    maxConnections,
    maxSubscribers,
    maxUserSubscribers,
    shutdownTimeoutMs,
    logLevel
  }
}

const SENSITIVE_KEY = /pass(word)?|secret|token|cookie|authorization|^auth(header)?$|csrf|salt|hash|credential|private.?key|server.?key|api.?key|^key$/i
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
const COOKIE_PAIR_PATTERN = /\b(postern_session|postern_login)=[A-Za-z0-9._~+/=-]+/gi

function sanitizeString(value: string): string {
  return value
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(COOKIE_PAIR_PATTERN, '$1=[REDACTED]')
    .replace(/[\r\n\0]/g, ' ')
    .slice(0, 512)
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') return Number.isFinite(value as number) || typeof value === 'boolean' ? value : String(value)
  if (typeof value === 'string') return sanitizeString(value)
  if (typeof value === 'bigint') return value.toString()
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `[Binary ${value.byteLength}B]`
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeString(value.message) }
  }
  if (typeof value !== 'object') return undefined
  if (depth >= 4 || seen.has(value)) return '[Truncated]'
  seen.add(value)
  if (Array.isArray(value)) {
    return value.slice(0, 32).map(item => sanitizeValue(item, depth + 1, seen))
  }
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) {
      output[key] = '[REDACTED]'
      continue
    }
    const clean = sanitizeValue(entry, depth + 1, seen)
    if (clean !== undefined) output[key] = clean
  }
  return output
}

function sanitizeFields(fields?: LogFields): Record<string, unknown> | undefined {
  if (!fields) return undefined
  const seen = new WeakSet<object>()
  seen.add(fields)
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'ts' || key === 'level' || key === 'event') continue
    if (SENSITIVE_KEY.test(key)) {
      output[key] = '[REDACTED]'
      continue
    }
    const clean = sanitizeValue(value, 1, seen)
    if (clean !== undefined) output[key] = clean
  }
  return output
}

export function createLogger(
  level: LogLevel = 'info',
  sink?: (line: string, level: Exclude<LogLevel, 'silent'>) => void
): Logger {
  const threshold = LOG_PRIORITY[level]
  const write = (entryLevel: Exclude<LogLevel, 'silent'>, event: string, fields?: LogFields) => {
    if (threshold < LOG_PRIORITY[entryLevel]) return
    const payload = {
      ts: new Date().toISOString(),
      level: entryLevel,
      event: sanitizeString(event),
      ...sanitizeFields(fields)
    }
    const line = JSON.stringify(payload) + '\n'
    try {
      if (sink) sink(line, entryLevel)
      else if (entryLevel === 'error' || entryLevel === 'warn') process.stderr.write(line)
      else process.stdout.write(line)
    } catch {
      // Never crash the server if stdout/stderr pipe closes.
    }
  }
  return {
    level,
    error: (event, fields) => write('error', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    info: (event, fields) => write('info', event, fields),
    debug: (event, fields) => write('debug', event, fields)
  }
}
