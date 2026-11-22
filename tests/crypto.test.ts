import { describe, expect, it } from 'vitest'
import { decryptBackup, encryptBackup } from '../electron/crypto'
import { createWorkspace } from '../src/shared/defaults'
import type { Backup } from '../src/shared/schema'

const passphrase = 'a-long-backup-passphrase-2026'
function fixture(): Backup {
  const workspace = createWorkspace()
  workspace.hosts.push({ id: 'test-host', name: 'Private backup host', address: '127.0.0.1', port: 22, username: 'tester', group: 'Tests', identityId: 'secret-id', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false })
  workspace.identities.push({ id: 'secret-id', name: 'Production key', kind: 'key', username: 'deploy', publicKey: 'ssh-ed25519 test', fingerprint: 'SHA256:test', createdAt: new Date().toISOString() })
  return { format: 'postern-vault', version: 1, createdAt: new Date().toISOString(), workspace, secrets: { 'secret-id': { privateKey: 'highly-sensitive-private-key', password: 'sensitive-password' } }, knownHosts: { '[example.com]:22': 'SHA256:verified' } }
}
describe('encrypted portable backup', () => {
  it('round trips hosts, credentials, settings and pinned fingerprints without plaintext in the envelope', async () => {
    const data = fixture(), encrypted = await encryptBackup(data, passphrase)
    expect(encrypted).not.toContain('highly-sensitive-private-key')
    expect(encrypted).not.toContain('Private backup host')
    expect(encrypted).not.toContain(passphrase)
    expect(await decryptBackup(encrypted, passphrase)).toEqual(data)
  })
  it('uses a fresh salt and nonce for every backup', async () => {
    const data = fixture(), a = JSON.parse(await encryptBackup(data, passphrase)), b = JSON.parse(await encryptBackup(data, passphrase))
    expect(a.salt).not.toBe(b.salt); expect(a.iv).not.toBe(b.iv); expect(a.data).not.toBe(b.data)
  })
  it('rejects the wrong passphrase without exposing data', async () => {
    const encrypted = await encryptBackup(fixture(), passphrase)
    await expect(decryptBackup(encrypted, 'a-different-password')).rejects.toThrow('口令不正确')
  })
  it('authenticates ciphertext and tags', async () => {
    const encrypted = JSON.parse(await encryptBackup(fixture(), passphrase))
    encrypted.data = (encrypted.data[0] === 'A' ? 'B' : 'A') + encrypted.data.slice(1)
    await expect(decryptBackup(JSON.stringify(encrypted), passphrase)).rejects.toThrow('文件已被修改')
  })
  it('rejects unsupported envelope formats and unbounded crypto parameters', async () => {
    const encrypted = JSON.parse(await encryptBackup(fixture(), passphrase))
    encrypted.version = 999
    await expect(decryptBackup(JSON.stringify(encrypted), passphrase)).rejects.toThrow('备份格式')
    encrypted.version = 1; encrypted.kdf = 'arbitrary-kdf'
    await expect(decryptBackup(JSON.stringify(encrypted), passphrase)).rejects.toThrow('备份格式')
  })
  it('requires at least 12 characters for a new backup', async () => {
    await expect(encryptBackup(fixture(), 'short')).rejects.toThrow('12–1024')
  })
})
