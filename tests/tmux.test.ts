import { expect, it, onTestFinished, vi } from 'vitest'
import { Server, type Connection, type ServerChannel } from 'ssh2'
import { generateKey } from '../electron/keys'
import type { BrowserWindow } from 'electron'
import type { AddressInfo } from 'node:net'
import { SSHService } from '../electron/ssh'
import type { Store } from '../electron/store'
import type { SessionEvent } from '../src/shared/api'
import type { TmuxEvent, TmuxRequest } from '../src/shared/tmux'
import { createWorkspace } from '../src/shared/defaults'

const list = "tmux list-sessions -F '#{session_windows} #{session_attached} #{session_name}'"
const sessionId = 'personal'
const clientId = crypto.randomUUID()
const attach = { action: 'attach', sessionId, clientId, name: 'build', cols: 105, rows: 36 } as const

// Use a real SSH transport with isolated, deterministic responses from a tmux-like endpoint.
// No command received by the server is executed on the machine running the tests.
async function fixture() {
  const commands: string[] = [], shell: string[] = [], sizes: string[] = []
  const attached = new Set<ServerChannel>(), connections = new Set<Connection>()
  const pending = new Set<string>()
  const replies = new Map<string, [number, string]>([
    [list, [0, '1 0 build\n3 2 build2\n2 0 支持查看\n']],
    ["tmux new-session -d -s 'work_1'", [0, '']],
    ["tmux new-session -d -s 'build'", [1, 'duplicate session: build']],
    ["tmux rename-session -t '=work_1' 'work-2'", [0, '']],
    ["tmux rename-session -t '=build' 'build2'", [1, 'duplicate session: build2']],
    ["tmux attach-session -t '=buil'", [1, "can't find session: buil"]]
  ])
  const server = new Server({ hostKeys: [(await generateKey({type: 'ed25519'})).private] }, client => {
    connections.add(client)
    client.on('close', () => connections.delete(client))
    client.on('error', () => {})
    client.on('authentication', auth => {
      if (auth.method === 'password' && auth.username === 'tester' && auth.password === 'test') auth.accept()
      else auth.reject()
    })
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      let pty = false
      session.on('pty', (ok, _, info) => { pty = true; sizes.push(info.cols + 'x' + info.rows); ok?.() })
      session.on('window-change', (ok, _, info) => { sizes.push(info.cols + 'x' + info.rows); ok?.() })
      session.on('shell', open => {
        const stream = open()
        stream.on('error', () => {})
        stream.on('data', (data: Buffer) => { shell.push(data.toString()); stream.write('shell:' + data) })
      })
      session.on('exec', (open, _, { command }) => {
        commands.push(command)
        const stream = open()
        stream.on('error', () => {})
        if (pending.has(command)) return
        if (pty && command === "tmux attach-session -t '=build'") {
          attached.add(stream)
          stream.on('close', () => attached.delete(stream))
          stream.on('data', (data: Buffer) => stream.write('tmux:' + data))
          const redraw = Buffer.from('\x1b[2J就绪')
          stream.write(redraw.subarray(0, 5))
          stream.write(redraw.subarray(5))
          return
        }
        const [code, text] = replies.get(command) ?? [2, 'invalid command']
        if (text) (pty || !code ? stream : stream.stderr).write(text)
        stream.exit(code)
        stream.end()
      })
    }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const workspace = createWorkspace()
  workspace.hosts = [{ id: 'personal', name: '本机', address: '127.0.0.1', port: (server.address() as AddressInfo).port,
    username: 'tester', group: '', identityId: '', favorite: false, note: '', proxyJumpId: '', startupCommand: '', agentForward: false }]
  const store = { workspace, secrets: {}, knownHosts: {}, transaction: async (action: () => void) => action() } as unknown as Store
  const events: SessionEvent[] = [], terminal: TmuxEvent[] = []
  const service = new SSHService(store, event => events.push(event), async () => true)
  onTestFinished(async () => {
    service.closeAll()
    for (const client of connections) client.end()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const input = { sessionId, hostId: 'personal', password: 'test', cols: 80, rows: 24 }
  const run = async (request: TmuxRequest) => service.tmux(request, event => terminal.push(event))
  return { service, run, input, commands, replies, pending, shell, attached, sizes, events, terminal, connections }
}

it('lists, creates and renames exact tmux targets without touching the running shell', async () => {
  const { service, input, run, shell, commands } = await fixture()
  await service.connect(input)
  await expect(run({ action: 'list', sessionId })).resolves.toEqual([
    { name: 'build', windows: 1, clients: 0 }, { name: 'build2', windows: 3, clients: 2 },
    { name: '支持查看', windows: 2, clients: 0 }
  ])
  await run({ action: 'create', sessionId, name: 'work_1' })
  await run({ action: 'rename', sessionId, name: 'work_1', newName: 'work-2' })
  await expect(run({ action: 'create', sessionId, name: 'build' })).rejects.toThrow(/已存在/)
  await expect(run({ action: 'rename', sessionId, name: 'build', newName: 'build2' })).rejects.toThrow(/已存在/)
  expect(commands).toHaveLength(5)
  expect(shell).toEqual([])
})

it('keeps PTY data, dimensions and detach isolated from the running shell and stale clients', async () => {
  const { service, input, run, commands, shell, attached, sizes, events, terminal } = await fixture()
  await service.connect(input)
  await run(attach)
  expect(service.canShare(sessionId)).toBe(false)
  await run({ action: 'resize', sessionId, clientId, cols: 120, rows: 40 })
  await run({ action: 'write', sessionId, clientId, data: 'hello' })
  const output = () => terminal.map(e => e.type === 'data' ? e.data : '').join('')
  await vi.waitFor(() => expect(output()).toBe('\x1b[2J就绪tmux:hello'))
  expect(sizes).toEqual(['80x24', '105x36', '120x40'])
  expect(events.filter(e => e.type === 'data')).toEqual([])
  expect(shell).toEqual([])
  await run({ action: 'detach', sessionId, clientId })
  await vi.waitFor(() => expect(attached.size).toBe(0))
  expect(service.canShare(sessionId)).toBe(true)
  expect(commands).toEqual(["tmux attach-session -t '=build'"])
  await expect(run({ action: 'write', sessionId, clientId, data: 'stale' })).rejects.toThrow()
  service.write(sessionId, 'original')
  await vi.waitFor(() => expect(events).toContainEqual({ type: 'data', sessionId, data: 'shell:original' }))
  expect(shell).toEqual(['original'])
})

it('distinguishes missing tmux, no server, too much output, and an exact target that disappeared', async () => {
  const { service, input, run, replies, terminal } = await fixture()
  await service.connect(input)
  replies.set(list, [127, 'sh: tmux: not found\n'])
  await expect(run({ action: 'list', sessionId })).rejects.toThrow(/未找到 tmux/)
  replies.set(list, [1, 'error connecting to /tmp/tmux-123/default (No such file or directory)'])
  await expect(run({ action: 'list', sessionId })).resolves.toEqual([])
  replies.set(list, [1, 'error connecting to /tmp/tmux-123/default (Permission denied)'])
  await expect(run({ action: 'list', sessionId })).rejects.toThrow()
  replies.set(list, [0, '1 0 build\n'.repeat(10000)])
  await expect(run({ action: 'list', sessionId })).rejects.toThrow(/过大/)
  await run({ ...attach, name: 'buil' })
  await vi.waitFor(() => expect(terminal).toContainEqual({ type: 'closed', sessionId, clientId, error: expect.stringMatching(/不存在/) }))
  expect(service.canShare(sessionId)).toBe(true)
})

it('rejects shell syntax, invalid names, transport-only connections and granted credentials', async () => {
  const { service, input, run, commands, shell } = await fixture()
  await service.connect({ ...input, transportOnly: true })
  expect(service.personalConnection(sessionId)).toBe(true)
  await expect(run({ action: 'list', sessionId })).rejects.toThrow(/个人 SSH/)
  service.disconnect(sessionId)
  await service.connect(input, { password: 'test' })
  expect(service.personalConnection(sessionId)).toBe(false)
  await expect(run({ action: 'list', sessionId })).rejects.toThrow(/个人 SSH/)
  service.disconnect(sessionId)
  await service.connect(input)
  for (const name of ['', '-flag', '=foo', 'a.b', 'a:b', 'a b', 'a\n', 'a;ls', "'foo'", '$name', 'x'.repeat(65)]) {
    await expect(run({ action: 'create', sessionId, name })).rejects.toThrow(/名称/)
    await expect(run({ action: 'rename', sessionId, name: 'work', newName: name })).rejects.toThrow(/名称/)
    await expect(run({ ...attach, name })).rejects.toThrow(/名称/)
  }
  expect(commands).toEqual([])
  expect(shell).toEqual([])
})

it('closes this tmux client on lock, then ignores old input after reconnect with the same SSH id', async () => {
  const { service, input, run, shell, attached, connections } = await fixture()
  await service.connect(input)
  await run(attach)
  expect(service.personalConnection(sessionId)).toBe(true)
  await vi.waitFor(() => expect(attached.size).toBe(1))
  service.lockTmux()
  await vi.waitFor(() => expect(attached.size).toBe(0))
  expect(service.canShare(sessionId)).toBe(true)
  await run(attach)
  for (const connection of connections) connection.end()
  await vi.waitFor(() => expect(service.activeCount).toBe(0))
  await service.connect(input)
  await run({ ...attach, clientId: crypto.randomUUID() })
  await expect(run({ action: 'write', sessionId, clientId, data: 'stale' })).rejects.toThrow()
  await run({ action: 'detach', sessionId, clientId })
  expect(service.canShare(sessionId)).toBe(false)
  expect(shell).toEqual([])
})

it('scopes IPC and PTY output to the unlocked owner and refuses arbitrary command fields', async () => {
  const { registerTmux } = await import('../electron/tmux')
  const { service, input, commands } = await fixture()
  await service.connect(input)
  const output: TmuxEvent[] = []
  const owner = { isDestroyed: () => false, webContents: { send: (_: string, event: TmuxEvent) => output.push(event) } } as unknown as BrowserWindow
  const other = { isDestroyed: () => false } as BrowserWindow
  let caller = other, unlocked = true
  let invoke!: (request: unknown) => Promise<unknown>
  registerTmux((_, schema, action) => {
    invoke = async value => action(schema.parse(value))
  }, service, (id, window) => id === sessionId && window === owner && unlocked, () => caller)
  await expect(invoke(attach)).rejects.toThrow()
  caller = owner
  await expect(invoke({ ...attach, command: 'whoami' })).rejects.toThrow()
  await expect(invoke({ ...attach, name: 'a;b' })).rejects.toThrow()
  await expect(invoke({ ...attach, rows: -1 })).rejects.toThrow()
  expect(commands).toEqual([])
  await invoke(attach)
  caller = other
  await vi.waitFor(() => expect(output.some(e => e.type === 'data' && e.clientId === clientId)).toBe(true))
  await expect(invoke({ action: 'detach', sessionId, clientId })).rejects.toThrow()
  caller = owner
  unlocked = false
  await expect(invoke({ action: 'write', sessionId, clientId, data: 'x' })).rejects.toThrow()
})

it('keeps the other authenticated client attached when this one detaches from the same name', async () => {
  const { service, input, run, attached, terminal } = await fixture()
  const other = { sessionId: 'another-terminal', clientId: crypto.randomUUID() }
  await service.connect(input)
  await service.connect({ ...input, sessionId: other.sessionId })
  await run(attach)
  await run({ ...attach, ...other })
  await vi.waitFor(() => expect(attached.size).toBe(2))
  await run({ action: 'detach', sessionId, clientId })
  await vi.waitFor(() => expect(attached.size).toBe(1))
  await run({ action: 'write', ...other, data: 'still here' })
  await vi.waitFor(() => expect(terminal).toContainEqual({ type: 'data', ...other, data: 'tmux:still here' }))
})

it('cancels a pending list at lock and permits a fresh request afterwards', async () => {
  const { service, input, run, pending, commands } = await fixture()
  await service.connect(input)
  pending.add(list)
  const result = run({ action: 'list', sessionId })
  await vi.waitFor(() => expect(commands).toEqual([list]))
  await expect(run({ action: 'create', sessionId, name: 'build' })).rejects.toThrow(/已有/)
  service.lockTmux()
  pending.clear()
  await expect(result).rejects.toThrow(/取消/)
  await expect(run({ action: 'list', sessionId })).resolves.toHaveLength(3)
})
