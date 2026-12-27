import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { Server } from 'ssh2'
import { generateKey } from '../electron/keys'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SSHService } from '../electron/ssh'
import type { Store } from '../electron/store'
import type { Forward } from '../src/shared/api'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema, type Tunnel } from '../src/shared/schema'
import { editTunnel } from '../src/shared/tunnels'

const ipv4 = '127.0.0.1'
const sessionId = 'preview-a'
const input = { sessionId, hostId: 'fixture', password: 'test', cols: 80, rows: 24, transportOnly: true }
let server: Server, occupied: number, service: SSHService, store: Store
let deferChannel: ((accept: () => Promise<unknown>) => void) | undefined

beforeAll(async () => {
  server = new Server({ hostKeys: [(await generateKey({type: 'ed25519'})).private] }, client => {
    client.on('authentication', auth => auth.method === 'password' && auth.password === 'test' ? auth.accept() : auth.reject())
    client.on('session', accept => {
      const session = accept()
      session.on('pty', allow => allow?.())
      session.on('shell', allow => { allow().on('error', () => {}) })
    })
    client.on('ready', () => client.on('tcpip', (accept, _reject, { destIP, destPort }) => {
      if (deferChannel) return deferChannel(() => once(accept().resume(), 'close'))
      const stream = accept()
      stream.on('error', () => {})
      stream.write(`${destIP}/${destPort}`)
    }))
    client.on('error', () => {})
  })
  server.listen(0, ipv4)
  await once(server, 'listening')
  occupied = (server.address() as AddressInfo).port
})

beforeEach(async () => {
  const workspace = createWorkspace()
  workspace.hosts = [hostSchema.parse({ id: input.hostId, name: 'Fixture', address: ipv4, port: occupied,
    username: 'tester', group: '', identityId: '', note: '', favorite: false })]
  store = { workspace, knownHosts: {}, secrets: {}, transaction: async (action: () => void) => { action(); return workspace } } as unknown as Store
  service = new SSHService(store, () => {}, async () => true)
  await service.connect(input)
})
afterEach(() => { deferChannel = undefined; service.closeAll() })
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

async function freePort() {
  const reservation = createServer().listen(0, ipv4)
  await once(reservation, 'listening')
  const port = (reservation.address() as AddressInfo).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  return port
}

function assertLocal(forward: Forward): asserts forward is Extract<Forward, { kind: 'local' }> {
  if (forward.kind !== 'local') throw new Error('Expected a local listener')
}

async function destination(localPort: number) {
  const socket = connect(localPort, ipv4)
  try { return (await once(socket, 'data'))[0].toString() }
  finally { socket.destroy() }
}

describe('desktop SSH previews', () => {
  it('shares one usable loopback listener across concurrent requests when the preferred port is taken', async () => {
    const [first, second] = await Promise.all([
      service.startPreview(sessionId, ipv4, occupied),
      service.startPreview(sessionId, ipv4, occupied)
    ])
    assertLocal(first)
    expect(second.id).toBe(first.id)
    expect(first.localPort).not.toBe(occupied)
    expect(first.localPort).toBeGreaterThanOrEqual(1024)
    expect(await destination(first.localPort)).toBe(`${ipv4}/${occupied}`)
    expect((await service.startPreview(sessionId, ipv4, occupied)).id).toBe(first.id)
    service.disconnect(sessionId)
    await expect(destination(first.localPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('uses an available same-numbered port, then releases it for a new preview after stop', async () => {
    const remotePort = await freePort()
    const first = await service.startPreview(sessionId, ipv4, remotePort)
    expect(first).toMatchObject({ kind: 'local', localPort: remotePort, sessionId, remotePort })
    await service.stopForward(first.id)
    await expect(destination(remotePort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    const next = await service.startPreview(sessionId, ipv4, remotePort)
    expect(next).toMatchObject({ localPort: remotePort })
    expect(next.id).not.toBe(first.id)
  })

  it('allocates a nonprivileged IPv4 listener for IPv6 loopback and isolates sessions and targets', async () => {
    await service.connect({ ...input, sessionId: 'preview-b' })
    const [ipv6, otherHost, otherSession] = await Promise.all([
      service.startPreview(sessionId, '::1', 443),
      service.startPreview(sessionId, ipv4, 443),
      service.startPreview('preview-b', '::1', 443)
    ])
    assertLocal(ipv6)
    assertLocal(otherHost)
    assertLocal(otherSession)
    expect(ipv6.localPort).toBeGreaterThanOrEqual(1024)
    expect(await destination(ipv6.localPort)).toBe('::1/443')
    expect(await destination(otherHost.localPort)).toBe('127.0.0.1/443')
    expect(otherSession.id).not.toBe(ipv6.id)
    service.disconnect(sessionId)
    expect(await destination(otherSession.localPort)).toBe('::1/443')
  })

  it('reuses a running saved localhost route without losing its rule or changing manual port conflicts', async () => {
    const localPort = await freePort()
    const rule: Tunnel = { id: 'docs', name: 'Docs', hostId: input.hostId, favorite: true,
      route: { kind: 'local', remoteHost: 'localhost', remotePort: occupied, localPort } }
    store.workspace.tunnels = [rule]
    const saved = await service.startTunnel(sessionId, rule)
    const preview = await service.startPreview(sessionId, ipv4, occupied)
    expect(preview).toEqual(saved)
    expect(preview.ruleId).toBe(rule.id)
    await expect(service.startForward({ ...rule.route, sessionId })).rejects.toMatchObject({ code: 'EADDRINUSE' })
    expect(await destination(localPort)).toBe(`localhost/${occupied}`)
  })

  it('waits for a matching local forward to finish binding and still honors a manual port conflict', async () => {
    const route = { sessionId, kind: 'local' as const, remoteHost: 'localhost', remotePort: 80, localPort: await freePort() }
    const [manual, preview] = await Promise.all([
      service.startForward(route), service.startPreview(sessionId, ipv4, 80)
    ])
    expect(preview).toEqual(manual)
    const conflict = service.startForward({ ...route, remotePort: 443 })
    const fallback = service.startPreview(sessionId, ipv4, 443)
    await expect(conflict).rejects.toMatchObject({ code: 'EADDRINUSE' })
    const next = await fallback
    assertLocal(next)
    expect(await destination(next.localPort)).toBe('127.0.0.1/443')
  })

  it('keeps the explicit port when a manual forward starts while a preview is binding', async () => {
    const route = { kind: 'local' as const, sessionId, remoteHost: 'localhost', remotePort: occupied, localPort: await freePort() }
    const [first, manual, second] = await Promise.all([
      service.startPreview(sessionId, ipv4, occupied),
      service.startForward(route),
      service.startPreview(sessionId, ipv4, occupied)
    ])
    expect(first).toEqual(manual)
    expect(second.id).toBe(first.id)
    expect(manual).toMatchObject(route)
    expect(await destination(route.localPort)).toBe(`localhost/${occupied}`)

    const independent = await service.startForward({ ...route, localPort: await freePort() })
    assertLocal(independent)
    expect(independent.id).not.toBe(manual.id)
    await service.stopForward(first.id)
    await expect(destination(route.localPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    expect(await destination(independent.localPort)).toBe(`localhost/${occupied}`)
  })

  it('releases a successful preferred bind when a simultaneous saved tunnel supplies an explicit port', async () => {
    const [remotePort, localPort] = await Promise.all([freePort(), freePort()])
    const rule: Tunnel = { id: 'saved', name: 'Site', hostId: input.hostId, favorite: false,
      route: { kind: 'local', remoteHost: ipv4, remotePort, localPort } }
    editTunnel(store.workspace, rule)
    const [preview, saved] = await Promise.all([
      service.startPreview(sessionId, ipv4, remotePort), service.startTunnel(sessionId, rule)
    ])
    expect(preview).toEqual(saved)
    expect(preview).toMatchObject({ localPort, ruleId: rule.id })
    await expect(destination(remotePort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    expect(await destination(localPort)).toBe(`${ipv4}/${remotePort}`)
  })

  it('discards both competing binds if their session is replaced before either can finish', async () => {
    const localPort = await freePort()
    const starts = Promise.allSettled([
      service.startPreview(sessionId, ipv4, occupied),
      service.startForward({ kind: 'local', sessionId, remoteHost: ipv4, remotePort: occupied, localPort })
    ])
    service.disconnect(sessionId)
    await service.connect(input)
    expect(await starts).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
    await expect(destination(localPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    const current = await service.startPreview(sessionId, ipv4, occupied)
    assertLocal(current)
    expect(await destination(current.localPort)).toBe(`${ipv4}/${occupied}`)
  })

  it('protects a preview saved as a tunnel only for its exact route and owning SSH host', async () => {
    const live = await service.startPreview(sessionId, ipv4, occupied)
    assertLocal(live)
    const route = { kind: live.kind, remoteHost: live.remoteHost, remotePort: live.remotePort, localPort: live.localPort }
    const rule: Tunnel = { id: 'favorite', name: 'App', hostId: input.hostId, favorite: true, route }
    const otherHost = { ...store.workspace.hosts[0], id: 'other' }
    store.workspace.hosts.push(otherHost)
    await service.connect({ ...input, sessionId: 'other-session', hostId: otherHost.id })
    editTunnel(store.workspace, { ...rule, id: 'other-host', hostId: otherHost.id })
    editTunnel(store.workspace, { ...rule, id: 'other-port', route: { ...route, localPort: await freePort() } })
    editTunnel(store.workspace, { ...rule, id: 'other-target', route: { ...route, remoteHost: '::1' } })
    expect(service.hasTunnel('other-host')).toBe(false)
    expect(service.hasTunnel('other-port')).toBe(false)
    expect(service.hasTunnel('other-target')).toBe(false)
    expect(service.hasTunnel(rule.id)).toBe(false)
    editTunnel(store.workspace, rule)
    expect(service.hasTunnel(rule.id)).toBe(true)
    await expect(service.startTunnel(sessionId, rule)).rejects.toThrow('已启动')
    editTunnel(store.workspace, { ...rule, favorite: false }, rule)
    expect(service.hasTunnel(rule.id)).toBe(true)
    await service.stopForward(live.id)
    expect(service.hasTunnel(rule.id)).toBe(false)
  })

  it('does not mistake a quick connection whose session ID equals a host ID for the saved host', async () => {
    const { address, port, username, identityId } = store.workspace.hosts[0]
    await service.connect({ sessionId: input.hostId, quickTarget: { address, port, username, identityId },
      password: input.password, cols: input.cols, rows: input.rows })
    const preview = await service.startPreview(input.hostId, ipv4, occupied)
    assertLocal(preview)
    const rule: Tunnel = { id: 'quick', name: 'Site', hostId: input.hostId, favorite: true,
      route: { kind: 'local', remoteHost: ipv4, remotePort: occupied, localPort: preview.localPort } }
    editTunnel(store.workspace, rule)
    expect(service.hasTunnel(rule.id)).toBe(false)
    await expect(service.startTunnel(input.hostId, rule)).rejects.toThrow('主机不匹配')
  })

  it('releases a late successful bind after disconnect', async () => {
    const port = await freePort()
    const pending = service.startPreview(sessionId, ipv4, port)
    service.disconnect(sessionId)
    await expect(pending).rejects.toThrow('关闭')
    await expect(destination(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('closes a channel accepted by SSH after the local preview stopped', async () => {
    const preview = await service.startPreview(sessionId, ipv4, 80)
    assertLocal(preview)
    const requested = new Promise<() => Promise<unknown>>(resolve => { deferChannel = resolve })
    const socket = connect(preview.localPort, ipv4).resume()
    try {
      const acceptAndWaitForClose = await requested
      const localClosed = once(socket, 'close')
      await service.stopForward(preview.id)
      await localClosed
      await acceptAndWaitForClose()
    } finally { socket.destroy() }
  }, 3000)

  it('discards a pending request on disconnect and allows the same session ID to reconnect', async () => {
    const pending = service.startPreview(sessionId, ipv4, occupied)
    service.disconnect(sessionId)
    const reconnect = service.connect(input)
    await expect(pending).rejects.toThrow('关闭')
    await reconnect
    const preview = await service.startPreview(sessionId, ipv4, occupied)
    assertLocal(preview)
    expect(await destination(preview.localPort)).toBe(`${ipv4}/${occupied}`)
  })

  it('rejects non-loopback targets, invalid ports and missing connections', async () => {
    await expect(service.startPreview(sessionId, 'example.org' as typeof ipv4, 80)).rejects.toThrow('回环')
    for (const invalid of [0, 65536, 3.5, NaN]) {
      await expect(service.startPreview(sessionId, ipv4, invalid)).rejects.toThrow('端口')
    }
    await expect(service.startPreview('missing', ipv4, 80)).rejects.toThrow('连接')
  })
})
