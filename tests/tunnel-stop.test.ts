import { Client, type Callback } from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SSHService } from '../electron/ssh'
import type { Store } from '../electron/store'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema, type Tunnel } from '../src/shared/schema'

const sessionId = 'session-a'
const rule: Tunnel = {
  id: 'docs', name: 'Docs', favorite: false, hostId: 'host-a',
  route: { kind: 'remote', bindAddress: '127.0.0.1', bindPort: 8080, targetHost: '127.0.0.1', targetPort: 8000 }
}

async function harness() {
  const host = hostSchema.parse({ id: rule.hostId, name: 'Host A', address: 'localhost', port: 22, username: 'tester',
    group: '', identityId: '', favorite: false, note: '' })
  const workspace = { ...createWorkspace(), hosts: [host], tunnels: [rule] }
  const service = new SSHService({ workspace } as Store, vi.fn(), async () => true)
  const client = new Client()
  const replies: Callback[] = []
  vi.spyOn(client, 'forwardIn').mockImplementation((_address, port, reply) => {
    reply!(undefined, port)
    return client
  })
  const cancel = vi.spyOn(client, 'unforwardIn').mockImplementation((_address, _port, reply) => {
    replies.push(reply!)
    return client
  })
  service['sessions'].set(sessionId, { client, host, ready: true, hops: [], trustRecords: {} })
  const live = await service.startTunnel(sessionId, rule)
  return { service, client, live, replies, cancel }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('remote tunnel cancellation', () => {
  it('shares an outstanding stop and keeps the rule locked until the server confirms', async () => {
    const { service, client, live, replies, cancel } = await harness()
    const first = service.stopForward(live.id)
    const second = service.stopForward(live.id)
    expect(service.hasTunnel(rule.id)).toBe(true)
    await expect(service.startTunnel(sessionId, rule)).rejects.toThrow('此隧道已启动')
    await expect(service.startForward({ ...rule.route, sessionId })).rejects.toThrow('远端监听')
    expect(second).toBe(first)
    expect(cancel).toHaveBeenCalledTimes(1)
    replies[0]()
    await first
    expect(service.hasTunnel(rule.id)).toBe(false)
    expect(client.listenerCount('tcp connection')).toBe(0)
  })

  it('keeps failed stops retryable and rejects incoming channels after a stop request', async () => {
    const { service, client, live, replies } = await harness()
    const stop = service.stopForward(live.id)
    replies[0](new Error('server refused'))
    await expect(stop).rejects.toThrow('server refused')
    expect(service.hasTunnel(rule.id)).toBe(true)
    const accept = vi.fn(), reject = vi.fn()
    client.emit('tcp connection', { destIP: '127.0.0.1', destPort: 8080 }, accept, reject)
    expect(accept).not.toHaveBeenCalled()
    expect(reject).toHaveBeenCalledOnce()
    const retry = service.stopForward(live.id)
    replies[1]()
    await retry
    expect(service.hasTunnel(rule.id)).toBe(false)
    expect(client.listenerCount('tcp connection')).toBe(0)
  })

  it('surfaces synchronous errors and releases an unconfirmed tunnel on disconnect', async () => {
    const { service, client, live, cancel } = await harness()
    cancel.mockImplementationOnce(() => { throw new Error('transport unavailable') })
    await expect(service.stopForward(live.id)).rejects.toThrow('transport unavailable')
    expect(service.hasTunnel(rule.id)).toBe(true)
    service.disconnect(sessionId)
    expect(service.hasTunnel(rule.id)).toBe(false)
    expect(client.listenerCount('tcp connection')).toBe(0)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('reports timeout and ignores a late failure during a retry', async () => {
    vi.useFakeTimers()
    const { service, live, replies } = await harness()
    const stop = service.stopForward(live.id)
    vi.advanceTimersByTime(5000)
    await expect(stop).rejects.toThrow('超时')
    expect(service.hasTunnel(rule.id)).toBe(true)
    const retry = service.stopForward(live.id)
    replies[0](new Error('late refusal'))
    replies[1]()
    await retry
    expect(service.hasTunnel(rule.id)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honors a late success without removing a replacement tunnel on stale replies', async () => {
    vi.useFakeTimers()
    const { service, live, replies } = await harness()
    const stop = service.stopForward(live.id)
    vi.advanceTimersByTime(5000)
    await expect(stop).rejects.toThrow('超时')
    const retry = service.stopForward(live.id)
    replies[0]()
    expect(service.hasTunnel(rule.id)).toBe(false)
    await retry
    await service.startTunnel(sessionId, rule)
    replies[1](new Error('already cancelled'))
    expect(service.hasTunnel(rule.id)).toBe(true)
    service.closeAll()
  })

  it('settles pending cancellation on disconnect without waiting for a remote reply', async () => {
    vi.useFakeTimers()
    const { service, client, live, replies } = await harness()
    const stop = service.stopForward(live.id)
    service.closeAll()
    expect(vi.getTimerCount()).toBe(0)
    await stop
    expect(service.hasTunnel(rule.id)).toBe(false)
    expect(client.listenerCount('tcp connection')).toBe(0)
    replies[0](new Error('connection closed'))
  })
})
