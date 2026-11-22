import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cloudUrl, downloadBackup, testCloud, uploadBackup } from '../electron/cloud'

let server: Server, endpoint = '', stored = ''
type Request = { method: string; authorization: string; depth: string; body: string }
let requests: Request[] = []
let respond: (request: IncomingMessage, response: ServerResponse, body: string) => boolean

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString()
      requests.push({ method: request.method ?? '', authorization: String(request.headers.authorization ?? ''), depth: String(request.headers.depth ?? ''), body })
      if (respond(request, response, body)) return
      response.statusCode = 405; response.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dav/`
})
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })
beforeEach(() => {
  requests = []; stored = ''
  respond = (request, response, body) => {
    if (request.method === 'PROPFIND') { response.statusCode = 207; response.end(); return true }
    if (request.method === 'PUT') { stored = body; response.statusCode = 201; response.end(); return true }
    if (request.method === 'GET') { response.statusCode = 200; response.end(stored); return true }
    return false
  }
})

describe('WebDAV transport', () => {
  it('restricts plaintext HTTP to loopback and rejects embedded credentials or queries', () => {
    expect(() => cloudUrl('http://example.com/dav')).toThrow('HTTPS')
    expect(() => cloudUrl('not a url')).toThrow('有效')
    expect(() => cloudUrl('https://user:pass@example.com/dav')).toThrow('单独的输入框')
    expect(() => cloudUrl('https://example.com/dav?token=x')).toThrow('查询参数')
    expect(cloudUrl('http://127.0.0.1:8080/dav').pathname).toBe('/dav/')
    expect(cloudUrl('http://127.0.0.1:8080/dav', true).pathname).toBe('/dav/postern-v1.postern')
  })

  it('tests the directory with an authenticated PROPFIND and Depth 0', async () => {
    await testCloud({ endpoint, username: 'user', password: 'app-password' })
    expect(requests).toHaveLength(1)
    expect(requests[0].method).toBe('PROPFIND')
    expect(requests[0].depth).toBe('0')
    expect(requests[0].authorization).toBe(`Basic ${Buffer.from('user:app-password').toString('base64')}`)
  })

  it('uploads and downloads the encrypted envelope without modification', async () => {
    const payload = '{"format":"postern-encrypted","data":"ciphertext"}'
    await uploadBackup({ endpoint, username: 'user', password: 'pw' }, payload)
    expect(requests[0]).toMatchObject({ method: 'PUT', body: payload })
    expect(await downloadBackup({ endpoint, username: 'user', password: 'pw' })).toBe(payload)
  })

  it('maps authentication, directory and missing-backup failures to actionable messages', async () => {
    respond = (_request, response) => { response.statusCode = 401; response.end(); return true }
    await expect(testCloud({ endpoint, username: 'user', password: 'bad' })).rejects.toThrow('拒绝访问')
    respond = (_request, response) => { response.statusCode = 404; response.end(); return true }
    await expect(testCloud({ endpoint, username: 'user', password: 'pw' })).rejects.toThrow('目录不存在')
    await expect(downloadBackup({ endpoint, username: 'user', password: 'pw' })).rejects.toThrow('云端尚无备份')
  })

  it('rejects oversized downloads before reading the body', async () => {
    respond = (request, response) => {
      if (request.method === 'GET') { response.writeHead(200, { 'Content-Length': String(21 * 1024 * 1024) }); response.end(); return true }
      return false
    }
    await expect(downloadBackup({ endpoint, username: 'user', password: 'pw' })).rejects.toThrow('超过大小限制')
  })

  it('reports unreachable servers without leaking credentials', async () => {
    const closed = createServer(); await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as AddressInfo).port
    await new Promise<void>(resolve => closed.close(() => resolve()))
    await expect(testCloud({ endpoint: `http://127.0.0.1:${port}/dav/`, username: 'user', password: 'secret' })).rejects.toThrow('无法连接 WebDAV 服务器')
  })
})
