import { createHash } from 'node:crypto'
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { z } from 'zod'
import { RequestError } from './database'

const maxTrackedBuckets = 4096
const maxForwardedIpLength = 64
const maxAccountKeyLength = 256
const controlChars = /[\u0000-\u001f\u007f]/

type Bucket = { count: number; until: number }

export type PublicError = { status: number; message: string; retryAfter?: number }

export type AccountLimiterOptions = {
  trustProxy?: boolean
  ipLimit?: number
  accountLimit?: number
  windowMs?: number
  maxConcurrentHashes?: number
}

export type AccountLimiterStats = {
  activeHashes: number
  trackedIps: number
  trackedAccounts: number
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

function parseForwardedIp(segment: string): string | undefined {
  const trimmed = segment.trim()
  if (!trimmed || trimmed.length > maxForwardedIpLength || controlChars.test(trimmed)) return undefined
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1)
    return isIP(inner) === 6 ? inner.toLowerCase() : undefined
  }
  const family = isIP(trimmed)
  if (family === 4) return trimmed
  if (family === 6) return trimmed.toLowerCase()
  return undefined
}

export function clientAddress(request: IncomingMessage, trustProxy = false): string {
  const direct = request.socket?.remoteAddress ?? ''
  if (!trustProxy) return direct
  const forwarded = request.headers['x-forwarded-for']
  if (!forwarded) return direct
  const raw = Array.isArray(forwarded) ? forwarded.join(',') : forwarded
  if (controlChars.test(raw)) return direct
  for (const segment of raw.split(',')) {
    const ip = parseForwardedIp(segment)
    if (ip) return ip
  }
  return direct
}

export function applyBaseSecurityHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
}

export async function readBody(request: IncomingMessage, limit: number, type: string): Promise<string> {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type.toLowerCase()) throw new RequestError(415, '请求内容类型无效。')
  const rawLength = request.headers['content-length']
  if (rawLength !== undefined) {
    const trimmed = rawLength.trim()
    if (!/^\d+$/.test(trimmed)) throw new RequestError(400, '请求长度无效。')
    const declared = Number(trimmed)
    if (!Number.isSafeInteger(declared) || declared > limit) throw new RequestError(413, '请求超过大小限制。')
  }
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    length += buffer.length
    if (length > limit) throw new RequestError(413, '请求超过大小限制。')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function readJson(request: IncomingMessage, limit: number): Promise<unknown> {
  const text = await readBody(request, limit, 'application/json')
  try { return JSON.parse(text) } catch { throw new RequestError(400, 'JSON 无效。') }
}

export function send(response: ServerResponse, status: number, result?: unknown, extraHeaders?: OutgoingHttpHeaders): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders })
  response.end(result === undefined ? undefined : JSON.stringify(result))
}

export function sendHtml(response: ServerResponse, body: string, status = 200, extraHeaders?: OutgoingHttpHeaders): void {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders })
  response.end(body)
}

function extractRetryAfter(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('retryAfter' in error)) return undefined
  const value = (error as { retryAfter?: unknown }).retryAfter
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined
}

export function publicError(error: unknown): PublicError {
  if (error instanceof RequestError) {
    const retryAfter = extractRetryAfter(error)
    return retryAfter === undefined
      ? { status: error.status, message: error.message }
      : { status: error.status, message: error.message, retryAfter }
  }
  if (error instanceof z.ZodError) return { status: 400, message: '请求格式无效，请检查填写的内容。' }
  return { status: 500, message: '同步服务器处理失败。' }
}

export function errorHeaders(error: unknown): OutgoingHttpHeaders | undefined {
  const retryAfter = extractRetryAfter(error)
  return retryAfter === undefined ? undefined : { 'Retry-After': String(retryAfter) }
}

function retryAfterSeconds(until: number, now: number): number {
  return Math.max(1, Math.ceil((until - now) / 1000))
}

function rateLimitError(message: string, retryAfter: number): RequestError {
  return new RequestError(429, message, retryAfter)
}

function normalizeAccountKey(accountKey: string | undefined): string | undefined {
  const trimmed = accountKey?.trim().toLowerCase()
  if (!trimmed) return undefined
  return trimmed.length <= maxAccountKeyLength ? trimmed : createHash('sha256').update(trimmed).digest('hex')
}

// Web forms and both API versions share the same budget for password hashing.
export class AccountLimiter {
  private readonly attempts = new Map<string, Bucket>()
  private readonly accountAttempts = new Map<string, Bucket>()
  private readonly trustProxy: boolean
  private readonly ipLimit: number
  private readonly accountLimit: number
  private readonly windowMs: number
  private readonly maxConcurrentHashes: number
  private hashing = 0

  constructor(options?: AccountLimiterOptions) {
    this.trustProxy = options?.trustProxy ?? false
    this.ipLimit = positiveInt(options?.ipLimit, 30)
    this.accountLimit = positiveInt(options?.accountLimit, 20)
    this.windowMs = positiveInt(options?.windowMs, 60_000)
    this.maxConcurrentHashes = positiveInt(options?.maxConcurrentHashes, 4)
  }

  private consumeBucket(buckets: Map<string, Bucket>, key: string, limit: number, now: number): void {
    const entry = buckets.get(key)
    if (entry && entry.until > now) {
      if (entry.count >= limit) throw rateLimitError('账号请求过于频繁，请稍后再试。', retryAfterSeconds(entry.until, now))
      entry.count++
      return
    }
    if (entry) buckets.delete(key)
    if (buckets.size >= maxTrackedBuckets) {
      let earliestUntil = Number.POSITIVE_INFINITY
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.until <= now) buckets.delete(bucketKey)
        else if (bucket.until < earliestUntil) earliestUntil = bucket.until
      }
      if (buckets.size >= maxTrackedBuckets) {
        const retryAfter = Number.isFinite(earliestUntil)
          ? retryAfterSeconds(earliestUntil, now)
          : Math.max(1, Math.ceil(this.windowMs / 1000))
        throw rateLimitError('账号服务繁忙，请稍后再试。', retryAfter)
      }
    }
    buckets.set(key, { count: 1, until: now + this.windowMs })
  }

  async run<T>(request: IncomingMessage, operation: () => Promise<T>, accountKey?: string): Promise<T> {
    const now = Date.now()
    const address = clientAddress(request, this.trustProxy)
    this.consumeBucket(this.attempts, address, this.ipLimit, now)
    const normalizedAccount = normalizeAccountKey(accountKey)
    if (normalizedAccount) this.consumeBucket(this.accountAttempts, normalizedAccount, this.accountLimit, now)
    if (this.hashing >= this.maxConcurrentHashes) throw rateLimitError('账号服务繁忙，请稍后再试。', 1)
    this.hashing++
    try { return await operation() } finally { this.hashing-- }
  }

  sweep(now = Date.now()): number {
    let removed = 0
    for (const [key, bucket] of this.attempts) {
      if (bucket.until <= now) { this.attempts.delete(key); removed++ }
    }
    for (const [key, bucket] of this.accountAttempts) {
      if (bucket.until <= now) { this.accountAttempts.delete(key); removed++ }
    }
    return removed
  }

  stats(): AccountLimiterStats {
    return {
      activeHashes: this.hashing,
      trackedIps: this.attempts.size,
      trackedAccounts: this.accountAttempts.size
    }
  }
}
