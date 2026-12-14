import { describe, expect, it } from 'vitest'
import { parseQuickAddress } from '../src/shared/quick-connect'
import { connectSchema } from '../src/shared/schema'

describe('quick connections', () => {
  it.each([
    ['  db.internal  ', { address: 'db.internal' }],
    ['192.0.2.2:2222', { address: '192.0.2.2', port: 2222 }],
    ['admin@host', { username: 'admin', address: 'host' }],
    ['ssh://dev@host:2200', { username: 'dev', address: 'host', port: 2200 }],
    ['ssh -p 2222 -- User@web', { username: 'User', address: 'web', port: 2222 }],
    ['2001:db8::10', { address: '2001:db8::10' }],
    ['user@[2001:db8::1]:22', { username: 'user', address: '2001:db8::1', port: 22 }]
  ])('parses %s without executing a command', (input, expected) => {
    expect(parseQuickAddress(input)).toEqual(expected)
  })

  it.each(['', 'bad host', 'host:0', 'host:65536', 'host:22abc', 'host:', 'a@b@c', '@host',
    'ssh://user:pass@host', 'https://host', 'user@host/path', 'user@host;pwd', 'ssh host pwd',
    'ssh -p 2222 user@host:22', '[host]:23', 'a:b:c', '[::1', '999.0.0.1', '-v'])('rejects %s', input => {
    expect(() => parseQuickAddress(input)).toThrow()
  })

  it('accepts exactly one source and rejects executable fields on temporary targets', () => {
    const base = { sessionId: 'a', cols: 80, rows: 24 }
    const quickTarget = { username: 'tester', address: 'localhost', port: 22, identityId: '' }
    expect(connectSchema.safeParse({ ...base, quickTarget }).success).toBe(true)
    expect(connectSchema.safeParse({ ...base, hostId: 'saved', quickTarget }).success).toBe(false)
    expect(connectSchema.safeParse({ ...base, quickTarget: { ...quickTarget, startupCommand: 'pwd' } }).success).toBe(false)
    expect(connectSchema.safeParse({ ...base, quickTarget: { ...quickTarget, address: 'a:b:c' } }).success).toBe(false)
  })
})
