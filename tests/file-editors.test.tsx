// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { CompareFilesDialog, useFileEditorCache, useFileEditors, type FileEditorCache } from '../src/renderer/pages/FileDialogs'
import type { Session } from '../src/renderer/types'

const session: Session = {
  id: 'ssh', attempt: 1, status: 'connected',
  host: { id: 'host', name: '工作主机', address: '127.0.0.1', username: 'tester', port: 22,
    group: '', favorite: false, note: '', identityId: '', proxyJumpId: '', startupCommand: '', agentForward: false }
}
const peer: Session = { ...session, id: 'peer', host: { ...session.host, id: 'peer', name: '对照主机' } }
const editor = () => screen.getByLabelText<HTMLTextAreaElement>('远程文件内容')
const getButton = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(getButton(name))
const type = (value: string) => fireEvent.change(editor(), { target: { value } })
const file = { path: '/etc/main.conf' }, other = { path: '/backup/main.conf' }
const saved = vi.fn(), send = vi.fn()
function Workbench({ selected, cache }: { selected: Session; cache: FileEditorCache }) {
  const editors = useFileEditors({ sessionId: selected.id, session: selected, cache, saved, onSend: send })
  return <>
    <button onClick={() => editors.open([file])}>单个文件</button>
    <button onClick={() => editors.open([{ ...file, line:2 }])}>接力定位</button>
    <button onClick={() => editors.open([file, other])}>多个文件</button>
    <button onClick={() => editors.open([other])}>另一个文件</button>
    <button onClick={() => editors.changed([file.path, other.path])}>替换成功</button>
    <output>{editors.dirty ? '未保存' : '已保存'}</output>
    {editors.resume}{editors.dialog}
  </>
}
function Shell({ selected = session, sessions = [session, peer] }: { selected?: Session; sessions?: Session[] }) {
  const cache = useFileEditorCache(sessions)
  return selected.status === 'connected'
    ? <Workbench key={selected.id + selected.attempt} selected={selected} cache={cache} /> : null
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks() })
it('refreshes an existing clean tab for incoming positions and keeps pending edits for review', async () => {
  vi.spyOn(api,'readRemoteText').mockResolvedValueOnce({ text:'first', revision:'one' })
    .mockResolvedValue({ text:'changed\nline two', revision:'two' })
  await start()
  click('收起编辑器')
  click('接力定位')
  await waitFor(() => expect(editor().value).toBe('changed\nline two'))
  expect(editor().selectionStart).toBe(8)
  type('pending')
  click('收起编辑器')
  click('接力定位')
  await waitFor(() => expect(editor().value).toBe('pending'))
  expect(getButton('保存')).toHaveProperty('disabled',true)
  expect(screen.getByText(/正在定位未保存的草稿/)).toBeTruthy()
})
async function start() {
  const view = render(<Shell />)
  click('单个文件')
  await screen.findByLabelText('远程文件内容')
  return view
}

describe('remote file tabs', () => {
  it('reloads changed clean tabs and protects dirty drafts with a fresh comparison after batch replacement', async () => {
    let original = true
    const read = vi.spyOn(api, 'readRemoteText').mockImplementation(async (_, path) =>
      ({ text: (original ? 'before' : 'after') + path, revision: original ? 'v1' : 'v2' }))
    await start()
    type('draft')
    click('比较远端')
    await screen.findByText('收起差异')
    click('收起编辑器')
    click('另一个文件')
    await waitFor(() => expect(editor().value).toBe('before' + other.path))
    click('收起编辑器')
    original = false
    click('替换成功')
    click('返回编辑器')
    await waitFor(() => expect(editor().value).toBe('after' + other.path))
    click('切换到 ' + file.path)
    expect(editor().value).toBe('draft')
    expect(getButton('保存')).toHaveProperty('disabled', true)
    expect(screen.getByText(/批量替换/)).toBeTruthy()
    click('比较远端')
    await screen.findByText('应用合并到草稿')
    expect(read).toHaveBeenLastCalledWith('ssh', file.path)
    expect(editor().value).toBe('draft')
  })

  it('omits local version history for a temporary login', async () => {
    const temporary: Session = { ...session, host: { ...session.host, temporary: true } }
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    render(<Shell selected={temporary} sessions={[temporary]} />)
    click('单个文件')
    await screen.findByLabelText('远程文件内容')
    expect(screen.queryByRole('button', { name: '本机历史' })).toBeNull()
  })

  it('reads only the selected tab, ignores a late read and keeps all remaining drafts when a tab closes', async () => {
    let finish!: (result: { text: string; revision: string }) => void
    const read = vi.spyOn(api, 'readRemoteText').mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockImplementation(async (_, path) => ({ text: path, revision: path }))
    render(<Shell />)
    click('多个文件')
    expect(read).toHaveBeenCalledTimes(1)
    click('切换到 ' + other.path)
    await waitFor(() => expect(editor().value).toBe(other.path))
    type('my second draft')
    await act(async () => finish({ text: 'old response', revision: 'old' }))
    expect(editor().value).toBe('my second draft')
    click('切换到 ' + file.path)
    await waitFor(() => expect(editor().value).toBe(file.path))
    click('关闭当前标签')
    expect(editor().value).toBe('my second draft')
  })

  it('previews the watched external copy and writes only after readback and an explicit save', async () => {
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    vi.spyOn(api, 'editExternally').mockResolvedValue('outside')
    vi.spyOn(api, 'readExternal').mockResolvedValueOnce('base').mockResolvedValue('edited externally')
    const watch = vi.spyOn(api, 'onExternalChange')
    const dispose = vi.spyOn(api, 'closeExternal').mockResolvedValue()
    const save = vi.spyOn(api, 'saveRemoteText').mockResolvedValue({ text: 'edited externally', revision: 'v2' })
    await start()
    click('外部编辑')
    await screen.findByText('读回修改')
    await act(async () => watch.mock.calls[0][0]('outside'))
    await screen.findByText(/已检测到外部编辑器保存/)
    expect(editor().value).toBe('base')
    expect(getButton('保存')).toHaveProperty('disabled', true)
    expect(save).not.toHaveBeenCalled()
    click('读回修改')
    await waitFor(() => expect(editor().value).toBe('edited externally'))
    expect(dispose).toHaveBeenCalledWith('outside')
    expect(save).not.toHaveBeenCalled()
    click('保存')
    await waitFor(() => expect(save).toHaveBeenCalledWith('ssh', file.path, { text: 'edited externally', revision: 'v1' }))
  })

  it('requires explicit readback for a preview received just before a disconnect', async () => {
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    vi.spyOn(api, 'editExternally').mockResolvedValue('outside')
    vi.spyOn(api, 'readExternal').mockResolvedValue('external text')
    vi.spyOn(api, 'closeExternal').mockResolvedValue()
    const view = await start()
    type('draft')
    click('外部编辑')
    await screen.findByText(/已检测到外部编辑器保存/)
    const disconnected: Session = { ...session, status: 'closed' }
    view.rerender(<Shell selected={disconnected} sessions={[disconnected]} />)
    const reconnected = { ...session, attempt: 2 }
    view.rerender(<Shell selected={reconnected} sessions={[reconnected]} />)
    click('返回编辑器')
    expect(editor().value).toBe('draft')
    click('读回修改')
    await waitFor(() => expect(editor().value).toBe('external text'))
    expect(getButton('保存')).toHaveProperty('disabled', true)
  })

  it.each(['disconnect', 'navigate'])('reads a save earlier than the first watch tick after %s', async reason => {
    let content = 'original draft'
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    vi.spyOn(api, 'editExternally').mockResolvedValue('outside')
    const read = vi.spyOn(api, 'readExternal').mockImplementation(async () => content)
    const close = vi.spyOn(api, 'closeExternal').mockResolvedValue()
    const view = await start()
    type(content)
    click('外部编辑')
    await waitFor(() => expect(read).toHaveBeenCalledWith('ssh', 'outside'))
    content = 'last save before the watcher fired'
    const offline: Session = { ...session, status: 'closed' }
    if (reason === 'navigate') {
      view.rerender(<Shell selected={peer} />)
      click('单个文件')
      await waitFor(() => expect(editor().value).toBe('base'))
      expect(screen.queryByText('读回修改')).toBeNull()
      expect(read.mock.calls.some(([owner]) => owner === 'peer')).toBe(false)
    } else view.rerender(<Shell selected={offline} sessions={[offline, peer]} />)
    const next = reason === 'navigate' ? session : { ...session, attempt: 2 }
    view.rerender(<Shell selected={next} sessions={[next, peer]} />)
    click('返回编辑器')
    expect(editor().value).toBe('original draft')
    expect(close).not.toHaveBeenCalled()
    click('读回修改')
    await waitFor(() => expect(editor().value).toBe(content))
    expect(close).toHaveBeenCalledExactlyOnceWith('outside')
    expect(getButton('保存')).toHaveProperty('disabled', reason === 'disconnect')
  })

  it('keeps an external editor starting during navigation and releases only its own copy on session removal', async () => {
    let complete!: (id: string) => void
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    vi.spyOn(api, 'editExternally').mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    const close = vi.spyOn(api, 'closeExternal').mockResolvedValue()
    const view = await start()
    click('外部编辑')
    view.rerender(<Shell selected={peer} />)
    await act(async () => complete('external-draft'))
    expect(close).not.toHaveBeenCalled()
    view.rerender(<Shell selected={peer} sessions={[peer]} />)
    await waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith('external-draft'))
  })

  it('requires explicit confirmation to discard only the external copy and keeps the local draft', async () => {
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'base', revision: 'v1' })
    vi.spyOn(api, 'editExternally').mockResolvedValue('outside')
    vi.spyOn(api, 'readExternal').mockResolvedValue('other edit')
    const close = vi.spyOn(api, 'closeExternal').mockResolvedValue()
    await start()
    type('my local draft')
    click('外部编辑')
    await screen.findByText(/已检测到外部编辑器保存/)
    click('仅保留原草稿')
    click('继续编辑')
    expect(close).not.toHaveBeenCalled()
    click('仅保留原草稿')
    click('放弃更改')
    await waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith('outside'))
    expect(editor().value).toBe('my local draft')
    expect(editor().readOnly).toBe(false)
  })

  it('preserves same-name drafts, selection, scroll, line sharing and the single-tab discard flow', async () => {
    const read = vi.spyOn(api, 'readRemoteText').mockImplementation(async (_, path) => ({ text: path, revision: path }))
    vi.spyOn(api, 'saveRemoteText').mockResolvedValue({ text: 'second', revision: '2' })
    await start()
    type('a\nb\nc')
    editor().setSelectionRange(2, 4)
    editor().scrollTop = 78
    editor().scrollLeft = 11
    click('发送文件位置')
    expect(send).toHaveBeenCalledWith(file.path, 2)
    click('收起编辑器')
    click('另一个文件')
    await waitFor(() => expect(editor().value).toBe(other.path))
    type('second')
    click('切换到 ' + file.path)
    expect(editor().value).toBe('a\nb\nc')
    expect([editor().selectionStart, editor().selectionEnd, editor().scrollTop, editor().scrollLeft]).toEqual([2, 4, 78, 11])
    click('取消')
    click('继续编辑')
    click('切换到 ' + other.path)
    click('保存')
    await waitFor(() => expect(saved).toHaveBeenCalledWith(other.path))
    expect(api.saveRemoteText).toHaveBeenCalledWith(session.id, other.path, { text: 'second', revision: other.path })
    expect(editor().value).toBe('a\nb\nc')
    expect(read).toHaveBeenCalledTimes(2)
    click('取消')
    click('放弃更改')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('已保存')).toBeTruthy()
  })

  it('keeps drafts in the owning file session and requires a fresh comparison after reconnect', async () => {
    const read = vi.spyOn(api, 'readRemoteText').mockImplementation(async id => ({ text: id, revision: 'v1' }))
    const view = await start()
    type('draft')
    click('收起编辑器')
    view.rerender(<Shell selected={peer} />)
    expect(screen.queryByLabelText('返回编辑器')).toBeNull()
    click('单个文件')
    await waitFor(() => expect(editor().value).toBe('peer'))
    view.rerender(<Shell />)
    click('返回编辑器')
    expect(editor().value).toBe('draft')
    const disconnected: Session = { ...session, status: 'closed' }
    view.rerender(<Shell selected={disconnected} sessions={[disconnected]} />)
    const reconnected = { ...session, attempt: 2 }
    view.rerender(<Shell selected={reconnected} sessions={[reconnected]} />)
    click('返回编辑器')
    expect(editor().value).toBe('draft')
    expect(getButton('保存')).toHaveProperty('disabled', true)
    click('比较远端')
    await waitFor(() => expect(getButton('保存')).toHaveProperty('disabled', false))
    expect(read).toHaveBeenCalledTimes(3)
    view.rerender(<Shell selected={peer} sessions={[peer]} />)
    view.rerender(<Shell />)
    expect(screen.queryByLabelText('返回编辑器')).toBeNull()
  })

  it('keeps remote changes and the draft separate until all conflicts are reviewed and the merged draft is saved', async () => {
    vi.spyOn(api, 'readRemoteText')
      .mockResolvedValueOnce({ text: 'a\nb\nc\nd', revision: 'v1' })
      .mockResolvedValue({ text: 'α\nb\nγ\nd', revision: 'v2' })
    const save = vi.spyOn(api, 'saveRemoteText').mockResolvedValue({ text: '', revision: 'v3' })
    await start()
    type('A\nb\nC\nD')
    click('比较远端')
    await screen.findByText('应用合并到草稿')
    expect(getButton('保存')).toHaveProperty('disabled', true)
    click('冲突 1 采用远端')
    expect(getButton('应用合并到草稿')).toHaveProperty('disabled', true)
    click('冲突 2 采用草稿')
    expect(editor().value).toBe('A\nb\nC\nD')
    click('应用合并到草稿')
    expect(editor().value).toBe('α\nb\nC\nD')
    expect(save).not.toHaveBeenCalled()
    click('保存')
    await waitFor(() => expect(save).toHaveBeenCalledWith('ssh', file.path, { text: 'α\nb\nC\nD', revision: 'v2' }))
  })

  it('merges independent changes, allows undo and compares again if the remote changes during save', async () => {
    vi.spyOn(api, 'readRemoteText')
      .mockResolvedValueOnce({ text: 'a\nb', revision: 'v1' })
      .mockResolvedValueOnce({ text: 'a\nB', revision: 'v2' })
      .mockResolvedValue({ text: 'a\nC', revision: 'v3' })
    const save = vi.spyOn(api, 'saveRemoteText').mockRejectedValue(new Error('远程文件已被修改'))
    await start()
    type('A\nb')
    click('比较远端')
    fireEvent.click(await screen.findByText('应用合并到草稿'))
    expect(editor().value).toBe('A\nB')
    click('撤销合并')
    expect(editor().value).toBe('A\nb')
    click('应用合并到草稿')
    click('保存')
    await screen.findByText('远程文件已被修改')
    expect(save).toHaveBeenCalledWith('ssh', file.path, { text: 'A\nB', revision: 'v2' })
    expect(editor().value).toBe('A\nB')
    await screen.findByText('应用合并到草稿')
    expect(getButton('保存')).toHaveProperty('disabled', true)
  })

  it('opts in on demand, diffs selected history, restores only to a draft, then verifies the open revision on save', async () => {
    const version = { id: 'old', savedAt: 1700000000000, bytes: 8 }
    vi.spyOn(api, 'readRemoteText').mockResolvedValue({ text: 'current', revision: 'current-rev' })
    const save = vi.spyOn(api, 'saveRemoteText').mockResolvedValue({ text: '', revision: 'v2' })
    const list = vi.spyOn(api, 'fileHistory').mockResolvedValue({ enabled: false, versions: [version] })
    const enable = vi.spyOn(api, 'setFileHistory').mockResolvedValue({ enabled: true, versions: [version] })
    vi.spyOn(api, 'readFileVersion').mockResolvedValue('previous')
    await start()
    expect(list).not.toHaveBeenCalled()
    click('本机历史')
    fireEvent.click(await screen.findByLabelText('为此文件保留本机历史'))
    await waitFor(() => expect(enable).toHaveBeenCalledWith('ssh', file.path, true))
    fireEvent.click(await screen.findByLabelText('查看版本 1'))
    await screen.findByText(/\+ previous/)
    expect(editor().value).toBe('current')
    click('恢复到草稿')
    expect(editor().value).toBe('previous')
    expect(save).not.toHaveBeenCalled()
    click('保存')
    await waitFor(() => expect(save).toHaveBeenCalledWith('ssh', file.path, { text: 'previous', revision: 'current-rev' }))
  })
})

describe('cross-host text comparison', () => {
  const props = { session, targets: [session, peer], path: file.path, close: vi.fn() }
  it('only reads UTF-8 text from the two selected endpoints and invalidates results when inputs change', async () => {
    const read = vi.spyOn(api, 'readRemoteText').mockImplementation(async id => ({ text: id, revision: 'v' }))
    const save = vi.spyOn(api, 'saveRemoteText'), copy = vi.spyOn(api, 'copyRemote')
    render(<CompareFilesDialog {...props} />)
    expect(read).not.toHaveBeenCalled()
    expect(screen.getAllByRole('option')).toHaveLength(1)
    const input = screen.getByLabelText('对比文件路径')
    fireEvent.change(input, { target: { value: '/other' } })
    click('开始对比')
    await screen.findByText(/\+ peer/)
    const comparison = screen.getByLabelText('并排逐行差异')
    expect(comparison.querySelector('.removal')?.textContent).toContain('− ssh')
    expect(comparison.querySelector('.addition')?.textContent).toContain('+ peer')
    expect(read.mock.calls).toEqual([['ssh', file.path], ['peer', '/other']])
    fireEvent.change(input, { target: { value: 'relative' } })
    expect(screen.queryByText(/\+ peer/)).toBeNull()
    expect(getButton('开始对比')).toHaveProperty('disabled', true)
    expect(copy).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('discards late results when a peer disconnects or reconnects', async () => {
    let finish!: (result: { text: string; revision: string }) => void
    vi.spyOn(api, 'readRemoteText').mockResolvedValueOnce({ text: 'first', revision: '' })
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const view = render(<CompareFilesDialog {...props} />)
    click('开始对比')
    view.rerender(<CompareFilesDialog {...props} targets={[{ ...peer, status: 'closed' }]} />)
    await act(async () => finish({ text: 'stale', revision: 'b' }))
    view.rerender(<CompareFilesDialog {...props} targets={[{ ...peer, attempt: 2 }]} />)
    expect(screen.queryByText(/stale/)).toBeNull()
  })

  it('identifies the host and path that failed and clears the comparison on lock', async () => {
    const lock = vi.spyOn(api, 'onLock')
    vi.spyOn(api, 'readRemoteText').mockResolvedValueOnce({ text: 'first', revision: '' })
      .mockRejectedValueOnce(new Error('不能编辑二进制文件。'))
      .mockImplementation(async id => ({ text: id, revision: 'v1' }))
    render(<CompareFilesDialog {...props} />)
    click('开始对比')
    expect((await screen.findByRole('alert')).textContent).toContain('对照主机 · /etc/main.conf')
    click('开始对比')
    await screen.findByText(/\+ peer/)
    act(() => lock.mock.calls[0][0]({ enabled: true, locked: true, available: true, biometric: false, minutes: 5 }))
    expect(screen.queryByText(/\+ peer/)).toBeNull()
    expect(props.close).toHaveBeenCalledOnce()
  })
})
