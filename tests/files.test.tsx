// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesPage } from '../src/renderer/pages/Files'
import { api } from '../src/renderer/api'
import type { RemoteFile } from '../src/shared/api'
import type { Session } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
function session(id: string, name: string): Session {
  return {
    id, status: 'connected',
    host: { id, name, address: '127.0.0.1', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false }
  }
}
function remoteFile(name: string): RemoteFile {
  return { name, size: 1, isDirectory: false, modified: 1700000000 }
}

describe('SFTP transfer context', () => {
  it('does not let session A upload completion replace session B listing', async () => {
    const sessionA = session('session-a', 'A'), sessionB = session('session-b', 'B')
    vi.spyOn(api, 'listFiles').mockImplementation(async id => [remoteFile(`${id}-file`)])
    const finishUploads: Array<(name: string | null) => void> = []
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<string | null>(resolve => { finishUploads.push(resolve) }))
    const notify = vi.fn(), onConnect = vi.fn()
    const view = render(<FilesPage session={sessionA} notify={notify} onConnect={onConnect} />)
    await screen.findByText('session-a-file')

    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(1))
    view.rerender(<FilesPage session={sessionB} notify={notify} onConnect={onConnect} />)
    await screen.findByText('session-b-file')

    await waitFor(() => expect(screen.getByRole('button', { name: '上传文件' })).toHaveProperty('disabled', false))
    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(2))
    expect(screen.getByRole('button', { name: '上传文件' })).toHaveProperty('disabled', true)

    await act(async () => {
      finishUploads[0]('A-upload.txt')
      await Promise.resolve()
    })
    await waitFor(() => expect(notify).toHaveBeenCalledWith('A-upload.txt 已上传'))
    await act(async () => { await Promise.resolve() })

    expect(screen.getByRole('button', { name: '上传文件' })).toHaveProperty('disabled', true)
    expect(screen.getByText('上传中')).toBeTruthy()
    expect(screen.queryByText('session-a-file')).toBeNull()
    expect(screen.getByText('session-b-file')).toBeTruthy()
    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/')
    expect(screen.getByText('B', { selector: '.tag' })).toBeTruthy()

    await act(async () => {
      finishUploads[1]('B-upload.txt')
      await Promise.resolve()
    })
    await waitFor(() => expect(notify).toHaveBeenCalledWith('B-upload.txt 已上传'))
    expect(screen.getByRole('button', { name: '上传文件' })).toHaveProperty('disabled', false)
    expect(screen.queryByText('上传中')).toBeNull()
  })

  it('lets a newer directory navigation win over upload completion', async () => {
    const sessionA = session('session-a', 'A')
    const directory = (name: string): RemoteFile => ({ ...remoteFile(name), isDirectory: true })
    let finishNavigation: ((files: RemoteFile[]) => void) | undefined
    vi.spyOn(api, 'listFiles').mockImplementation(async (_id, path) => {
      if (path === '/a/b') return new Promise<RemoteFile[]>(resolve => { finishNavigation = resolve })
      return [directory(path === '/' ? 'a' : 'b')]
    })
    const finishUploads: Array<(name: string | null) => void> = []
    vi.spyOn(api, 'upload').mockImplementation(() => new Promise<string | null>(resolve => { finishUploads.push(resolve) }))
    render(<FilesPage session={sessionA} notify={vi.fn()} onConnect={vi.fn()} />)
    await screen.findByText('a')
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    await screen.findByText('b')

    fireEvent.click(screen.getByRole('button', { name: '上传文件' }))
    await waitFor(() => expect(finishUploads).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'b' }))
    await waitFor(() => expect(finishNavigation).toBeTypeOf('function'))

    await act(async () => {
      finishUploads[0]('A-upload.txt')
      await Promise.resolve()
    })
    await act(async () => {
      finishNavigation!([remoteFile('b-file')])
      await Promise.resolve()
    })

    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/a/b')
    expect(screen.getByText('b-file')).toBeTruthy()
  })
})
