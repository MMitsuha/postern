// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SettingsPage } from '../src/renderer/pages/Settings'
import { createWorkspace } from '../src/shared/defaults'
import { api } from '../src/renderer/api'

vi.mock('../src/renderer/api', () => ({
  isDesktop: true, errorMessage: String,
  api: { desktopOptions: async () => ({autoLog:false,shortcuts:{}}), lockStatus: async () => ({ enabled:false, locked:false, minutes:5, available:false, biometric:false }),
    onLock: () => () => {}, history: async () => ({ enabled:false, commands:[] }),
    syncInspect: vi.fn(), openExternal: vi.fn(), updateStatus: async () => null, onUpdateProgress: () => () => {}, knownHosts: async () => [], onSyncEvent: vi.fn(() => () => {}), syncStatus: vi.fn(), syncLogin: vi.fn(), syncRegister: vi.fn(), syncRun: vi.fn(), syncLogout: vi.fn() }
}))

afterEach(() => { cleanup(); vi.resetAllMocks() })

it('updates the sync status and saved preferences while preserving an unsaved draft', async () => {
  const workspace = createWorkspace()
  const account = { endpoint: 'https://sync.example', username: 'alice', revision: 1, lastSynced: '', loggedIn: true }
  vi.mocked(api.syncStatus).mockResolvedValue(account)
  const props = { update: vi.fn(), notify: vi.fn(), secureStorage: true, platform: 'win32', version: '1.0.0', active: true }
  const view = render(<SettingsPage workspace={workspace} {...props} />)
  await screen.findByRole('button', { name: '退出同步账号' })
  fireEvent.change(screen.getByRole('slider', { name: /字号/ }), { target: { value: '19' } })
  const receive = vi.mocked(api.onSyncEvent).mock.calls[0][0]
  const remote = structuredClone(workspace)
  remote.settings.keepaliveInterval = 120
  const status = { ...account, revision: 2, lastSynced: new Date().toISOString() }
  view.rerender(<SettingsPage workspace={remote} {...props} />)
  act(() => receive({ type: 'synced', workspace: remote, status, conflicts: ['hosts'] }))
  expect(screen.getByText(/上次同步.*版本 2/)).toBeDefined()
  expect(screen.getByText(/已处理 1 项冲突.*主机/)).toBeDefined()
  expect(screen.getByRole('slider', { name: /字号/ })).toHaveProperty('value', '19')
  expect(screen.getByLabelText('心跳间隔')).toHaveProperty('value', '120')
  act(() => receive({ type: 'synced', workspace: remote, status: { ...status, revision: 3 }, conflicts: [] }))
  expect(screen.queryByText(/已处理 1 项冲突/)).toBeNull()
  expect(screen.getByText(/上次同步.*版本 3/).getAttribute('role')).toBe('status')
  act(() => receive({ type: 'error', status, error: '网络连接中断。' }))
  expect(screen.getByRole('alert').textContent).toMatch(/将自动重试/)
  act(() => receive({ type: 'error', status: { ...status, loggedIn: false }, error: '登录已失效，请重新登录。' }))
  expect(screen.getByRole('alert').textContent).toMatch(/登录已失效/)
  expect(screen.getByRole('button', { name: '登录同步服务器' })).toBeDefined()
})

it('lets a user log in, explicitly sync the full workspace, see conflicts and log out', async () => {
  const workspace = createWorkspace()
  const account = { endpoint: 'https://sync.example', username: 'alice', revision: null, lastSynced: '', loggedIn: false }
  vi.mocked(api.syncStatus).mockResolvedValue(account)
  vi.mocked(api.syncLogin).mockResolvedValue({ ...account, loggedIn: true })
  vi.mocked(api.syncRun).mockResolvedValue({
    status: { ...account, loggedIn: true, revision: 3, lastSynced: new Date().toISOString() },
    workspace, conflicts: ['settings.fontSize']
  })
  vi.mocked(api.syncLogout).mockResolvedValue(account)
  const update = vi.fn()
  render(<SettingsPage workspace={workspace} update={update} notify={vi.fn()} secureStorage platform="win32" version="1.0.0" active />)
  fireEvent.change(await screen.findByLabelText('账号密码'), { target: { value: 'test-login' } })
  fireEvent.change(screen.getByLabelText('同步口令'), { target: { value: 'sync-fixture' } })
  fireEvent.click(screen.getByRole('button', { name: '登录同步服务器' }))
  const sync = await screen.findByRole('button', { name: '立即同步' })
  expect(api.syncLogin).toHaveBeenCalledWith({ endpoint: account.endpoint, username: 'alice', password: 'test-login', passphrase: 'sync-fixture' })
  expect(api.syncRun).not.toHaveBeenCalled()
  fireEvent.click(sync)
  await screen.findByText(/已处理 1 项冲突/)
  expect(update).toHaveBeenCalledWith(workspace)
  fireEvent.click(screen.getByRole('button', { name: '退出同步账号' }))
  expect(await screen.findByLabelText('账号密码')).toHaveProperty('value', '')
})

it('blocks remote HTTP and registers with an independent sync passphrase', async () => {
  const account = { endpoint: 'https://sync.example:8787', username: 'alice', revision: null, lastSynced: '', loggedIn: false }
  vi.mocked(api.syncStatus).mockResolvedValue({ ...account, endpoint: '', username: '' })
  vi.mocked(api.syncRegister).mockRejectedValueOnce(new Error('该用户名已存在。')).mockResolvedValueOnce({ ...account, loggedIn: true })
  render(<SettingsPage workspace={createWorkspace()} update={vi.fn()} notify={vi.fn()} secureStorage platform="win32" version="1.0.0" active />)

  const address = await screen.findByLabelText('同步服务器地址')
  fireEvent.change(address, { target: { value: 'http://sync.example' } })
  expect(screen.getByRole('alert').textContent).toMatch(/HTTPS/)
  expect(screen.getByRole('button', { name: '登录同步服务器' })).toHaveProperty('disabled', true)
  fireEvent.change(address, { target: { value: 'https://sync.example' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(address, { target: { value: account.endpoint } })
  fireEvent.click(screen.getByRole('button', { name: '注册新账号' }))
  const password = screen.getByLabelText('账号密码')
  expect(password).toHaveProperty('autocomplete', 'new-password')
  expect(password).toHaveProperty('minLength', 12)
  fireEvent.change(password, { target: { value: 'registration-fixture' } })
  fireEvent.change(screen.getByLabelText('同步口令'), { target: { value: 'sync-fixture' } })
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'existing' } })
  fireEvent.click(screen.getByRole('button', { name: '注册并登录' }))
  await screen.findByText(/该用户名已存在/)
  expect(address).toHaveProperty('value', account.endpoint)
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: account.username } })
  fireEvent.click(screen.getByRole('button', { name: '注册并登录' }))
  await screen.findByRole('button', { name: '立即同步' })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(api.syncRegister).toHaveBeenLastCalledWith({ endpoint: account.endpoint, username: account.username, password: 'registration-fixture', passphrase: 'sync-fixture' })
  expect(api.syncLogin).not.toHaveBeenCalled()
  expect(api.syncRun).not.toHaveBeenCalled()
})

it('checks registration policy without credentials and opens the console at the configured prefix', async () => {
  const endpoint = 'https://sync.example/workspaces/'
  vi.mocked(api.syncStatus).mockResolvedValue({ endpoint, loggedIn: false, username: '', revision: null, lastSynced: '' })
  vi.mocked(api.syncInspect).mockResolvedValue({ protocol: 2, registrationOpen: false, service: 'postern-sync' })
  vi.mocked(api.openExternal).mockResolvedValue()
  render(<SettingsPage workspace={createWorkspace()} update={vi.fn()} notify={vi.fn()} secureStorage platform="win32" version="1.0.0" active />)
  fireEvent.click(await screen.findByRole('button', { name: '注册新账号' }))
  fireEvent.click(screen.getByRole('button', { name: '检查服务器' }))
  await screen.findByText(/公开注册已关闭/)
  expect(api.syncInspect).toHaveBeenCalledWith(endpoint)
  expect(screen.getByRole('button', { name: '注册新账号' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '打开 Web 控制台' }))
  expect(api.openExternal).toHaveBeenCalledWith(endpoint)
  fireEvent.change(screen.getByLabelText('同步服务器地址'), { target: { value: 'https://other.example' } })
  expect(screen.queryByRole('button', { name: '打开 Web 控制台' })).toBeNull()
  expect(screen.getByRole('button', { name: '注册新账号' })).toHaveProperty('disabled', false)
})
