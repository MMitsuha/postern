// @vitest-environment jsdom
import { useState } from 'react'
import { ContextMenu } from '../src/renderer/components/ContextMenu'
import type { HostMenuAnchor } from '../src/renderer/components/HostSidebar'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createWorkspace } from '../src/shared/defaults'
import { Collection } from '../src/renderer/components/Collection'

afterEach(cleanup)

const zulu = { id: 'zulu', name: 'Zulu', address: 'zulu.local', port: 22, username: 'deploy', group: '', favorite: true, identityId: '', proxyJumpId: '', note: '', startupCommand: '', agentForward: false }
const alpha = { ...zulu, id: 'alpha', name: 'Alpha', address: 'alpha.local', group: 'Work', favorite: false }
const workspace = { ...createWorkspace(), hosts: [zulu, alpha] }
const props = {
  workspace, selected: alpha.id, shell: 'posix' as const, connectedHostIds: new Set<string>(),
  onMenu: vi.fn(), select: vi.fn(), connect: vi.fn(), add: vi.fn(), edit: vi.fn(), remove: vi.fn(), favorite: vi.fn(), notify: vi.fn()
}

it('opens an empty workspace with real actions and no empty list controls', () => {
  const add = vi.fn(), importConfig = vi.fn()
  const { rerender } = render(<Collection {...props} workspace={createWorkspace()} add={add} importConfig={importConfig} />)
  expect(screen.getByRole('heading', { name: '暂无主机' })).toBeTruthy()
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(screen.queryByRole('group', { name: '视图模式' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '添加主机' }))
  fireEvent.click(screen.getByRole('button', { name: '导入 SSH 配置' }))
  expect(add).toHaveBeenCalledOnce()
  expect(importConfig).toHaveBeenCalledOnce()
  rerender(<Collection {...props} />)
  expect(screen.getByLabelText('搜索工作区主机')).toBeTruthy()
})

function hostNames() {
  return within(screen.getByRole('table')).getAllByRole('row').slice(1)
    .map(row => within(row).getAllByRole('button')[0].textContent)
}

it('restores workspace order after sorting and combines search with group and favorite filters', () => {
  render(<Collection {...props} />)
  const sort = screen.getByRole('button', { name: '主机名称' })
  fireEvent.click(sort)
  expect(hostNames()).toEqual(['Alpha', 'Zulu'])
  fireEvent.click(sort)
  expect(hostNames()).toEqual(['Zulu', 'Alpha'])

  const search = screen.getByLabelText('搜索工作区主机')
  fireEvent.change(search, { target: { value: 'DEPLOY' } })
  fireEvent.change(screen.getByLabelText('按分组筛选'), { target: { value: '未分组' } })
  expect(hostNames()).toEqual(['Zulu'])
  expect(screen.queryByRole('region', { name: 'Alpha 的详情' })).toBeNull()

  fireEvent.change(search, { target: { value: 'alpha.local' } })
  fireEvent.click(screen.getByRole('button', { name: '收藏' }))
  expect(screen.getByRole('heading', { name: '没有找到主机' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /全部主机/ }))
  expect(hostNames()).toEqual(['Alpha'])
})

it('refreshes matching rows and online indicators when workspace or session state changes', () => {
  const { rerender } = render(<Collection {...props} connectedHostIds={new Set([zulu.id])} />)
  const status = (name: string) => screen.getByRole('button', { name }).querySelector('.status-dot')
  expect(status('Zulu')?.classList.contains('online')).toBe(true)

  fireEvent.change(screen.getByLabelText('搜索工作区主机'), { target: { value: 'local' } })
  rerender(<Collection {...props} workspace={{ ...workspace, hosts: [{ ...zulu, address: 'remote' }, alpha] }} connectedHostIds={new Set([alpha.id])} />)
  expect(hostNames()).toEqual(['Alpha'])
  expect(status('Alpha')?.classList.contains('online')).toBe(true)

  rerender(<Collection {...props} />)
  expect(hostNames()).toEqual(['Zulu', 'Alpha'])
  expect(status('Alpha')?.classList.contains('online')).toBe(false)
})

it('targets the clicked host or the collection background and preserves native controls', () => {
  const onMenu = vi.fn()
  render(<Collection {...props} onMenu={onMenu} />)
  const name = screen.getByRole('button', { name: 'Zulu' })
  fireEvent.contextMenu(screen.getByText('zulu.local'), { clientX: 82, clientY: 93 })
  expect(onMenu).toHaveBeenLastCalledWith({ hostId: 'zulu', trigger: name, x: 82, y: 93 })

  expect(screen.queryByRole('region', { name: 'Zulu 的详情' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '展开 Alpha 的详情' }))
  fireEvent.contextMenu(screen.getByRole('region', { name: 'Alpha 的详情' }))
  expect(onMenu.mock.lastCall?.[0].hostId).toBe('alpha')
  fireEvent.contextMenu(screen.getByRole('heading', { name: '主机' }))
  expect(onMenu.mock.lastCall?.[0].hostId).toBeNull()

  for (const control of [screen.getByLabelText('搜索工作区主机'), screen.getByLabelText('按分组筛选')]) {
    expect(fireEvent.contextMenu(control)).toBe(true)
    expect(fireEvent.keyDown(control, { key: 'F10', shiftKey: true })).toBe(true)
  }
  expect(onMenu).toHaveBeenCalledTimes(3)
})

it('opens the keyboard menu and restores focus to the invoking control on Escape', () => {
  function CollectionWithMenu() {
    const [menu, setMenu] = useState<HostMenuAnchor | null>(null)
    return <>
      <Collection {...props} onMenu={setMenu} />
      {menu && <ContextMenu anchor={menu} label={menu.hostId ?? 'background'} onClose={() => setMenu(null)}
        items={[{ id: 'action', label: 'Action', icon: null, onSelect: vi.fn() }]} />}
    </>
  }
  render(<CollectionWithMenu />)
  fireEvent.click(screen.getByRole('button', { name: '展开 Alpha 的详情' }))
  for (const [button, key, label] of [['连接 Zulu', 'ContextMenu', 'zulu'], ['编辑', 'F10', 'alpha'], ['添加主机', 'ContextMenu', 'background']]) {
    const trigger = screen.getByRole('button', { name: button })
    trigger.focus()
    fireEvent.keyDown(trigger, { key, shiftKey: key === 'F10' })
    const menu = screen.getByRole('menu', { name: label })
    const item = within(menu).getByRole('menuitem')
    expect(document.activeElement).toBe(item)
    fireEvent.keyDown(item, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  }
})

it('expands details under the chosen row independently of selection and double-click connection', () => {
  const select = vi.fn(), connect = vi.fn()
  render(<Collection {...props} select={select} connect={connect} />)
  const row = screen.getByRole('button', { name: 'Zulu' }).closest('tr')!
  fireEvent.click(row)
  expect(select).toHaveBeenCalledWith(zulu.id)
  fireEvent.doubleClick(row)
  expect(connect).toHaveBeenCalledWith(zulu)
  expect(screen.queryByRole('region', { name: 'Zulu 的详情' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '展开 Zulu 的详情' }))
  const details = screen.getByRole('region', { name: 'Zulu 的详情' })
  expect(row.nextElementSibling?.contains(details)).toBe(true)
  expect(within(details).getByText('zulu.local')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '展开 Alpha 的详情' }))
  expect(screen.queryByRole('region', { name: 'Zulu 的详情' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '收起 Alpha 的详情' }))
  expect(screen.queryByRole('region', { name: 'Alpha 的详情' })).toBeNull()
})

it('orders successful connections by recency or count and refreshes history without losing filters', () => {
  const last = new Date(2026, 1, 3, 9, 22).getTime()
  const usage = { alpha: { count: 2, last }, zulu: { count: 7, last: last - 3600000 } }
  const inventory = { ...workspace, hosts: [...workspace.hosts, { ...alpha, id: 'new', name: 'New' }] }
  const { rerender } = render(<Collection {...props} workspace={inventory} usage={usage} />)
  expect(screen.getByText('尚未连接')).toBeTruthy()
  expect(screen.getByText('成功 7 次')).toBeTruthy()
  expect(screen.getByText(/09:22/).getAttribute('dateTime')).toBe(new Date(last).toISOString())
  fireEvent.click(screen.getByRole('button', { name: '最近连接' }))
  expect(hostNames()).toEqual(['Alpha', 'Zulu'])
  fireEvent.click(screen.getByRole('button', { name: '常用主机' }))
  expect(hostNames()).toEqual(['Zulu', 'Alpha'])
  rerender(<Collection {...props} workspace={inventory} usage={{ ...usage, alpha: { count: 7, last } }} />)
  expect(hostNames()).toEqual(['Alpha', 'Zulu'])
  fireEvent.change(screen.getByLabelText('按分组筛选'), { target: { value: 'Work' } })
  expect(hostNames()).toEqual(['Alpha'])
  fireEvent.click(screen.getByRole('button', { name: '全部主机' }))
  expect(hostNames()).toEqual(['Zulu', 'Alpha', 'New'])
})

it('scopes select-all to visible hosts and keeps the reviewed targets fixed until confirmed', async () => {
  const onBatch = vi.fn(), select = vi.fn(), connect = vi.fn()
  const { rerender } = render(<Collection {...props} onBatch={onBatch} select={select} connect={connect} />)
  const all = screen.getByLabelText('全选当前列表')
  const check = screen.getByLabelText('选择 Zulu')
  fireEvent.click(check)
  fireEvent.doubleClick(check)
  expect(select).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(all).toHaveProperty('indeterminate', true)
  fireEvent.change(screen.getByLabelText('搜索工作区主机'), { target: { value: 'Alpha' } })
  fireEvent.click(all)
  expect(screen.getByText('已选 1 台')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('搜索工作区主机'), { target: { value: '' } })
  expect(screen.getByLabelText('选择 Zulu')).toHaveProperty('checked', false)
  fireEvent.click(screen.getByRole('button', { name: '批量删除' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Alpha')).toBeTruthy()
  expect(dialog.queryByText('Zulu')).toBeNull()
  expect(onBatch).not.toHaveBeenCalled()
  rerender(<Collection {...props} onBatch={onBatch} workspace={{ ...workspace, hosts: [zulu, { ...alpha, address: 'other' }] }} />)
  fireEvent.click(dialog.getByRole('button', { name: '删除 1 台主机' }))
  expect(onBatch).toHaveBeenCalledWith([alpha], { kind: 'delete' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByLabelText('选择 Alpha')).toHaveProperty('checked', false)
})

it('updates only enabled fields and keeps the form open after a failed edit', async () => {
  const onBatch = vi.fn().mockRejectedValueOnce(new Error('主机已更改'))
  render(<Collection {...props} onBatch={onBatch} />)
  fireEvent.click(screen.getByLabelText('全选当前列表'))
  fireEvent.click(screen.getByRole('button', { name: '批量编辑' }))
  const dialog = within(screen.getByRole('dialog'))
  const save = dialog.getByRole('button', { name: '保存更改' })
  expect(save).toHaveProperty('disabled', true)
  fireEvent.click(dialog.getByLabelText('修改用户名'))
  fireEvent.change(dialog.getByRole('textbox', { name: '用户名' }), { target: { value: 'root' } })
  fireEvent.click(dialog.getByLabelText('修改端口'))
  fireEvent.change(dialog.getByRole('spinbutton', { name: '端口' }), { target: { value: '2222' } })
  fireEvent.click(dialog.getByLabelText('修改用户名'))
  fireEvent.click(save)
  expect(onBatch).toHaveBeenCalledWith(workspace.hosts, { kind: 'edit', changes: { port: 2222 } })
  expect((await dialog.findByRole('alert')).textContent).toContain('主机已更改')
  expect(dialog.getByRole('spinbutton', { name: '端口' })).toHaveProperty('value', '2222')
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('moves checked hosts to a named group without changing any other fields', async () => {
  const onBatch = vi.fn()
  render(<Collection {...props} onBatch={onBatch} />)
  fireEvent.click(screen.getByLabelText('全选当前列表'))
  fireEvent.click(screen.getByRole('button', { name: '移动分组' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('目标分组'), { target: { value: 'new' } })
  fireEvent.change(dialog.getByLabelText('新分组名称'), { target: { value: ' Prod ' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认移动' }))
  expect(onBatch).toHaveBeenCalledWith(workspace.hosts, { kind: 'edit', changes: { group: 'Prod' } })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('distinguishes explicit empty and false changes from untouched fields', async () => {
  const onBatch = vi.fn()
  render(<Collection {...props} onBatch={onBatch} />)
  fireEvent.click(screen.getByLabelText('全选当前列表'))
  fireEvent.click(screen.getByRole('button', { name: '批量编辑' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.click(dialog.getByLabelText('修改备注'))
  fireEvent.click(dialog.getByLabelText('修改收藏状态'))
  fireEvent.change(dialog.getByRole('combobox', { name: '收藏状态' }), { target: { value: 'no' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存更改' }))
  expect(onBatch).toHaveBeenCalledWith(workspace.hosts, { kind: 'edit', changes: { note: '', favorite: false } })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('reviews the startup command and agent forwarding before connecting', async () => {
  const onBatch = vi.fn()
  const hosts = [{ ...zulu, startupCommand: 'cd /srv' }, { ...alpha, agentForward: true }]
  render(<Collection {...props} onBatch={onBatch} workspace={{ ...workspace, hosts }} />)
  fireEvent.click(screen.getByLabelText('全选当前列表'))
  fireEvent.click(screen.getByRole('button', { name: '批量连接' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(onBatch).not.toHaveBeenCalled()
  expect(dialog.getByText('cd /srv')).toBeTruthy()
  expect(dialog.getByText(/启用 Agent 转发/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '连接 2 台主机' }))
  expect(onBatch).toHaveBeenCalledWith(hosts, { kind: 'connect' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('directs hosts with unresolved routes to edit and blocks their batch connection', () => {
  const onBatch = vi.fn(), edit = vi.fn(), connect = vi.fn()
  const host = { ...zulu, routeReview: true as const }
  render(<Collection {...props} edit={edit} connect={connect} onBatch={onBatch} workspace={{ ...workspace, hosts: [host] }} />)
  fireEvent.doubleClick(screen.getByRole('button', { name: 'Zulu' }).closest('tr')!)
  expect(edit).toHaveBeenCalledWith(host)
  expect(connect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('全选当前列表'))
  fireEvent.click(screen.getByRole('button', { name: '批量连接' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(/请先单独编辑/)).toBeTruthy()
  expect(dialog.getByRole('button', { name: '连接 1 台主机' })).toHaveProperty('disabled', true)
  expect(onBatch).not.toHaveBeenCalled()
})

it('also checks indirect gateways before connecting and retains selection on cancellation', async () => {
  const onBatch = vi.fn()
  const hosts = [{ ...zulu, routeReview: true as const }, { ...alpha, proxyJumpId: zulu.id }]
  render(<Collection {...props} onBatch={onBatch} workspace={{ ...workspace, hosts }} />)
  fireEvent.click(screen.getByLabelText('选择 Alpha'))
  fireEvent.click(screen.getByRole('button', { name: '批量连接' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(/Zulu.*跳板配置待核对/)).toBeTruthy()
  expect(dialog.getByRole('button', { name: '连接 1 台主机' })).toHaveProperty('disabled', true)
  fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(onBatch).not.toHaveBeenCalled()
  expect(screen.getByLabelText('选择 Alpha')).toHaveProperty('checked', true)
})
