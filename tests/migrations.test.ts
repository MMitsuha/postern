import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { backupSchema, workspaceSchema } from '../src/shared/schema'

const host = { id: 'demo-atlas-01', name: 'Legacy host', address: '127.0.0.1', port: 22, username: 'tester', group: 'Tests', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
const snippet = { id: 'sn-disk', name: '磁盘使用情况', command: 'df -h', group: '系统维护' }
describe('removing retired example data', () => {
  it('starts with an empty workspace and independently owned arrays', () => {
    const first = createWorkspace(), second = createWorkspace()
    expect(first.hosts).toEqual([]); expect(first.identities).toEqual([]); expect(first.snippets).toEqual([])
    first.hosts.push(host)
    expect(second.hosts).toEqual([])
  })
  it('strips legacy host flags without deleting hosts and removes untouched snippets', () => {
    const stored = { ...createWorkspace(), hosts: [{ ...host, demo: true }], snippets: [snippet] }
    const migrated = workspaceSchema.parse(stored)
    expect(migrated.hosts).toEqual([host]); expect(migrated.snippets).toEqual([])
    expect(workspaceSchema.parse(migrated)).toEqual(migrated)
    expect(stored.hosts).toHaveLength(1)
  })
  it('preserves converted hosts, edited legacy hosts, edited snippets and user-created matching commands', () => {
    const converted = { ...host, id: 'converted-host' }
    const editedLegacy = { ...host, address: 'production.example.com', note: 'User owned' }
    const stored = { ...createWorkspace(), hosts: [{ ...converted, demo: false }, { ...editedLegacy, demo: true }, { ...host, id: 'user-host' }], snippets: [{ ...snippet, command: 'df -h /data' }, { ...snippet, id: 'user-snippet' }] }
    const migrated = workspaceSchema.parse(stored)
    expect(migrated.hosts).toEqual([converted, editedLegacy, { ...host, id: 'user-host' }])
    expect(migrated.snippets).toEqual(stored.snippets)
    expect(workspaceSchema.parse(migrated)).toEqual(migrated)
  })
  it('also preserves hosts and removes old snippets when validating a restored backup', () => {
    const workspace = { ...createWorkspace(), hosts: [{ ...host, demo: true }], snippets: [snippet] }
    const restored = backupSchema.parse({ format: 'postern-vault', version: 1, createdAt: new Date().toISOString(), workspace, secrets: {}, knownHosts: { '[127.0.0.1]:22': 'SHA256:test' } })
    expect(restored.workspace.hosts).toEqual([host]); expect(restored.workspace.snippets).toEqual([])
    expect(restored.knownHosts).toEqual({ '[127.0.0.1]:22': 'SHA256:test' })
    expect(restored.workspace.settings).toEqual(workspace.settings)
    expect(backupSchema.parse(restored)).toEqual(restored)
  })
})
