// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TmuxAPI, TmuxEvent } from '../src/shared/tmux'
import type { LockStatus } from '../src/shared/api'
import type { Session } from '../src/renderer/types'
import { createWorkspace } from '../src/shared/defaults'
import type { TmuxHandle } from '../src/renderer/components/Tmux'

const bridge = vi.hoisted(() => ({
  tmux: vi.fn<TmuxAPI['tmux']>(), onTmux: vi.fn<TmuxAPI['onTmux']>(),
  onLock: vi.fn(), write: vi.fn()
}))
vi.mock('../src/renderer/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/api')>(), api: bridge
}))

const session: Session = { id: 'session', attempt: 1, status: 'connected',
  host: { id: 'host', name: '构建机', address: 'build.test', username: 'user', port: 22, group: '', identityId: '',
    favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false } }
const base = { name: 'build', windows: 1, clients: 2 }
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const calls = () => bridge.tmux.mock.calls.map(([request]) => request)

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  bridge.tmux.mockImplementation(async input => input.action === 'list' ? [base] : undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

async function panel(pendingName?: string) {
  const { Tmux } = await import('../src/renderer/components/Tmux')
  const ref = createRef<TmuxHandle>(), onSend = vi.fn(), onConsumed = vi.fn(), notify = vi.fn()
  const listeners = new Set<(event: TmuxEvent) => void>()
  let lock!: (status: Partial<LockStatus>) => void
  bridge.onLock.mockImplementation(callback => { lock = callback; return () => {} })
  bridge.onTmux.mockImplementation(callback => { listeners.add(callback); return () => { listeners.delete(callback) } })
  const onReturn = vi.fn()
  const props = { ref, notify, onSend, onConsumed, onReturn, settings: createWorkspace().settings, session, active: true, disabled: false }
  const view = render(<Tmux {...props} pendingName={pendingName} />)
  async function open() {
    act(() => ref.current?.open())
    await screen.findByRole('button', { name: '进入 build' })
  }
  return {
    open, onSend, onConsumed, onReturn, notify,
    update: (changes: Partial<Session>) => view.rerender(<Tmux {...props} session={{ ...session, ...changes }} />),
    lock: () => act(() => lock({ locked: true })),
    send: (event: TmuxEvent) => act(() => listeners.forEach(callback => callback(event)))
  }
}

it('waits for the menu, validates names, updates the remote list and hands off only the selected name', async () => {
  const p = await panel()
  expect(calls()).toEqual([])
  await p.open()
  expect(screen.getByText(/user@build.test:22/)).toBeTruthy()
  const value = (name: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: name } })
  value('bad name')
  expect(button('创建').disabled).toBe(true)
  value('build')
  expect(button('创建').disabled).toBe(true)
  expect(screen.getByText(/已存在/)).toBeTruthy()
  value('work')
  click('创建')
  await waitFor(() => expect(calls()).toContainEqual({ action: 'create', sessionId: 'session', name: 'work' }))
  await screen.findByRole('button', { name: '重命名 build' })
  click('重命名 build')
  value('work-1')
  click('确认重命名')
  await waitFor(() => expect(calls()).toContainEqual({ action: 'rename', sessionId: 'session', name: 'build', newName: 'work-1' }))
  await screen.findByRole('button', { name: '发送 build 到设备' })
  click('发送 build 到设备')
  expect(p.onSend).toHaveBeenCalledWith('build')
  expect(calls().filter(r => r.action === 'list')).toHaveLength(3)
  expect(bridge.write).not.toHaveBeenCalled()
})

it('offers the exact incoming name and never creates or attaches when only a prefix matches', async () => {
  const p = await panel('buil')
  expect(await screen.findByText(/已不存在/)).toBeTruthy()
  expect(p.onConsumed).toHaveBeenCalledTimes(1)
  expect(calls()).toEqual([{ action: 'list', sessionId: 'session' }])
  click('返回终端')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('requires confirmation after SSH is ready again, and explicit detach forgets the target', async () => {
  const p = await panel('build')
  await screen.findByRole('button', { name: '进入会话' })
  expect(calls()).toEqual([{ action: 'list', sessionId: 'session' }])
  click('进入会话')
  await waitFor(() => expect(calls()[1]).toMatchObject({ action: 'attach', name: 'build', sessionId: 'session' }))
  p.update({ status: 'closed' })
  p.update({ status: 'connecting', attempt: 2 })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls().filter(r => r.action === 'list')).toHaveLength(1)
  p.update({ status: 'connected', attempt: 2 })
  await screen.findByRole('button', { name: '恢复会话' })
  expect(calls().filter(r => r.action === 'attach')).toHaveLength(1)
  click('恢复会话')
  await waitFor(() => expect(calls().filter(r => r.action === 'attach')).toHaveLength(2))
  click('分离')
  expect(calls().at(-1)).toMatchObject({ action: 'detach', sessionId: 'session' })
  await waitFor(() => expect(p.onReturn).toHaveBeenCalledTimes(1))
  p.update({ status: 'error', attempt: 2 })
  p.update({ status: 'connected', attempt: 3 })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(bridge.write).not.toHaveBeenCalled()
})

it('keeps Escape in the tmux terminal, ignores stale callbacks and reacts to a remote detach', async () => {
  const p = await panel()
  await p.open()
  click('进入 build')
  await waitFor(() => expect(calls()[1]?.action).toBe('attach'))
  const request = calls()[1]
  if (request.action !== 'attach') throw new Error('no client')
  const dialog = screen.getByRole('dialog')
  expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false)
  p.send({ type: 'closed', sessionId: 'session', clientId: 'stale' })
  expect(button('分离')).toBeTruthy()
  p.send({ type: 'closed', sessionId: 'session', clientId: request.clientId, error: '会话已不存在' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(p.notify).toHaveBeenCalledWith('会话已不存在', 'error')
})

it('drops a disconnected target if the host changes and closes the manager on device lock', async () => {
  const p = await panel()
  await p.open()
  click('进入 build')
  await waitFor(() => expect(calls()[1]?.action).toBe('attach'))
  p.update({ status: 'closed' })
  p.update({ status: 'connected', attempt: 2, host: { ...session.host, username: 'other' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls().filter(r => r.action === 'list')).toHaveLength(1)
  await p.open()
  p.lock()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows a missing binary message and allows a fresh check before attaching', async () => {
  bridge.tmux.mockRejectedValueOnce(new Error('远端未找到 tmux'))
  await panel('build')
  await screen.findByText(/远端未找到 tmux/)
  expect(calls()).toEqual([{ action: 'list', sessionId: 'session' }])
  click('刷新')
  await screen.findByRole('button', { name: '进入会话' })
  expect(calls().every(request => request.action === 'list')).toBe(true)
})

it('sends xterm keystrokes and confirmed multiline paste only to the selected client', async () => {
  const p = await panel()
  await p.open()
  click('进入 build')
  await waitFor(() => expect(calls()[1]?.action).toBe('attach'))
  const request = calls()[1]
  if (request.action !== 'attach') throw new Error('no client')
  const field = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
  fireEvent.keyDown(field, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 })
  const write = { action: 'write', sessionId: 'session', clientId: request.clientId }
  expect(calls().at(-1)).toEqual({ ...write, data: '\r' })
  const paste = () => fireEvent.paste(field, { clipboardData: { getData: () => 'first\nsecond' } })
  paste()
  expect(screen.getByText('粘贴多行内容？')).toBeTruthy()
  click('取消')
  expect(calls().filter(r => r.action === 'write')).toHaveLength(1)
  paste()
  click('粘贴')
  expect(calls().at(-1)).toEqual({ ...write, data: 'first\rsecond' })
  expect(bridge.write).not.toHaveBeenCalled()
  p.lock()
  expect(calls().at(-1)).toEqual({ action: 'detach', sessionId: 'session', clientId: request.clientId })
  expect(document.querySelector('.xterm-helper-textarea')).toBeNull()
})

it('can re-open after a lock event even if no other pane props change', async () => {
  const p = await panel()
  await p.open()
  try {
    document.body.classList.add('device-locked')
    p.lock()
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    document.body.classList.remove('device-locked')
  }
  await p.open()
})
