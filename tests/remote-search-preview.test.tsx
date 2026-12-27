// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/api'
import { RemotePreview } from '../src/renderer/pages/RemotePreview'
import type { PreviewChunk } from '../src/shared/remote-preview'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const props = { sessionId: 'one', path: '/log', onClose: vi.fn() }
const chunk = (text: string, start: number, size: number): PreviewChunk =>
  ({ start, end: start + Buffer.byteLength(text), text, size })
const search = async (value: string) => {
  fireEvent.change(screen.getByLabelText('搜索当前块'), { target: { value } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '搜索整个文件' })) })
}

it('finds cross-page UTF-8 matches, navigates to true byte offsets and exits when paging manually', async () => {
  const body = '😺日出🪶火日出🪶', size = Buffer.byteLength(body)
  const pages = [chunk('😺日', 0, size), chunk('出', 7, size), chunk('🪶火日出🪶', 10, size)]
  const read = vi.spyOn(api, 'readRemoteChunk').mockImplementation(async (_id, _path, offset) => {
    const page = pages.find(p => p.start === offset)
    return page ?? chunk(Buffer.from(body).subarray(Number(offset)).toString(), Number(offset), size)
  })
  await act(async () => { render(<RemotePreview {...props} initialOffset={7} />) })
  expect(read).toHaveBeenCalledWith('one', '/log', 7)
  await search('日出🪶')
  const choices = screen.getByLabelText('跳转到匹配位置') as HTMLSelectElement
  expect([...choices.options].map(o => o.text)).toEqual(['1 / 2 · 字节 4', '2 / 2 · 字节 17'])
  expect(read).toHaveBeenLastCalledWith('one', '/log', 4)
  expect(screen.getByLabelText('文件预览内容').querySelector('mark')?.textContent).toBe('日出🪶')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一个结果' })) })
  expect(read).toHaveBeenLastCalledWith('one', '/log', 17)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '开头' })) })
  expect(screen.getByText('当前块无匹配')).toBeDefined()
})

it.each(['cancel', 'close', 'lock', 'session', 'query'] as const)('stops after a late chunk on %s', async reason => {
  const lock = vi.spyOn(api, 'onLock')
  let finish!: (page: PreviewChunk) => void
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(chunk('old', 0, 30))
    .mockResolvedValueOnce(chunk('abc', 0, 30)).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValue(chunk('other', 0, 5))
  const view = render(<RemotePreview {...props} />)
  await act(async () => {})
  await search('abc')
  expect(screen.getByRole('progressbar')).toHaveProperty('value', 3)
  if (reason === 'query') fireEvent.change(screen.getByLabelText('搜索当前块'), { target: { value: 'new' } })
  if (reason === 'cancel') fireEvent.click(screen.getByRole('button', { name: '取消搜索' }))
  if (reason === 'close') fireEvent.click(screen.getByRole('button', { name: '关闭对话框' }))
  if (reason === 'lock') act(() => lock.mock.calls[0][0]({ locked: true, enabled: true, biometric: false, available: false, minutes: 1 }))
  if (reason === 'session') view.rerender(<RemotePreview {...props} sessionId="two" />)
  await act(async () => finish(chunk('abc', 3, 30)))
  expect(read.mock.calls.filter(([id]) => id === 'one')).toHaveLength(3)
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.queryByLabelText('跳转到匹配位置')).toBeNull()
})
