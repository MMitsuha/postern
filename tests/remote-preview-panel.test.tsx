// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/api'
import { FilesPage } from '../src/renderer/pages/Files'
import { RemotePreview } from '../src/renderer/pages/RemotePreview'
import { previewChunkBytes, type PreviewChunk } from '../src/shared/remote-preview'
import { hostSchema } from '../src/shared/schema'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function page(text: string, start = 0, size?: number): PreviewChunk {
  const end = start + new TextEncoder().encode(text).length
  return { start, end, size: size ?? end, text }
}
const props = { sessionId: 'prod', path: '/logs/app.log', onClose: vi.fn() }
const content = () => screen.getByLabelText('文件预览内容')
const button = (name: string) => screen.getByRole('button', { name })
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const click = (name: string) => act(async () => { fireEvent.click(button(name)) })
const tick = () => act(async () => { vi.advanceTimersByTime(2000) })

it('opens a large selected file from SFTP without invoking the text editor or a download', async () => {
  const host = hostSchema.parse({ id: 'prod', name: 'App', address: 'example.org', port: 22, username: 'reader',
    group: '', identityId: '', favorite: false, note: '' })
  vi.spyOn(api, 'homeDirectory').mockResolvedValue('/logs')
  vi.spyOn(api, 'listFiles').mockResolvedValue([{ name: 'app.log', size: 5 * 1024 ** 3, modified: 1,
    mode: 0o600, isDirectory: false, isSymlink: false }])
  const edit = vi.spyOn(api, 'readRemoteText'), download = vi.spyOn(api, 'download')
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValue(page('first line'))
  await act(async () => {
    render(<FilesPage session={{ host, id: 'prod', status: 'connected' }} onConnect={vi.fn()} notify={vi.fn()} />)
  })
  fireEvent.click(screen.getByText('app.log'))
  await click('预览文件')
  expect(screen.getByRole('dialog', { name: '只读预览' })).toBeDefined()
  expect(read).toHaveBeenCalledWith('prod', '/logs/app.log', 0)
  expect(edit).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()
  await click('跟随末尾')
  await click('关闭对话框')
  await tick()
  expect(read).toHaveBeenCalledTimes(2)
})

it('opens read-only at the head, pages from the actual UTF-8 end and validates 64-bit seeks', async () => {
  const large = 5 * 1024 ** 3
  const head = page('a'.repeat(previewChunkBytes - 2), 0, large + 100)
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(head).mockResolvedValueOnce(page('日志', head.end, head.size))
    .mockResolvedValueOnce(head).mockResolvedValueOnce(page('末尾', head.size - 6))
    .mockResolvedValueOnce(page('目标', large, head.size)).mockResolvedValueOnce(head)
  await act(async () => { render(<RemotePreview {...props} />) })
  expect(read).toHaveBeenCalledWith('prod', '/logs/app.log', 0)
  expect(screen.queryByText('保存')).toBeNull()
  expect(button('上一块')).toHaveProperty('disabled', true)
  await click('下一块')
  expect(content().textContent).toBe('日志')
  expect(read).toHaveBeenLastCalledWith('prod', '/logs/app.log', head.end)
  await click('上一块')
  expect(read).toHaveBeenLastCalledWith('prod', '/logs/app.log', 0)
  await click('末尾')
  expect(read).toHaveBeenLastCalledWith('prod', '/logs/app.log', 'tail')
  expect(button('下一块')).toHaveProperty('disabled', true)
  for (const invalid of ['-1', '1.5', '1e6', String(head.size)]) {
    change('字节偏移', invalid)
    await click('跳转')
    expect(screen.getByRole('alert').textContent).toContain('字节偏移')
  }
  expect(read).toHaveBeenCalledTimes(4)
  change('字节偏移', String(large))
  await click('跳转')
  expect(read).toHaveBeenLastCalledWith('prod', '/logs/app.log', large)
  expect(content().textContent).toBe('目标')
  await click('开头')
  expect(content().textContent).toBe(head.text)
})

it('jumps to bounded literal matches with UTF-8 byte positions, without fetching more text', async () => {
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(page('🙂.*中文.*' + 'a'.repeat(110), 4000))
  await act(async () => { render(<RemotePreview {...props} />) })
  change('搜索当前块', '.*')
  const choices = screen.getByLabelText('跳转到匹配位置') as HTMLSelectElement
  expect(choices.options[0].textContent).toContain('字节 4004')
  expect(choices.options[1].textContent).toContain('字节 4012')
  expect(content().querySelector('mark')?.textContent).toBe('.*')
  change('跳转到匹配位置', '1')
  expect(content().querySelector('mark')?.previousSibling?.textContent).toBe('🙂.*中文')
  await click('上一个结果')
  expect(choices.value).toBe('0')
  fireEvent.keyDown(screen.getByLabelText('搜索当前块'), { key: 'Enter' })
  expect(choices.value).toBe('1')
  change('搜索当前块', 'a')
  expect(choices.options).toHaveLength(100)
  expect(choices.options[0].textContent).toContain('100+')
  change('搜索当前块', 'missing')
  expect(screen.getByText('当前块无匹配')).toBeDefined()
  expect(read).toHaveBeenCalledTimes(1)
})

it('follows appends, truncation and same-size rotation, then pauses to inspect a search hit', async () => {
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(page('')).mockResolvedValueOnce(page('one')).mockResolvedValueOnce(page('one\ntwo'))
    .mockResolvedValueOnce(page('new')).mockResolvedValueOnce(page('log'))
  await act(async () => { render(<RemotePreview {...props} />) })
  expect(content().textContent).toBe('空文件')
  await click('跟随末尾')
  expect(content().textContent).toBe('one')
  await tick()
  expect(content().textContent).toBe('one\ntwo')
  await tick()
  expect(content().textContent).toBe('new')
  expect(screen.getByRole('status').textContent).toContain('已截短')
  await tick()
  expect(content().textContent).toBe('log')
  expect(screen.getByRole('status').textContent).toContain('已替换')
  change('搜索当前块', 'log')
  await tick()
  expect(button('跟随末尾').getAttribute('aria-pressed')).toBe('false')
  expect(read.mock.calls.map(call => call[2])).toEqual([0, 'tail', 'tail', 'tail', 'tail'])
})

it('keeps polls sequential, ignores a late session result and stops on pause and unmount', async () => {
  let finish!: (value: PreviewChunk) => void
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(page('session A')).mockResolvedValueOnce(page('tail A'))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue(page('session B'))
  const view = render(<RemotePreview {...props} />)
  await act(async () => {})
  await click('跟随末尾')
  await tick()
  await tick()
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => { view.rerender(<RemotePreview {...props} sessionId="other" />) })
  await act(async () => finish(page('stale tail')))
  await tick()
  expect(content().textContent).toBe('session B')
  expect(read).toHaveBeenLastCalledWith('other', props.path, 0)
  await click('跟随末尾')
  await click('暂停跟随')
  await tick()
  expect(read).toHaveBeenCalledTimes(5)
  await click('跟随末尾')
  view.unmount()
  await tick()
  expect(read).toHaveBeenCalledTimes(6)
})

it('suspends following on device lock and clears the old preview on path change', async () => {
  const lock = vi.spyOn(api, 'onLock')
  const read = vi.spyOn(api, 'readRemoteChunk').mockResolvedValueOnce(page('one')).mockResolvedValueOnce(page('tail'))
    .mockResolvedValueOnce({ ...page(''), incomplete: true, size: 2 })
  const view = render(<RemotePreview {...props} />)
  await act(async () => {})
  await click('跟随末尾')
  act(() => lock.mock.calls[0][0]({ locked: true, enabled: true, biometric: false, available: false, minutes: 1 }))
  await tick()
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { view.rerender(<RemotePreview {...props} path="/other" />) })
  expect(read).toHaveBeenLastCalledWith('prod', '/other', 0)
  expect(content().textContent).not.toContain('tail')
  expect(button('下一块')).toHaveProperty('disabled', true)
  expect(screen.getByText(/尚未写完/)).toBeDefined()
})

it('reports IPC errors, retries explicitly and tolerates a short rotation gap with a finite retry budget', async () => {
  const error = new Error("Error invoking remote method 'sftp:read-chunk': Error: 读取失败")
  const read = vi.spyOn(api, 'readRemoteChunk').mockRejectedValueOnce(error).mockResolvedValueOnce(page('retry'))
    .mockRejectedValueOnce(error).mockResolvedValueOnce(page('new tail')).mockRejectedValue(error)
  await act(async () => { render(<RemotePreview {...props} />) })
  expect(screen.getByRole('alert').textContent).toBe('读取失败重试')
  await click('重试')
  expect(content().textContent).toBe('retry')
  await click('跟随末尾')
  expect(screen.getByRole('status').textContent).toContain('正在重试')
  await tick()
  expect(content().textContent).toBe('new tail')
  await tick()
  await tick()
  await tick()
  expect(screen.getByRole('alert').textContent).toContain('读取失败')
  expect(content().textContent).toBe('new tail')
  await tick()
  expect(read).toHaveBeenCalledTimes(7)
})
