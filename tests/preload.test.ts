import { expect, it, vi } from 'vitest'
import type { PosternAPI } from '../src/shared/api'

const { expose, send, invoke } = vi.hoisted(() => ({ expose: vi.fn(), send: vi.fn(), invoke: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { send, invoke }
}))
import '../electron/preload'

const api = expose.mock.calls.find(([name]) => name === 'postern')![1] as PosternAPI

it('preserves long terminal input in ordered IPC messages without splitting a surrogate pair', () => {
  const data = 'x'.repeat(99999) + '\u{20000}' + 'y'.repeat(150000)
  api.write('session', data)
  const chunks = send.mock.calls.map(([channel, payload]) => {
    expect(channel).toBe('ssh:write')
    expect(payload.sessionId).toBe('session')
    expect(payload.data.length).toBeLessThanOrEqual(100000)
    return Buffer.from(payload.data)
  })
  expect(Buffer.concat(chunks).toString() === data).toBe(true)
})

it('passes original records to the main process for optimistic concurrency checks', async () => {
  const original = { id: 's', name: 'original', command: 'pwd', group: '' }
  const snippet = { ...original, name: 'edited' }
  await api.saveSnippet(snippet, original)
  expect(invoke).toHaveBeenCalledWith('snippet:save', { snippet, original })
})
