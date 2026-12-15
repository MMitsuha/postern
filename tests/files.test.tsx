// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesPage } from '../src/renderer/pages/Files'
import { api } from '../src/renderer/api'
import type { RemoteFile, TransferEvent, UploadResult } from '../src/shared/api'
import type { Session } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
function session(id: string, name: string): Session {
  return {
    id, status: 'connected',
    host: { id, name, address: '127.0.0.1', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
  }
}
function remoteFile(name: string): RemoteFile {
  return { name, size: 1, isDirectory: false, isSymlink: false, mode: 0o100644, modified: 1700000000 }
}

describe('SFTP file manager', () => {
  const source = session('source', 'Source')
  const target = session('destination', 'Destination')
  const file = remoteFile('note.txt')
  const folder = { ...remoteFile('data'), isDirectory: true, mode: 0o40755 }
  const result = { names: ['data'], failed: [], cancelled: false }
  async function open(files = [file, folder]) {
    vi.spyOn(api, 'listFiles').mockResolvedValue(files)
    render(<FilesPage session={source} sessions={[source, target]} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText(files[0].name)
  }

  it('transfers directories in both directions with the selected local root and relative path', async () => {
    const local = { rootId: 'root', label: 'work', path: '', files: [{ ...folder, name: 'src' }] }
    vi.spyOn(api, 'chooseLocalFolder').mockResolvedValue(local)
    const list = vi.spyOn(api, 'listLocalFiles').mockResolvedValue({ ...local, path: 'src', files: [{ ...folder, name: 'project' }] })
    const upload = vi.spyOn(api, 'uploadLocal').mockResolvedValue(result)
    const download = vi.spyOn(api, 'download').mockResolvedValue(result)
    await open()
    fireEvent.click(screen.getByText('选择本地文件夹'))
    fireEvent.click(await screen.findByText('src'))
    const location = { rootId: 'root', path: 'src' }
    expect(list).toHaveBeenCalledWith('source', location)
    const row = (await screen.findByText('project')).closest('tr')!
    const dataTransfer = { files: [], setData: vi.fn() }
    fireEvent.dragStart(row, { dataTransfer })
    fireEvent.drop(screen.getByLabelText('远程文件'), { dataTransfer })
    expect(upload).toHaveBeenCalledWith('source', '/', location, ['project'], 'skip')
    fireEvent.click(screen.getByLabelText('下载 data'))
    expect(download).toHaveBeenCalledWith('source', ['/data'], 'skip', location)
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })

  it('confirms destructive conflicts and forwards external files only to the remote pane', async () => {
    const upload = vi.spyOn(api, 'uploadDropped').mockResolvedValue(result)
    await open()
    const files = [new File(['hello'], 'data')]
    fireEvent.change(screen.getByLabelText('同名处理'), { target: { value: 'overwrite' } })
    fireEvent.drop(screen.getByLabelText('本地文件'), { dataTransfer: { files } })
    expect(screen.queryByText('确认覆盖')).toBeNull()
    fireEvent.drop(screen.getByLabelText('远程文件'), { dataTransfer: { files } })
    expect(upload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认覆盖'))
    await waitFor(() => expect(upload).toHaveBeenCalledWith('source', '/', files, 'overwrite'))
  })

  it('keeps local navigation in flight when a download into its previous folder finishes', async () => {
    const local = { rootId: 'root', label: 'work', path: '', files: [{ ...folder, name: 'src' }] }
    vi.spyOn(api, 'chooseLocalFolder').mockResolvedValue(local)
    let folderRead!: (value: typeof local) => void, downloaded!: (value: UploadResult) => void
    const list = vi.spyOn(api, 'listLocalFiles').mockReturnValue(new Promise(resolve => { folderRead = resolve }))
    vi.spyOn(api, 'download').mockReturnValue(new Promise(resolve => { downloaded = resolve }))
    await open()
    fireEvent.click(screen.getByText('选择本地文件夹'))
    await screen.findByText('src')
    fireEvent.click(screen.getByLabelText('下载 data'))
    fireEvent.click(screen.getByText('src'))
    await act(async () => downloaded(result))
    await act(async () => folderRead({ ...local, path: 'src', files: [] }))
    expect(list).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('本地目录路径')).toHaveProperty('value', '/src')
  })

  it('saves favorites per host and navigates to the selected folder', async () => {
    await open()
    fireEvent.click(screen.getByText('data'))
    const path = screen.getByLabelText('远程目录路径')
    await waitFor(() => expect(path).toHaveProperty('value', '/data'))
    fireEvent.click(screen.getByLabelText('收藏当前目录'))
    fireEvent.click(screen.getByLabelText('上级目录'))
    await waitFor(() => expect(path).toHaveProperty('value', '/'))
    fireEvent.change(screen.getByLabelText('收藏目录'), { target: { value: '/data' } })
    await waitFor(() => expect(path).toHaveProperty('value', '/data'))
    fireEvent.click(screen.getByLabelText('取消收藏目录'))
    expect(screen.queryByLabelText('收藏目录')).toBeNull()
  })

  it('submits edited UTF-8 text with its revision, retaining the draft on a concurrent modification', async () => {
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'old', revision: 'hash' })
    const save = vi.spyOn(api, 'saveRemoteText').mockRejectedValue(new Error('文件已更改'))
    await open()
    fireEvent.click(screen.getByText('note.txt'))
    fireEvent.click(screen.getByLabelText('编辑文本'))
    const editor = await screen.findByLabelText('远程文件内容')
    fireEvent.change(editor, { target: { value: '内容' } })
    fireEvent.click(screen.getByText('保存'))
    expect(save).toHaveBeenCalledWith('source', '/note.txt', { text: '内容', revision: 'hash' })
    await screen.findByText('文件已更改')
    expect(editor).toHaveProperty('value', '内容')
    fireEvent.click(screen.getByText('取消'))
    expect(screen.getByText('放弃更改')).toBeTruthy()
  })

  it('maps checkbox permissions to numeric chmod bits and refreshes the directory', async () => {
    const chmod = vi.spyOn(api, 'chmod').mockResolvedValue()
    await open()
    fireEvent.click(screen.getByText('note.txt'))
    fireEvent.click(screen.getByLabelText('修改权限'))
    fireEvent.click(screen.getByLabelText('所有者执行'))
    expect(screen.getByLabelText('八进制权限')).toHaveProperty('value', '744')
    fireEvent.click(screen.getByText('应用'))
    expect(chmod).toHaveBeenCalledWith('source', '/note.txt', 0o744)
    await waitFor(() => expect(api.listFiles).toHaveBeenCalledTimes(2))
  })

  it('selects only filtered entries and copies them to a different session with a conflict policy', async () => {
    const copy = vi.spyOn(api, 'copyRemote').mockResolvedValue(result)
    await open()
    fireEvent.change(screen.getByLabelText('搜索远程文件'), { target: { value: 'NOTE' } })
    expect(screen.queryByText('data')).toBeNull()
    fireEvent.click(screen.getByLabelText('全选文件'))
    fireEvent.change(screen.getByLabelText('同名处理'), { target: { value: 'rename' } })
    fireEvent.click(screen.getByLabelText('复制到其他主机'))
    const path = screen.getByLabelText('目标目录')
    await waitFor(() => expect(path).toHaveProperty('value', '/'))
    fireEvent.change(path, { target: { value: '/docs' } })
    fireEvent.click(screen.getByText('复制'))
    await waitFor(() => expect(copy).toHaveBeenCalledWith('source', ['/note.txt'], 'destination', '/docs', 'rename'))
  })

  it('restores paused transfers, resumes them and retries failures under a fresh id', async () => {
    const event: TransferEvent = { id: 'old', name: 'file', state: 'paused', sessionId: source.id, direction: 'upload', transferred: 1, total: 7 }
    vi.spyOn(api, 'listTransfers').mockResolvedValue([event])
    const subscribe = vi.spyOn(api, 'onTransfer')
    const pause = vi.spyOn(api, 'pauseTransfer').mockResolvedValue()
    const retry = vi.spyOn(api, 'retryTransfer').mockResolvedValue()
    await open()
    const [emit] = subscribe.mock.calls[0]
    fireEvent.click(await screen.findByLabelText('继续 file'))
    expect(pause).toHaveBeenCalledWith('old', false)
    act(() => emit({ ...event, state: 'error' }))
    fireEvent.click(screen.getByLabelText('重试 file'))
    expect(retry).toHaveBeenCalledWith('old')
    act(() => emit({ ...event, state: 'start', id: 'new' }))
    await waitFor(() => expect(screen.queryByLabelText('重试 file')).toBeNull())
    fireEvent.click(screen.getByLabelText('暂停 file'))
    expect(pause).toHaveBeenLastCalledWith('new', true)
  })
})

describe('SFTP transfer context', () => {
  it('blocks oversized downloads and deletions before submitting them', async () => {
    vi.spyOn(api, 'listFiles').mockResolvedValue(Array.from({ length: 101 }, (_, i) => remoteFile('file-' + i)))
    render(<FilesPage session={session('sftp', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('file-100')
    fireEvent.click(screen.getByLabelText('全选文件'))
    const download = screen.getByText('下载').closest('button')!
    const remove = screen.getByText('删除').closest('button')!
    expect(download.disabled && remove.disabled).toBe(true)
    expect(screen.getByText(/最多.*100/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('选择 file-100'))
    expect(download.disabled || remove.disabled).toBe(false)
  })
  it('updates transfer progress without reformatting the directory rows', async () => {
    const files = Array.from({ length: 32 }, (_, i) => remoteFile(`file-${i}`))
    vi.spyOn(api, 'listFiles').mockResolvedValue(files)
    const subscription = vi.spyOn(api, 'onTransfer')
    render(<FilesPage session={session('sftp', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('file-31')

    const formatDate = vi.spyOn(Date.prototype, 'toLocaleString')
    const [emit] = subscription.mock.calls[0]
    const event: TransferEvent = {
      sessionId: 'sftp', id: 'transfer', direction: 'upload', name: 'photo', transferred: 0, total: 10, state: 'start'
    }
    act(() => emit(event))
    act(() => emit({ ...event, transferred: 5, state: 'progress' }))
    expect(screen.getByText('5 B / 10 B')).toBeTruthy()
    act(() => emit({ ...event, transferred: 10, state: 'done' }))
    expect(screen.getByText('完成')).toBeTruthy()
    expect(formatDate).not.toHaveBeenCalled()
  })

  it('does not let session A upload completion replace session B listing', async () => {
    const sessionA = session('session-a', 'A'), sessionB = session('session-b', 'B')
    vi.spyOn(api, 'listFiles').mockImplementation(async id => [remoteFile(`${id}-file`)])
    const finishUploads: Array<(result: UploadResult) => void> = []
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<UploadResult>(resolve => { finishUploads.push(resolve) }))
    const notify = vi.fn(), onConnect = vi.fn()
    const view = render(<FilesPage session={sessionA} notify={notify} onConnect={onConnect} />)
    await screen.findByText('session-a-file')

    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(1))
    view.rerender(<FilesPage session={sessionB} notify={notify} onConnect={onConnect} />)
    await screen.findByText('session-b-file')

    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(2))

    await act(async () => {
      finishUploads[0]({ names: ['A-upload.txt'], failed: [], cancelled: false })
      await Promise.resolve()
    })
    await waitFor(() => expect(notify).toHaveBeenCalledWith('A-upload.txt 已上传'))
    await act(async () => { await Promise.resolve() })

    expect(screen.queryByText('session-a-file')).toBeNull()
    expect(screen.getByText('session-b-file')).toBeTruthy()
    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/')
    expect(screen.getByText('B', { selector: '.tag' })).toBeTruthy()

    await act(async () => {
      finishUploads[1]({ names: ['B-upload.txt'], failed: [], cancelled: false })
      await Promise.resolve()
    })
    await waitFor(() => expect(notify).toHaveBeenCalledWith('B-upload.txt 已上传'))
    expect(screen.getByText('session-b-file')).toBeTruthy()
  })

  it('lets a newer directory navigation win over upload completion', async () => {
    const sessionA = session('session-a', 'A')
    const directory = (name: string): RemoteFile => ({ ...remoteFile(name), isDirectory: true, mode: 0o040755 })
    let finishNavigation: ((files: RemoteFile[]) => void) | undefined
    vi.spyOn(api, 'listFiles').mockImplementation(async (_id, path) => {
      if (path === '/a/b') return new Promise<RemoteFile[]>(resolve => { finishNavigation = resolve })
      return [directory(path === '/' ? 'a' : 'b')]
    })
    const finishUploads: Array<(result: UploadResult) => void> = []
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<UploadResult>(resolve => { finishUploads.push(resolve) }))
    render(<FilesPage session={sessionA} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('a')
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    await screen.findByText('b')

    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'b' }))
    await waitFor(() => expect(finishNavigation).toBeTypeOf('function'))

    await act(async () => {
      finishUploads[0]({ names: ['A-upload.txt'], failed: [], cancelled: false })
      await Promise.resolve()
    })
    await act(async () => {
      finishNavigation!([remoteFile('b-file')])
      await Promise.resolve()
    })

    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/a/b')
    expect(screen.getByText('b-file')).toBeTruthy()
  })

  it('selects files, reports partial failures and removes them recursively by path', async () => {
    const sessionA = session('session-a', 'A')
    vi.spyOn(api, 'listFiles').mockResolvedValue([remoteFile('one.txt'), remoteFile('two.txt')])
    const remove = vi.spyOn(api, 'remove').mockResolvedValue(2)
    const notify = vi.fn()
    render(<FilesPage session={sessionA} notify={notify} onConnect={vi.fn()} />)
    await screen.findByText('one.txt')
    fireEvent.click(screen.getByLabelText('全选文件'))
    await waitFor(() => expect(screen.getByText('已选择 2 项')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('session-a', ['/one.txt', '/two.txt']))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('已删除 2 个项目'))
  })

  it('discards the delete confirmation when the SFTP session changes', async () => {
    const sessionA = session('session-a', 'A'), sessionB = session('session-b', 'B')
    vi.spyOn(api, 'listFiles').mockResolvedValue([remoteFile('shared.txt')])
    const remove = vi.spyOn(api, 'remove').mockResolvedValue(1)
    const notify = vi.fn(), onConnect = vi.fn()
    const view = render(<FilesPage session={sessionA} notify={notify} onConnect={onConnect} />)
    fireEvent.click(await screen.findByLabelText('选择 shared.txt'))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('dialog', { name: '删除所选项目？' })).toBeTruthy()

    view.rerender(<FilesPage session={sessionB} notify={notify} onConnect={onConnect} />)
    await screen.findByLabelText('选择 shared.txt')
    const staleConfirm = screen.queryByRole('button', { name: '永久删除' })
    if (staleConfirm) fireEvent.click(staleConfirm)
    expect(remove).not.toHaveBeenCalled()
    expect(staleConfirm).toBeNull()
  })

  it('reloads the directory when a recursive delete fails after removing some entries', async () => {
    vi.spyOn(api, 'listFiles')
      .mockResolvedValueOnce([remoteFile('one.txt'), remoteFile('two.txt')])
      .mockResolvedValue([remoteFile('two.txt')])
    vi.spyOn(api, 'remove').mockRejectedValue(new Error('Permission denied'))
    const notify = vi.fn()
    render(<FilesPage session={session('session-a', 'A')} notify={notify} onConnect={vi.fn()} />)
    await screen.findByText('one.txt')
    fireEvent.click(screen.getByLabelText('全选文件'))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))

    await waitFor(() => expect(notify).toHaveBeenCalledWith('Permission denied', 'error'))
    await waitFor(() => expect(screen.queryByLabelText('选择 one.txt')).toBeNull())
    expect(screen.getByLabelText('选择 two.txt')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: '永久删除' })).toBeNull())
  })

  it('refreshes the listing after each concurrent upload to the same directory', async () => {
    const files = [remoteFile('initial.txt')]
    vi.spyOn(api, 'listFiles').mockImplementation(async () => [...files])
    const finishUploads: Array<(result: UploadResult) => void> = []
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<UploadResult>(resolve => { finishUploads.push(resolve) }))
    render(<FilesPage session={session('session-a', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('initial.txt')
    const upload = screen.getByRole('button', { name: '上传文件' })
    fireEvent.click(upload)
    fireEvent.click(upload)

    for (const [index, name] of ['first.txt', 'second.txt'].entries()) {
      files.push(remoteFile(name))
      await act(async () => finishUploads[index]({ names: [name], failed: [], cancelled: false }))
      expect(screen.getByText(name)).toBeTruthy()
    }
  })

  it('refreshes the previous directory if pending navigation fails after an upload', async () => {
    const files = [remoteFile('initial.txt')]
    let failNavigation: (error: Error) => void = () => {}
    vi.spyOn(api, 'listFiles').mockImplementation(async (_id, path) => {
      if (path === '/missing') return new Promise<RemoteFile[]>((_resolve, reject) => { failNavigation = reject })
      return [...files]
    })
    let finishUpload: (result: UploadResult) => void = () => {}
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<UploadResult>(resolve => { finishUpload = resolve }))
    render(<FilesPage session={session('session-a', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('initial.txt')
    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    const field = screen.getByLabelText('远程目录路径') as HTMLInputElement
    fireEvent.change(field, { target: { value: '/missing' } })
    fireEvent.submit(field.form!)

    files.push(remoteFile('uploaded.txt'))
    await act(async () => finishUpload({ names: ['uploaded.txt'], failed: [], cancelled: false }))
    await act(async () => failNavigation(new Error('No such directory')))

    expect(screen.getByText('No such directory')).toBeTruthy()
    expect(screen.getByLabelText('选择 uploaded.txt')).toBeTruthy()
  })

  it('updates the path field when an upload finishes during navigation back to its directory', async () => {
    const folder: RemoteFile = { ...remoteFile('other'), isDirectory: true, mode: 0o040755 }
    let finishReturn: (files: RemoteFile[]) => void = () => {}
    vi.spyOn(api, 'listFiles')
      .mockResolvedValueOnce([folder])
      .mockResolvedValueOnce([remoteFile('other.txt')])
      .mockImplementationOnce(() => new Promise<RemoteFile[]>(resolve => { finishReturn = resolve }))
      .mockResolvedValue([folder, remoteFile('uploaded.txt')])
    let finishUpload: (result: UploadResult) => void = () => {}
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<UploadResult>(resolve => { finishUpload = resolve }))
    render(<FilesPage session={session('session-a', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    fireEvent.click(await screen.findByText('上传文件'))
    fireEvent.click(await screen.findByRole('button', { name: 'other' }))
    await screen.findByText('other.txt')
    fireEvent.click(screen.getByRole('button', { name: '上级目录' }))

    await act(async () => finishUpload({ names: ['uploaded.txt'], failed: [], cancelled: false }))
    await act(async () => finishReturn([folder]))

    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/')
    expect(screen.getByLabelText('选择 uploaded.txt')).toBeTruthy()
  })

  it('opens the parent of a directory entered with a trailing slash', async () => {
    const list = vi.spyOn(api, 'listFiles').mockResolvedValue([remoteFile('file.txt')])
    render(<FilesPage session={session('session-a', 'A')} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('file.txt')
    const field = screen.getByLabelText('远程目录路径') as HTMLInputElement
    fireEvent.change(field, { target: { value: '/home/tester/' } })
    fireEvent.submit(field.form!)
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新目录' })).toHaveProperty('disabled', false))
    fireEvent.click(screen.getByRole('button', { name: '上级目录' }))
    await waitFor(() => expect(field.value).toBe('/home'))
    expect(list).toHaveBeenLastCalledWith('session-a', '/home')
  })
})
