// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const host = { id: 'preview-host', name: 'Preview host', address: 'example.com', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
const invalidSnippet = { id: 'invalid-snippet', name: 'x'.repeat(101), command: 'echo invalid', group: '' }
const validSnippet = { id: 'valid-snippet', name: 'Valid', command: 'echo valid', group: '' }

beforeEach(() => { window.localStorage.clear(); vi.resetModules() })
afterEach(() => window.localStorage.clear())

describe('browser preview persistence', () => {
  it('rejects an invalid snippet before changing preview storage', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveHost(host)
    await expect(api.saveSnippet(invalidSnippet)).rejects.toThrow()
    const { api: reloaded } = await import('../src/renderer/api')
    expect((await reloaded.initialize()).workspace.snippets).toEqual([])
  })

  it('keeps valid preview data across a reload and subsequent save after rejected input', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveHost(host)
    await api.saveSnippet(invalidSnippet).catch(() => {})
    vi.resetModules()

    const { api: reloaded } = await import('../src/renderer/api')
    expect((await reloaded.initialize()).workspace.hosts).toEqual([host])
    await reloaded.saveSnippet(validSnippet)
    const state = await reloaded.initialize()
    expect(state.workspace.hosts).toEqual([host])
    expect(state.workspace.snippets).toEqual([validSnippet])
  })
})

describe('browser preview host references', () => {
  it('rejects dangling, self-referencing and cyclic jumps without persisting invalid data', async () => {
    const { api } = await import('../src/renderer/api')
    const jump = { ...host, id: 'jump-host', name: 'Jump' }
    const target = { ...host, id: 'target-host', name: 'Target' }
    await api.saveHost(jump)
    await api.saveHost(target)
    await expect(api.saveHost({ ...target, proxyJumpId: 'missing-host' }, target)).rejects.toThrow('跳板机已不存在')
    await expect(api.saveHost({ ...target, proxyJumpId: 'target-host' }, target)).rejects.toThrow('自身')
    await api.saveHost({ ...target, proxyJumpId: 'jump-host' }, target)
    await expect(api.saveHost({ ...jump, proxyJumpId: target.id }, jump)).rejects.toThrow('循环')
    await expect(api.deleteHost('jump-host')).rejects.toThrow('用作跳板机')
    const state = await api.initialize()
    expect(state.workspace.hosts.find(item => item.id === 'target-host')?.proxyJumpId).toBe('jump-host')
    expect(state.workspace.hosts).toHaveLength(2)
  })
})

describe('editing a workspace after sync', () => {
  it('requires the matching original when updating a host or a snippet', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveHost(host)
    await api.saveSnippet(validSnippet)
    await expect(api.saveHost({ ...host, note: 'overwrite' })).rejects.toThrow('已存在')
    await expect(api.saveSnippet({ ...validSnippet, command: 'overwrite' })).rejects.toThrow('已存在')
    await expect(api.saveHost({ ...host, note: 'wrong target' }, { ...host, id: 'different' })).rejects.toThrow()
    await expect(api.saveSnippet({ ...validSnippet, command: 'wrong target' }, { ...validSnippet, id: 'different' })).rejects.toThrow()
    const { workspace } = await api.initialize()
    expect(workspace.hosts).toEqual([host])
    expect(workspace.snippets).toEqual([validSnippet])
  })

  it('never recreates a host or snippet deleted after the editor was opened', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveHost(host)
    await api.saveSnippet(validSnippet)
    await api.deleteHost(host.id)
    await api.deleteSnippet(validSnippet.id)
    await expect(api.saveHost({ ...host, favorite: true }, host)).rejects.toThrow('已删除')
    await expect(api.saveSnippet({ ...validSnippet, command: 'edited' }, validSnippet)).rejects.toThrow('已删除')
    const { workspace } = await api.initialize()
    expect(workspace.hosts).toEqual([])
    expect(workspace.snippets).toEqual([])
  })

  it('keeps newer host fields on a favorite toggle, but rejects a conflicting change atomically', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveHost(host)
    const remote = { ...host, address: 'new.example.com', note: 'remote' }
    await api.saveHost(remote, host)
    const expected = { ...remote, favorite: true }
    expect((await api.saveHost({ ...host, favorite: true }, host)).hosts).toEqual([expected])
    await expect(api.saveHost({ ...host, name: 'local', note: 'local' }, host)).rejects.toThrow('冲突')
    expect((await api.initialize()).workspace.hosts).toEqual([expected])
  })

  it('validates the merged jump host instead of rejecting a stale untouched reference', async () => {
    const { api } = await import('../src/renderer/api')
    const jump = { ...host, id: 'jump' }
    const original = { ...host, proxyJumpId: jump.id }
    await api.saveHost(jump)
    await api.saveHost(original)
    await api.saveHost(host, original)
    await api.deleteHost(jump.id)
    const updated = await api.saveHost({ ...original, note: 'local' }, original)
    expect(updated.hosts).toEqual([{ ...host, note: 'local' }])
  })

  it('merges disjoint snippet edits, accepts identical changes and rejects conflicting commands', async () => {
    const { api } = await import('../src/renderer/api')
    await api.saveSnippet(validSnippet)
    const remote = { ...validSnippet, command: 'pwd', group: 'ops' }
    await api.saveSnippet(remote, validSnippet)
    const local = { ...validSnippet, name: 'Local', group: 'ops' }
    const expected = { ...remote, name: 'Local' }
    expect((await api.saveSnippet(local, validSnippet)).snippets).toEqual([expected])
    await expect(api.saveSnippet({ ...validSnippet, command: 'date' }, validSnippet)).rejects.toThrow('冲突')
    expect((await api.initialize()).workspace.snippets).toEqual([expected])
  })
})
