// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LockStatus, SessionEvent } from '../src/shared/api'
import { api } from '../src/renderer/api'
import { MergedLogDialog } from '../src/renderer/components/MergedLogDialog'
import { localHost, type Session } from '../src/renderer/types'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.classList.remove('device-locked')
})

const sessions: Session[] = ['alpha', 'beta', 'gamma'].map(id => ({
  id, status: 'connected',
  host: { id, name: 'API', username: 'user', address: id + '.test', port: 22, group: '', favorite: false,
    agentForward: false, startupCommand: '', proxyJumpId: '', identityId: '', note: '' }
}))
const [alpha, beta] = sessions

function open(all = sessions) {
  vi.useFakeTimers()
  const live = new Set<(event: SessionEvent) => void>()
  const locks = new Set<(state: LockStatus) => void>()
  vi.spyOn(api, 'onSession').mockImplementation(cb => { live.add(cb); return () => live.delete(cb) })
  vi.spyOn(api, 'onLock').mockImplementation(cb => { locks.add(cb); return () => locks.delete(cb) })
  const onClose = vi.fn()
  const view = render(<MergedLogDialog sessions={all} onClose={onClose} />)
  function emit(sessionId: string, data: string) {
    act(() => live.forEach(cb => cb({ sessionId, type: 'data', data })))
  }
  return { ...view, live, locks, onClose, emit }
}

const tick = () => act(() => { vi.advanceTimersByTime(150) })
const choose = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('subscribes only after selection and displays just the chosen SSH data with time and distinct sources', () => {
  const { live, emit } = open([
    ...sessions, { ...alpha, id: 'files', tool: 'files' }, { ...alpha, id: 'stale', status: 'closed' },
    { ...alpha, id: 'local', host: localHost({ id: 'sh', label: 'Local' }) },
    { ...alpha, id: 'certificate', host: { ...alpha.host, transport: 'certificate' } },
    { ...alpha, id: 'fido2', host: { ...alpha.host, transport: 'fido2' } },
    { ...alpha, id: 'mosh', host: { ...alpha.host, transport: 'mosh' } }
  ])
  expect(live.size).toBe(0)
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  emit('alpha', 'before\n')
  choose(/alpha\.test/)
  choose(/beta\.test/)
  const at = new Date('2026-12-27T10:45:30.123Z')
  vi.setSystemTime(at)
  emit('alpha', 'HTTP ')
  emit('gamma', 'unselected\n')
  emit('beta', 'other\n')
  emit('alpha', '200\n')
  tick()
  const rows = screen.getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0].querySelector('time')?.dateTime).toBe(at.toISOString())
  expect(rows[0].querySelector('time')?.textContent).toMatch(/\d\d:45:30\.123/)
  expect(within(rows[0]).getByText('01 · API')).toBeTruthy()
  expect(within(rows[0]).getByText('HTTP 200')).toBeTruthy()
  expect(within(rows[1]).getByText('02 · API')).toBeTruthy()
  expect(within(rows[1]).getByText('other')).toBeTruthy()
  const search = screen.getByRole('searchbox', { name: '筛选来源或内容' })
  fireEvent.change(search, { target: { value: 'hTTP' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.queryByText('other')).toBeNull()
  fireEvent.change(search, { target: { value: 'beta.test' } })
  expect(screen.queryByText('HTTP 200')).toBeNull()
  expect(screen.getByText('other')).toBeTruthy()
  expect(localStorage.length).toBe(0)
})

it('detaches immediately and cannot publish queued rows after parent unmount', () => {
  const { emit, live, locks, unmount, onClose } = open()
  choose(/alpha\.test/)
  const stale = [...live][0]
  emit('alpha', 'queued')
  unmount()
  expect(live.size + locks.size).toBe(0)
  act(() => stale({ sessionId: 'alpha', type: 'data', data: 'late' }))
  tick()
  expect(onClose).not.toHaveBeenCalled()
  render(<MergedLogDialog sessions={sessions} onClose={onClose} />)
  choose(/alpha\.test/)
  expect(screen.queryAllByRole('listitem')).toHaveLength(0)
})

it('stops listening on pause, separates partial lines at resume and drops buffered data on clear', () => {
  const { live, emit } = open()
  choose(/alpha\.test/)
  emit('alpha', 'previous')
  click('暂停接收')
  expect(live.size).toBe(0)
  expect(screen.getByText('previous')).toBeTruthy()
  emit('alpha', 'skipped\n')
  click('继续接收')
  emit('alpha', 'next\n')
  tick()
  expect(screen.getByText('next')).toBeTruthy()
  expect(screen.queryByText('skipped')).toBeNull()
  emit('alpha', 'pending')
  click('清除日志')
  emit('alpha', 'after\n')
  tick()
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByText('after')).toBeTruthy()
  choose(/alpha\.test/)
  expect(live.size).toBe(0)
})

it('does not expose a control payload or invent a line when clearing between packets', () => {
  const { emit } = open()
  choose(/alpha\.test/)
  choose(/beta\.test/)
  emit('alpha', 'old\x1b]52;c;hidden')
  emit('beta', 'old\r')
  click('清除日志')
  emit('alpha', 'payload\x1b\\next\n')
  emit('beta', '\nother\n')
  tick()
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByText('next')).toBeTruthy()
  expect(screen.getByText('other')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/payload|hidden|old/)
})

it('keeps source numbers stable for identical tab names when an earlier terminal disappears', () => {
  const { emit, rerender, onClose } = open()
  choose(/alpha\.test/)
  emit('alpha', 'first\n')
  rerender(<MergedLogDialog sessions={[beta]} onClose={onClose} />)
  choose(/beta\.test/)
  emit('beta', 'second\n')
  tick()
  const rows = screen.getAllByRole('listitem')
  expect(within(rows[0]).getByText('01 · API')).toBeTruthy()
  expect(within(rows[1]).getByText('02 · API')).toBeTruthy()
})

it('requires reselection after a disconnect, an attempt change or an unavailable session', () => {
  const { live, emit, rerender, onClose } = open()
  choose(/alpha\.test/)
  choose(/beta\.test/)
  act(() => live.forEach(cb => cb({ sessionId: alpha.id, type: 'closed' })))
  expect(screen.getByRole('checkbox', { name: /alpha\.test/ })).toHaveProperty('checked', false)
  emit('alpha', 'unexpected')
  emit('beta', 'retained')
  rerender(<MergedLogDialog sessions={[alpha, { ...beta, attempt: 1 }]} onClose={onClose} />)
  tick()
  expect(live.size).toBe(0)
  expect(screen.queryByText('unexpected')).toBeNull()
  expect(screen.getByText('retained')).toBeTruthy()
  choose(/alpha\.test/)
  rerender(<MergedLogDialog sessions={[]} onClose={onClose} />)
  expect(live.size).toBe(0)
  rerender(<MergedLogDialog sessions={sessions} onClose={onClose} />)
  expect(live.size).toBe(0)
})

it.each(['lock', 'close', 'screen'])('clears visible and queued data immediately on %s even before parent unmount', async reason => {
  const { live, locks, emit, onClose, unmount } = open()
  choose(/alpha\.test/)
  emit('alpha', 'sensitive\n')
  tick()
  expect(screen.getByText('sensitive')).toBeTruthy()
  emit('alpha', 'in flight\n')
  const stale = [...live][0]
  if (reason === 'close') click('关闭对话框')
  else if (reason === 'lock') act(() => locks.forEach(cb => cb({ locked: true, enabled: true, biometric: false, available: true, minutes: 5 })))
  else await act(async () => { document.body.classList.add('device-locked') })
  expect(live.size).toBe(0)
  expect(onClose).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => stale({ sessionId: 'alpha', type: 'data', data: 'late' }))
  tick()
  expect(document.body.textContent).not.toMatch(/sensitive|in flight|late/)
  unmount()
  expect(locks.size).toBe(0)
})
