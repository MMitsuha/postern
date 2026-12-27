// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/api'
import { RemoteSearchDialog } from '../src/renderer/pages/RemoteSearchDialog'
import type { RemoteSearchResult } from '../src/shared/remote-search'
import type { RemoteText } from '../src/shared/api'

vi.mock('../src/renderer/api', () => ({
  api: { searchRemoteDirectory: vi.fn(), cancelRemoteSearch: vi.fn(async () => {}), readRemoteSearchFile: vi.fn(),
    saveRemoteText: vi.fn(), saveRemoteSearchFile: vi.fn(), onLock: vi.fn(() => () => {}) },
  errorMessage: (error: Error) => error.message
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const revision = 'a'.repeat(64)
const review: RemoteSearchResult = {
  files: ['a', 'b', 'c'].map(key => ({ path: '/work/' + key, size: 11, matches: 2, revision,
    lines: [{ line: 2, fragments: ['X', ' ', ''] }] })),
  skipped: 1, visited: 4, matches: 6, readBytes: 33, maxFileBytes: 1024 * 1024, examples: [{ path: '/work/link', reason: '链接' }]
}

function setup() {
  const props = { sessionId: 'one', path: '/work', onClose: vi.fn(), onSaved: vi.fn(), onOpen: vi.fn() }
  const view = render(<RemoteSearchDialog {...props} />)
  change('文本内容', '.*')
  return { props, view }
}

async function confirm() {
  vi.mocked(api.searchRemoteDirectory).mockResolvedValue(review)
  const { props } = setup()
  await click('搜索目录')
  change('替换为', '$&')
  await click('预览替换')
  expect(screen.getAllByText('$&').length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: '替换所选' })).toHaveProperty('disabled', true)
  for (const name of ['a', 'b']) fireEvent.click(screen.getByLabelText('选择 ' + name))
  await click('替换所选')
  expect(api.readRemoteSearchFile).not.toHaveBeenCalled()
  expect(api.saveRemoteText).not.toHaveBeenCalled()
  expect(api.saveRemoteSearchFile).not.toHaveBeenCalled()
  expect(screen.getByText(/不会回滚/)).toBeDefined()
  return props
}

it('shows skipped paths, combines filters, opens the matching line, and clears stale results if edited', async () => {
  vi.mocked(api.searchRemoteDirectory).mockResolvedValue(review)
  const { props } = setup()
  change('文件名包含', 'server')
  change('扩展名', 'log,txt')
  await click('搜索目录')
  expect(api.searchRemoteDirectory).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: 'one', path: '/work', content: '.*', filename: 'server', extension: 'log,txt'
  }))
  expect(screen.getByText(/跳过 1 项/)).toBeDefined()
  await click('打开 a 第 2 行')
  expect(props.onOpen).toHaveBeenCalledWith('/work/a', 2, 11)
  change('文本内容', 'new query')
  expect(screen.queryByText('预览替换')).toBeNull()
})

it('writes only reviewed selections, treats dollar signs literally, and skips changed files', async () => {
  const props = await confirm()
  vi.mocked(api.readRemoteSearchFile).mockResolvedValueOnce({ revision, text: 'abc\r\nX.* .*' })
    .mockResolvedValueOnce({ revision: 'b'.repeat(64), text: 'other' })
  await click('确认替换')
  const { searchId } = vi.mocked(api.searchRemoteDirectory).mock.calls[0][0]
  expect(api.readRemoteSearchFile).toHaveBeenCalledTimes(2)
  expect(api.readRemoteSearchFile).toHaveBeenCalledWith('one', '/work/a', revision, searchId)
  expect(api.saveRemoteText).not.toHaveBeenCalled()
  expect(api.saveRemoteSearchFile).toHaveBeenCalledTimes(1)
  expect(api.saveRemoteSearchFile).toHaveBeenCalledWith({
    sessionId: 'one', searchId, directory: '/work', path: '/work/a', revision, replacement: '$&'
  })
  expect(screen.getByText(/已变化/)).toBeDefined()
  expect(props.onSaved).toHaveBeenCalledOnce()
  expect(props.onSaved).toHaveBeenCalledWith(['/work/a'])
})

it('shows a per-file result if a concurrent edit occurs during save and continues with the next selection', async () => {
  await confirm()
  vi.mocked(api.readRemoteSearchFile).mockResolvedValue({ revision, text: 'abc\r\nX.* .*' })
  vi.mocked(api.saveRemoteSearchFile!).mockRejectedValueOnce(new Error('远程文件已被修改，请重新打开后再保存。'))
    .mockRejectedValueOnce(new Error('没有写入权限'))
  await click('确认替换')
  expect(screen.getByText(/已跳过.*远程文件已被修改/)).toBeDefined()
  expect(screen.getByText(/写入失败.*没有写入权限/)).toBeDefined()
})

it('prevents replacing a truncated file and one which would exceed the remote editor limit', async () => {
  const [first, second] = review.files
  vi.mocked(api.searchRemoteDirectory).mockResolvedValue({ ...review, files: [
    { ...first, partial: true, revision: undefined }, { ...second, size: review.maxFileBytes }
  ] })
  setup()
  await click('搜索目录')
  change('替换为', 'more')
  await click('预览替换')
  expect(screen.getByLabelText('选择 a')).toHaveProperty('disabled', true)
  expect(screen.getByLabelText('选择 b')).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: '替换所选' })).toHaveProperty('disabled', true)
})

it.each(['lock', 'cancel', 'close'])('does not start a write from a stale read on %s', async reason => {
  await confirm()
  let finish!: (value: RemoteText) => void
  vi.mocked(api.readRemoteSearchFile).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click('确认替换')
  if (reason === 'lock') act(() => vi.mocked(api.onLock).mock.calls[0][0]({
    locked: true, enabled: true, biometric: false, available: false, minutes: 1
  }))
  if (reason === 'cancel') await click('停止后续替换')
  if (reason === 'close') await click('关闭对话框')
  await act(async () => finish({ revision, text: 'abc\r\nX.* .*' }))
  expect(api.saveRemoteText).not.toHaveBeenCalled()
  expect(api.saveRemoteSearchFile).not.toHaveBeenCalled()
  expect(api.cancelRemoteSearch).toHaveBeenCalledWith('one', vi.mocked(api.searchRemoteDirectory).mock.calls[0][0].searchId)
  expect(api.readRemoteSearchFile).toHaveBeenCalledOnce()
})

it('invalidates a saved editor tab even when the next read is cancelled', async () => {
  const props = await confirm()
  vi.mocked(api.readRemoteSearchFile).mockResolvedValueOnce({ revision, text: 'abc\r\nX.* .*' })
    .mockImplementationOnce(() => new Promise(() => {}))
  await click('确认替换')
  expect(api.readRemoteSearchFile).toHaveBeenCalledTimes(2)
  await click('关闭对话框')
  expect(props.onSaved).toHaveBeenCalledWith(['/work/a'])
})

it('cancels the old scan and discards late data when switching hosts', async () => {
  let finish!: (value: RemoteSearchResult) => void
  vi.mocked(api.searchRemoteDirectory).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const { props, view } = setup()
  await click('搜索目录')
  view.rerender(<RemoteSearchDialog {...props} sessionId="two" />)
  expect(api.cancelRemoteSearch).toHaveBeenCalledWith('one', vi.mocked(api.searchRemoteDirectory).mock.calls[0][0].searchId)
  await act(async () => finish(review))
  expect(screen.queryByText('预览替换')).toBeNull()
})
