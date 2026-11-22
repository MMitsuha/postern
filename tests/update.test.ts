import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { UpdateService } from '../electron/update'
import { compareVersions, updateBaseUrl, verifyUpdateSignature } from '../src/shared/update'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicBase64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
const artifact = Buffer.from('signed update artifact bytes')
const artifactHash = createHash('sha256').update(artifact).digest('hex')
let server: Server, endpoint = '', manifestPayload = '', manifestSignature = '', artifactBody = artifact
let slow = false

function manifest(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    format: 'postern-update', manifestVersion: 1, version: '1.0.1', publishedAt: '2026-11-22T00:00:00.000Z', notes: '安全修复与改进',
    files: { 'darwin-arm64': { url: 'artifact.dmg', size: artifact.length, sha256: artifactHash } },
    ...overrides
  }, null, 2)
}
function signManifest(payload: string, key = privateKey) { return sign(null, Buffer.from(payload), key).toString('base64') }
function service(options: { version?: string; target?: string; url?: string; key?: string } = {}) {
  return new UpdateService({
    url: options.url ?? endpoint,
    publicKey: options.key ?? publicBase64,
    currentVersion: options.version ?? '1.0.0',
    target: options.target ?? 'darwin-arm64'
  })
}

beforeAll(async () => {
  server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (request.url === '/latest.json') { response.end(manifestPayload); return }
    if (request.url === '/latest.json.sig') { response.end(manifestSignature); return }
    if (request.url === '/artifact.dmg') { response.end(artifactBody); return }
    if (request.url === '/slow.dmg') {
      slow = true
      response.writeHead(200, { 'Content-Length': '100000' })
      const timer = setInterval(() => { if (response.writableEnded || response.destroyed) { clearInterval(timer); return } response.write(Buffer.alloc(1024, 1)) }, 10)
      request.on('close', () => clearInterval(timer))
      return
    }
    response.statusCode = 404; response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })
beforeEach(() => {
  manifestPayload = manifest(); manifestSignature = signManifest(manifestPayload); artifactBody = artifact; slow = false
})
const directories: string[] = []
async function directory() { const path = await mkdtemp(join(tmpdir(), 'postern-update-')); directories.push(path); return path }
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

describe('update manifest security', () => {
  it('compares stable and prerelease semantic versions', () => {
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0', '1.0.0-beta.2')).toBe(1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1)
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1)
  })
  it('requires HTTPS except for loopback and rejects embedded credentials', () => {
    expect(() => updateBaseUrl('http://example.com/updates')).toThrow('HTTPS')
    expect(() => updateBaseUrl('https://user:pass@example.com/updates')).toThrow('凭据')
    expect(updateBaseUrl('http://127.0.0.1:8080/updates/').protocol).toBe('http:')
  })
  it('verifies exact manifest bytes and rejects tampering or a different key', () => {
    expect(verifyUpdateSignature(manifestPayload, manifestSignature, publicBase64)).toBe(true)
    expect(verifyUpdateSignature(`${manifestPayload} `, manifestSignature, publicBase64)).toBe(false)
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
    expect(verifyUpdateSignature(manifestPayload, manifestSignature, other)).toBe(false)
  })
})

describe('signed update checks and downloads', () => {
  it('returns a newer signed release for the current platform', async () => {
    const info = await service().check()
    expect(info).toMatchObject({ version: '1.0.1', target: 'darwin-arm64', notes: '安全修复与改进' })
    expect(info?.file.sha256).toBe(artifactHash)
  })
  it('returns no update for the same or a newer installed version', async () => {
    expect(await service({ version: '1.0.1' }).check()).toBeNull()
    expect(await service({ version: '1.2.0' }).check()).toBeNull()
  })
  it('rejects a tampered signature and a missing platform artifact', async () => {
    manifestSignature = signManifest(manifestPayload, generateKeyPairSync('ed25519').privateKey)
    await expect(service().check()).rejects.toThrow('签名无效')
    manifestSignature = signManifest(manifestPayload)
    manifestPayload = manifest({ files: {} }); manifestSignature = signManifest(manifestPayload)
    await expect(service().check()).rejects.toThrow('没有适用于')
  })
  it('downloads, verifies and writes the exact artifact with progress', async () => {
    const info = await service().check(), output = await directory(), progress: number[] = []
    const result = await service().download(info!, output, event => progress.push(event.transferred))
    expect(result.name).toBe('artifact.dmg')
    expect(await readFile(join(output, result.name))).toEqual(artifact)
    expect(progress.at(-1)).toBe(artifact.length)
    expect(await readdir(output)).toEqual(['artifact.dmg'])
  })
  it('rejects a hash mismatch and removes partial files', async () => {
    const info = await service().check(), output = await directory()
    info!.file.sha256 = '0'.repeat(64)
    await expect(service().download(info!, output)).rejects.toThrow('SHA-256')
    expect(await readdir(output)).toEqual([])
  })
  it('rejects truncated or oversized artifacts', async () => {
    const info = await service().check(), truncated = await directory()
    artifactBody = artifact.subarray(0, 5)
    await expect(service().download(info!, truncated)).rejects.toThrow('大小')
    expect(await readdir(truncated)).toEqual([])
    const oversized = await directory()
    artifactBody = Buffer.concat([artifact, Buffer.from('extra')])
    info!.file.size = artifact.length
    await expect(service().download(info!, oversized)).rejects.toThrow('超过声明大小')
    expect(await readdir(oversized)).toEqual([])
  })
  it('can cancel an in-flight download without leaving partial files', async () => {
    manifestPayload = manifest({ files: { 'darwin-arm64': { url: 'slow.dmg', size: 100000, sha256: '0'.repeat(64) } } })
    manifestSignature = signManifest(manifestPayload)
    const info = await service().check(), output = await directory(), client = service()
    const running = client.download(info!, output)
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(slow).toBe(true)
    client.cancel()
    await expect(running).rejects.toThrow('已取消')
    expect(await readdir(output)).toEqual([])
  })
})

describe('update release tooling', () => {
  it('generates a key pair and a manifest whose bytes verify with the published key', async () => {
    const { spawnSync } = await import('node:child_process')
    const { writeFile } = await import('node:fs/promises')
    const directory = await mkdtemp(join(tmpdir(), 'postern-update-tools-'))
    try {
      const keyFile = join(directory, 'update-private.pem')
      const generated = spawnSync(process.execPath, ['scripts/update-key.mjs', keyFile], { encoding: 'utf8' })
      expect(generated.status).toBe(0)
      const publicLine = generated.stdout.split('\n').find(line => line.startsWith('POSTERN_UPDATE_PUBLIC_KEY='))
      expect(publicLine).toBeTruthy()
      const publishedKey = publicLine!.slice('POSTERN_UPDATE_PUBLIC_KEY='.length)
      const artifactFile = join(directory, 'Postern-1.0.1-test.bin')
      await writeFile(artifactFile, 'release artifact')
      const manifest = spawnSync(process.execPath, ['scripts/make-update-manifest.mjs', '--version', '1.0.1', '--file', 'darwin-arm64=' + artifactFile, '--notes', 'Tooling test', '--out', join(directory, 'feed')], {
        encoding: 'utf8', env: { ...process.env, POSTERN_UPDATE_PRIVATE_KEY: keyFile }
      })
      expect(manifest.status).toBe(0)
      const payload = await readFile(join(directory, 'feed', 'latest.json'), 'utf8')
      const signature = await readFile(join(directory, 'feed', 'latest.json.sig'), 'utf8')
      expect(verifyUpdateSignature(payload, signature, publishedKey)).toBe(true)
      expect(JSON.parse(payload).files['darwin-arm64'].sha256).toBe(createHash('sha256').update('release artifact').digest('hex'))
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
})
