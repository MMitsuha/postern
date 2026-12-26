// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ForwardsPage } from '../src/renderer/pages/Forwards'
import { addForward } from '../src/renderer/forwards'
import { api } from '../src/renderer/api'
import type { Forward } from '../src/shared/api'
import type { Session } from '../src/renderer/types'
import { createWorkspace } from '../src/shared/defaults'
import type { Tunnel } from '../src/shared/schema'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const session: Session = {
  id: 'session-a', status: 'connected',
  host: { id: 'host-a', name: 'Host A', address: '127.0.0.1', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
}
const initial: Forward[] = [
  { id: 'forward-a', kind: 'local', sessionId: session.id, localPort: 10001, remoteHost: '127.0.0.1', remotePort: 8001 },
  { id: 'forward-b', kind: 'local', sessionId: session.id, localPort: 10002, remoteHost: '127.0.0.1', remotePort: 8002 }
]
function Harness({ rules = [], live = initial }: { rules?: Tunnel[]; live?: Forward[] }) {
  const [forwards, setForwards] = useState(live)
  const [workspace, update] = useState({ ...createWorkspace(), hosts: [session.host], tunnels: rules })
  return <ForwardsPage workspace={workspace} update={next => update({ ...next, tunnels: next.tunnels ?? [] })}
    onConnect={vi.fn()} session={session} sessions={[session]} forwards={forwards} setForwards={setForwards} notify={vi.fn()} />
}

describe('forwarding UI state', () => {
  it('coalesces smart preview and manual callbacks without losing the saved rule', () => {
    const manual = { ...initial[0], ruleId: 'saved' }
    expect(addForward(initial, manual)).toEqual([manual, initial[1]])
    const savedFirst = addForward([], manual)
    expect(addForward(savedFirst, initial[0])).toBe(savedFirst)
  })
  const rule: Tunnel = { id: 'r', hostId: session.host.id, favorite: false, name: 'Docs', route: { kind: 'dynamic', localPort: 1080 } }
  it('keeps saved rules visible after stop and allows restart on the matching session', async () => {
    const active = { id: 'live', sessionId: session.id, ruleId: rule.id, ...rule.route }
    const start = vi.spyOn(api, 'startTunnel').mockResolvedValue({ ...active, id: 'next' })
    vi.spyOn(api, 'stopForward').mockResolvedValue(undefined)
    render(<Harness rules={[rule]} live={[active]} />)
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    fireEvent.click(await screen.findByRole('button', { name: '启动' }))
    expect(await screen.findByRole('button', { name: '停止' })).toBeTruthy()
    expect(start).toHaveBeenCalledWith(session.id, rule)
    expect(screen.getAllByText('Docs')).toHaveLength(1)
  })
  it('preserves a stopped rule if restart fails and exposes a retry', async () => {
    const active = { id: 'live', sessionId: session.id, ruleId: rule.id, ...rule.route }
    vi.spyOn(api, 'stopForward').mockResolvedValue(undefined)
    vi.spyOn(api, 'startTunnel').mockRejectedValue(new Error('端口已占用'))
    render(<Harness rules={[rule]} live={[active]} />)
    fireEvent.click(screen.getByRole('button', { name: '重新启动' }))
    expect(await screen.findByText('端口已占用')).toBeTruthy()
    expect(screen.getByRole('button', { name: '启动' })).toBeTruthy()
  })
  it('blocks restart until a failed remote stop is retried and confirmed', async () => {
    const remote: Tunnel = { ...rule, route: {
      kind: 'remote', bindAddress: '127.0.0.1', bindPort: 8080, targetHost: '127.0.0.1', targetPort: 8000
    } }
    const live = { ...remote.route, id: 'remote', sessionId: session.id, ruleId: remote.id }
    const stop = vi.spyOn(api, 'stopForward').mockRejectedValueOnce(new Error('远端未响应')).mockResolvedValueOnce(undefined)
    const start = vi.spyOn(api, 'startTunnel')
    render(<Harness rules={[remote]} live={[live]} />)
    fireEvent.click(screen.getByRole('button', { name: '重新启动' }))
    expect(await screen.findByText('远端未响应')).toBeTruthy()
    expect(screen.getByText('停止未确认')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '启动' })).toBeNull()
    expect(screen.getByRole('button', { name: '重新启动' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重试停止' }))
    expect(await screen.findByRole('button', { name: '启动' })).toBeTruthy()
    expect(stop).toHaveBeenNthCalledWith(2, live.id)
    expect(start).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('filters and persists favorite changes independently of connections', async () => {
    vi.spyOn(api, 'saveTunnel').mockImplementation(async draft => ({ ...createWorkspace(), hosts: [session.host], tunnels: [draft] }))
    render(<Harness rules={[rule]} live={[]} />)
    fireEvent.click(screen.getByRole('button', { name: '加入收藏' }))
    await screen.findByRole('button', { name: '取消收藏' })
    fireEvent.click(screen.getByRole('button', { name: '收藏' }))
    expect(screen.getByText('Docs')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消收藏' }))
    await waitFor(() => expect(screen.queryByText('Docs')).toBeNull())
  })
  it('keeps both concurrent stops removed regardless of response order', async () => {
    const completions = new Map<string, () => void>()
    vi.spyOn(api, 'stopForward').mockImplementation(id => new Promise<void>(resolve => completions.set(id, resolve)))
    render(<Harness />)
    const stops = screen.getAllByRole('button', { name: '停止' })
    fireEvent.click(stops[0])
    fireEvent.click(stops[1])
    await waitFor(() => expect(completions.size).toBe(2))

    await act(async () => {
      completions.get('forward-b')!()
      await Promise.resolve()
      completions.get('forward-a')!()
      await Promise.resolve()
    })

    expect(screen.queryByText(/127\.0\.0\.1:10001/)).toBeNull()
    expect(screen.queryByText(/127\.0\.0\.1:10002/)).toBeNull()
    expect(screen.getByText('暂无端口转发')).toBeTruthy()
  })
})
