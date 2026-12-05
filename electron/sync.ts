import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import { syncResultSchema, type PersistedSyncDocument } from '../src/shared/sync'
import { syncCredentialsSchema, syncRegistrationSchema } from '../src/shared/sync-auth'

export type SyncAuthAction = 'login' | 'register'
const endpointField = { endpoint: z.string().trim().min(1).max(2000) }
export const syncLoginSchema = syncCredentialsSchema.extend(endpointField)
export const syncRegisterSchema = syncRegistrationSchema.extend(endpointField)

export function syncEndpoint(endpoint: string): string {
  let url: URL
  try { url = new URL(endpoint) } catch { throw new Error('请输入有效的同步服务器地址。') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('同步服务器地址需要使用 HTTP 或 HTTPS。')
  if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) throw new Error('同步服务器地址不能包含账号、密码、查询参数或片段。')
  return url.href.replace(/\/+$/, '')
}

export class SyncUnauthorized extends Error {}
export class SyncRejected extends Error {}
class WatchUnsupported extends Error {}

async function request(endpoint: string, path: string, body: unknown, token = '', signal?: AbortSignal): Promise<unknown> {
  const serialized = JSON.stringify(body)
  const maxBytes = 20 * 1024 * 1024
  if (Buffer.byteLength(serialized) > maxBytes) throw new SyncRejected('同步配置超过 20 MB 限制。')
  const url = syncEndpoint(endpoint) + '/v1/' + path
  let response: Response
  try {
    const timeout = AbortSignal.timeout(30_000)
    response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: serialized
    })
  } catch { throw new Error('无法连接同步服务器，请检查地址、证书和网络连接。') }
  if (!response.ok) {
    await response.body?.cancel()
    if (path === 'changes' && (response.status === 404 || response.status === 405)) throw new WatchUnsupported()
    if (response.status === 429) throw new Error('请求过于频繁，请稍后再试。')
    if (path === 'register') {
      if (response.status === 409) throw new Error('该用户名已存在。已有账号可以直接登录。')
      if (response.status === 404 || response.status === 405) throw new Error('此服务器不支持客户端注册，请联系管理员创建账号。')
      if (response.status === 400 || response.status === 422) throw new Error('注册信息无效，请检查用户名和密码。')
    }
    if (response.status === 401) throw new SyncUnauthorized(path === 'login' ? '用户名或密码错误。' : '登录已失效，请重新登录。')
    if (response.status === 400 || response.status === 422) throw new SyncRejected('同步服务器拒绝了请求数据，请检查配置。')
    if (response.status === 413) throw new SyncRejected('同步配置超过服务器的大小限制。')
    if (response.status === 409) throw new Error('服务器无法合并当前版本，请检查服务器数据和版本。')
    throw new Error('同步服务器请求失败（HTTP ' + response.status + '）。')
  }
  if (path === 'logout') { await response.body?.cancel(); return }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('同步服务器返回了空响应。')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Error('over limit')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch { throw new Error('同步服务器响应不完整、过大或格式无效。') }
  finally { await reader.cancel().catch(() => {}) }
}

export async function authenticateSync(action: SyncAuthAction, endpoint: string, username: string, password: string): Promise<string> {
  const data = await request(endpoint, action, { username, password })
  const result = z.object({ token: z.string().min(1).max(2048).regex(/^[A-Za-z0-9._~-]+$/) }).safeParse(data)
  if (!result.success) throw new Error('同步服务器返回了无效的登录会话。')
  return result.data.token
}

export async function exchange(endpoint: string, token: string, baseRevision: number | null, document: PersistedSyncDocument, requestId: string, signal?: AbortSignal) {
  const data = await request(endpoint, 'sync', { baseRevision, document, requestId }, token, signal)
  const result = syncResultSchema.safeParse(data)
  if (!result.success || (baseRevision !== null && result.data.revision < baseRevision)) throw new Error('同步服务器返回了无效的工作区或版本。')
  return result.data
}

export async function logoutSync(endpoint: string, token: string): Promise<void> {
  await request(endpoint, 'logout', {}, token)
}

export async function watchRevision(endpoint: string, token: string, revision: number, signal: AbortSignal): Promise<boolean> {
  try {
    const data = await request(endpoint, 'changes', { revision }, token, signal)
    const result = z.object({ revision: z.number().int().nonnegative() }).safeParse(data)
    if (!result.success) throw new Error('同步服务器返回了无效的版本。')
    return result.data.revision !== revision
  } catch (error) {
    if (!(error instanceof WatchUnsupported)) throw error
    await delay(15_000, undefined, { signal })
    return true
  }
}
