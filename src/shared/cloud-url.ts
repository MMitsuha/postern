export function cloudUrl(endpoint: string, file = false): URL {
  let url: URL
  try { url = new URL(endpoint.endsWith('/') ? endpoint : endpoint + '/') } catch { throw new Error('请输入有效的 WebDAV 目录地址。') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname))) throw new Error('WebDAV 需要 HTTPS 地址。')
  if (url.username || url.password || url.search || url.hash) throw new Error('请将账号和密码填写在单独的输入框中，目录地址不能包含查询参数。')
  return file ? new URL('postern-v1.postern', url) : url
}
