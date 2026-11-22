import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, unlink } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  compareVersions, updateBaseUrl, updateInfoFromManifest, updateManifestSchema,
  updateTarget, verifyUpdateSignature, resolveUpdateFileUrl, type UpdateInfo
} from '../src/shared/update'

const MANIFEST_LIMIT = 256 * 1024
const SIGNATURE_LIMIT = 8 * 1024
const DOWNLOAD_LIMIT = 2 * 1024 * 1024 * 1024

export type UpdateProgress = { transferred: number; total: number }
export type DownloadUpdateResult = { name: string }
type UpdateServiceOptions = { url: string; publicKey: string; currentVersion: string; target?: string }

async function fetchLimited(url: URL, limit: number, signal: AbortSignal): Promise<string> {
  let response: Response
  try {
    response = await fetch(url, { redirect: 'error', signal, headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Postern-Update' } })
  } catch { throw new Error('无法连接更新服务器，请检查网络。') }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404) throw new Error('更新通道不存在。')
    throw new Error(`更新服务器返回 HTTP ${response.status}。`)
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel(); throw new Error('更新清单超过大小限制。') }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('更新服务器返回了空响应。')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw new Error('更新清单超过大小限制。')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8')
}

function artifactName(info: UpdateInfo, url: URL): string {
  let name = ''
  try { name = basename(decodeURIComponent(url.pathname)) } catch { /* fall back below */ }
  if (!name || name === '.' || name === '..' || !/^[A-Za-z0-9._-]{1,160}$/.test(name)) {
    name = `Postern-${info.version}-${info.target}${extname(name || '') || ''}`
  }
  return name.replace(/^\.+/, '') || `Postern-${info.version}-${info.target}`
}

export class UpdateService {
  private currentVersion: string
  private publicKey: string
  private url: string
  private target: string
  private controller: AbortController | null = null
  constructor(options: UpdateServiceOptions) {
    this.url = options.url.trim()
    this.publicKey = options.publicKey.trim()
    this.currentVersion = options.currentVersion
    this.target = options.target ?? updateTarget()
  }
  get configured(): boolean { return !!this.url && !!this.publicKey }
  get checkingTarget(): string { return this.target }

  async check(): Promise<UpdateInfo | null> {
    if (!this.configured) throw new Error('此构建未配置更新通道。')
    const base = updateBaseUrl(this.url)
    const manifestUrl = new URL('latest.json', base), signatureUrl = new URL('latest.json.sig', base)
    const [payload, signature] = await Promise.all([
      fetchLimited(manifestUrl, MANIFEST_LIMIT, AbortSignal.timeout(15000)),
      fetchLimited(signatureUrl, SIGNATURE_LIMIT, AbortSignal.timeout(15000))
    ])
    if (!verifyUpdateSignature(payload, signature, this.publicKey)) throw new Error('更新清单签名无效，已拒绝此更新。')
    let parsed: unknown
    try { parsed = JSON.parse(payload) } catch { throw new Error('更新清单不是有效 JSON。') }
    const manifest = updateManifestSchema.safeParse(parsed)
    if (!manifest.success) throw new Error(`更新清单无效：${manifest.error.issues[0]?.message ?? '格式错误'}`)
    if (compareVersions(manifest.data.version, this.currentVersion) <= 0) return null
    const info = updateInfoFromManifest(manifest.data, base, this.target)
    resolveUpdateFileUrl(info)
    return info
  }

  async download(info: UpdateInfo, directory: string, onProgress?: (progress: UpdateProgress) => void): Promise<DownloadUpdateResult> {
    if (this.controller) throw new Error('已有更新正在下载。')
    const url = resolveUpdateFileUrl(info)
    const name = artifactName(info, url)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const target = join(directory, name)
    const temporary = join(directory, `.${name}.${process.pid}.${Date.now()}.part`)
    const controller = new AbortController()
    this.controller = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000)])
    let response: Response
    try {
      response = await fetch(url, { redirect: 'error', signal, headers: { 'User-Agent': 'Postern-Update' } })
    } catch {
      this.controller = null
      if (controller.signal.aborted) throw new Error('更新下载已取消。')
      throw new Error('无法下载更新包，请检查网络。')
    }
    if (!response.ok) {
      this.controller = null
      await response.body?.cancel()
      throw new Error(`下载更新失败（HTTP ${response.status}）。`)
    }
    if (!response.body) { this.controller = null; throw new Error('更新服务器返回了空文件。') }
    const hash = createHash('sha256')
    let transferred = 0, lastProgress = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        transferred += chunk.length
        if (transferred > info.file.size || transferred > DOWNLOAD_LIMIT) { callback(new Error('更新包超过声明大小。')); return }
        hash.update(chunk)
        const now = Date.now()
        if (onProgress && (now - lastProgress > 100 || transferred === info.file.size)) { lastProgress = now; onProgress({ transferred, total: info.file.size }) }
        callback(null, chunk)
      }
    })
    try {
      await pipeline(Readable.fromWeb(response.body as import('stream/web').ReadableStream), counter, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal })
      if (transferred !== info.file.size) throw new Error('更新包大小与签名清单不一致。')
      const digest = hash.digest('hex')
      if (digest !== info.file.sha256) throw new Error('更新包 SHA-256 校验失败，已拒绝。')
      await rename(temporary, target)
      onProgress?.({ transferred, total: info.file.size })
      return { name }
    } catch (error) {
      await unlink(temporary).catch(() => {})
      if (controller.signal.aborted) throw new Error('更新下载已取消。')
      throw error
    } finally { this.controller = null }
  }

  cancel(): void { this.controller?.abort() }
}
