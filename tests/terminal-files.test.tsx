// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { FilesPage } from '../src/renderer/pages/Files'
import { quoteRemotePaths, remoteDragType, takeRemoteDrag } from '../src/renderer/terminal-files'
import { findLinks, resolveFileTarget } from '../src/renderer/terminal-links'
import type { Session } from '../src/renderer/types'
import type { RemoteFile } from '../src/shared/api'

const session: Session = {
  id: 'ssh', attempt: 1, status: 'connected', shell: { cwd: '/project' },
  host: { id: 'host', name: 'Host', address: '127.0.0.1', username: 'user', port: 22,
    group: '', favorite: false, note: '', identityId: '', proxyJumpId: '', startupCommand: '', agentForward: false }
}
const page = { session, onConnect: vi.fn(), notify: vi.fn() }
const file: RemoteFile = { name: 'index.ts', size: 42, modified: 1700000000, mode: 0o644, isDirectory: false, isSymlink: false }
const directory: RemoteFile = { ...file, name: 'src', isDirectory: true, mode: 0o755 }

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('terminal links in SFTP', () => {
  it('opens the resolved src/index.ts:18:3 in its parent with a caret at the normalized position and saves with the original revision', async () => {
    const link = findLinks('src/index.ts:18:3', true)[0].value
    if (typeof link === 'string') throw new Error('expected a file link')
    const target = resolveFileTarget(link, session.shell?.cwd)!
    const handled = vi.fn()
    vi.spyOn(api, 'listFiles').mockResolvedValue([file])
    const read = vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'a\r\n'.repeat(17) + 'abc', revision: 'original' })
    const save = vi.spyOn(api, 'saveRemoteText').mockRejectedValue(new Error('远程文件已被修改'))
    render(<FilesPage {...page} target={target} onTargetHandled={handled} />)
    const editor = await screen.findByLabelText<HTMLTextAreaElement>('远程文件内容')
    expect(read).toHaveBeenCalledWith('ssh', '/project/src/index.ts')
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/project/src'))
    expect(screen.getByLabelText('选择 index.ts')).toHaveProperty('checked', true)
    expect(handled).toHaveBeenCalledTimes(1)
    expect(handled.mock.calls[0][0]).toBe(target)
    expect(document.activeElement).toBe(editor)
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([36, 36])
    editor.setSelectionRange(0, 0)
    fireEvent.click(screen.getByRole('button', { name: '定位到第 18 行第 3 列' }))
    expect(editor.selectionStart).toBe(36)
    fireEvent.change(editor, { target: { value: 'draft' } })
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('远程文件已被修改')
    expect(save).toHaveBeenCalledWith('ssh', target.path, { text: 'draft', revision: 'original' })
    expect(editor.value).toBe('draft')
  })

  it.each([
    { line: 99999, column: 9999, offset: 10 },
    { line: 1, column: 999, offset: 5 },
    { line: 2, column: 0, offset: 6 },
    { line: -4, column: -2, offset: 0 }
  ])('clamps line $line, column $column to the requested line', async ({ line, column, offset }) => {
    vi.spyOn(api, 'listFiles').mockResolvedValue([file])
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'first\nlast', revision: 'v1' })
    render(<FilesPage {...page} target={{ path: '/index.ts', line, column }} />)
    const editor = await screen.findByLabelText<HTMLTextAreaElement>('远程文件内容')
    expect(editor.selectionStart).toBe(offset)
  })

  it('resolves a directory, follows a new target object once and never opens an editor', async () => {
    const handled = vi.fn(), target = { path: '/project/src' }
    vi.spyOn(api, 'listFiles').mockImplementation(async (_, path) => path === '/project/src' ? [file] : [directory])
    const read = vi.spyOn(api, 'readRemoteText')
    const view = render(<FilesPage {...page} target={target} onTargetHandled={handled} />)
    await screen.findByText('index.ts')
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/project/src'))
    fireEvent.click(screen.getByLabelText('上级目录'))
    await screen.findByText('src')
    view.rerender(<FilesPage {...page} session={{ ...session }} target={target} onTargetHandled={handled} />)
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/project'))
    view.rerender(<FilesPage {...page} target={{ ...target }} onTargetHandled={handled} />)
    await screen.findByText('index.ts')
    expect(handled).toHaveBeenCalledTimes(2)
    expect(read).not.toHaveBeenCalled()
  })

  it('ignores a late file lookup after a newer directory request', async () => {
    let finish!: (files: RemoteFile[]) => void
    vi.spyOn(api, 'listFiles').mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue([directory])
    const read = vi.spyOn(api, 'readRemoteText')
    const view = render(<FilesPage {...page} target={{ path: '/old/index.ts', line: 2 }} />)
    view.rerender(<FilesPage {...page} target={{ path: '/new/' }} />)
    await screen.findByText('src')
    await act(async () => finish([file]))
    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/new')
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps the previous listing and does not pop up an editor if navigation is cancelled', async () => {
    let finish!: (files: RemoteFile[]) => void
    vi.spyOn(api, 'listFiles').mockResolvedValueOnce([directory]).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const read = vi.spyOn(api, 'readRemoteText')
    const view = render(<FilesPage {...page} />)
    await screen.findByText('src')
    view.rerender(<FilesPage {...page} target={{ path: '/old/index.ts', line: 2 }} />)
    view.rerender(<FilesPage {...page} />)
    await act(async () => finish([file]))
    expect(screen.getByLabelText('刷新目录')).toHaveProperty('disabled', false)
    expect(read).not.toHaveBeenCalled()
    expect(screen.getByText('src')).toBeTruthy()
  })

  it('reveals a targeted dotfile even when the same directory was filtered', async () => {
    vi.spyOn(api, 'listFiles').mockResolvedValue([directory, { ...file, name: '.env' }])
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'NAME=demo', revision: 'v1' })
    const view = render(<FilesPage {...page} />)
    await screen.findByText('src')
    fireEvent.click(screen.getByLabelText('隐藏远程点文件'))
    fireEvent.change(screen.getByLabelText('搜索远程文件'), { target: { value: 'src' } })
    view.rerender(<FilesPage {...page} target={{ path: '/.env' }} />)
    await screen.findByLabelText('远程文件内容')
    expect(screen.getByLabelText('搜索远程文件')).toHaveProperty('value', '')
    expect(screen.getByLabelText('选择 .env')).toHaveProperty('checked', true)
  })

  it('discards a pending lookup on reconnect to the same session id', async () => {
    let finish!: (files: RemoteFile[]) => void
    vi.spyOn(api, 'listFiles').mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue([directory])
    const read = vi.spyOn(api, 'readRemoteText')
    const view = render(<FilesPage {...page} target={{ path: '/old/index.ts', line: 2 }} />)
    view.rerender(<FilesPage {...page} session={{ ...session, attempt: 2 }} />)
    await screen.findByText('src')
    await act(async () => finish([file]))
    expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/')
    expect(read).not.toHaveBeenCalled()
  })

  it('reports a symlink target without bypassing the regular-file editor restriction', async () => {
    const handled = vi.fn()
    vi.spyOn(api, 'listFiles').mockResolvedValue([{ ...file, isSymlink: true }])
    const read = vi.spyOn(api, 'readRemoteText')
    render(<FilesPage {...page} target={{ path: '/index.ts', line: 2 }} onTargetHandled={handled} />)
    await waitFor(() => expect(handled).toHaveBeenCalledOnce())
    expect(screen.getByRole('alert').textContent).toContain('符号链接')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('single-line remote path insertion', () => {
  it.each(['Bash', 'Zsh'] as const)('quotes each path separately for %s and appends no enter', shell => {
    expect(quoteRemotePaths(["/one user's/file", '/src/$test;*.txt'], shell))
      .toBe("'/one user'\\''s/file' '/src/$test;*.txt'")
  })

  it('escapes both backslashes and single quotes in Fish', () => {
    expect(quoteRemotePaths(["/a\\b'c"], 'Fish')).toBe("'/a\\\\b\\'c'")
  })

  it('doubles embedded apostrophes for PowerShell and rejects smart quote delimiters', () => {
    expect(quoteRemotePaths(["/a\\b'c"], 'PowerShell')).toBe("'/a\\b''c'")
    expect(() => quoteRemotePaths(['/a’b'], 'PowerShell')).toThrow(/路径/)
  })

  it.each(['', 'relative', 'C:\\local', '/a\r', '/a\n', '/tab\t', '/escape\x1b', '/a\u009b', '/a\u202e', '/a\u2028'])
    ('rejects the entire selection if one path is unsafe (%j)', path => {
      expect(() => quoteRemotePaths(['/safe', path], 'Bash')).toThrow(/路径/)
    })

  it('rejects an empty selection or a payload larger than the terminal input limit', () => {
    expect(() => quoteRemotePaths([], 'Bash')).toThrow(/路径/)
    expect(() => quoteRemotePaths(Array(30).fill('/' + 'a'.repeat(4000)), 'Bash')).toThrow(/路径/)
  })
})

function drag(row: HTMLElement) {
  const contents = new Map<string, string>()
  const dataTransfer = {
    files: [], get types() { return [...contents.keys()] },
    setData: (type: string, value: string) => contents.set(type, value),
    getData: (type: string) => contents.get(type) ?? ''
  } as unknown as DataTransfer
  fireEvent.dragStart(row, { dataTransfer })
  return dataTransfer
}

describe('SFTP path drags', () => {
  async function open() {
    vi.spyOn(api, 'listFiles').mockResolvedValue([directory, file, { ...file, name: 'unsafe\nname' }])
    const view = render(<FilesPage {...page} target={{ path: '/project' }} onInsertPaths={vi.fn()} />)
    const row = (await screen.findByText('index.ts')).closest('tr')!
    return { row, view }
  }

  it('keeps remote paths off DataTransfer and consumes a selection once in the source terminal', async () => {
    const { row } = await open()
    fireEvent.click(screen.getByLabelText('选择 src'))
    fireEvent.click(screen.getByLabelText('选择 index.ts'))
    const data = drag(row)
    expect(data.getData(remoteDragType)).toBeTruthy()
    for (const type of data.types) expect(data.getData(type)).not.toMatch(/project|index\.ts/)
    expect(takeRemoteDrag(data, session)).toEqual(['/project/src', '/project/index.ts'])
    expect(takeRemoteDrag(data, session)).toBeUndefined()
  })

  it('rejects forged data, other tabs, disconnected sessions and later connection attempts', async () => {
    const { row } = await open()
    const forged = drag(row)
    forged.setData(remoteDragType, '/project/src')
    expect(takeRemoteDrag(forged, session)).toBeUndefined()
    expect(takeRemoteDrag(drag(row), { ...session, id: 'other-tab' })).toBeUndefined()
    expect(takeRemoteDrag(drag(row), { ...session, status: 'closed' })).toBeUndefined()
    expect(takeRemoteDrag(drag(row), { ...session, attempt: 2 })).toBeUndefined()
  })

  it('invalidates cancelled drags and unmounted sources', async () => {
    const { row, view } = await open()
    const cancelled = drag(row)
    fireEvent.dragEnd(row, { dataTransfer: cancelled })
    expect(takeRemoteDrag(cancelled, session)).toBeUndefined()
    const unmounted = drag(row)
    view.unmount()
    expect(takeRemoteDrag(unmounted, session)).toBeUndefined()
  })

  it('never offers local files or unsafe remote paths for terminal insertion', async () => {
    vi.spyOn(api, 'chooseLocalFolder').mockResolvedValue({ rootId: 'root', path: '', label: 'work', files: [{ ...file, name: 'local.ts' }] })
    await open()
    const unsafe = drag(screen.getByText(/unsafe/).closest('tr')!)
    expect(unsafe.types).not.toContain(remoteDragType)
    fireEvent.click(screen.getByText('选择本地文件夹'))
    const local = drag((await screen.findByText('local.ts')).closest('tr')!)
    expect(local.types).not.toContain(remoteDragType)
    expect(takeRemoteDrag(local, session)).toBeUndefined()
  })
})

describe('returning to the terminal from SFTP', () => {
  it('inserts the linked file after a successful edit refreshes the parent directory', async () => {
    const insert = vi.fn()
    vi.spyOn(api, 'listFiles').mockResolvedValueOnce([file]).mockResolvedValue([directory, { ...file, size: 5 }])
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'old', revision: 'v1' })
    vi.spyOn(api, 'saveRemoteText').mockResolvedValue({ text: 'saved', revision: 'v2' })
    render(<FilesPage {...page} target={{ path: '/project/index.ts', line: 1 }} onInsertPaths={insert} />)
    fireEvent.change(await screen.findByLabelText('远程文件内容'), { target: { value: 'saved' } })
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('src')
    fireEvent.click(screen.getByRole('button', { name: '插入路径' }))
    expect(insert).toHaveBeenCalledWith(['/project/index.ts'])
    expect(screen.getByLabelText('选择 index.ts')).toHaveProperty('checked', true)
  })

  it('keeps only surviving selections on background refresh and clears them on directory changes', async () => {
    const insert = vi.fn()
    vi.spyOn(api, 'listFiles')
      .mockResolvedValueOnce([directory, file, { ...file, name: 'gone.ts' }])
      .mockResolvedValueOnce([directory, file, { ...file, name: 'new.ts' }])
      .mockResolvedValueOnce([file])
    vi.spyOn(api, 'uploadDropped').mockResolvedValue({ names: ['new.ts'], failed: [], cancelled: false })
    render(<FilesPage {...page} target={{ path: '/project' }} onInsertPaths={insert} />)
    await screen.findByText('gone.ts')
    fireEvent.click(screen.getByLabelText('全选文件'))
    fireEvent.drop(screen.getByLabelText('远程文件'), { dataTransfer: { files: [new File([''], 'new.ts')] } })
    await screen.findByText('new.ts')
    expect(screen.getByText('已选择 2 项')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '插入路径' }))
    expect(insert).toHaveBeenCalledWith(['/project/src', '/project/index.ts'])
    fireEvent.click(screen.getByText('src'))
    await waitFor(() => expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/project/src'))
    expect(screen.getByLabelText('选择 index.ts')).toHaveProperty('checked', false)
  })

  it('jumps to the reported terminal directory and inserts the current or selected absolute paths on request', async () => {
    const insert = vi.fn()
    vi.spyOn(api, 'listFiles').mockImplementation(async (_, path) => path === '/project' ? [directory, file] : [])
    render(<FilesPage {...page} onInsertPaths={insert} />)
    await screen.findByText('此目录为空')
    fireEvent.click(screen.getByRole('button', { name: '转到终端当前目录' }))
    await screen.findByText('index.ts')
    expect(screen.getByText(/拖到原终端标签/)).toBeTruthy()
    expect(insert).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '插入路径' }))
    expect(insert).toHaveBeenCalledWith(['/project'])
    fireEvent.click(screen.getByLabelText('全选文件'))
    fireEvent.click(screen.getByRole('button', { name: '插入路径' }))
    expect(insert).toHaveBeenLastCalledWith(['/project/src', '/project/index.ts'])
  })

  it('offers an explicit split for the current directory and a remote folder via right-click or keyboard', async () => {
    const split = vi.fn()
    vi.spyOn(api, 'listFiles').mockResolvedValue([directory, file])
    render(<FilesPage {...page} target={{ path: '/project' }} onSplitDirectory={split} />)
    const folder = await screen.findByRole('button', { name: 'src' })
    await waitFor(() => {
      expect(screen.getByLabelText('远程目录路径')).toHaveProperty('value', '/project')
      expect(screen.getByLabelText('刷新目录')).toHaveProperty('disabled', false)
    })
    fireEvent.contextMenu(screen.getByText('index.ts'))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(folder)
    expect(split).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('menuitem', { name: '在此目录打开分屏' }))
    expect(split).toHaveBeenCalledWith('/project/src')
    fireEvent.keyDown(folder, { key: 'F10', shiftKey: true })
    fireEvent.click(await screen.findByRole('menuitem', { name: '在此目录打开分屏' }))
    expect(split).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: '在当前目录打开分屏' }))
    expect(split).toHaveBeenLastCalledWith('/project')
  })

  it('does not send unsafe file names or shell directories through the action callbacks', async () => {
    const insert = vi.fn(), split = vi.fn()
    vi.spyOn(api, 'listFiles').mockResolvedValue([{ ...directory, name: 'invalid\nname' }])
    render(<FilesPage {...page} session={{ ...session, shell: { cwd: '/bad\r' } }} onInsertPaths={insert} onSplitDirectory={split} />)
    const folder = await screen.findByText(/invalid/)
    expect(screen.queryByRole('button', { name: '转到终端当前目录' })).toBeNull()
    fireEvent.contextMenu(folder)
    expect(screen.queryByRole('menuitem', { name: '在此目录打开分屏' })).toBeNull()
    fireEvent.click(screen.getByLabelText('全选文件'))
    fireEvent.click(screen.getByRole('button', { name: '插入路径' }))
    expect(insert).not.toHaveBeenCalled()
    expect(split).not.toHaveBeenCalled()
  })
})
