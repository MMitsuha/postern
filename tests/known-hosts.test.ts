import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseKnownHosts } from '../src/shared/known-hosts'

function key(seed: string): string { return Buffer.from(`key-blob-${seed}`).toString('base64') }
function fingerprint(seed: string): string {
  return `SHA256:${createHash('sha256').update(Buffer.from(`key-blob-${seed}`)).digest('base64').replace(/=+$/, '')}`
}

describe('known_hosts import', () => {
  it('normalizes ports, expands comma lists and computes SHA-256 fingerprints', () => {
    const parsed = parseKnownHosts(`
# comment
example.com ssh-ed25519 ${key('one')}
[bracket.example]:2222 ssh-rsa ${key('two')}
comma.example,other.example ssh-ed25519 ${key('three')}
example.com,example.net ssh-ed25519 ${key('four')}
`)
    expect(parsed.entries).toEqual([
      { host: '[example.com]:22', fingerprint: fingerprint('one') },
      { host: '[bracket.example]:2222', fingerprint: fingerprint('two') },
      { host: '[comma.example]:22', fingerprint: fingerprint('three') },
      { host: '[other.example]:22', fingerprint: fingerprint('three') },
      { host: '[example.com]:22', fingerprint: fingerprint('four') },
      { host: '[example.net]:22', fingerprint: fingerprint('four') }
    ])
    expect(parsed.skipped).toBe(0)
  })

  it('skips hashed, marker, wildcard and malformed lines', () => {
    const parsed = parseKnownHosts(`
@cert-authority *.example.com ssh-ed25519 ${key('ca')}
@revoked bad.example.com ssh-ed25519 ${key('revoked')}
|1|hashed= example.com ssh-ed25519 ${key('hashed')}
*.wild.example.com ssh-ed25519 ${key('wild')}
malformed
example.com ssh-ed25519 not-base64!!!
`)
    expect(parsed.entries).toEqual([])
    expect(parsed.skipped).toBe(6)
  })

  it('keeps every key for a host while deduplicating identical pairs', () => {
    const parsed = parseKnownHosts(`
same.example.com ssh-ed25519 ${key('first')}
same.example.com ssh-ed25519 ${key('first')}
same.example.com ssh-ed25519 ${key('second')}
`)
    expect(parsed.entries).toEqual([
      { host: '[same.example.com]:22', fingerprint: fingerprint('first') },
      { host: '[same.example.com]:22', fingerprint: fingerprint('second') }
    ])
  })
})
