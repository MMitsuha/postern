// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OperationsDialog } from '../src/renderer/components/OperationsDialog'
import { api } from '../src/renderer/api'
import { canBroadcast, isUserInput } from '../src/renderer/broadcast'
import type { Session } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const sessions: Session[] = ['alpha', 'beta', 'gamma', 'files', 'stale'].map(id => ({
  id, status: id === 'stale' ? 'restored' : 'connected', tool: id === 'files' ? 'files' : undefined,
  host: { id, name: id, username: 'alice', address: id + '.example', port: 22, group: 'Test', note: '', favorite: false,
    proxyJumpId: '', startupCommand: '', identityId: '', agentForward: false }
}))
const snippet = { id: 'check', name: 'Check', group: '', command: 'pwd' }

it('requires review and runs exactly the checked terminals, retaining partial failures', async () => {
  const run = vi.spyOn(api, 'runSnippet').mockImplementation(async ({ sessionId }) => {
    if (sessionId === 'beta') throw new Error('fixture rejected')
    return { code: 0, output: 'fixture result', cancelled: false, timedOut: false, truncated: false }
  })
  render(<OperationsDialog sessions={sessions} snippet={snippet} onClose={vi.fn()} />)
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  fireEvent.click(screen.getByText('alpha'))
  fireEvent.click(screen.getByText('beta'))
  fireEvent.click(screen.getByText('核对目标'))
  expect(run).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('执行到 2 个终端'))
  await screen.findByText('fixture result')
  expect(screen.getByText('fixture rejected')).toBeTruthy()
  expect(run.mock.calls.map(([input]) => input.sessionId)).toEqual(['alpha', 'beta'])
})

it('invalidates a reviewed target on reconnect rather than silently using its replacement', () => {
  const props = { snippet, onClose: vi.fn() }
  const view = render(<OperationsDialog sessions={sessions} {...props} />)
  fireEvent.click(screen.getByText('alpha'))
  fireEvent.click(screen.getByText('beta'))
  fireEvent.click(screen.getByText('核对目标'))
  view.rerender(<OperationsDialog sessions={sessions.map(s => s.id === 'beta' ? { ...s, attempt: 1 } : s)} {...props} />)
  expect(screen.getByRole('button', { name: /执行到/ })).toHaveProperty('disabled', true)
})

it('keeps the input source selected and requires an explicit recipient', () => {
  const start = vi.fn()
  render(<OperationsDialog sessions={sessions} sourceId="alpha" onBroadcast={start} onClose={vi.fn()} />)
  expect(screen.getByRole('button', { name: /开启广播/ })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByText('gamma'))
  fireEvent.click(screen.getByRole('button', { name: /开启广播/ }))
  expect(start).toHaveBeenCalledWith(['alpha', 'gamma'])
})

it('stops broadcasting on navigation, disconnection, reconnect and tool-only sessions', () => {
  const group = sessions.slice(0, 2)
  expect(canBroadcast(group, sessions, 'beta')).toBe(true)
  expect(canBroadcast(group, sessions, 'gamma')).toBe(false)
  expect(canBroadcast(group, sessions.slice(1), 'beta')).toBe(false)
  expect(canBroadcast(group, [{ ...group[0], attempt: 1 }, group[1]], 'beta')).toBe(false)
  expect(canBroadcast([group[0], sessions[3]], sessions, 'alpha')).toBe(false)
})

it('only mirrors explicit key data and plain text, not automatic terminal reports', () => {
  expect(isUserInput('\r', '\r')).toBe(true)
  expect(isUserInput('\x1b[A', '\x1b[A')).toBe(true)
  expect(isUserInput('输入', undefined)).toBe(true)
  for (const report of ['\x1b[4;12R', '\x1b[I', '\x1b[?1;2c', '\x1b[<0;1;2M', '\r']) {
    expect(isUserInput(report, undefined)).toBe(false)
  }
})
