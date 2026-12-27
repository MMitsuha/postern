// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { api } from '../src/renderer/api'
import { Integrations, type ToolPage } from '../src/renderer/components/Integrations'
import { localHost } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear() })

function open(initial: ToolPage, selection?: string, workspace = createWorkspace()) {
  const insert = vi.fn(), update = vi.fn()
  const host = localHost({ id: 'sh', label: 'Shell' })
  render(<Integrations initial={initial} selection={selection} workspace={workspace} active={{ id: 's', host, status: 'connected' }}
    open={vi.fn()} close={vi.fn()} insert={insert} update={update} />)
  return { insert, update }
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('only sends edited terminal text on request and keeps command insertion separate', async () => {
  const generate = vi.spyOn(api, 'generateCommand').mockResolvedValueOnce('查看工作目录').mockResolvedValueOnce('pwd')
  const { insert } = open('ai', 'private output')
  expect(screen.getByRole('button', { name: '分析终端输出', pressed: true })).toBeTruthy()
  change('待分析的文本', 'redacted')
  expect(generate).not.toHaveBeenCalled()
  click('发送并分析')
  await screen.findByText('查看工作目录')
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'redacted', analysis: true }))
  click('生成单行命令')
  expect(screen.queryByText('查看工作目录')).toBeNull()
  change('操作需求', 'working directory')
  click('生成命令')
  expect(await screen.findByLabelText('命令预览')).toHaveProperty('value', 'pwd')
  expect(insert).not.toHaveBeenCalled()
  click('插入Shell')
  expect(insert).toHaveBeenCalledWith('pwd')
})

it('allows scheduling an empty cloud result without offering to select or import zero hosts', async () => {
  const schedule = vi.spyOn(api, 'schedule').mockResolvedValue({ enabled: false, note: '', jobs: [] })
  vi.spyOn(api, 'inventory').mockResolvedValue({ rows: [], findings: [] })
  open('cloud')
  await waitFor(() => expect(screen.getByLabelText('云厂商').matches(':disabled')).toBe(false))
  change('云厂商', 'digitalocean')
  change('API Token', 'fixture')
  click('获取实例')
  await screen.findByRole('status')
  expect(screen.queryByRole('button', { name: /全选|导入选中/ })).toBeNull()
  click('定时导入全部新实例')
  await waitFor(() => expect(schedule).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'digitalocean' })))
  change('账号别名', 'ops')
  expect(screen.queryByRole('button', { name: '定时导入全部新实例' })).toBeNull()
})

it('applies scheduled and manual address changes separately and imports only checked hosts', async () => {
  const changeIp = { name: 'App', status: '地址变化', host: 'old', before: '192.0.2.1', after: '192.0.2.2' }
  const row = { name: 'Web', address: '192.0.2.3', username: 'root', group: '', sourceId: 'web' }
  const schedule = vi.spyOn(api, 'schedule').mockResolvedValueOnce({
    enabled: true, note: '', jobs: [{ id: 'job', label: 'scheduled', note: '', findings: [changeIp] }]
  }).mockResolvedValue({ enabled: true, note: '', jobs: [] })
  vi.spyOn(api, 'inventory').mockResolvedValue({ rows: [row, { ...row, name: 'DB', sourceId: 'db' }], findings: [changeIp] })
  const apply = vi.spyOn(api, 'applyCloud').mockResolvedValue(createWorkspace())
  const save = vi.spyOn(api, 'importCloud').mockResolvedValue({ workspace: createWorkspace(), imported: 1 })
  open('cloud')
  await screen.findByText('scheduled')
  click('核对并更新')
  await waitFor(() => expect(screen.queryByText('scheduled')).toBeNull())
  expect(schedule).toHaveBeenLastCalledWith({ op: 'apply', id: 'job', host: 'old', before: changeIp.before, after: changeIp.after })
  expect(apply).not.toHaveBeenCalled()
  change('云厂商', 'digitalocean')
  change('API Token', 'fixture')
  click('获取实例')
  await screen.findByText('核对并更新')
  click('核对并更新')
  await waitFor(() => expect(screen.queryByText('核对并更新')).toBeNull())
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ host: 'old', before: changeIp.before, after: changeIp.after }))
  fireEvent.click(screen.getByRole('checkbox', { name: /DB/ }))
  click('导入选中的 1 台')
  await screen.findByText('新增 1 台，跳过重复 0 台。')
  expect(save).toHaveBeenCalledWith([row])
  expect(screen.getByLabelText('API Token')).toHaveProperty('value', '')
})

it('only publishes the chosen snippet after confirmation and never attaches a credential', async () => {
  const workspace = createWorkspace()
  workspace.snippets.push({ id: 'pwd', name: '目录', command: 'pwd', group: '' })
  const team = vi.spyOn(api, 'team').mockResolvedValue({ view: {
    id: 'ops', name: 'ops', revision: 1, me: 'me', members: [{ username: 'user', role: 'owner', key: 'me' }],
    items: [], rooms: []
  } })
  open('team', undefined, workspace)
  await screen.findByLabelText('个人主机')
  change('条目类型', 'snippet')
  change('个人命令片段', 'pwd')
  click('发布到团队')
  expect(screen.getByText(/全体成员都能查看片段原文/)).toBeTruthy()
  expect(team).toHaveBeenCalledTimes(1)
  click('确认')
  await waitFor(() => expect(team).toHaveBeenLastCalledWith({
    op: 'publish', team: 'ops', revision: 1, source: 'pwd', kind: 'snippet', credential: false
  }))
})
