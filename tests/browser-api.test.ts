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
    await expect(api.saveHost({ ...target, proxyJumpId: 'missing-host' })).rejects.toThrow('跳板机已不存在')
    await expect(api.saveHost({ ...target, proxyJumpId: 'target-host' })).rejects.toThrow('自身')
    await api.saveHost({ ...target, proxyJumpId: 'jump-host' })
    await expect(api.deleteHost('jump-host')).rejects.toThrow('用作跳板机')
    const state = await api.initialize()
    expect(state.workspace.hosts.find(item => item.id === 'target-host')?.proxyJumpId).toBe('jump-host')
    expect(state.workspace.hosts).toHaveLength(2)
  })
})
