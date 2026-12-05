import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import ssh2 from 'ssh2'

const scratch = await mkdtemp(join(tmpdir(), 'postern-sync-smoke-'))
const password = () => randomBytes(24).toString('hex')
const accountPassword = password(), sshPassword = password(), passphrase = password(), davPassword = password()
const profileA = join(scratch, 'device-a'), profileB = join(scratch, 'device-b')
const cli = '.cache/sync-server/sync.mjs'
const serviceEnv = { ...process.env, MYSSH_SYNC_DIR: join(scratch, 'server'), MYSSH_SYNC_PORT: '0' }
const apps = new Set(), connections = new Set(), clients = new Set()
let syncProcess, syncClosed
let publicKey
const serverKey = ssh2.utils.generateKeyPairSync('ed25519')
const sshFingerprint = 'SHA256:' + createHash('sha256').update(ssh2.utils.parseKey(serverKey.public).getPublicSSH()).digest('base64').replace(/=+$/, '')
const ssh = new ssh2.Server({ hostKeys: [serverKey.private] }, client => {
  clients.add(client)
  client.on('close', () => clients.delete(client))
  client.on('error', () => {})
  client.on('authentication', ctx => {
    if (ctx.username === 'password-user' && ctx.method === 'password' && ctx.password === sshPassword) return ctx.accept()
    if (ctx.username === 'key-user' && ctx.method === 'publickey' && publicKey?.getPublicSSH().equals(ctx.key.data)) {
      if (!ctx.signature || publicKey.verify(ctx.blob, ctx.signature) === true) return ctx.accept()
    }
    ctx.reject()
  })
  client.on('ready', () => client.on('session', accept => {
    const session = accept()
    session.on('pty', acceptPty => acceptPty())
    session.on('shell', acceptShell => acceptShell().write('connected\r\n'))
  }))
})
const dav = createServer((req, res) => {
  const valid = req.method === 'PROPFIND' && req.headers.authorization === 'Basic ' + Buffer.from('dav:' + davPassword).toString('base64')
  res.writeHead(valid ? 207 : 401).end()
})
dav.on('connection', socket => {
  connections.add(socket)
  socket.once('close', () => connections.delete(socket))
})

async function desktop(profile, allowTrust) {
  await mkdir(profile, { recursive: true })
  const env = { ...process.env, POSTERN_USER_DATA: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const testArgs = process.env.POSTERN_TEST_ARGS?.split(/\s+/).filter(Boolean) ?? []
  const app = await electron.launch({ executablePath: process.platform === 'linux' ? electronPath : undefined, args: [...testArgs, '.'], env })
  apps.add(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(12_000)
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  await app.evaluate(({ dialog }, { allowTrust, sshFingerprint }) => {
    globalThis.syncSmokeTrustPrompts = 0
    dialog.showMessageBox = async (_window, options) => {
      if (options?.title === '首次连接：核对主机指纹') {
        globalThis.syncSmokeTrustPrompts++
        return { response: allowTrust && options.detail.includes(sshFingerprint) ? 1 : 0, checkboxChecked: false }
      }
      return { response: 0, checkboxChecked: false }
    }
  }, { allowTrust, sshFingerprint })
  return { app, page }
}

async function authenticate(page, endpoint, action) {
  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  if (action === 'register') await page.getByRole('button', { name: '注册新账号' }).click()
  await page.getByLabel('同步服务器地址', { exact: true }).fill(endpoint)
  await page.getByText('HTTP 明文传输。', { exact: true }).waitFor()
  await page.getByLabel('用户名', { exact: true }).fill('sync-test')
  await page.getByLabel('账号密码', { exact: true }).fill(accountPassword)
  await page.getByRole('button', { name: action === 'register' ? '注册并登录' : '登录同步服务器' }).click()
  await page.getByRole('button', { name: '立即同步' }).waitFor()
}

async function sync(page, conflict = false) {
  const previous = await page.evaluate(async () => (await window.postern.syncStatus()).lastSynced)
  await page.getByRole('button', { name: '立即同步' }).click()
  await page.waitForFunction(async previous => (await window.postern.syncStatus()).lastSynced !== previous, previous, { timeout: 12_000 })
  await page.getByText(conflict ? /已处理 1 项冲突/ : '本机与服务器的配置已同步。').waitFor()
}

async function connectUsingSavedIdentities(page) {
  await page.evaluate(async () => {
    for (const hostId of ['key-host', 'password-host']) {
      const sessionId = crypto.randomUUID()
      await window.postern.connect({ hostId, sessionId, cols: 80, rows: 24 })
      await window.postern.disconnect(sessionId)
    }
  })
}

try {
  syncProcess = spawn(process.execPath, [cli, 'serve'], { env: serviceEnv, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  syncClosed = once(syncProcess, 'close')
  const endpoint = await new Promise((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => reject(new Error('Sync server startup timed out')), 12_000)
    syncProcess.stdout.on('data', chunk => {
      output += chunk
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/)
      if (url) { clearTimeout(timeout); resolve(url[0]) }
    })
    syncClosed.then(() => { clearTimeout(timeout); reject(new Error('Sync server exited')) }, reject)
  })
  await new Promise(resolve => ssh.listen(0, '127.0.0.1', resolve))
  await new Promise(resolve => dav.listen(0, '127.0.0.1', resolve))
  const a = await desktop(profileA, true)
  const publicText = await a.page.evaluate(async ({ port, davPort, sshPassword, passphrase, davPassword }) => {
    const api = window.postern
    await api.createIdentity({ kind: 'key', name: 'Test Key', username: 'key-user', generate: true, passphrase })
    const workspace = await api.createIdentity({ kind: 'password', name: 'Test Password', username: 'password-user', password: sshPassword })
    for (const identity of workspace.identities) {
      await api.saveHost({ id: identity.kind + '-host', name: identity.name, address: '127.0.0.1', port, username: identity.username,
        identityId: identity.id, group: 'tests', note: '', favorite: false })
    }
    await api.saveSnippet({ id: 'pwd', name: 'Working directory', command: 'pwd', group: '' })
    await api.saveSettings({
      ...workspace.settings, keepaliveInterval: 60, uiFontFamily: 'serif', terminalTheme: 'custom',
      terminalColors: { foreground: '#eeeeee', background: '#223344', cursor: '#dd8822' }
    })
    await api.saveCloud({ endpoint: 'http://127.0.0.1:' + davPort + '/', username: 'dav', password: davPassword })
    return workspace.identities.find(i => i.kind === 'key').publicKey
  }, { port: ssh.address().port, davPort: dav.address().port, sshPassword, passphrase, davPassword })
  publicKey = ssh2.utils.parseKey(publicText)
  await connectUsingSavedIdentities(a.page)
  assert.equal(await a.app.evaluate(() => globalThis.syncSmokeTrustPrompts), 1)
  await authenticate(a.page, endpoint, 'register')
  await sync(a.page)

  const b = await desktop(profileB, false)
  assert.equal(await b.page.evaluate(async () => (await window.postern.initialize()).workspace.hosts.length), 0)
  await authenticate(b.page, endpoint, 'login')
  await sync(b.page)
  const linkedIdentityId = await b.page.evaluate(async () => {
    const { workspace } = await window.postern.initialize()
    const id = workspace.hosts.find(host => host.id === 'key-host').identityId
    if (workspace.identities.find(identity => identity.id === id)?.name !== 'Test Key') throw new Error('Missing initial key binding')
    return id
  })
  const renamed = 'Production test key'
  await a.page.getByRole('link', { name: '身份管理', exact: true }).click()
  await a.page.locator('.identity-index').getByRole('button', { name: /Test Key/ }).click()
  await a.page.getByRole('button', { name: '重命名', exact: true }).click()
  const dialog = a.page.getByRole('dialog', { name: '重命名身份', exact: true })
  const name = dialog.getByLabel('身份名称', { exact: true })
  assert.equal(await name.inputValue(), 'Test Key')
  await name.fill(renamed)
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await a.page.getByRole('heading', { name: renamed, exact: true }).waitFor()
  await a.page.getByRole('link', { name: '偏好设置', exact: true }).click()
  await sync(a.page)
  await sync(b.page)
  await b.page.getByRole('link', { name: '身份管理', exact: true }).click()
  await b.page.locator('.identity-index').getByRole('button', { name: new RegExp(renamed) }).click()
  await b.page.getByRole('heading', { name: renamed, exact: true }).waitFor()
  await b.app.close()
  apps.delete(b.app)
  const restarted = await desktop(profileB, false)
  const { page } = restarted
  await connectUsingSavedIdentities(page)
  assert.equal(await restarted.app.evaluate(() => globalThis.syncSmokeTrustPrompts), 0)
  await page.evaluate(() => window.postern.testCloud())
  const recovered = await page.evaluate(async () => (await window.postern.initialize()).workspace)
  assert.equal(recovered.hosts.find(host => host.id === 'key-host').identityId, linkedIdentityId)
  assert.equal(recovered.identities.find(identity => identity.id === linkedIdentityId).name, renamed)
  assert.equal(recovered.snippets[0].command, 'pwd')
  assert.equal(recovered.settings.keepaliveInterval, 60)
  assert.equal(recovered.settings.uiFontFamily, 'serif')
  assert.equal(recovered.settings.terminalTheme, 'custom')
  assert.deepEqual(recovered.settings.terminalColors, { foreground: '#eeeeee', background: '#223344', cursor: '#dd8822' })
  console.log('PASS: UI identity rename synced with its host binding intact; restarted device verified key and password SSH, host pin and WebDAV credentials')

  // Both callers edit the same row using the same previously acknowledged revision.
  await Promise.all([a.page.evaluate(async () => {
    const host = (await window.postern.initialize()).workspace.hosts[0]
    await window.postern.saveHost({ ...host, note: 'from A', group: 'operations' })
  }), page.evaluate(async () => {
    const host = (await window.postern.initialize()).workspace.hosts[0]
    await window.postern.saveHost({ ...host, note: 'from B', favorite: true })
  })])
  await sync(a.page)
  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  await sync(page, true)
  await sync(a.page)
  const snapshots = await Promise.all([a.page, page].map(p => p.evaluate(async () => (await window.postern.initialize()).workspace)))
  assert.deepEqual(snapshots[0], snapshots[1])
  assert.equal(snapshots[0].hosts[0].note, 'from A')
  assert.equal(snapshots[0].hosts[0].group, 'operations')
  assert.equal(snapshots[0].hosts[0].favorite, true)
  console.log('PASS: two desktop profiles converge after independent and conflicting offline edits')
} finally {
  await Promise.allSettled([...apps].map(app => app.close()))
  for (const client of clients) client.end()
  for (const connection of connections) connection.destroy()
  ssh.close()
  dav.close()
  if (syncProcess && syncProcess.exitCode === null) syncProcess.kill()
  if (syncClosed) await syncClosed
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
