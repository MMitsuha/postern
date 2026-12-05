// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SettingsPage } from '../src/renderer/pages/Settings'
import { createWorkspace } from '../src/shared/defaults'
import { api } from '../src/renderer/api'

vi.mock('../src/renderer/api', () => ({
  isDesktop: true, errorMessage: String,
  api: { updateStatus: async () => null, onUpdateProgress: () => () => {}, knownHosts: async () => [], syncStatus: vi.fn(), syncLogin: vi.fn(), syncRegister: vi.fn(), syncRun: vi.fn(), syncLogout: vi.fn() }
}))

afterEach(() => { cleanup(); vi.resetAllMocks() })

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
  fireEvent.click(screen.getByRole('button', { name: '登录同步服务器' }))
  const sync = await screen.findByRole('button', { name: '立即同步' })
  expect(api.syncLogin).toHaveBeenCalledWith({ endpoint: account.endpoint, username: 'alice', password: 'test-login' })
  expect(api.syncRun).not.toHaveBeenCalled()
  fireEvent.click(sync)
  await screen.findByText(/已处理 1 项冲突/)
  expect(update).toHaveBeenCalledWith(workspace)
  fireEvent.click(screen.getByRole('button', { name: '退出同步账号' }))
  expect(await screen.findByLabelText('账号密码')).toHaveProperty('value', '')
})

it('warns before submitting over HTTP, registers a new account and keeps the warning visible for sync', async () => {
  const account = { endpoint: 'http://sync.example:8787', username: 'alice', revision: null, lastSynced: '', loggedIn: false }
  vi.mocked(api.syncStatus).mockResolvedValue({ ...account, endpoint: '', username: '' })
  vi.mocked(api.syncRegister).mockRejectedValueOnce(new Error('该用户名已存在。')).mockResolvedValueOnce({ ...account, loggedIn: true })
  render(<SettingsPage workspace={createWorkspace()} update={vi.fn()} notify={vi.fn()} secureStorage platform="win32" version="1.0.0" active />)

  const address = await screen.findByLabelText('同步服务器地址')
  fireEvent.change(address, { target: { value: account.endpoint } })
  expect(screen.getByRole('alert').textContent).toMatch(/HTTP 明文传输.*SSH 私钥/)
  fireEvent.change(address, { target: { value: 'https://sync.example' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(address, { target: { value: account.endpoint } })
  fireEvent.click(screen.getByRole('button', { name: '注册新账号' }))
  const password = screen.getByLabelText('账号密码')
  expect(password).toHaveProperty('autocomplete', 'new-password')
  expect(password).toHaveProperty('minLength', 12)
  fireEvent.change(password, { target: { value: 'registration-fixture' } })
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'existing' } })
  fireEvent.click(screen.getByRole('button', { name: '注册并登录' }))
  await screen.findByText(/该用户名已存在/)
  expect(address).toHaveProperty('value', account.endpoint)
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: account.username } })
  fireEvent.click(screen.getByRole('button', { name: '注册并登录' }))
  await screen.findByRole('button', { name: '立即同步' })
  expect(screen.getByRole('alert').textContent).toMatch(/HTTP 明文传输/)
  expect(api.syncRegister).toHaveBeenLastCalledWith({ endpoint: account.endpoint, username: account.username, password: 'registration-fixture' })
  expect(api.syncLogin).not.toHaveBeenCalled()
  expect(api.syncRun).not.toHaveBeenCalled()
})
