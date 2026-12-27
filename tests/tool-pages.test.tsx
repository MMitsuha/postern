// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { BackupPage } from '../src/renderer/pages/Backup'
import { SnippetsPage } from '../src/renderer/pages/Snippets'
import { createWorkspace } from '../src/shared/defaults'

vi.mock('../src/renderer/api', () => ({
  isDesktop: true, errorMessage: String, api: { backup: vi.fn(), restore: vi.fn() }
}))

afterEach(() => { cleanup(); vi.resetAllMocks() })

const workspace = { ...createWorkspace(), cloud: { endpoint: 'https://dav.example/postern/', username: 'demo', hasPassword: true, lastBackup: '' } }

it.each(['从备份恢复', '云端恢复'])('warns before replacing the workspace via %s', name => {
  render(<BackupPage workspace={workspace} update={vi.fn()} notify={vi.fn()} onRestored={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(/替换当前工作区.*关闭所有连接/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  expect(api.restore).not.toHaveBeenCalled()
})

it('distinguishes the last local export from a WebDAV backup', async () => {
  const next = { ...workspace, cloud: { ...workspace.cloud, lastBackup: '2026-01-01T12:00:00Z' } }
  vi.mocked(api.backup).mockResolvedValue({ workspace: next, cancelled: false })
  const props = { update: vi.fn(), notify: vi.fn(), onRestored: vi.fn() }
  const view = render(<BackupPage workspace={workspace} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '立即备份' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(/覆盖.*同名备份/)).toBeTruthy()
  for (const label of ['备份口令', '再次输入口令']) {
    fireEvent.change(dialog.getByLabelText(label), { target: { value: 'backup-fixture' } })
  }
  fireEvent.click(dialog.getByRole('button', { name: '上传到云端' }))
  await waitFor(() => expect(props.update).toHaveBeenCalledWith(next))
  view.rerender(<BackupPage workspace={next} {...props} />)
  const cloud = within(screen.getByRole('region', { name: 'WebDAV 备份' }))
  expect(cloud.getByText(new Date(next.cloud.lastBackup).toLocaleString('zh-CN'))).toBeTruthy()
  expect(screen.queryByText(/上次导出/)).toBeNull()
})

it('combines search and group selection and clears an unavailable group after sync', () => {
  const pwd = { id: 'pwd', name: 'Directory', command: 'pwd', group: '' }
  const date = { id: 'date', name: 'Clock', command: 'date', group: 'Tools' }
  const props = { update: vi.fn(), notify: vi.fn(), onInsert: vi.fn(), hasSession: false, sessions: [] }
  const view = render(<SnippetsPage workspace={{ ...workspace, snippets: [pwd, date] }} {...props} />)
  const filter = screen.getByRole('combobox', { name: '按分组筛选' })
  fireEvent.change(filter, { target: { value: '' } })
  expect(screen.queryByText('Clock')).toBeNull()
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索命令片段' }), { target: { value: 'date' } })
  expect(screen.getByText('没有找到命令')).toBeTruthy()
  fireEvent.change(filter, { target: { value: 'Tools' } })
  expect(screen.getByText('Clock')).toBeTruthy()
  view.rerender(<SnippetsPage workspace={{ ...workspace, snippets: [{ ...date, group: '' }] }} {...props} />)
  expect(screen.queryByRole('combobox', { name: '按分组筛选' })).toBeNull()
  expect(screen.getByText('Clock')).toBeTruthy()
})
