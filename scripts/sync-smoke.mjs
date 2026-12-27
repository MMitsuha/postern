import assert from 'node:assert/strict'
import { startSyncFixture } from './sync-fixture.mjs'
import { randomBytes, createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktopLaunch } from './desktop-launch.mjs'
import { _electron as electron } from 'playwright'
import { expect } from 'playwright/test'
import ssh2 from 'ssh2'

const scratch = await mkdtemp(join(tmpdir(), 'postern-sync-smoke-'))
const password = () => randomBytes(24).toString('hex')
const vaultPassphrase = password(), accountPassword = password(), sshPassword = password(), passphrase = password(), davPassword = password()
const profileA = join(scratch, 'device-a'), profileB = join(scratch, 'device-b')
const directory = join(scratch, 'server')
const apps = new Set(), connections = new Set(), clients = new Set()
let service
let publicKey
const serverKey = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 })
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
  const app = await electron.launch(desktopLaunch(env))
  apps.add(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(12_000)
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  await app.evaluate(({ dialog }, { allowTrust, sshFingerprint }) => {
    globalThis.syncSmokeTrustPrompts = 0
    dialog.showMessageBox = async (_window, options) => {
      if (options?.title === '选择同步工作区') return { response: 2, checkboxChecked: false }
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
  const address = page.getByLabel('同步服务器地址', { exact: true })
  await address.fill('http://sync.example')
  assert.ok(await page.getByRole('button', { name: '检查服务器' }).isDisabled())
  await address.fill(endpoint)
  await page.getByRole('button', { name: '检查服务器' }).click()
  await page.getByRole('button', { name: '打开 Web 控制台' }).waitFor()
  await page.getByLabel('用户名', { exact: true }).fill('sync-test')
  await page.getByLabel('账号密码', { exact: true }).fill(accountPassword)
  await page.getByLabel('同步口令', { exact: true }).fill(vaultPassphrase)
  await page.getByRole('button', { name: action === 'register' ? '注册并登录' : '登录同步服务器' }).click()
  await page.getByRole('button', { name: '立即同步' }).waitFor()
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
  service = await startSyncFixture(directory)
  const { endpoint } = service
  await new Promise(resolve => ssh.listen(0, '127.0.0.1', resolve))
  await new Promise(resolve => dav.listen(0, '127.0.0.1', resolve))
  const a = await desktop(profileA, true)
  const publicText = await a.page.evaluate(async ({ port, davPort, sshPassword, passphrase, davPassword }) => {
    const api = window.postern
    await api.createIdentity({ kind: 'key', keyType: 'ecdsa', name: 'Test Key', username: 'key-user', generate: true, passphrase })
    const workspace = await api.createIdentity({ kind: 'password', name: 'Test Password', username: 'password-user', password: sshPassword })
    for (const identity of workspace.identities) {
      await api.saveHost({ id: identity.kind + '-host', name: identity.name, address: '127.0.0.1', port, username: identity.username,
        identityId: identity.id, group: 'tests', note: '', favorite: false })
    }
    await api.saveSnippet({ id: 'pwd', name: 'Working directory', command: 'pwd', group: '' })
    await api.saveTunnel({ id: 'test-tunnel', hostId: 'key-host', name: 'Sync proxy', favorite: true, route: { kind: 'dynamic', localPort: 1080 } })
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
  await a.page.getByText(/上次同步.*版本 1/).waitFor()

  const invitation = await a.page.evaluate(async () => {
    const api = window.postern
    const sessionId = crypto.randomUUID()
    await api.connect({ hostId: 'key-host', sessionId, cols: 80, rows: 24 })
    try {
      const expiry = await api.sendPreview({ sessionId, host: '127.0.0.1', port: 5173, protocol: 'http', minutes: 5 })
      const projects = await api.loadProjects()
      const {workspace} = await api.initialize()
      const host = workspace.hosts.find(h => h.id === 'key-host')
      await api.sendDeviceNote(sessionId, {kind:'file', path:'/srv/source.ts', line:123}, projects.workspaceId)
      await api.saveProjects({...projects, items:[{ id:crypto.randomUUID(), name:'Shared Dev', snippetIds:['pwd'],
        entries:[{hostId:host.id, username:host.username, address:host.address, sshPort:host.port, cwd:'/srv', ports:[]}]
      }]})
      return { expiry, revision: (await api.syncStatus()).revision }
    } finally { await api.disconnect(sessionId) }
  })
  assert.ok(invitation.expiry > Date.now() && invitation.expiry <= Date.now() + 300_000)
  assert.equal(invitation.revision, 1)
  console.log('PASS: a live saved session sends a short preview through the desktop bridge without a vault revision')

  const b = await desktop(profileB, false)
  assert.equal(await b.page.evaluate(async () => (await window.postern.initialize()).workspace.hosts.length), 0)
  await authenticate(b.page, endpoint, 'login')
  const received = await b.page.evaluate(async () => {
    const api = window.postern
    const sessionId = crypto.randomUUID()
    await api.connect({ hostId: 'key-host', sessionId, cols: 80, rows: 24 })
    try {
      const {workspaceId,items} = await api.loadProjects()
      const notes = await api.deviceNotes(sessionId,workspaceId)
      return [items[0].name,items[0].entries[0].cwd,notes[0].path,notes[0].line]
    } finally { await api.disconnect(sessionId) }
  })
  assert.deepEqual(received,['Shared Dev','/srv','/srv/source.ts',123])
  console.log('PASS: a second device reads the encrypted project and matching SSH file position')
  await b.page.getByRole('link', { name: '身份管理', exact: true }).click()
  await b.page.locator('.identity-index').getByRole('button', { name: /Test Key/ }).click()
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
  await b.page.getByRole('heading', { name: renamed, exact: true }).waitFor()
  await b.app.close()
  apps.delete(b.app)
  await a.page.evaluate(() => window.postern.saveSnippet({ id: 'away', name: 'While away', command: 'date', group: '' }))
  const restarted = await desktop(profileB, false)
  const { page } = restarted
  await expect.poll(() => page.evaluate(async () => (await window.postern.initialize()).workspace.snippets.some(snippet => snippet.id === 'away')), { timeout: 12_000 }).toBe(true)
  await connectUsingSavedIdentities(page)
  assert.equal(await restarted.app.evaluate(() => globalThis.syncSmokeTrustPrompts), 0)
  await page.evaluate(() => window.postern.testCloud())
  const recovered = await page.evaluate(async () => (await window.postern.initialize()).workspace)
  assert.equal(recovered.hosts.find(host => host.id === 'key-host').identityId, linkedIdentityId)
  assert.equal(recovered.identities.find(identity => identity.id === linkedIdentityId).name, renamed)
  assert.equal(recovered.snippets[0].command, 'pwd')
  assert.deepEqual(recovered.tunnels, [{ id: 'test-tunnel', hostId: 'key-host', name: 'Sync proxy', favorite: true, route: { kind: 'dynamic', localPort: 1080 } }])
  assert.equal(recovered.settings.keepaliveInterval, 60)
  assert.equal(recovered.settings.uiFontFamily, 'serif')
  assert.equal(recovered.settings.terminalTheme, 'custom')
  assert.deepEqual(recovered.settings.terminalColors, { foreground: '#eeeeee', background: '#223344', cursor: '#dd8822' })
  console.log('PASS: UI identity rename synced with its host binding intact; restarted device verified key and password SSH, host pin and WebDAV credentials')

  await service.stop()
  await Promise.all([a.page.evaluate(async () => {
    const host = (await window.postern.initialize()).workspace.hosts[0]
    await window.postern.saveHost({ ...host, note: 'from A', group: 'operations' }, host)
  }), page.evaluate(async () => {
    const host = (await window.postern.initialize()).workspace.hosts[0]
    await window.postern.saveHost({ ...host, note: 'from B', favorite: true }, host)
  })])
  service = await startSyncFixture(directory, new URL(endpoint).port)
  await Promise.all([a.page, page].map(device => expect.poll(() => device.evaluate(async () => (await window.postern.initialize()).workspace.hosts[0]), { timeout: 12_000 }).toMatchObject({ group: 'operations', favorite: true })))
  const snapshots = await Promise.all([a.page, page].map(p => p.evaluate(async () => (await window.postern.initialize()).workspace)))
  assert.deepEqual(snapshots[0], snapshots[1])
  assert.ok(['from A', 'from B'].includes(snapshots[0].hosts[0].note))
  assert.equal(snapshots[0].hosts[0].group, 'operations')
  assert.equal(snapshots[0].hosts[0].favorite, true)
  await page.evaluate(() => window.postern.deleteSnippet('away'))
  await expect.poll(() => a.page.evaluate(async () => (await window.postern.initialize()).workspace.snippets.some(snippet => snippet.id === 'away')), { timeout: 12_000 }).toBe(false)
  console.log('PASS: two desktop profiles automatically converge after conflicting offline edits and propagate deletions')

  const before = await page.evaluate(() => window.postern.syncStatus())
  const opened = a.app.waitForEvent('window')
  await a.app.evaluate(async ({ BrowserWindow }, endpoint) => {
    const browser = new BrowserWindow({ width: 390, height: 844, useContentSize: true, webPreferences: { partition: 'sync-console-test', sandbox: true } })
    await browser.loadURL(endpoint + '/')
  }, endpoint)
  const web = await opened
  await web.setViewportSize({ width: 390, height: 844 })
  web.setDefaultTimeout(12_000)
  await web.getByLabel('用户名').fill('sync-test')
  await web.getByLabel('账号密码').fill(accountPassword)
  await web.getByRole('button', { name: '登录', exact: true }).click()
  await web.getByRole('heading', { name: '工作区概览' }).waitFor()
  assert.ok(await web.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
  await web.getByText('已开启实时更新', { exact: true }).waitFor()
  await a.page.evaluate(() => window.postern.saveSnippet({ id: 'web-restore', name: 'Restore marker', command: 'pwd', group: '' }))
  await expect.poll(() => page.evaluate(async () => (await window.postern.initialize()).workspace.snippets.some(s => s.id === 'web-restore'))).toBe(true)
  const updated = await page.evaluate(async () => (await window.postern.syncStatus()).revision)
  await web.getByText(`v${updated}`, { exact: true }).waitFor()
  await web.getByRole('link', { name: '版本历史', exact: true }).click()
  await web.getByText('已开启实时更新', { exact: true }).waitFor()
  await service.stop()
  await page.evaluate(async () => {
    const snippet = (await window.postern.initialize()).workspace.snippets.find(item => item.id === 'web-restore')
    await window.postern.saveSnippet({ ...snippet, name: 'Edited marker', command: 'date' }, snippet)
  })
  service = await startSyncFixture(directory, new URL(endpoint).port)
  await web.getByText(`版本 ${updated + 1}`, { exact: true }).waitFor()
  await web.getByRole('listitem').filter({ has: web.getByText(`版本 ${before.revision}`, { exact: true }) }).getByRole('link', { name: '恢复此版本' }).click()
  await web.getByRole('button', { name: '确认恢复' }).click()
  await expect(web.getByRole('status')).toHaveText(/版本已恢复/)
  for (const desktop of [a.page, page]) {
    await expect.poll(() => desktop.evaluate(async () => (await window.postern.initialize()).workspace.snippets.some(s => s.id === 'web-restore'))).toBe(false)
  }
  await web.getByRole('link', { name: '设备与会话' }).click()
  await web.getByRole('listitem').filter({ has: web.getByText(before.deviceName, { exact: true }) }).getByRole('button', { name: '撤销会话' }).click()
  await expect.poll(() => page.evaluate(async () => (await window.postern.syncStatus()).loggedIn)).toBe(false)
  assert.ok(await a.page.evaluate(async () => (await window.postern.syncStatus()).loggedIn))
  console.log('PASS: overview and history followed live desktop edits; web console restored both desktops and revoked only the selected device')

  await restarted.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_window, options) => ({
      response: options?.title === '选择同步工作区' ? 1 : 0, checkboxChecked: false
    })
  })
  await page.evaluate(input => window.postern.syncRegister(input), { endpoint, username: 'separate', password: accountPassword, passphrase: vaultPassphrase })
  await expect.poll(() => page.evaluate(async () => (await window.postern.syncStatus()).revision)).toBe(1)
  const isolated = await page.evaluate(async () => (await window.postern.initialize()).workspace)
  assert.deepEqual(isolated.hosts, [])
  assert.deepEqual(isolated.identities, [])
  assert.deepEqual(isolated.snippets, [])
  assert.deepEqual(isolated.tunnels ?? [], [])
  assert.deepEqual(isolated.cloud, { endpoint: '', username: '', lastBackup: '', hasPassword: false })
  assert.deepEqual(await page.evaluate(() => window.postern.knownHosts()), [])
  await page.getByRole('link', { name: '身份管理', exact: true }).click()
  await page.getByRole('heading', { name: '暂无身份', exact: true }).waitFor()
  assert.equal(await a.page.evaluate(async () => (await window.postern.initialize()).workspace.identities.length), 2)
  console.log('PASS: switching workspaces isolates credentials, settings and trust records without changing the previous account')
} finally {
  await Promise.allSettled([...apps].map(app => app.close()))
  for (const client of clients) client.end()
  for (const connection of connections) connection.destroy()
  ssh.close()
  dav.close()
  await service?.stop()
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
