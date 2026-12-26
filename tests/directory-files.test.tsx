// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FilesPage } from '../src/renderer/pages/Files'
import { api } from '../src/renderer/api'
import type { Session } from '../src/renderer/types'
import type { DirectoryJob, DirectoryPair } from '../src/shared/directory'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const session: Session = {
  id: 'one', status: 'connected',
  host: { id: 'saved', name: 'App', address: 'example.org', username: 'test', port: 22, identityId: '', proxyJumpId: '', agentForward: false, favorite: false, note: '', startupCommand: '', group: '' }
}
const dir = { name: 'src', isDirectory: true, isSymlink: false, modified: 7, size: 0, mode: 0o755 }
const root = { label: 'work', path: '', rootId: 'grant', files: [dir] }
const pair = { local: 'work', remote: '/srv', scope: 'a'.repeat(64), identity: 'b'.repeat(64) }
const options = { policy: 'manual', direction: 'download', verify: false, exclude: ['cache'] } as const
const job: DirectoryJob = { id: 'job', name: '下载资料', pair, options: { ...options, exclude: [...options.exclude] } }
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
async function setup(template?: DirectoryPair) {
  const notify = vi.fn(), change = vi.fn()
  vi.spyOn(api, 'homeDirectory').mockResolvedValue('/srv')
  const list = vi.spyOn(api, 'listFiles').mockImplementation(async (_id, path) => path === '/srv' ? [dir] : [])
  vi.spyOn(api, 'chooseLocalFolder').mockResolvedValue(root)
  const local = vi.spyOn(api, 'listLocalFiles').mockImplementation(async (_id, location) => ({ ...root, ...location }))
  vi.spyOn(api, 'pairDirectories').mockResolvedValue(pair)
  const authorize = vi.spyOn(api, 'authorizeDirectory').mockResolvedValue(root)
  const scan = vi.spyOn(api, 'compareDirectories').mockResolvedValue({ id: 'plan', excluded: 1, rows: [
    { path: 'changed', status: 'different', action: 'overwrite' },
    { path: 'new', status: 'remote-only', action: 'create' },
    { path: 'equal', status: 'same', action: 'skip' }
  ] })
  vi.spyOn(api, 'cancelDirectoryScan').mockResolvedValue()
  const transfer = vi.spyOn(api, 'transferDirectory').mockResolvedValue({ names: ['changed'], failed: [], cancelled: false })
  vi.spyOn(api, 'directoryJobs').mockResolvedValue([job])
  render(<FilesPage session={session} onConnect={vi.fn()} notify={notify} pair={template} onPairChange={change} />)
  await screen.findByText('src')
  return { notify, change, list, local, scan, transfer, authorize }
}

function menu(action: string) {
  click('目录工具')
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}
async function chooseLocal() {
  click('选择本地文件夹')
  await screen.findByText('work')
}

describe('SFTP paired browsing and reviewed transfers', () => {
  it('maps navigation both ways and leaves a missing counterpart undisturbed', async () => {
    const { notify, change, list, local } = await setup()
    await chooseLocal()
    menu('配对当前目录')
    await waitFor(() => expect(change).toHaveBeenCalledWith(pair))
    list.mockRejectedValueOnce(new Error('not found'))
    fireEvent.click(within(screen.getByLabelText('本地文件')).getByText('src'))
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('远程'), 'error')
      expect(screen.getByLabelText('本地目录路径')).toHaveProperty('value', '/src')
    })
    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/srv')
    click('本地上级目录')
    await waitFor(() => expect(screen.getByLabelText('本地目录路径')).toHaveProperty('value', '/'))
    fireEvent.click(within(screen.getByLabelText('远程文件')).getByText('src'))
    await waitFor(() => expect(screen.getByLabelText('本地目录路径')).toHaveProperty('value', '/src'))
    expect(local).toHaveBeenLastCalledWith('one', { rootId: 'grant', path: 'src' })
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/srv/src'))
    menu('解除目录配对')
    expect(change).toHaveBeenLastCalledWith(null)
  })

  it('does not use a template as a local grant', async () => {
    const { authorize, local, change, scan } = await setup(pair)
    expect(authorize).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
    click('重新授权并配对')
    await waitFor(() => expect(change).toHaveBeenCalledWith(pair))
    expect(authorize).toHaveBeenCalledWith('one', pair)
    expect(scan).not.toHaveBeenCalled()
  })

  it('discards a slow mirror response after the user has already returned to the paired root', async () => {
    const { local, change } = await setup()
    await chooseLocal()
    menu('配对当前目录')
    await waitFor(() => expect(change).toHaveBeenCalledWith(pair))
    let finish!: (value: typeof root) => void
    local.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    fireEvent.click(within(screen.getByLabelText('远程文件')).getByText('src'))
    await waitFor(() => expect(local).toHaveBeenCalledOnce())
    click('上级目录')
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/srv'))
    await act(async () => finish({ ...root, path: 'src' }))
    expect(screen.getByLabelText('本地目录路径')).toHaveProperty('value', '/')
  })

  it('saves settings independently of comparison and cancels an in-flight scan when the dialog closes', async () => {
    const { scan, transfer } = await setup()
    const save = vi.spyOn(api, 'saveDirectoryJob').mockResolvedValue(job)
    await chooseLocal()
    menu('比较目录与增量传输')
    fireEvent.change(screen.getByLabelText('传输方向'), { target: { value: 'download' } })
    fireEvent.change(screen.getByLabelText('同名文件'), { target: { value: 'manual' } })
    fireEvent.change(screen.getByLabelText('排除规则'), { target: { value: 'cache，*.tmp, node_modules' } })
    fireEvent.click(screen.getByLabelText('校验同大小文件的内容'))
    click('保存为任务')
    fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '下载资料' } })
    click('确认保存')
    await screen.findByText(/已保存到本机/)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: '下载资料', sessionId: 'one',
      local: { rootId: 'grant', path: '' }, remote: '/srv',
      options: { direction: 'download', policy: 'manual', verify: true, exclude: ['cache', '*.tmp', 'node_modules'] }
    }))
    expect(scan).not.toHaveBeenCalled()
    scan.mockImplementationOnce(() => new Promise(() => {}))
    click('开始比较')
    click('取消比较')
    expect(api.cancelDirectoryScan).toHaveBeenCalledWith('one', scan.mock.calls[0][0].scanId)
    expect(transfer).not.toHaveBeenCalled()
  })

  it('selecting a child also selects new parent folders, without adding siblings', async () => {
    const { scan, transfer } = await setup()
    scan.mockResolvedValueOnce({
      id: 'nested', excluded: 0, rows: ['folder', 'folder/deeper', 'folder/deeper/one', 'folder/two']
        .map(path => ({ path, status: 'local-only', action: 'create' }))
    })
    await chooseLocal()
    menu('比较目录与增量传输')
    click('开始比较')
    fireEvent.click(await screen.findByLabelText('选择 folder'))
    expect(screen.getByRole('button', { name: '上传所选' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByLabelText('选择 folder/deeper/one'))
    expect(screen.getByLabelText('选择 folder/two')).toHaveProperty('checked', false)
    click('上传所选')
    expect(transfer).toHaveBeenCalledWith({ sessionId: 'one', id: 'nested', rows: [0, 1, 2], overwrite: false })
  })

  it('opens a regular remote selection in the separate read-only preview', async () => {
    const { list } = await setup()
    const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValue({ start: 0, end: 4, size: 4, text: 'test', incomplete: false })
    list.mockResolvedValueOnce([{ ...dir, name: 'large.log', isDirectory: false, size: 5 * 1024 ** 3 }])
    expect(screen.queryByLabelText('预览文件')).toBeNull()
    click('刷新目录')
    fireEvent.click(await screen.findByText('large.log'))
    click('预览文件')
    await screen.findByText('test')
    expect(read).toHaveBeenCalledWith('one', '/srv/large.log', 0)
  })

  it('reopens saved settings after authorization and asks again before overwriting', async () => {
    const { authorize, scan, transfer } = await setup()
    menu('已保存的传输任务')
    fireEvent.click(await screen.findByText('授权并打开'))
    await screen.findByText('开始比较')
    expect(authorize).toHaveBeenCalledWith('one', pair)
    expect(scan).not.toHaveBeenCalled()
    click('开始比较')
    const changed = await screen.findByLabelText('选择 changed') as HTMLInputElement
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'one', local: { rootId: 'grant', path: '' }, remote: '/srv', options: job.options }))
    expect(changed.checked).toBe(false)
    fireEvent.click(changed)
    fireEvent.click(screen.getByLabelText('选择 new'))
    click('下载所选')
    expect(transfer).not.toHaveBeenCalled()
    click('确认覆盖并下载')
    expect(transfer).toHaveBeenCalledWith({ sessionId: 'one', id: 'plan', rows: [0], overwrite: true })
  })
})
