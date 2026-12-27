import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Server, type Client, type Connection } from 'ssh2'
import { generateKey } from '../electron/keys'
import { createServer, connect, type AddressInfo, type Server as NetServer, type Socket } from 'node:net'
import { SSHService } from '../electron/ssh'
import { startSocksProxy } from '../electron/socks'
import { createWorkspace } from '../src/shared/defaults'
import type { Store } from '../electron/store'
import type { SessionEvent } from '../src/shared/api'

const clients = new Set<Connection>()
let server: Server, echo: NetServer, port = 0, echoPort = 0
let dimensions = { cols: 0, rows: 0 }
let latestConnection: Connection | undefined
let remoteForwardCancels = 0
let shellRequests = 0
const environmentRequests=new Map<string,string>()
beforeAll(async () => {
  const key = await generateKey({type: 'ed25519'})
  echo = createServer(socket => socket.pipe(socket))
  await new Promise<void>(resolve => echo.listen(0, '127.0.0.1', resolve))
  echoPort = (echo.address() as AddressInfo).port
  server = new Server({ hostKeys: [key.private] }, client => {
    clients.add(client); client.on('close', () => clients.delete(client)); client.on('error', () => {})
    client.on('authentication', context => {
      if (context.method === 'password' && context.username === 'tester' && context.password === 'test-password') { context.accept(); return }
      if (context.method === 'keyboard-interactive' && context.username === 'mfa') {
        context.prompt([{ prompt: 'Password: ', echo: false }, { prompt: 'Verification code: ', echo: true }], answers => {
          if (answers[0] === 'test-password' && answers[1] === '123456') context.accept(); else context.reject()
        })
        return
      }
      context.reject()
    })
    client.on('ready', () => {
      latestConnection = client
      client.on('request', (accept, reject, name) => {
        if (name === 'tcpip-forward') accept?.()
        else if (name === 'cancel-tcpip-forward') { remoteForwardCancels++; accept?.() }
        else reject?.()
      })
      client.on('session', accept => {
        const session = accept()
        session.on('env',(accept,_reject,info)=>{environmentRequests.set(info.key,info.val);accept?.()})
        session.on('pty', (accept, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; accept?.() })
        session.on('window-change', (accept, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; accept?.() })
        session.on('exec', (accept, _reject, { command }) => {
          const channel = accept()
          channel.on('error', () => {})
          if (command === 'wait') return
          if (command === 'fail') channel.stderr.write('fixture error')
          else channel.write(command === 'large' ? 'a'.repeat(100000) : 'out:' + command)
          channel.exit(command === 'fail' ? 7 : 0)
          channel.end()
        })
        session.on('shell', accept => {
          shellRequests++
          const stream = accept(); stream.write('real-ssh-ready\r\n')
          stream.on('data', (data: Buffer) => {
            if (data.toString().includes('bye')) { stream.write('goodbye\r\n'); stream.end(); return }
            stream.write(`echo:${data.toString()}`)
          })
        })
        session.on('sftp', accept => {
          const sftp = accept(); let read = false
          sftp.on('OPENDIR', (id, path) => path === '/' ? sftp.handle(id, Buffer.from('dir')) : sftp.status(id, 2))
          sftp.on('READDIR', id => { if (read) sftp.status(id, 1); else { read = true; sftp.name(id, [{ filename: 'fixture.txt', longname: 'fixture.txt', attrs: { mode: 0o100600, uid: 1000, gid: 1000, size: 42, atime: 1700000000, mtime: 1700000000 } }]) } })
          sftp.on('CLOSE', id => sftp.status(id, 0))
          sftp.on('REALPATH', (id, path) => sftp.name(id, [{ filename: path === '.' ? '/' : path, longname: path === '.' ? '/' : path, attrs: { mode: 0o040755, uid: 1000, gid: 1000, size: 0, atime: 1700000000, mtime: 1700000000 } }]))
        })
      })
      client.on('tcpip', (accept, reject, info) => {
        if (info.destIP !== '127.0.0.1' || ![echoPort, port].includes(info.destPort)) { reject(); return }
        const socket = connect(info.destPort, '127.0.0.1', () => { const stream = accept(); stream.pipe(socket).pipe(stream); stream.on('close', () => socket.destroy()); stream.on('error', () => socket.destroy()) })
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
  workspace.hosts = [{ id: 'local', name: 'Local fixture', address: '127.0.0.1', port, username: 'tester', group: 'Tests', identityId: '', favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false }]
  const store = { workspace, secrets: {}, knownHosts: {} as Record<string, string>, transaction: async (action: () => void) => { action(); return workspace } } as unknown as Store
  const events: SessionEvent[] = []
  const service = new SSHService(store, event => events.push(event), confirm)
  const input = { sessionId: crypto.randomUUID(), hostId: 'local', password: 'test-password', cols: 100, rows: 30 }
  return { service, store, events, input }
}

function diagnostics(events: SessionEvent[]) {
  const traces = events.filter(event => event.type === 'diagnostics')
  return traces.at(-1)?.stages ?? []
}

it('reports actual stages before releasing the owner, drops credentials and starts fresh on reconnect', async () => {
  const { service, input, events, store } = harness()
  try {
    await expect(service.connect({ ...input, password: 'private-wrong' })).rejects.toThrow('身份验证失败')
    expect(diagnostics(events).at(-1)).toMatchObject({ phase: 'authenticate', state: 'failed' })
    const error = events.findIndex(event => event.type === 'error')
    expect(events[error - 1].type).toBe('diagnostics')
    const retry = events.length
    await service.connect(input)
    expect(events[retry]).toMatchObject({ type: 'diagnostics', stages: [{ phase: 'prepare', state: 'active' }] })
    expect(diagnostics(events).map(stage => stage.phase)).toEqual(['prepare', 'connect', 'verify', 'authenticate', 'terminal'])
    expect(diagnostics(events).every(stage => stage.state === 'done' && stage.durationMs >= 0)).toBe(true)
    service.disconnect(input.sessionId)
    store.knownHosts[`[127.0.0.1]:${port}`] = 'SHA256:private-bad-pin'
    await expect(service.connect(input)).rejects.toThrow('指纹')
    expect(diagnostics(events).at(-1)).toMatchObject({ phase: 'verify', state: 'failed' })
    expect(JSON.stringify(events.filter(event => event.type === 'diagnostics')))
      .not.toMatch(/private-|test-password|tester|127\.0\.0\.1|Local fixture|SHA256/)
  } finally { service.closeAll() }
})

it.each(['http','socks5'] as const)('uses the %s proxy for an actual SSH session and its SFTP channel', async kind=>{
  const {service,store,input,events}=harness()
  let routed=false
  const proxy=createServer(socket=>{
    socket.on('error',()=>{})
    function forward() {
      routed=true
      const remote=connect(port,'127.0.0.1',()=>{
        socket.write(kind==='http'?'HTTP/1.1 200 OK\r\n\r\n':Buffer.from([5,0,0,1,127,0,0,1,0,1]))
        socket.pipe(remote).pipe(socket)
      })
      socket.on('close',()=>remote.destroy())
      remote.on('error',()=>socket.destroy())
    }
    if(kind==='http') socket.once('data',forward)
    else socket.once('data',()=>{socket.write(Buffer.from([5,0]));socket.once('data',forward)})
  })
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve))
  store.workspace.hosts[0].proxy={kind,address:'127.0.0.1',port:(proxy.address() as AddressInfo).port,user:''}
  try {
    await service.connect(input)
    expect(routed).toBe(true)
    expect(diagnostics(events)[1]).toMatchObject({ phase: kind, state: 'done' })
    expect((await service.listFiles(input.sessionId,'/'))[0].name).toBe('fixture.txt')
  } finally {service.closeAll();proxy.close()}
})

it('checks the host key before handing a FIDO2 terminal to system OpenSSH',async()=>{
  const {store,input}=harness()
  store.workspace.hosts[0].transport='fido2'
  const seen:string[]=[]
  const service=new SSHService(store,()=>{},async()=>{seen.push('trust');return true},{
    pick:async()=>{seen.push('pick');return '/tmp/fixture-sk'},
    open:(_,program)=>{seen.push('open');expect(program.args).toContain('StrictHostKeyChecking=yes');program.cleanup?.()}
  })
  await service.connect(input)
  expect(seen).toEqual(['trust','pick','open'])
  expect(service.activeCount).toBe(0)
})

it('sends environment variables as SSH requests to the target shell',async()=>{
  const {service,input,store}=harness()
  store.workspace.hosts[0].environment='LANG=C\nPOSTERN_FIXTURE=one two'
  try {
    await service.connect(input)
    expect(environmentRequests.get('POSTERN_FIXTURE')).toBe('one two')
  }finally{service.closeAll()}
})
async function until(check: () => boolean) { const start = Date.now(); while (!check()) { if (Date.now() - start > 5000) throw new Error('Condition not met'); await new Promise(resolve => setTimeout(resolve, 20)) } }
async function freePort(): Promise<number> {
  const reserved = createServer()
  await new Promise<void>(resolve => reserved.listen(0, '127.0.0.1', resolve))
  const port = (reserved.address() as AddressInfo).port
  await new Promise<void>(resolve => reserved.close(() => resolve()))
  return port
}
function readExactly(socket: Socket, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length >= length) { socket.off('data', onData); resolve(buffer.subarray(0, length)) }
    }
    socket.on('data', onData)
    socket.once('error', reject)
  })
}
function readAtLeast(socket: Socket, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length >= length) { socket.off('data', onData); resolve(buffer) }
    }
    socket.on('data', onData)
    socket.once('error', reject)
  })
}
it('waits for the domain length when a SOCKS5 request is split after the address type', async () => {
  const destinations: [string, number][] = []
  const proxy = await startSocksProxy({
    port: 0,
    connect: async (host, port) => {
      destinations.push([host, port])
      return connect(echoPort, '127.0.0.1')
    }
  })
  const accepted = new Promise<Socket>(resolve => proxy.server.once('connection', resolve))
  const client = connect((proxy.server.address() as AddressInfo).port, '127.0.0.1')
  try {
    const socket = await accepted
    client.write(Buffer.from([5, 1, 0]))
    expect([...await readExactly(client, 2)]).toEqual([5, 0])
    // Fix the chunk boundary independently of TCP packet coalescing.
    socket.emit('data', Buffer.from([5, 1, 0, 3]))
    expect(destinations).toEqual([])
    const domain = Buffer.from('echo.test')
    client.write(Buffer.concat([Buffer.from([domain.length]), domain, Buffer.from([1, 187])]))
    expect([...await readExactly(client, 10)].slice(0, 2)).toEqual([5, 0])
    expect(destinations).toEqual([['echo.test', 443]])
  } finally { client.destroy(); proxy.close() }
})
describe('real SSH transport against a loopback server', () => {
  it('rejects a connection if the synced endpoint differs from the password prompt', async () => {
    const { service, store, input } = harness()
    const current = store.workspace.hosts[0]
    for (const changed of [{ address: 'old.example' }, { port: 123 }, { username: 'other' }, { identityId: 'old' }, { proxyJumpId: 'old' }, { startupCommand: 'date' }, { agentForward: !current.agentForward }]) {
      const expectedTarget = { ...current, ...changed }
      await expect(service.connect({ ...input, expectedTarget })).rejects.toThrow('主机连接配置已更改')
    }
    expect(service.activeCount).toBe(0)
  })
  it('opens a quick terminal and SFTP with no saved host, but still pins and checks the server', async () => {
    const { service, store, input, events } = harness()
    store.workspace.hosts = []
    const target = { address: '127.0.0.1', port, username: 'tester', identityId: '' }
    const quick = { sessionId: input.sessionId, cols: 80, rows: 24, password: input.password, quickTarget: target }
    try {
      await service.connect(quick)
      await until(() => events.some(event => event.type === 'data' && event.data?.includes('real-ssh-ready')))
      expect(await service.listFiles(input.sessionId, '/')).toMatchObject([{ name: 'fixture.txt' }])
      expect(store.workspace.hosts).toEqual([])
      expect(store.secrets).toEqual({})
      expect(store.knownHosts[`[127.0.0.1]:${port}`]).toMatch(/^SHA256:/)
      service.disconnect(input.sessionId)
      store.knownHosts[`[127.0.0.1]:${port}`] = 'SHA256:' + 'a'.repeat(43)
      await expect(service.connect(quick)).rejects.toThrow('指纹发生变化')
    } finally { service.closeAll() }
  })
  it('executes only reviewed snippets on live terminals and reports bounded results separately', async () => {
    const { service, store, input, events } = harness()
    store.workspace.snippets = ['pwd', 'fail', 'large', 'wait'].map(command => ({ id: command, name: command, group: '', command }))
    const run = (command: string, sessionId = input.sessionId) => service.runSnippet({ sessionId, snippetId: command, command, requestId: command })
    try {
      await service.connect(input)
      const secondId = crypto.randomUUID()
      await service.connect({ ...input, sessionId: secondId })
      const [ok, failed] = await Promise.all([run('pwd'), run('fail', secondId)])
      expect(ok).toMatchObject({ code: 0, output: 'out:pwd', truncated: false })
      expect(failed).toMatchObject({ code: 7, output: 'fixture error' })
      const large = await run('large')
      expect(large.truncated).toBe(true)
      expect(large.output.length).toBeLessThanOrEqual(65536)
      store.workspace.snippets[0].command = 'changed'
      await expect(run('pwd')).rejects.toThrow(/片段/)
      const pending = run('wait')
      await expect(run('fail')).rejects.toThrow(/执行/)
      service.cancelSnippet(input.sessionId, 'wait')
      await expect(pending).resolves.toMatchObject({ cancelled: true })
      service.write(input.sessionId, 'still-live')
      await until(() => events.some(e => e.type === 'data' && e.data?.includes('still-live')))
      const stopped = run('wait')
      service.disconnect(input.sessionId)
      await expect(stopped).resolves.toMatchObject({ cancelled: true })
      await service.connect({ ...input, transportOnly: true })
      await expect(run('fail')).rejects.toThrow(/终端/)
    } finally { service.closeAll() }
  })
  it('blocks unresolved routes and a changed gateway even if the target and jump IDs are identical', async () => {
    const { store, service, input } = harness()
    const target = store.workspace.hosts[0]
    target.routeReview = true
    await expect(service.connect(input)).rejects.toThrow('核对')
    delete target.routeReview
    const gateway = { ...target, id: 'bastion' }
    store.workspace.hosts.push(gateway)
    target.proxyJumpId = gateway.id
    const expectedRoute = [{ ...gateway }]
    gateway.port++
    await expect(service.connect({ ...input, expectedTarget: target, expectedRoute })).rejects.toThrow('跳板')
    gateway.routeReview = true
    await expect(service.connect(input)).rejects.toThrow('核对')
    expect(service.activeCount).toBe(0)
  })
  it('verifies, pins and connects, receives output, sends input and resizes a PTY', async () => {
    let prompts = 0
    const { service, store, events, input } = harness(async () => { prompts++; return true })
    try {
      await service.connect(input)
      await until(() => events.some(e => e.type === 'data' && e.data?.includes('real-ssh-ready')))
      expect(store.knownHosts[`[127.0.0.1]:${port}`]).toMatch(/^SHA256:/)
      expect(prompts).toBe(1)
      expect(dimensions).toEqual({ cols: 100, rows: 30 })
      service.write(input.sessionId, '你好 SSH\r')
      await until(() => events.some(e => e.type === 'data' && e.data?.includes('echo:你好 SSH')))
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
  it('resolves the remote home directory for the initial SFTP view', async () => {
    const { service, input } = harness()
    try { await service.connect(input); expect(await service.homeDirectory(input.sessionId)).toBe('/') }
    finally { service.closeAll() }
  })
  it('accepts a pending first-use confirmation when sync only changes an unrelated host', async () => {
    let answer!: (value: boolean) => void
    const { service, store, input } = harness(() => new Promise(resolve => { answer = resolve }))
    try {
      const pending = service.connect(input)
      await until(() => !!answer)
      store.knownHosts = { '[other.test]:22': 'SHA256:other' }
      answer(true)
      await pending
      expect(store.knownHosts[`[127.0.0.1]:${port}`]).toMatch(/^SHA256:/)
      expect(store.knownHosts['[other.test]:22']).toBe('SHA256:other')
    } finally { service.closeAll() }
  })
  it('rejects a trust marker added in place before the first host verification', async () => {
    const { service, store, input } = harness()
    try {
      const pending = service.connect(input)
      const address = `[127.0.0.1]:${port}`
      store.knownHosts[address] = ''
      await expect(pending).rejects.toThrow('主机信任配置已更新')
      expect(store.knownHosts[address]).toBe('')
    } finally { service.closeAll() }
  })
  it.each(['sync', 'in-place edit'])('rejects a pending first-use confirmation after a trust marker is added by %s', async change => {
    let answer!: (value: boolean) => void
    const { service, store, input } = harness(() => new Promise(resolve => { answer = resolve }))
    try {
      const pending = service.connect(input)
      await until(() => !!answer)
      const address = `[127.0.0.1]:${port}`
      if (change === 'sync') store.knownHosts = { [address]: '' }
      else store.knownHosts[address] = ''
      answer(true)
      await expect(pending).rejects.toThrow('主机信任配置已更新')
      expect(store.knownHosts[address]).toBe('')
    } finally { service.closeAll() }
  })
  it('uses SFTP and forwarding without requesting an interactive shell', async () => {
    const { service, input, store, events } = harness()
    const before = shellRequests
    store.workspace.hosts[0].startupCommand = 'pwd'
    try {
      await service.connect({ ...input, transportOnly: true })
      expect(diagnostics(events).map(stage => stage.phase)).toEqual(['prepare', 'connect', 'verify', 'authenticate'])
      expect(diagnostics(events).at(-1)?.state).toBe('done')
      expect(await service.listFiles(input.sessionId, '/')).toMatchObject([{ name: 'fixture.txt' }])
      const tunnel = await service.startForward({ kind: 'local', sessionId: input.sessionId, localPort: await freePort(), remoteHost: '127.0.0.1', remotePort: echoPort })
      service.stopForward(tunnel.id)
      expect(shellRequests).toBe(before)
    } finally { service.closeAll() }
  })
  it('pins a saved tunnel to its host and restarts it after stop without persisting live ids', async () => {
    const { service, input, store } = harness()
    const localPort = await freePort()
    const rule = { id: 't', name: 'Echo', favorite: true, hostId: input.hostId, route: { kind: 'local' as const, localPort, remoteHost: '127.0.0.1', remotePort: echoPort } }
    store.workspace.tunnels = [rule]
    try {
      await service.connect({ ...input, transportOnly: true })
      await expect(service.startTunnel(input.sessionId, { ...rule, hostId: 'different' })).rejects.toThrow()
      const running = await service.startTunnel(input.sessionId, rule)
      expect(running.ruleId).toBe(rule.id)
      await expect(service.startTunnel(input.sessionId, rule)).rejects.toThrow()
      await service.stopForward(running.id)
      const restarted = await service.startTunnel(input.sessionId, rule)
      expect(restarted.id).not.toBe(running.id)
      expect(store.workspace.tunnels).toEqual([rule])
    } finally { service.closeAll() }
  })
  it('reads a remote directory through SFTP', async () => {
    const { service, input } = harness()
    try { await service.connect(input); const files = await service.listFiles(input.sessionId, '/'); expect(files).toEqual([{ name: 'fixture.txt', size: 42, isDirectory: false, isSymlink: false, mode: 0o600, modified: 1700000000 }]) }
    finally { service.closeAll() }
  })
  it('forwards loopback TCP over SSH and closes the listener with its session', async () => {
    const { service, input } = harness()
    const reserved = createServer(); await new Promise<void>(resolve => reserved.listen(0, '127.0.0.1', resolve)); const localPort = (reserved.address() as AddressInfo).port; await new Promise<void>(resolve => reserved.close(() => resolve()))
    try {
      await service.connect(input)
      await service.startForward({ kind: 'local', sessionId: input.sessionId, localPort, remoteHost: '127.0.0.1', remotePort: echoPort })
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
      await service.startForward({ kind: 'local', sessionId: input.sessionId, localPort, remoteHost: '127.0.0.1', remotePort: echoPort })

      await new Promise<void>((resolve, reject) => {
        const socket = connect(localPort, '127.0.0.1')
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('forwarded socket remained open')) }, 1000)
        socket.on('error', () => {})
        socket.on('close', () => { clearTimeout(timer); resolve() })
      })
    } finally { service.closeAll() }
  })

  it('reports a clean remote shell exit as closed and removes the session', async () => {
    const { service, events, input } = harness()
    try {
      await service.connect(input)
      await until(() => events.some(event => event.type === 'ready'))
      service.write(input.sessionId, 'bye\r')
      await until(() => events.some(event => event.type === 'closed'))
      expect(service.activeCount).toBe(0)
      expect(events.filter(event => event.type === 'closed')).toHaveLength(1)
    } finally { service.closeAll() }
  })
  it('accepts any pinned fingerprint when a host has multiple known keys', async () => {
    const { service, store, input } = harness()
    try {
      await service.connect(input)
      const address = `[127.0.0.1]:${port}`, actual = store.knownHosts[address]
      service.disconnect(input.sessionId)
      store.knownHosts[address] = `SHA256:an-imported-rsa-key\n${actual}`
      await service.connect({ ...input, sessionId: 'multi-key' })
      expect(service.activeCount).toBe(1)
    } finally { service.closeAll() }
  })
  it('closes a jump transport that is still connecting when the session is cancelled', async () => {
    const { service, store, input } = harness()
    const baseline = new Set(clients)
    store.workspace.identities.push({ id: 'jump-password', name: 'Jump password', kind: 'password', username: 'tester', fingerprint: '', publicKey: '', createdAt: '' })
    store.secrets['jump-password'] = { password: 'test-password' }
    store.workspace.hosts.push({ id: 'jump', name: 'Jump host', address: '127.0.0.1', port, username: 'tester', group: 'Tests', identityId: 'jump-password', favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false })
    store.workspace.hosts[0].proxyJumpId = 'jump'
    try {
      const pending = service.connect(input)
      const failure = expect(pending).rejects.toThrow()
      service.disconnect(input.sessionId)
      await failure
      await until(() => [...clients].every(client => baseline.has(client)))
      expect(service.activeCount).toBe(0)
    } finally { service.closeAll() }
  })
  it('answers keyboard-interactive challenges and rejects stale prompt identifiers', async () => {
    const { service, store, events, input } = harness()
    store.workspace.hosts[0].username = 'mfa'
    try {
      const pending = service.connect({ ...input, password: 'test-password' })
      await until(() => events.some(event => event.type === 'prompt'))
      const prompt = events.find(event => event.type === 'prompt')
      expect(diagnostics(events).at(-1)).toMatchObject({ phase: 'authenticate', state: 'active' })
      if (prompt?.type !== 'prompt') throw new Error('prompt event missing')
      expect(prompt.prompts.map(item => item.prompt)).toEqual(['Password: ', 'Verification code: '])
      expect(prompt.prompts.map(item => item.echo)).toEqual([false, true])
      expect(() => service.answerPrompt(input.sessionId, 'stale-request', [])).toThrow('已失效')
      service.answerPrompt(input.sessionId, prompt.requestId, ['test-password', '123456'])
      await pending
      expect(JSON.stringify(events.filter(event => event.type === 'diagnostics'))).not.toMatch(/Verification code|"123456"|test-password|mfa/)
      await until(() => events.some(event => event.type === 'ready'))
      expect(events.some(event => event.type === 'prompt-end' && event.requestId === prompt.requestId)).toBe(true)
      service.write(input.sessionId, 'after-mfa\r')
      await until(() => events.some(event => event.type === 'data' && event.data?.includes('echo:after-mfa')))
    } finally { service.closeAll() }
  })
  it('runs a declared startup command once after the shell opens', async () => {
    const { service, store, events, input } = harness()
    store.workspace.hosts[0].startupCommand = 'echo booted'
    try {
      await service.connect(input)
      await until(() => events.some(event => event.type === 'data' && event.data?.includes('echo:echo booted')))
    } finally { service.closeAll() }
  })
  it('connects through a jump host and closes both transports', async () => {
    const { service, store, events, input } = harness()
    const baselineClients = new Set(clients)
    store.workspace.identities.push({ id: 'jump-password', name: 'Jump password', kind: 'password', username: 'tester', fingerprint: '', publicKey: '', createdAt: '' })
    store.secrets['jump-password'] = { password: 'test-password' }
    store.workspace.hosts.push({ id: 'jump', name: 'Jump host', address: '127.0.0.1', port, username: 'tester', group: 'Tests', identityId: 'jump-password', favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false })
    store.workspace.hosts[0].proxyJumpId = 'jump'
    try {
      await service.connect(input)
      await until(() => events.some(event => event.type === 'ready'))
      expect(service.activeCount).toBe(1)
      service.write(input.sessionId, 'via-jump\r')
      expect(diagnostics(events).filter(stage => stage.gateway === 1).map(stage => stage.phase))
        .toEqual(['connect', 'verify', 'authenticate', 'forward'])
      expect(diagnostics(events).at(-1)).toMatchObject({ phase: 'terminal', state: 'done' })
      await until(() => events.some(event => event.type === 'data' && event.data?.includes('echo:via-jump')))
      expect((service as unknown as { sessions: Map<string, { hops: Client[] }> }).sessions.get(input.sessionId)!.hops).toHaveLength(1)
      const created = [...clients].filter(client => !baselineClients.has(client))
      expect(created.length).toBeGreaterThanOrEqual(2)
      service.disconnect(input.sessionId)
      await until(() => created.every(client => !clients.has(client)))
    } finally { service.closeAll() }
  })
  it('rejects a jump host without credentials before opening a transport', async () => {
    const { service, store, input } = harness()
    store.workspace.hosts.push({ id: 'jump', name: 'Jump host', address: '127.0.0.1', port, username: 'tester', group: 'Tests', identityId: '', favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false })
    store.workspace.hosts[0].proxyJumpId = 'jump'
    try {
      await expect(service.connect(input)).rejects.toThrow('缺少身份凭据')
      expect(service.activeCount).toBe(0)
    } finally { service.closeAll() }
  })
  it('serves a local SOCKS5 proxy over SSH and stops it cleanly', async () => {
    const { service, input } = harness()
    const localPort = await freePort()
    try {
      await service.connect(input)
      const forward = await service.startForward({ kind: 'dynamic', sessionId: input.sessionId, localPort })
      const socket = connect(localPort, '127.0.0.1')
      await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
      socket.write(Buffer.from([5, 1, 0]))
      expect([...await readExactly(socket, 2)]).toEqual([5, 0])
      const request = Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, echoPort >> 8, echoPort & 255])
      socket.write(Buffer.concat([request, Buffer.from('via-socks')]))
      const first = await readAtLeast(socket, 10)
      expect([...first.subarray(0, 2)]).toEqual([5, 0])
      let echo = first.subarray(10)
      if (echo.length < 9) echo = Buffer.concat([echo, await readAtLeast(socket, 9 - echo.length)])
      expect(echo.subarray(0, 9).toString()).toBe('via-socks')
      service.stopForward(forward.id)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SOCKS socket remained open')), 1000)
        socket.once('close', () => { clearTimeout(timer); resolve() })
        socket.once('error', () => { clearTimeout(timer); resolve() })
      })
    } finally { service.closeAll() }
  })
  it('accepts a remote TCP forwarding request and pipes it to a local target', async () => {
    const { service, input } = harness()
    const bindPort = await freePort()
    try {
      await service.connect(input)
      const forward = await service.startForward({ kind: 'remote', sessionId: input.sessionId, bindAddress: '127.0.0.1', bindPort, targetHost: '127.0.0.1', targetPort: echoPort })
      const response = await new Promise<string>((resolve, reject) => {
        latestConnection!.forwardOut('127.0.0.1', bindPort, '192.0.2.10', 50000, (error, channel) => {
          if (error) { reject(error); return }
          channel.on('data', (data: Buffer) => { resolve(data.toString()); channel.close() })
          channel.on('error', reject)
          channel.write('remote-forward')
        })
      })
      expect(response).toBe('remote-forward')
      expect(forward.kind).toBe('remote')
      service.stopForward(forward.id)
      await until(() => remoteForwardCancels > 0)
    } finally { service.closeAll() }
  })
  it('recursively removes a remote tree without following root deletion', async () => {
    const { service, input } = harness()
    try {
      await service.connect(input)
      const sftp = await service.getSftp(input.sessionId)
      const calls: string[] = []
      const fakeStats = (path: string) => ({ isDirectory: () => path === '/tree' || path === '/tree/sub', isSymbolicLink: () => false })
      const readdir = (path: string) => {
        if (path === '/tree') return [{ filename: 'sub', attrs: fakeStats('/tree/sub') }, { filename: 'a.txt', attrs: fakeStats('/tree/a.txt') }]
        if (path === '/tree/sub') return [{ filename: 'b.txt', attrs: fakeStats('/tree/sub/b.txt') }]
        return []
      }
      sftp.lstat = ((path: string, callback: (error: Error | null, stats: unknown) => void) => callback(null, fakeStats(path))) as unknown as typeof sftp.lstat
      sftp.readdir = ((path: string, callback: (error: Error | null, entries: unknown[]) => void) => callback(null, readdir(path))) as unknown as typeof sftp.readdir
      sftp.unlink = ((path: string, callback: (error?: Error) => void) => { calls.push(`unlink:${path}`); callback() }) as unknown as typeof sftp.unlink
      sftp.rmdir = ((path: string, callback: (error?: Error) => void) => { calls.push(`rmdir:${path}`); callback() }) as unknown as typeof sftp.rmdir
      expect(await service.remove(input.sessionId, ['/tree'])).toBe(4)
      expect(calls).toEqual(['unlink:/tree/sub/b.txt', 'rmdir:/tree/sub', 'unlink:/tree/a.txt', 'rmdir:/tree'])
      await expect(service.remove(input.sessionId, ['/'])).rejects.toThrow('根目录')
    } finally { service.closeAll() }
  })
})
