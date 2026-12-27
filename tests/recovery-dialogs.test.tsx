// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/api'
import { ConnectionDiagnostics } from '../src/renderer/components/ConnectionDiagnostics'
import { RemoteTrashDialog } from '../src/renderer/pages/RemoteTrash'
import type { TrashReview } from '../src/shared/remote-trash'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
const file = { name: 'report.txt', size: 7, modified: 1000, mode: 0o600, isDirectory: false, isSymlink: false }
const empty = { reviewId: 'nothing', entries: [], skipped: 0 }
const listing = { reviewId: 'review', entries: [{ ...file, id: 'original', movedAt: 1700000000000 }], skipped: 0 }
const props = () => ({ sessionId: 'session', directory: '/work', onChanged: vi.fn(), onClose: vi.fn() })
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

it('only shows the supplied phases, updates an active duration, then freezes the failed attempt', () => {
  vi.useFakeTimers()
  const view = render(<ConnectionDiagnostics onClose={vi.fn()} stages={[
    { phase: 'socks5', state: 'done', durationMs: 90 },
    { phase: 'verify', gateway: 1, state: 'active', startedAt: Date.now() }
  ]} />)
  expect(screen.getByText('跳板机 1 · 核验主机密钥')).toBeDefined()
  expect(screen.getByText('SOCKS5 代理')).toBeDefined()
  expect(screen.queryByText('打开终端')).toBeNull()
  act(() => { vi.advanceTimersByTime(1200) })
  expect(screen.getByText('1.20 秒')).toBeDefined()
  view.rerender(<ConnectionDiagnostics onClose={vi.fn()} stages={[{ phase: 'authenticate', state: 'failed', durationMs: 237 }]} />)
  act(() => { vi.advanceTimersByTime(1200) })
  expect(screen.queryByText('SOCKS5 代理')).toBeNull()
  expect(screen.getByText('失败')).toBeDefined()
  expect(screen.getByText('237 毫秒')).toBeDefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not offer a move until read-only review succeeds and never falls back to deletion', async () => {
  const list = vi.spyOn(api, 'listRemoteTrash').mockRejectedValueOnce(new Error('目录不可写')).mockResolvedValue(empty)
  const move = vi.spyOn(api, 'moveToRemoteTrash').mockRejectedValue(new Error('不支持移动'))
  const remove = vi.spyOn(api, 'remove')
  const options = props()
  await act(async () => { render(<RemoteTrashDialog {...options} items={[file]} />) })
  expect(list).toHaveBeenCalledWith('session', '/work', [file], undefined)
  expect(screen.getByRole('alert').textContent).toBe('目录不可写')
  expect(screen.queryByText('确认移入')).toBeNull()
  await click('重新检查')
  expect(move).not.toHaveBeenCalled()
  await click('确认移入')
  expect(move).toHaveBeenCalledWith('session', '/work', 'nothing')
  expect(screen.getByRole('alert').textContent).toBe('不支持移动')
  expect(options.onChanged).toHaveBeenCalledOnce()
  expect(options.onClose).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
})

it('asks again before restoring, reports conflicts and obtains a fresh review on retry', async () => {
  vi.spyOn(api, 'listRemoteTrash').mockResolvedValueOnce(listing).mockResolvedValueOnce({ ...listing, reviewId: 'fresh' })
    .mockResolvedValue(empty)
  const restore = vi.spyOn(api, 'restoreRemoteTrash').mockRejectedValueOnce(new Error('已有同名项目')).mockResolvedValue()
  await act(async () => { render(<RemoteTrashDialog {...props()} />) })
  await click('恢复 report.txt')
  expect(restore).not.toHaveBeenCalled()
  await click('确认恢复')
  expect(restore).toHaveBeenCalledWith('session', '/work', 'review', 'original')
  expect(screen.getByRole('alert').textContent).toBe('已有同名项目')
  await click('重新检查')
  await click('恢复 report.txt')
  await click('确认恢复')
  expect(restore).toHaveBeenLastCalledWith('session', '/work', 'fresh', 'original')
  expect(screen.getByText(/已恢复/)).toBeDefined()
  expect(screen.getByText(/暂无可恢复/)).toBeDefined()
})

it('discards a late listing from a different session and clears recovery actions on lock', async () => {
  let complete!: (value: TrashReview) => void
  vi.spyOn(api, 'listRemoteTrash').mockReturnValueOnce(new Promise(resolve => { complete = resolve })).mockResolvedValue(listing)
  const lock = vi.spyOn(api, 'onLock')
  const options = props()
  const view = render(<RemoteTrashDialog {...options} />)
  await act(async () => { view.rerender(<RemoteTrashDialog {...options} sessionId="second" />) })
  await act(async () => { complete(empty) })
  expect(screen.getByText('report.txt')).toBeDefined()
  act(() => lock.mock.calls.at(-1)![0]({ locked: true, enabled: true, biometric: false, available: true, minutes: 1 }))
  expect(options.onClose).toHaveBeenCalledOnce()
  expect(screen.queryByText('report.txt')).toBeNull()
})

it('can browse older batches without keeping a confirmation from the previous page', async () => {
  const list = vi.spyOn(api, 'listRemoteTrash').mockResolvedValueOnce({ ...listing, earlier: 'cursor' })
    .mockResolvedValueOnce(empty).mockResolvedValueOnce(listing)
  await act(async () => { render(<RemoteTrashDialog {...props()} />) })
  await click('恢复 report.txt')
  await click('下一页')
  expect(list).toHaveBeenLastCalledWith('session', '/work', undefined, 'cursor')
  expect(screen.queryByText('确认恢复')).toBeNull()
  await click('上一页')
  expect(list).toHaveBeenLastCalledWith('session', '/work', undefined, undefined)
  expect(screen.getByText('report.txt')).toBeDefined()
  expect(screen.queryByText('确认恢复')).toBeNull()
})
