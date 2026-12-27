// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { SyncedProjects } from '../src/renderer/components/SyncedProjects'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema } from '../src/shared/schema'
import { hostRef, type ProjectList } from '../src/shared/continuity'
import type { Session } from '../src/renderer/types'

const host = hostSchema.parse({ id:'dev', name:'开发机', address:'dev.test', port:22, username:'me',
  identityId:'key', note:'local note', favorite:false, group:'' })
const second = { ...host, id:'api', name:'API', address:'api.test' }
const port = { name:'web', host:'127.0.0.1', protocol:'http', port:5173 } as const
const workspace = { ...createWorkspace(), hosts:[host, second], snippets:[{id:'build', name:'构建', command:'npm run build', group:''}] }
const sessions: Session[] = [
  {id:'one', host, status:'connected', projectPorts:[port], launch:{ cwd:'/srv/dev', command:'private launch', shell:'Bash' }},
  {id:'two', host:second, status:'connected'},
  {id:'quick', host:{...host, id:'temp', temporary:true}, status:'connected'}
]
const workspaceId = 'a'.repeat(32)
const empty: ProjectList = {workspaceId, revision:0, items:[]}
const entry = { ...hostRef(host), cwd:'/srv/dev', ports:[port] }
const project = {id:webcrypto.randomUUID(), name:'项目一', entries:[entry], snippetIds:['build']}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.spyOn(api, 'syncStatus').mockResolvedValue({ workspaceId, loggedIn:true, username:'u',endpoint:'example.test',revision:1,lastSynced:'' })
})
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const click = async (name:string) => fireEvent.click(await screen.findByRole('button',{name}))
function mount(list = empty) {
  const apply = vi.fn()
  vi.spyOn(api, 'loadProjects').mockResolvedValue(list)
  const save = vi.spyOn(api, 'saveProjects').mockResolvedValue(list.revision + 1)
  render(<SyncedProjects workspace={workspace} sessions={sessions} active="one"
    split={{direction:'columns',ratio:0.6,first:'one',second:'two'}} forwards={[]} close={vi.fn()} apply={apply} />)
  return {save, apply}
}

it('syncs only portable references while retaining desktop split locally', async () => {
  const {save, apply} = mount()
  await click('新建项目')
  fireEvent.change(screen.getByLabelText('项目名称'),{target:{value:'项目一'}})
  fireEvent.click(screen.getByRole('checkbox',{name:'构建',hidden:true}))
  await click('保存并同步')
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const input = save.mock.calls[0][0]
  expect(input.items[0].entries).toEqual([entry,{...hostRef(second),cwd:'',ports:[]}])
  expect(input.items[0].snippetIds).toEqual(['build'])
  expect(JSON.stringify(input)).not.toMatch(/private launch|local note|identityId|npm run|columns|temp/)
  await click('打开项目')
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
  const restored = apply.mock.calls[0][0]
  expect(restored.sessions[0]).toMatchObject({status:'restored', launch:{cwd:'/srv/dev',command:''}, projectPorts:[port],projectSnippetIds:['build']})
  expect(restored.split).toEqual({direction:'columns',ratio:0.6,first:restored.sessions[0].id,second:restored.sessions[1].id})
})

it('rejects changed targets when opening a project and confirms deletion', async () => {
  const {save,apply} = mount({...empty, items:[{...project, entries:[{...entry, username:'other'}]}]})
  await click('打开项目')
  expect((await screen.findByRole('alert')).textContent).toContain('主机')
  expect(apply).not.toHaveBeenCalled()
  await click('移除项目')
  expect(save).not.toHaveBeenCalled()
  await click('确认移除')
  await waitFor(() => expect(save).toHaveBeenCalledWith(empty))
})

it('does not use stale projects from a different signed-in workspace', async () => {
  const {apply} = mount({...empty, items:[project]})
  vi.mocked(api.syncStatus).mockResolvedValue({ workspaceId:'b'.repeat(32), loggedIn:true, username:'u', endpoint:'other', revision:1, lastSynced:'' })
  await click('打开项目')
  expect((await screen.findByRole('alert')).textContent).toContain('账号')
  expect(apply).not.toHaveBeenCalled()
})

it('does not allow editing a draft being saved', async () => {
  const {save} = mount()
  save.mockReturnValue(new Promise(() => {}))
  await click('新建项目')
  fireEvent.change(screen.getByLabelText('项目名称'),{target:{value:'新项目'}})
  await click('保存并同步')
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(screen.getByLabelText('项目名称').matches(':disabled')).toBe(true)
  expect(screen.getByRole('combobox',{name:'添加主机'}).matches(':disabled')).toBe(true)
})
