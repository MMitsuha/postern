// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesPage } from '../src/renderer/pages/Files'
import { api } from '../src/renderer/api'
import type { RemoteFile, UploadResult } from '../src/shared/api'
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
})
