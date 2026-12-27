// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { DeviceHandoff } from '../src/renderer/components/DeviceHandoff'
import { hostSchema } from '../src/shared/schema'
import { hostRef } from '../src/shared/continuity'

const host = hostSchema.parse({id:'dev',name:'开发机',address:'dev.test',port:22,username:'dev',identityId:'',note:'',favorite:false,group:''})
const session = { id: 'abc', status:'connected', host } as const
const note = { ...hostRef(host), id: 'id', expiresAt: Date.now() + 900000, kind: 'command', text:'echo original' } as const
const workspaceId = 'a'.repeat(32)
beforeEach(() => {
  vi.spyOn(api,'syncStatus').mockResolvedValue({ endpoint: 'https://sync.test', username:'user', workspaceId,
    loggedIn:true, revision:1,lastSynced:'' })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
function mount() {
  const onReceive = vi.fn(), onClose = vi.fn()
  render(<DeviceHandoff session={session} notify={vi.fn()} onReceive={onReceive} onClose={onClose} />)
  return {onReceive, onClose}
}
it('previews a draft, lets the user edit and rechecks delivery without sending an Enter key', async () => {
  const list = vi.spyOn(api, 'deviceNotes').mockResolvedValue([note])
  const { onReceive } = mount()
  fireEvent.click(await screen.findByRole('button',{name:/命令草稿 ·/}))
  expect(onReceive).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('命令内容'), {target:{value:'echo edited'}})
  fireEvent.click(screen.getByRole('button',{name:'插入终端'}))
  await waitFor(() => expect(onReceive).toHaveBeenCalledWith({kind:'command',text:'echo edited'}))
  expect(list).toHaveBeenCalledTimes(2)
})
it('does not act on a withdrawn draft or an expired invitation', async () => {
  vi.spyOn(api, 'deviceNotes').mockResolvedValueOnce([note]).mockResolvedValue([])
  const { onReceive } = mount()
  fireEvent.click(await screen.findByRole('button',{name:/命令草稿 ·/}))
  fireEvent.click(screen.getByRole('button',{name:'插入终端'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/失效/)
  expect(onReceive).not.toHaveBeenCalled()
})
it('sends only the selected path and line after explicit confirmation', async () => {
  const send = vi.spyOn(api, 'sendDeviceNote').mockResolvedValue(Date.now() + 900000)
  const item = { kind:'file', path:'/srv/app.txt', line:123 } as const
  render(<DeviceHandoff session={session} initial={item} notify={vi.fn()} onClose={vi.fn()} />)
  await screen.findByText(/同步账号 user/)
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'确认发送'}))
  await waitFor(() => expect(send).toHaveBeenCalledWith(session.id, item, workspaceId))
})

it('invalidates a pending send on another window signing out', async () => {
  let reset = () => {}
  vi.spyOn(api,'onAccountReset').mockImplementation(cb => { reset = cb; return () => {} })
  const close = vi.fn(), send = vi.spyOn(api,'sendDeviceNote')
  render(<DeviceHandoff session={session} initial={{kind:'command',text:'echo test'}} notify={vi.fn()} onClose={close} />)
  await screen.findByText(/同步账号 user/)
  reset()
  expect(close).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'确认发送'}))
  expect(send).not.toHaveBeenCalled()
})
