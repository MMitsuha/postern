// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SettingsPage } from '../src/renderer/pages/Settings'
import { createWorkspace } from '../src/shared/defaults'
import { api } from '../src/renderer/api'

vi.mock('../src/renderer/api', () => ({
  isDesktop: true, errorMessage: String,
  api: { updateStatus: async () => null, onUpdateProgress: () => () => {}, knownHosts: async () => [], syncStatus: vi.fn(), syncLogin: vi.fn(), syncRun: vi.fn(), syncLogout: vi.fn() }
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
