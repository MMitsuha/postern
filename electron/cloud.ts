export type CloudCredentials = { endpoint: string; username: string; password: string }
export function cloudUrl(endpoint: string, file = false): URL {
  let url: URL
  try { url = new URL(endpoint.endsWith('/') ? endpoint : endpoint + '/') } catch { throw new Error('请输入有效的 WebDAV 目录地址。') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname))) throw new Error('WebDAV 需要 HTTPS 地址。')
  if (url.username || url.password || url.search || url.hash) throw new Error('请将账号和密码填写在单独的输入框中，目录地址不能包含查询参数。')
  return file ? new URL('postern-v1.postern', url) : url
}
async function request(config: CloudCredentials, method: string, file: boolean, body?: string): Promise<Response> {
  const url = cloudUrl(config.endpoint, file)
  let response: Response
  try {
    response = await fetch(url, {
      method, headers: { Authorization: `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`, ...(method === 'PROPFIND' ? { Depth: '0' } : {}), ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body, redirect: 'error', signal: AbortSignal.timeout(30000)
    })
  } catch {
    throw new Error('无法连接 WebDAV 服务器。请检查地址、网络和证书。')
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401 || response.status === 403) throw new Error('WebDAV 拒绝访问，请检查账号、应用密码和目录权限。')
    if (response.status === 404) throw new Error(file && method === 'GET' ? '云端尚无备份，请先在原设备上传。' : '目录不存在，请在 WebDAV 服务中先创建该目录。')
    throw new Error(`WebDAV 请求失败（HTTP ${response.status}）。`)
  }
  return response
}
export async function testCloud(config: CloudCredentials): Promise<void> { const r = await request(config, 'PROPFIND', false); await r.body?.cancel() }
export async function uploadBackup(config: CloudCredentials, data: string): Promise<void> { const r = await request(config, 'PUT', true, data); await r.body?.cancel() }
export async function downloadBackup(config: CloudCredentials): Promise<string> {
  const response = await request(config, 'GET', true)
  if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) { await response.body?.cancel(); throw new Error('云端备份超过大小限制。') }
  const chunks: Uint8Array[] = []; let size = 0
  const reader = response.body?.getReader()
  if (!reader) throw new Error('云端返回了空备份。')
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 20 * 1024 * 1024) throw new Error('云端备份超过大小限制。')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  return Buffer.concat(chunks).toString('utf8')
}
