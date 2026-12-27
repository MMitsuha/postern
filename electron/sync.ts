import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import { syncResultSchema, type PersistedSyncDocument } from '../src/shared/sync'
import { syncCredentialsSchema, syncRegistrationSchema } from '../src/shared/sync-auth'
import { deviceSessionSchema, documentLimit, revisionQuerySchema, syncInfoSchema, type SyncServerInfo } from '../src/shared/sync-protocol'

export type SyncAuthAction = 'login' | 'register'
export const endpointSchema = z.string().trim().min(1).max(2000)
const clientSyncFields = { endpoint: endpointSchema, passphrase: z.string().min(12, '同步口令至少 12 个字符。').max(1024) }
export const syncLoginSchema = syncCredentialsSchema.extend(clientSyncFields)
export const syncRegisterSchema = syncRegistrationSchema.extend(clientSyncFields)

export function syncEndpoint(endpoint: string): string {
  let url: URL
  try { url = new URL(endpoint) } catch { throw new Error('请输入有效的同步服务器地址。') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) {
    throw new Error('非本机同步服务器必须使用 HTTPS。')
  }
  if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) throw new Error('同步服务器地址不能包含账号、密码、查询参数或片段。')
  return url.href.replace(/\/+$/, '')
}

export class SyncUnauthorized extends Error {}
export class SyncRejected extends Error {}
export class RevisionConflict extends Error {}
class Unsupported extends Error {}
type Options = { body?: unknown; token?: string; signal?: AbortSignal; deviceName?: string }

async function request(endpoint: string, path: string, { body, token, signal, deviceName }: Options = {}): Promise<unknown> {
  const serialized = JSON.stringify(body)
  if (serialized && Buffer.byteLength(serialized) > documentLimit) throw new SyncRejected('同步配置超过 20 MB 限制。')
  const url = syncEndpoint(endpoint) + path
  let response: Response
  try {
    const timeout = AbortSignal.timeout(30_000)
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { ...(serialized && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }), ...(deviceName && { 'X-Postern-Device': deviceName }) },
      body: serialized
    })
  } catch { throw new Error('无法连接同步服务器，请检查地址、证书和网络连接。') }
  if (!response.ok) {
    await response.body?.cancel()
    if (path === '/v2/previews' && [404, 405].includes(response.status)) throw new Error('请升级同步服务以发送预览邀请。')
    if (['/v2/projects', '/v2/handoffs'].includes(path) && [404, 405].includes(response.status)) throw new Error('请升级同步服务以使用跨设备接力与项目同步。')
    if (path === '/v2/projects' && response.status === 409) throw new RevisionConflict('另一台设备已更新项目，请重新加载。')
    if ((path.endsWith('/changes') || path === '/v2/info') && (response.status === 404 || response.status === 405)) throw new Unsupported()
    if (response.status === 429) throw new Error('请求过于频繁，请稍后再试。')
    if (path === '/v1/register') {
      if (response.status === 409) throw new Error('该用户名已存在。已有账号可以直接登录。')
      if (response.status === 403) throw new Error('服务器已关闭公开注册，请联系管理员创建账号。')
      if (response.status === 404 || response.status === 405) throw new Error('此服务器不支持客户端注册，请联系管理员创建账号。')
      if (response.status === 400 || response.status === 422) throw new Error('注册信息无效，请检查用户名和密码。')
    }
    if (response.status === 401) throw new SyncUnauthorized(path === '/v1/login' ? '用户名或密码错误，或账号已停用。' : '登录已失效，请重新登录。')
    if (response.status === 400 || response.status === 422) throw new SyncRejected('同步服务器拒绝了请求数据，请检查配置。')
    if (response.status === 413) throw new SyncRejected('同步配置超过服务器的大小限制。')
    if (response.status === 409) throw new RevisionConflict('服务器无法合并当前版本，请检查服务器数据和版本。')
    throw new Error('同步服务器请求失败（HTTP ' + response.status + '）。')
  }
  if (path.endsWith('/logout') || (path === '/v2/pull' && response.status === 204)) { await response.body?.cancel(); return }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('同步服务器返回了空响应。')
  const chunks: Uint8Array[] = []
  const limit = path === '/v2/projects' ? 2 * 1024 * 1024 + 200 : path === '/v2/handoffs' ? 550_000
    : ['/v2/pull', '/v2/push', '/v1/sync'].includes(path) ? documentLimit : 8192
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('over limit')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch { throw new Error('同步服务器响应不完整、过大或格式无效。') }
  finally { await reader.cancel().catch(() => {}) }
}

export function continuityRequest(endpoint: string, token: string, path: '/v2/projects' | '/v2/handoffs', body: unknown) {
  return request(endpoint, path, { token, body })
}

export async function publishPreview(endpoint: string, token: string, invitation: { id: string; box: string; expiresAt: number }) {
  const result = await request(endpoint, '/v2/previews', { body: { ...invitation, op: 'send' }, token })
  if (!z.object({ id: z.literal(invitation.id) }).safeParse(result).success) throw new Error('同步服务没有确认预览邀请。')
}

export async function inspectSyncServer(endpoint: string): Promise<SyncServerInfo> {
  try {
    const info = syncInfoSchema.safeParse(await request(endpoint, '/v2/info'))
    if (!info.success) throw new Error('此地址未返回有效的 Postern 服务信息。')
    return info.data
  } catch (error) {
    if (error instanceof Unsupported) return { protocol: 1 }
    throw error
  }
}

const legacySession = z.object({ token: z.string().min(1).max(2048).regex(/^[A-Za-z0-9._~-]+$/), protocol: z.undefined().optional() })
export async function authenticateSync(action: SyncAuthAction, endpoint: string, username: string, password: string, deviceName: string): Promise<{ token: string; workspaceId?: string; vault?: true }> {
  const data = await request(endpoint, '/v1/' + action, { body: { username, password }, deviceName })
  const result = z.union([deviceSessionSchema, legacySession]).safeParse(data)
  if (!result.success) throw new Error('同步服务器返回了无效的登录会话。')
  return result.data
}

function resultDocument(data: unknown, minimum: number) {
  const result = syncResultSchema.safeParse(data)
  if (!result.success || result.data.revision < minimum) throw new Error('同步服务器返回了无效的工作区或版本。')
  return result.data
}

export async function exchange(endpoint: string, token: string, baseRevision: number | null, document: PersistedSyncDocument, requestId: string, protocol: 1 | 2, signal: AbortSignal) {
  const path = protocol === 2 ? '/v2/push' : '/v1/sync'
  return resultDocument(await request(endpoint, path, { body: { baseRevision, document, requestId }, token, signal }), baseRevision ?? 1)
}

export async function pullRevision(endpoint: string, token: string, revision: number, signal: AbortSignal) {
  const data = await request(endpoint, '/v2/pull', { body: { revision }, token, signal })
  return data === undefined ? undefined : resultDocument(data, revision + 1)
}

export async function logoutSync(endpoint: string, token: string, protocol: 1 | 2): Promise<void> {
  await request(endpoint, `/v${protocol}/logout`, { body: {}, token })
}

export async function watchRevision(endpoint: string, token: string, revision: number, protocol: 1 | 2, signal: AbortSignal): Promise<boolean> {
  try {
    const data = await request(endpoint, `/v${protocol}/changes`, { body: { revision }, token, signal })
    const result = revisionQuerySchema.safeParse(data)
    if (!result.success) throw new Error('同步服务器返回了无效的版本。')
    return result.data.revision !== revision
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error
    await delay(15_000, undefined, { signal })
    return true
  }
}
