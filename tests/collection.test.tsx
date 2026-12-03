// @vitest-environment jsdom
import { useState } from 'react'
import { ContextMenu } from '../src/renderer/components/ContextMenu'
import type { HostMenuAnchor } from '../src/renderer/components/HostSidebar'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
