import { verify, createPublicKey } from 'node:crypto'
import { z } from 'zod'

// The update feed publishes two files next to each other: latest.json and
// latest.json.sig. The signature is Ed25519 over the exact bytes of
// latest.json, so the release tooling does not need to canonicalize JSON.
const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex')

export const updateFileSchema = z.object({
  url: z.string().min(1).max(2000),
  size: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, '更新包摘要无效')
})
export const updateManifestSchema = z.object({
  format: z.literal('postern-update'),
  manifestVersion: z.literal(1),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, '更新版本号无效'),
  publishedAt: z.string().max(50),
  notes: z.string().max(10000).default(''),
  files: z.record(z.string().max(40), updateFileSchema)
})
export type UpdateManifest = z.infer<typeof updateManifestSchema>
export type UpdateFile = z.infer<typeof updateFileSchema>

export type UpdateInfo = {
  version: string
  publishedAt: string
  notes: string
  file: UpdateFile
  target: string
  manifestUrl: string
}

export const updateTarget = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`

export function updateBaseUrl(value: string): URL {
  let url: URL
  try { url = new URL(value.endsWith('/') ? value : `${value}/`) } catch { throw new Error('更新通道地址无效。') }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('更新通道必须使用 HTTPS。')
  if (url.username || url.password || url.search || url.hash) throw new Error('更新通道地址不能包含凭据或查询参数。')
  return url
}

export function updateArtifactUrl(base: URL, value: string): URL {
  let url: URL
  try { url = new URL(value, base) } catch { throw new Error('更新包地址无效。') }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('更新包必须通过 HTTPS 下载。')
  if (url.username || url.password) throw new Error('更新包地址不能包含凭据。')
  return url
}

function publicKey(value: string) {
  const raw = Buffer.from(value, 'base64')
  if (raw.length !== 32) throw new Error('更新公钥格式无效。')
  return createPublicKey({ key: Buffer.concat([spkiPrefix, raw]), format: 'der', type: 'spki' })
}

export function verifyUpdateSignature(payload: string, signature: string, publicKeyBase64: string): boolean {
  const signatureBytes = Buffer.from(signature.trim(), 'base64')
  if (!signatureBytes.length) return false
  try { return verify(null, Buffer.from(payload, 'utf8'), publicKey(publicKeyBase64), signatureBytes) }
  catch { return false }
}

export function parseVersion(value: string): { core: number[]; prerelease: string[] } {
  const [withoutBuild] = value.replace(/^v/, '').split('+')
  const [core, prerelease = ''] = withoutBuild.split('-', 2)
  const parts = core.split('.').map(part => Number(part))
  if (parts.length !== 3 || parts.some(part => !Number.isInteger(part) || part < 0)) throw new Error(`无法比较版本：${value}`)
  return { core: parts, prerelease: prerelease ? prerelease.split('.') : [] }
}

// Semantic-version ordering for the stable numeric versions Postern ships.
// A release sorts after its prereleases; numeric identifiers sort numerically.
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left), b = parseVersion(right)
  for (let index = 0; index < 3; index++) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0
  if (!a.prerelease.length) return 1
  if (!b.prerelease.length) return -1
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    if (a.prerelease[index] === undefined) return -1
    if (b.prerelease[index] === undefined) return 1
    const x = a.prerelease[index], y = b.prerelease[index]
    if (x === y) continue
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y)
    if (numeric) return Number(x) < Number(y) ? -1 : 1
    if (/^\d+$/.test(x)) return -1
    if (/^\d+$/.test(y)) return 1
    return x < y ? -1 : 1
  }
  return 0
}

export function updateInfoFromManifest(manifest: UpdateManifest, base: URL, target: string): UpdateInfo {
  const file = manifest.files[target]
  if (!file) throw new Error(`此版本没有适用于 ${target} 的更新包。`)
  return {
    version: manifest.version,
    publishedAt: manifest.publishedAt,
    notes: manifest.notes,
    file,
    target,
    manifestUrl: new URL('latest.json', base).toString()
  }
}

export function resolveUpdateFileUrl(info: UpdateInfo): URL {
  return updateArtifactUrl(new URL(info.manifestUrl), info.file.url)
}
