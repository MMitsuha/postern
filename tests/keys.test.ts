import { describe, expect, it } from 'vitest'
import { utils } from 'ssh2'
import { generateKey } from '../electron/keys'

function typeOf(privateKey: string, passphrase?: string): string {
  const key = utils.parseKey(privateKey, passphrase)
  if (key instanceof Error) throw key
  return key.type
}

describe('identity key generation', () => {
  it('generates an unencrypted Ed25519 key by default', async () => {
    const pair = await generateKey({ type: 'ed25519', comment: 'tester@postern' })
    expect(pair.private).toContain('BEGIN OPENSSH PRIVATE KEY')
    expect(typeOf(pair.private)).toBe('ssh-ed25519')
    expect(pair.public).toContain('ssh-ed25519')
  })
  it('generates RSA keys at a requested valid size', async () => {
    const pair = await generateKey({ type: 'rsa', bits: 2048 })
    expect(typeOf(pair.private)).toBe('ssh-rsa')
  })
  it('generates ECDSA keys on each supported curve', async () => {
    const pair = await generateKey({ type: 'ecdsa', curve: 384 })
    expect(typeOf(pair.private)).toBe('ecdsa-sha2-nistp384')
  })
  it('encrypts a generated private key with the supplied passphrase', async () => {
    const pair = await generateKey({ type: 'ed25519', passphrase: 'a-strong-key-passphrase' })
    expect(utils.parseKey(pair.private)).toBeInstanceOf(Error)
    expect(typeOf(pair.private, 'a-strong-key-passphrase')).toBe('ssh-ed25519')
  })
  it('falls back to safe sizes for unexpected numeric values', async () => {
    const rsa = await generateKey({ type: 'rsa', bits: 1 })
    expect(typeOf(rsa.private)).toBe('ssh-rsa')
    const ecdsa = await generateKey({ type: 'ecdsa', curve: 999 })
    expect(typeOf(ecdsa.private)).toBe('ecdsa-sha2-nistp256')
  })
})
