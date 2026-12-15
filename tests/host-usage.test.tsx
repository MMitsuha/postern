// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { hostSchema } from '../src/shared/schema'
import { useHostUsage } from '../src/renderer/host-usage'
import type { Session } from '../src/renderer/types'

afterEach(() => { cleanup(); localStorage.clear() })
it('only counts a saved host once per successful connection and resets on workspace change', () => {
  const host = hostSchema.parse({ id: 'a', name: 'a', address: 'a', port: 22, username: 'u', group: '', identityId: '', note: '', favorite: false })
  const saved: Session = { id: '1', host, status: 'connected' }
  const initialProps: { sessions: Session[]; revision: number } = { sessions: [
    { ...saved, status: 'error' }, { ...saved, id: '2', host: { ...host, temporary: true } }
  ], revision: 0 }
  const hook = renderHook(({ sessions, revision }) => useHostUsage(sessions, [host], revision), { initialProps })
  expect(hook.result.current).toEqual({})
  hook.rerender({ sessions: [saved], revision: 0 })
  expect(hook.result.current.a.count).toBe(1)
  hook.rerender({ sessions: [{ ...saved }], revision: 0 })
  expect(hook.result.current.a.count).toBe(1)
  hook.rerender({ sessions: [{ ...saved, attempt: 1 }], revision: 0 })
  expect(hook.result.current.a.count).toBe(2)
  expect(hook.result.current.a.last).toBeGreaterThan(0)
  hook.unmount()
  const reloaded = renderHook((revision: number) => useHostUsage([], [host], revision), { initialProps: 0 })
  expect(reloaded.result.current.a.count).toBe(2)
  reloaded.rerender(1)
  expect(reloaded.result.current).toEqual({})
})
