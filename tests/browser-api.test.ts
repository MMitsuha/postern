// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const host = { id: 'preview-host', name: 'Preview host', address: 'example.com', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false }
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
