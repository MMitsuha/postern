import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Server, utils, type Client, type Connection } from 'ssh2'
import { createServer, connect, type AddressInfo, type Server as NetServer } from 'node:net'
import { SSHService } from '../electron/ssh'
import { createWorkspace } from '../src/shared/defaults'
import type { Store } from '../electron/store'
import type { SessionEvent } from '../src/shared/api'

const clients = new Set<Connection>()
let server: Server, echo: NetServer, port = 0, echoPort = 0
let dimensions = { cols: 0, rows: 0 }
beforeAll(async () => {
  const key = utils.generateKeyPairSync('ed25519')
  echo = createServer(socket => socket.pipe(socket))
  await new Promise<void>(resolve => echo.listen(0, '127.0.0.1', resolve))
  echoPort = (echo.address() as AddressInfo).port
  server = new Server({ hostKeys: [key.private] }, client => {
    clients.add(client); client.on('close', () => clients.delete(client)); client.on('error', () => {})
    client.on('authentication', context => { if (context.method === 'password' && context.username === 'tester' && context.password === 'test-password') context.accept(); else context.reject() })
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept()
        session.on('pty', (accept, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; accept?.() })
        session.on('window-change', (accept, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; accept?.() })
        session.on('shell', accept => { const stream = accept(); stream.write('real-ssh-ready\r\n'); stream.on('data', (data: Buffer) => stream.write(`echo:${data.toString()}`)) })
        session.on('sftp', accept => {
          const sftp = accept(); let read = false
          sftp.on('OPENDIR', (id, path) => path === '/' ? sftp.handle(id, Buffer.from('dir')) : sftp.status(id, 2))
          sftp.on('READDIR', id => { if (read) sftp.status(id, 1); else { read = true; sftp.name(id, [{ filename: 'fixture.txt', longname: 'fixture.txt', attrs: { mode: 0o100600, uid: 1000, gid: 1000, size: 42, atime: 1700000000, mtime: 1700000000 } }]) } })
          sftp.on('CLOSE', id => sftp.status(id, 0))
        })
      })
      client.on('tcpip', (accept, reject, info) => {
        if (info.destIP !== '127.0.0.1' || info.destPort !== echoPort) { reject(); return }
        const socket = connect(echoPort, '127.0.0.1', () => { const stream = accept(); stream.pipe(socket).pipe(stream); stream.on('close', () => socket.destroy()); stream.on('error', () => socket.destroy()) })
        socket.on('error', () => reject())
      })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(async () => {
  for (const client of clients) client.end()
  await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => echo.close(() => resolve()))])
})
function harness(confirm: () => Promise<boolean> = async () => true) {
  const workspace = createWorkspace()
  workspace.hosts = [{ id: 'local', name: 'Local fixture', address: '127.0.0.1', port, username: 'tester', group: 'Tests', identityId: '', favorite: false, note: '' }]
  const store = { workspace, secrets: {}, knownHosts: {} as Record<string, string>, transaction: async (action: () => void) => { action(); return workspace } } as unknown as Store
  const events: SessionEvent[] = []
  const service = new SSHService(store, event => events.push(event), confirm)
  const input = { sessionId: crypto.randomUUID(), hostId: 'local', password: 'test-password', cols: 100, rows: 30 }
  return { service, store, events, input }
}
async function until(check: () => boolean) { const start = Date.now(); while (!check()) { if (Date.now() - start > 5000) throw new Error('Condition not met'); await new Promise(resolve => setTimeout(resolve, 20)) } }
describe('real SSH transport against a loopback server', () => {
  it('verifies, pins and connects, receives output, sends input and resizes a PTY', async () => {
    let prompts = 0
    const { service, store, events, input } = harness(async () => { prompts++; return true })
    try {
      await service.connect(input)
      await until(() => events.some(e => e.data?.includes('real-ssh-ready')))
      expect(store.knownHosts[`[127.0.0.1]:${port}`]).toMatch(/^SHA256:/)
      expect(prompts).toBe(1)
      expect(dimensions).toEqual({ cols: 100, rows: 30 })
      service.write(input.sessionId, '你好 SSH\r')
      await until(() => events.some(e => e.data?.includes('echo:你好 SSH')))
      service.resize(input.sessionId, 120, 40)
      await until(() => dimensions.cols === 120)
      service.disconnect(input.sessionId)
      await service.connect({ ...input, sessionId: 'second' })
      expect(prompts).toBe(1)
    } finally { service.closeAll() }
  })
  it('blocks a changed fingerprint without asking to trust it again', async () => {
    let prompts = 0
    const { service, store, input } = harness(async () => { prompts++; return true })
    store.knownHosts[`[127.0.0.1]:${port}`] = 'SHA256:different'
    try { await expect(service.connect(input)).rejects.toThrow('指纹发生变化'); expect(prompts).toBe(0); expect(service.activeCount).toBe(0) }
    finally { service.closeAll() }
  })
  it('cancels an untrusted host and does not persist its fingerprint', async () => {
    const { service, store, input } = harness(async () => false)
    try { await expect(service.connect(input)).rejects.toThrow('已取消'); expect(Object.keys(store.knownHosts)).toHaveLength(0) }
    finally { service.closeAll() }
  })
  it('reports authentication failure and closes the session', async () => {
    const { service, input } = harness()
    try { await expect(service.connect({ ...input, password: 'wrong' })).rejects.toThrow('身份验证失败'); expect(service.activeCount).toBe(0) }
    finally { service.closeAll() }
  })
  it('reads a remote directory through SFTP', async () => {
    const { service, input } = harness()
    try { await service.connect(input); const files = await service.listFiles(input.sessionId, '/'); expect(files).toEqual([{ name: 'fixture.txt', size: 42, isDirectory: false, modified: 1700000000 }]) }
    finally { service.closeAll() }
  })
  it('forwards loopback TCP over SSH and closes the listener with its session', async () => {
    const { service, input } = harness()
    const reserved = createServer(); await new Promise<void>(resolve => reserved.listen(0, '127.0.0.1', resolve)); const localPort = (reserved.address() as AddressInfo).port; await new Promise<void>(resolve => reserved.close(() => resolve()))
    try {
      await service.connect(input)
      await service.startForward({ sessionId: input.sessionId, localPort, remoteHost: '127.0.0.1', remotePort: echoPort })
      const response = await new Promise<string>((resolve, reject) => { const socket = connect(localPort, '127.0.0.1', () => socket.write('forwarded-data')); socket.on('data', data => { resolve(data.toString()); socket.destroy() }); socket.on('error', reject) })
      expect(response).toBe('forwarded-data')
      service.disconnect(input.sessionId)
      await expect(new Promise<void>((resolve, reject) => { const socket = connect(localPort, '127.0.0.1', () => { socket.destroy(); resolve() }); socket.on('error', reject) })).rejects.toThrow()
    } finally { service.closeAll() }
  })
  it('ignores a late close event from the old client after same-ID reconnection', async () => {
    const { service, input } = harness()
    try {
      await service.connect(input)
      const oldClient = (service as unknown as { sessions: Map<string, { client: Client }> }).sessions.get(input.sessionId)!.client
      service.disconnect(input.sessionId)
      await service.connect(input)

      oldClient.emit('close')

      expect(service.activeCount).toBe(1)
      expect((service as unknown as { sessions: Map<string, { client: Client }> }).sessions.get(input.sessionId)!.client).not.toBe(oldClient)
    } finally { service.closeAll() }
  })
  it('cleans a synchronous private-key failure and permits the same session ID to retry', async () => {
    const { service, store, input } = harness()
    try {
      store.workspace.hosts[0].identityId = 'broken-key'
      store.workspace.identities.push({ id: 'broken-key', name: 'Broken key', kind: 'key', username: 'tester', fingerprint: '', publicKey: '', createdAt: '' })
      store.secrets['broken-key'] = { privateKey: 'not a private key' }
      await expect(service.connect({ ...input, password: undefined })).rejects.toThrow()
      expect(service.activeCount).toBe(0)

      store.workspace.hosts[0].identityId = ''
      await service.connect(input)
      expect(service.activeCount).toBe(1)
    } finally { service.closeAll() }
  })
  it('destroys a local forwarded socket when forwardOut throws synchronously', async () => {
    const { service, input } = harness()
    const reserved = createServer()
    await new Promise<void>(resolve => reserved.listen(0, '127.0.0.1', resolve))
    const localPort = (reserved.address() as AddressInfo).port
    await new Promise<void>(resolve => reserved.close(() => resolve()))
    try {
      await service.connect(input)
      const session = (service as unknown as { sessions: Map<string, { client: Client }> }).sessions.get(input.sessionId)!
      session.client.forwardOut = () => { throw new Error('transport already closed') }
      await service.startForward({ sessionId: input.sessionId, localPort, remoteHost: '127.0.0.1', remotePort: echoPort })

      await new Promise<void>((resolve, reject) => {
        const socket = connect(localPort, '127.0.0.1')
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('forwarded socket remained open')) }, 1000)
        socket.on('error', () => {})
        socket.on('close', () => { clearTimeout(timer); resolve() })
      })
    } finally { service.closeAll() }
  })
})
