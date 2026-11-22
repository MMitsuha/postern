import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, forwardSchema, hostSchema, workspaceSchema, type Host } from '../src/shared/schema'

function fixtureHost(): Host { return { id: 'test-host', name: 'Test host', address: '127.0.0.1', port: 22, username: 'tester', group: 'Tests', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false } }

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

describe('jump host and preference validation', () => {
  it('fills new host and terminal preference defaults for older workspaces', () => {
    const host = hostSchema.parse({ id: 'older', name: 'Older', address: 'example.com', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false })
    expect(host.proxyJumpId).toBe(''); expect(host.startupCommand).toBe(''); expect(host.agentForward).toBe(false)
    const workspace = { ...createWorkspace() }
    delete (workspace.settings as Partial<typeof workspace.settings>).fontFamily
    delete (workspace.settings as Partial<typeof workspace.settings>).scrollback
    const parsed = workspaceSchema.parse(workspace)
    expect(parsed.settings.fontFamily).toBe('plex')
    expect(parsed.settings.scrollback).toBe(10000)
  })
  it('rejects missing, self-referencing and cyclic jump hosts', () => {
    const workspace = createWorkspace()
    workspace.hosts.push({ ...fixtureHost(), id: 'a', proxyJumpId: 'missing' })
    expect(workspaceSchema.safeParse(workspace).success).toBe(false)
    workspace.hosts[0].proxyJumpId = 'a'
    expect(workspaceSchema.safeParse(workspace).success).toBe(false)
    workspace.hosts[0].proxyJumpId = 'b'
    workspace.hosts.push({ ...fixtureHost(), id: 'b', proxyJumpId: 'a' })
    expect(workspaceSchema.safeParse(workspace).success).toBe(false)
    workspace.hosts[1].proxyJumpId = ''
    expect(workspaceSchema.safeParse(workspace).success).toBe(true)
  })
  it('validates local, remote and dynamic tunnel shapes independently', () => {
    const workspace = createWorkspace()
    const base = { sessionId: 'session' }
    expect(workspace.hosts).toBeDefined()
    expect(forwardSchema.safeParse({ ...base, kind: 'local', localPort: 10000, remoteHost: '127.0.0.1', remotePort: 80 }).success).toBe(true)
    expect(forwardSchema.safeParse({ ...base, kind: 'local', localPort: 80, remoteHost: '127.0.0.1', remotePort: 80 }).success).toBe(false)
    const remote = forwardSchema.parse({ ...base, kind: 'remote', bindPort: 9000, targetPort: 3000 })
    expect(remote.kind).toBe('remote')
    if (remote.kind === 'remote') {
      expect(remote.bindAddress).toBe('127.0.0.1'); expect(remote.targetHost).toBe('127.0.0.1')
    }
    expect(forwardSchema.safeParse({ ...base, kind: 'dynamic', localPort: 80 }).success).toBe(false)
    expect(forwardSchema.safeParse({ ...base, kind: 'dynamic', localPort: 10800 }).success).toBe(true)
  })
})
