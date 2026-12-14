import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema, workspaceSchema, type Tunnel } from '../src/shared/schema'
import { editTunnel, removeTunnel } from '../src/shared/tunnels'

const host = hostSchema.parse({ id: 'h', name: 'A', address: 'example.org', port: 22, username: 'u', group: '', identityId: '', note: '', favorite: false })
const rule: Tunnel = { id: 'r', name: 'Docs', favorite: false, hostId: 'h', route: { kind: 'local', localPort: 3000, remoteHost: 'localhost', remotePort: 80 } }

describe('tunnel profiles', () => {
  it('loads old workspaces, persists a favorite and rejects stale edits and deletions', () => {
    const workspace = workspaceSchema.parse({ ...createWorkspace(), hosts: [host] })
    editTunnel(workspace, rule)
    const updated = { ...rule, favorite: true }
    editTunnel(workspace, updated, rule)
    expect(workspaceSchema.parse(workspace).tunnels).toEqual([updated])
    expect(() => editTunnel(workspace, { ...rule, name: 'other' }, rule)).toThrow()
    expect(() => removeTunnel(workspace, rule)).toThrow()
    removeTunnel(workspace, updated)
    expect(workspace.tunnels ?? []).toEqual([])
  })
  it('rejects duplicate routes, missing hosts, invalid ports and session data', () => {
    const workspace = { ...createWorkspace(), hosts: [host] }
    editTunnel(workspace, rule)
    expect(() => editTunnel(workspace, { ...rule, id: 'copy' })).toThrow()
    expect(() => editTunnel(workspace, { ...rule, id: 'other', hostId: 'gone' })).toThrow()
    for (const invalid of [{ ...rule, sessionId: 'x' }, { ...rule, hostId: 'deleted' }, { ...rule, route: { kind: 'dynamic', localPort: 0 } }]) {
      expect(workspaceSchema.safeParse({ ...workspace, tunnels: [invalid] }).success).toBe(false)
    }
  })
})
