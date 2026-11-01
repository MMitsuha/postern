import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, hostSchema, workspaceSchema, type Host } from '../src/shared/schema'

function fixtureHost(): Host { return { id: 'test-host', name: 'Test host', address: '127.0.0.1', port: 22, username: 'tester', group: 'Tests', identityId: '', note: '', favorite: false } }

describe('untrusted workspace validation', () => {
  it('rejects invalid ports and shell metacharacters in addresses', () => {
    const host = fixtureHost()
    expect(hostSchema.safeParse({ ...host, port: 70000 }).success).toBe(false)
    expect(hostSchema.safeParse({ ...host, address: 'example.com; rm -rf /' }).success).toBe(false)
    expect(hostSchema.safeParse({ ...host, address: '2001:db8::1' }).success).toBe(true)
  })
  it('rejects duplicate identifiers and dangling identity references', () => {
    const workspace = createWorkspace()
    workspace.hosts.push(fixtureHost())
    workspace.hosts.push(workspace.hosts[0])
    expect(workspaceSchema.safeParse(workspace).success).toBe(false)
    workspace.hosts.pop(); workspace.hosts[0].identityId = 'nonexistent'
    expect(workspaceSchema.safeParse(workspace).success).toBe(false)
  })
  it('rejects restored identities with missing credentials', () => {
    const workspace = createWorkspace()
    workspace.identities.push({ id: 'identity', name: 'Password', kind: 'password', username: 'root', createdAt: '', publicKey: '', fingerprint: '' })
    expect(backupSchema.safeParse({ format: 'postern-vault', version: 1, createdAt: '', workspace, secrets: {}, knownHosts: {} }).success).toBe(false)
  })
})
