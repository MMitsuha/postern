import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, workspaceSchema } from '../src/shared/schema'

const host = { id: 'demo-atlas-01', name: 'Legacy host', address: '127.0.0.1', port: 22, username: 'tester', group: 'Tests', identityId: '', note: '', favorite: false }
const snippet = { id: 'sn-disk', name: '磁盘使用情况', command: 'df -h', group: '系统维护' }
describe('removing retired example data', () => {
  it('starts with an empty workspace and independently owned arrays', () => {
    const first = createWorkspace(), second = createWorkspace()
    expect(first.hosts).toEqual([]); expect(first.identities).toEqual([]); expect(first.snippets).toEqual([])
    first.hosts.push(host)
    expect(second.hosts).toEqual([])
  })
  it('removes retired hosts and untouched snippets from persisted data', () => {
    const stored = { ...createWorkspace(), hosts: [{ ...host, demo: true }], snippets: [snippet] }
    const migrated = workspaceSchema.parse(stored)
    expect(migrated.hosts).toEqual([]); expect(migrated.snippets).toEqual([])
    expect(stored.hosts).toHaveLength(1)
  })
  it('preserves converted hosts, edited snippets and user-created matching commands', () => {
    const stored = { ...createWorkspace(), hosts: [{ ...host, demo: false }, { ...host, id: 'user-host' }], snippets: [{ ...snippet, command: 'df -h /data' }, { ...snippet, id: 'user-snippet' }] }
    const migrated = workspaceSchema.parse(stored)
    expect(migrated.hosts).toEqual([host, { ...host, id: 'user-host' }])
    expect(migrated.snippets).toEqual(stored.snippets)
    expect(workspaceSchema.parse(migrated)).toEqual(migrated)
  })
  it('also removes old examples when validating a restored backup', () => {
    const workspace = { ...createWorkspace(), hosts: [{ ...host, demo: true }], snippets: [snippet] }
    const restored = backupSchema.parse({ format: 'postern-vault', version: 1, createdAt: new Date().toISOString(), workspace, secrets: {}, knownHosts: { '[127.0.0.1]:22': 'SHA256:test' } })
    expect(restored.workspace.hosts).toEqual([]); expect(restored.workspace.snippets).toEqual([])
    expect(restored.knownHosts).toEqual({ '[127.0.0.1]:22': 'SHA256:test' })
    expect(restored.workspace.settings).toEqual(workspace.settings)
  })
})
