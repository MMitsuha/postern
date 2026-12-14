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
