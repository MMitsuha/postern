import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { RequestError } from './database'

export async function readBody(request: IncomingMessage, limit: number, type: string) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) throw new RequestError(415, '请求内容类型无效。')
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, '请求超过大小限制。')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) throw new RequestError(413, '请求超过大小限制。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
export async function readJson(request: IncomingMessage, limit: number): Promise<unknown> {
  const text = await readBody(request, limit, 'application/json')
  try { return JSON.parse(text) } catch { throw new RequestError(400, 'JSON 无效。') }
}
export function send(response: ServerResponse, status: number, result?: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(result === undefined ? undefined : JSON.stringify(result))
}
export function publicError(error: unknown) {
  if (error instanceof RequestError) return error
  if (error instanceof z.ZodError) return new RequestError(400, '请求格式无效，请检查填写的内容。')
  return new RequestError(500, '同步服务器处理失败。')
}

// Web forms and both API versions share the same budget for password hashing.
export class AccountLimiter {
  private attempts = new Map<string, { count: number; until: number }>()
  private hashing = 0

  async run<T>(request: IncomingMessage, operation: () => Promise<T>) {
    const now = Date.now(), address = request.socket.remoteAddress ?? ''
    const entry = this.attempts.get(address)
    if (entry && entry.until > now) {
      if (entry.count >= 30) throw new RequestError(429, '账号请求过于频繁，请稍后再试。')
      entry.count++
    } else {
      if (this.attempts.size >= 4096) {
        for (const [key, window] of this.attempts) if (window.until <= now) this.attempts.delete(key)
        if (this.attempts.size >= 4096) throw new RequestError(429, '账号服务繁忙，请稍后再试。')
      }
      this.attempts.set(address, { count: 1, until: now + 60_000 })
    }
    if (this.hashing >= 4) throw new RequestError(429, '账号服务繁忙，请稍后再试。')
    this.hashing++
    try { return await operation() } finally { this.hashing-- }
  }
}
