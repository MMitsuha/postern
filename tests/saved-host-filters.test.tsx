// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SyncEvent, SyncStatus } from '../src/shared/api'
import { createWorkspace } from '../src/shared/defaults'
import { api } from '../src/renderer/api'
import { Collection } from '../src/renderer/components/Collection'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const host = {
  id: 'host-id', name: 'Main', address: 'host.local', port: 22, username: 'ops', group: 'Site/West', favorite: true,
  tags: ['edge'], identityId: '', proxyJumpId: '', note: '', startupCommand: '', agentForward: false
}
const other = { ...host, id: 'other-id', name: 'Other', group: 'Lab' }
const workspace = { ...createWorkspace(), hosts: [host, other] }
const props = {
  workspace, selected: '', shell: 'posix' as const, connectedHostIds: new Set<string>(), update: vi.fn(),
  onMenu: vi.fn(), select: vi.fn(), connect: vi.fn(), add: vi.fn(), edit: vi.fn(), remove: vi.fn(), favorite: vi.fn(), notify: vi.fn()
}
const account = {
  endpoint: 'https://sync.example', username: 'user', workspaceId: 'a'.repeat(32),
  protocol: 2 as const, loggedIn: true, revision: 1, lastSynced: ''
}

async function manage() {
  fireEvent.click(screen.getByRole('button', { name: '已保存的筛选' }))
  return within(await screen.findByRole('dialog'))
}
async function save() {
  fireEvent.click(screen.getByRole('button', { name: '收藏' }))
  fireEvent.change(screen.getByLabelText('按分组筛选'), { target: { value: 'Site' } })
  fireEvent.change(screen.getByLabelText('搜索工作区主机'), { target: { value: 'EDGE' } })
  const dialog = await manage()
  fireEvent.change(dialog.getByLabelText('筛选名称'), { target: { value: '  边缘节点  ' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存当前筛选' }))
}

it('persists criteria only, re-evaluates the current inventory, and never expands a vanished group to all hosts', async () => {
  vi.spyOn(api, 'syncStatus').mockResolvedValue(account)
  const first = render(<Collection {...props} />)
  await save()
  first.unmount()
  expect(JSON.stringify(localStorage)).not.toMatch(/host-id|host.local|other-id/)

  const added = { ...host, id: 'new-id', name: 'New', group: 'Site/East' }
  const changed = { ...workspace, hosts: [{ ...host, favorite: false }, added, other] }
  const view = render(<Collection {...props} workspace={changed} />)
  const dialog = await manage()
  fireEvent.click(dialog.getByRole('button', { name: '应用筛选 边缘节点' }))
  expect(screen.getByRole('button', { name: 'New' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Main' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Other' })).toBeNull()
  view.rerender(<Collection {...props} workspace={{ ...workspace, hosts: [other] }} />)
  expect(screen.getByRole('heading', { name: '没有找到主机' })).toBeTruthy()
  expect(screen.getByLabelText('按分组筛选')).toHaveProperty('value', 'Site')
  view.rerender(<Collection {...props} />)
  expect(screen.getByRole('button', { name: 'Main' })).toBeTruthy()
  view.rerender(<Collection {...props} workspace={{ ...workspace, hosts: [{ ...host, tags: [] }, other] }} />)
  expect(screen.getByRole('heading', { name: '没有找到主机' })).toBeTruthy()
  const manager = await manage()
  fireEvent.click(manager.getByRole('button', { name: '删除筛选 边缘节点' }))
  expect(manager.queryByText('边缘节点')).toBeNull()
  expect(props.update).not.toHaveBeenCalled()
  expect(props.remove).not.toHaveBeenCalled()
  view.unmount()
  render(<Collection {...props} />)
  expect((await manage()).queryByText('边缘节点')).toBeNull()
})

it('closes saved filters on account switch, even for a new workspace with the same login', async () => {
  let receive!: (event: SyncEvent) => void
  vi.spyOn(api, 'onSyncEvent').mockImplementation(callback => { receive = callback; return () => {} })
  const status = vi.spyOn(api, 'syncStatus').mockResolvedValue(account)
  render(<Collection {...props} />)
  await save()
  expect((await manage()).getByText('边缘节点')).toBeTruthy()
  const next = { ...account, workspaceId: 'b'.repeat(32) }
  status.mockResolvedValue(next)
  act(() => receive({ type: 'switched', status: next, workspace }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByLabelText('搜索工作区主机')).toHaveProperty('value', '')
  expect((await manage()).queryByText('边缘节点')).toBeNull()
})

it('discards a stale account lookup when a switch wins the race', async () => {
  let receive!: (event: SyncEvent) => void
  vi.spyOn(api, 'onSyncEvent').mockImplementation(callback => { receive = callback; return () => {} })
  const status = vi.spyOn(api, 'syncStatus').mockResolvedValue(account)
  render(<Collection {...props} />)
  await save()
  let resolve!: (value: SyncStatus) => void
  status.mockReturnValueOnce(new Promise(done => { resolve = done }))
  fireEvent.click(screen.getByRole('button', { name: '已保存的筛选' }))
  act(() => receive({ type: 'switched', status: { ...account, username: 'other' }, workspace }))
  await act(async () => resolve(account))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('does not reopen a previous account if a newer sync result arrives during the first lookup', async () => {
  let receive!: (event: SyncEvent) => void
  let resolve!: (value: SyncStatus) => void
  vi.spyOn(api, 'onSyncEvent').mockImplementation(callback => { receive = callback; return () => {} })
  vi.spyOn(api, 'syncStatus').mockReturnValueOnce(new Promise(done => { resolve = done }))
  render(<Collection {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '已保存的筛选' }))
  act(() => receive({ type: 'synced', status: { ...account, username: 'other' }, workspace, conflicts: [] }))
  await act(async () => resolve(account))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps existing saved criteria intact when a name conflicts or local storage is full', async () => {
  vi.spyOn(api, 'syncStatus').mockResolvedValue(account)
  render(<Collection {...props} />)
  await save()
  const saved = JSON.stringify(localStorage)
  fireEvent.change(screen.getByLabelText('搜索工作区主机'), { target: { value: 'other query' } })
  const dialog = await manage()
  const name = dialog.getByLabelText('筛选名称')
  const submit = dialog.getByRole('button', { name: '保存当前筛选' })
  fireEvent.change(name, { target: { value: '边缘节点' } })
  fireEvent.click(submit)
  expect(dialog.getByRole('alert').textContent).toMatch(/同名/)
  expect(JSON.stringify(localStorage)).toBe(saved)
  fireEvent.change(name, { target: { value: '新筛选' } })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
  fireEvent.click(submit)
  expect(dialog.getByRole('alert').textContent).toMatch(/无法保存/)
  expect(JSON.stringify(localStorage)).toBe(saved)
  fireEvent.click(dialog.getByRole('button', { name: '应用筛选 边缘节点' }))
  expect(screen.getByLabelText('搜索工作区主机')).toHaveProperty('value', 'EDGE')
})
