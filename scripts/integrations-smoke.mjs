import { _electron as electron } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { createServer as http } from 'node:http'
import assert from 'node:assert/strict'
import ssh2 from 'ssh2'

const root = await mkdtemp(join(tmpdir(), 'postern-integration-'))
const apps = [],
  sockets = new Set(),
  errors = []
const random = () => randomBytes(18).toString('hex')
const sshPassword = random()
const service = spawn(process.execPath, ['.cache/sync-server/sync.mjs', 'serve'], {
  env: { ...process.env, MYSSH_SYNC_DIR: join(root, 'server'), MYSSH_SYNC_PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit']
})
const telnet = createServer((s) => {
  sockets.add(s)
  s.on('error', () => {})
  s.write('telnet demo')
  s.pipe(s)
})
const model = http((req, res) => {
  req.resume()
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: { content: 'pwd' } }))
})
const ssh = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (client) => {
  sockets.add(client)
  client.on('error', () => {})
  client.on('authentication', (ctx) =>
    ctx.method === 'password' && ctx.password === sshPassword ? ctx.accept() : ctx.reject()
  )
  client.on('session', (accept) => {
    const session = accept()
    session.on('pty', (accept) => accept?.())
    session.on('window-change', (accept) => accept?.())
    session.on('shell', (accept) => {
      const stream = accept()
      stream.on('error', () => {})
      stream.on('data', (d) => stream.write('echo:' + d))
      stream.write('start\r\n')
    })
  })
})
async function launch(name, endpoint) {
  const env = { ...process.env, POSTERN_USER_DATA: join(root, name) }
  delete env.ELECTRON_RUN_AS_NODE
  const args = env.POSTERN_TEST_NO_SANDBOX ? ['--no-sandbox'] : []
  const app = await electron.launch(env.POSTERN_EXECUTABLE
    ? { env, args, executablePath:env.POSTERN_EXECUTABLE }
    : { env, args:[...args,'.'] })
  apps.push(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  await page.evaluate(
    async (input) => {
      const api = window.postern
      await api.syncRegister(input)
      await api.syncRun()
      await api.team({ op: 'list' })
      window.events = []
      api.onSession((e) => window.events.push(e))
    },
    { endpoint, username: name, password: random(), passphrase: random() }
  )
  return page
}
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('sync timeout')), 9000)
    service.stdout.on('data', (d) => {
      const endpoint = String(d).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (endpoint) {
        clearTimeout(timer)
        resolve(endpoint)
      }
    })
  })
  for (const s of [model, ssh, telnet]) await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve))
  const a = await launch('owner', endpoint),
    b = await launch('reader', endpoint)
  const tools = a.getByRole('button', { name: '工具与团队', exact: true })
  await tools.click()
  await a.getByLabel('请求地址').fill('http://127.0.0.1:' + model.address().port)
  await a.getByPlaceholder('列出当前目录占用空间最大的 10 个子目录').fill('show cwd')
  await a.getByText('生成命令', { exact: true }).click()
  await a.waitForFunction(() => Array.from(document.querySelectorAll('input')).some((el) => el.value === 'pwd'))
  await a.getByText('Telnet 与串口', { exact: true }).click()
  await a.getByLabel('Telnet 地址').fill('127.0.0.1')
  await a.getByLabel('端口', { exact: true }).fill(String(telnet.address().port))
  await a.getByText('连接 Telnet', { exact: true }).click()
  await a.waitForFunction(() => window.events.some((e) => e.data === 'telnet demo'))
  const ports = await a.evaluate(() => window.postern.serialPorts())
  assert.ok(Array.isArray(ports))
  console.log('PASS: local model preview, Telnet data, serial binding enumeration')
  await tools.click()
  await a.getByText('团队工作区', { exact: true }).click()
  await a.getByLabel('新工作区名称').fill('ops')
  await a.getByRole('button', { name: '创建', exact: true }).click()
  await a.getByText('成员与权限', { exact: true }).click()
  await a.getByLabel('成员账号').fill('reader')
  await a.getByRole('button', { name: '添加成员' }).click()
  await a.getByRole('button', { name: '确认', exact: true }).click()
  await a.getByText('reader · 只读', { exact: true }).waitFor()
  const host = await a.evaluate(
    async ({ port, password }) => {
      const api = window.postern
      const identity = (
        await api.createIdentity({ name: 'ops', kind: 'password', username: 'demo', password })
      ).identities.at(-1)
      await api.saveHost({
        id: 'host',
        name: 'demo',
        username: 'demo',
        address: '127.0.0.1',
        port,
        identityId: identity.id,
        group: '',
        note: '',
        favorite: false
      })
      const team = (await api.team({ op: 'list' })).list[0].id
      const { view } = await api.team({
        op: 'publish',
        team,
        revision: 2,
        source: 'host',
        kind: 'host',
        credential: true
      })
      const key = view.members.find((m) => m.username === 'reader').key
      await api.team({ op: 'allow', team, revision: view.revision, id: view.items[0].id, key, enabled: true })
      const sessionId = crypto.randomUUID()
      await api.connect({ sessionId, hostId: 'host', cols: 80, rows: 24 })
      const shared = await api.team({ op: 'share', team, revision: 4, guests: [key], sessionId, cols: 80, rows: 24 })
      return { sessionId, team, id: shared.view.rooms[0].id, key }
    },
    { port: ssh.address().port, password: sshPassword }
  )
  const guest = await b.evaluate(async ({ team, id }) => {
    const api = window.postern
    const { view } = await api.team({ op: 'view', team })
    const row = view.items[0]
    if (!row.available || row.secret) throw Error('credential boundary')
    const test = crypto.randomUUID()
    await api.openTeam({
      sessionId: test,
      target: { kind: 'shared', team, id: row.id, asset: row.asset },
      cols: 80,
      rows: 24
    })
    await api.disconnect(test)
    const sessionId = crypto.randomUUID()
    await api.openTeam({ sessionId, target: { kind: 'room', team, id }, cols: 80, rows: 24 })
    return sessionId
  }, host)
  await a.evaluate(({ sessionId }) => window.postern.write(sessionId, 'hello'), host)
  await b.waitForFunction(
    (guest) => window.events.some((e) => e.sessionId === guest && e.data?.includes('hello')),
    guest
  )
  await a.evaluate(({ team, id, key }) => window.postern.team({ op: 'control', team, id, key }), host)
  await b.waitForFunction(() => window.events.some((e) => e.type === 'access' && e.writable))
  await b.evaluate((guest) => window.postern.write(guest, 'shared-input'), guest)
  await a.waitForFunction(() => window.events.some((e) => e.data?.includes('shared-input')))
  await a.evaluate(({ sessionId }) => window.postern.stopSharing(sessionId), host)
  await b.waitForFunction((guest) => window.events.some((e) => e.sessionId === guest && e.type === 'closed'), guest)
  assert.deepEqual(errors, [])
  console.log('PASS: two users, explicit credential grant, shared SSH, live output, handover and end')
} finally {
  for (const app of apps) await app.close().catch(() => {})
  for (const s of sockets) {
    if (s.end) s.end()
    s.destroy?.()
  }
  for (const s of [model, ssh, telnet]) s.close()
  const stopped = once(service, 'close')
  if (service.exitCode == null) {
    service.kill()
    await stopped
  }
  await rm(root, { recursive: true, force: true })
}
