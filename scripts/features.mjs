import { desktopLaunch } from './desktop-launch.mjs'
import { checkRemoteDevelopment } from './remote-development-smoke.mjs'
import { _electron as electron } from 'playwright'
import ssh2 from 'ssh2'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer as createTcpServer, connect as connectTcp } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

import { fixtureHostKey } from './fixture-key.mjs'
const { Server } = ssh2
await mkdir('artifacts', { recursive: true })
const profile = await mkdtemp(resolve('artifacts/features-'))
const logFile = resolve(profile, 'session.log')
const uploadFile = resolve(profile, 'feature-upload.txt')
const uploadTree = resolve(profile, 'feature-tree')
const localFolder = resolve(profile, 'local-files')
const binaryPayload = Buffer.from([0, 255, 128, 32, 13, 10, 0])
const configFile = resolve(profile, 'ssh_config')
const knownHostsFile = resolve(profile, 'known_hosts')
const windowStateFile = resolve(profile, 'window-state.json')
await writeFile(uploadFile, 'feature upload payload')
await mkdir(resolve(uploadTree, 'nested', 'empty'), { recursive: true })
await writeFile(resolve(uploadTree, 'nested', 'bytes.bin'), binaryPayload)
await writeFile(resolve(uploadTree, 'note.txt'), 'directory upload')
await mkdir(localFolder)
await writeFile(resolve(localFolder, 'local-only.txt'), 'authorized local file')
const fileSystem = new Map([['/readme.txt', Buffer.from('feature readme')]])
const directories = new Set(['/'])
const permissions = new Map()
const clients = new Set()
let latestConnection
let terminalInput = ''
let sshPort = 0
let webdavBody = ''
const fingerprintFor = seed => `SHA256:${createHash('sha256').update(Buffer.from(seed)).digest('base64').replace(/=+$/, '')}`

const parent = path => { const index = path.lastIndexOf('/'); return index <= 0 ? '/' : path.slice(0, index) }
const leaf = path => path.slice(path.lastIndexOf('/') + 1)
const exists = path => fileSystem.has(path) || directories.has(path)
const attrs = path => ({
  mode: directories.has(path) ? 0o040000 | (permissions.get(path) ?? 0o755) : 0o100000 | (permissions.get(path) ?? 0o644),
  uid: 1000, gid: 1000, size: fileSystem.get(path)?.length ?? 0, atime: 1700000000, mtime: 1700000000
})

const updateArtifact = Buffer.from('postern update artifact · signed test payload')
const updateKeyPair = generateKeyPairSync('ed25519')
const updatePublicKey = updateKeyPair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
const updateTarget = `${process.platform}-${process.arch}`
const updatePayload = JSON.stringify({
  format: 'postern-update', manifestVersion: 1, version: '1.0.1',
  publishedAt: '2026-11-22T00:00:00.000Z', notes: '更新通道端到端测试。',
  files: { [updateTarget]: { url: 'update-artifact.bin', size: updateArtifact.length, sha256: createHash('sha256').update(updateArtifact).digest('hex') } }
}, null, 2)
const updateSignature = sign(null, Buffer.from(updatePayload), updateKeyPair.privateKey).toString('base64')
const updateServer = createHttpServer((request, response) => {
  if (request.url === '/latest.json') { response.end(updatePayload); return }
  if (request.url === '/latest.json.sig') { response.end(updateSignature); return }
  if (request.url === '/update-artifact.bin') { response.end(updateArtifact); return }
  response.statusCode = 404; response.end()
})
await new Promise(resolve => updateServer.listen(0, '127.0.0.1', resolve))
const updatePort = updateServer.address().port
const updateDirectory = resolve(profile, 'updates')
const webdav = createHttpServer((request, response) => {
  if (request.method === 'PROPFIND') { response.statusCode = 207; response.end(); return }
  if (request.method === 'PUT') {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => { webdavBody = Buffer.concat(chunks).toString(); response.statusCode = 201; response.end() })
    return
  }
  if (request.method === 'GET') {
    if (!webdavBody) { response.statusCode = 404; response.end(); return }
    response.statusCode = 200; response.end(webdavBody); return
  }
  response.statusCode = 405; response.end()
})
await new Promise(resolve => webdav.listen(0, '127.0.0.1', resolve))
const webdavPort = webdav.address().port
const echo = createTcpServer(socket => socket.pipe(socket))
await new Promise(resolve => echo.listen(0, '127.0.0.1', resolve))
const echoPort = echo.address().port
const ssh = new Server({ hostKeys: [fixtureHostKey()] }, client => {
  clients.add(client); client.on('close', () => clients.delete(client)); client.on('error', () => {})
  client.on('authentication', context => {
    if (context.method === 'password' && context.username === 'tester' && context.password === 'feature-secret') { context.accept(); return }
    if (context.method === 'keyboard-interactive' && context.username === 'mfa') {
      context.prompt([{ prompt: 'Password: ', echo: false }, { prompt: 'Verification code: ', echo: true }], answers => {
        if (answers[0] === 'feature-secret' && answers[1] === '123456') context.accept(); else context.reject()
      })
      return
    }
    context.reject()
  })
  client.on('ready', () => {
    latestConnection = client
    client.on('request', (accept, reject, name) => {
      if (name === 'tcpip-forward' || name === 'cancel-tcpip-forward') accept?.()
      else reject?.()
    })
    client.on('session', accept => {
      const session = accept()
      session.on('pty', accept => accept?.())
      session.on('window-change', accept => accept?.())
      session.on('exec', (accept, _reject, { command }) => {
        const channel = accept()
        client.lastSnippet = command
        channel.write('fixture: ' + command)
        channel.exit(0)
        channel.end()
      })
      session.on('shell', accept => {
        client.hasShell = true
        client.typed = ''
        const stream = accept()
        client.terminal=stream
        stream.write('FEATURE_READY\r\n')
        stream.on('data', data => { terminalInput += data.toString(); client.typed += data.toString(); stream.write(client.completeTest?data:`echo:${data.toString()}`) })
      })
      session.on('sftp', accept => {
        const sftp = accept(), handles = new Map(); let sequence = 0
        const makeHandle = state => { const buffer = Buffer.from(String(++sequence)); handles.set(buffer.toString(), state); return buffer }
        sftp.on('OPENDIR', (id, path) => directories.has(path) ? sftp.handle(id, makeHandle({ dir: path, read: false })) : sftp.status(id, 2))
        sftp.on('READDIR', (id, key) => {
          const state = handles.get(key.toString())
          if (!state?.dir) { sftp.status(id, 4); return }
          if (state.read) { sftp.status(id, 1); return }
          state.read = true
          const names = []
          for (const [path, data] of fileSystem) if (parent(path) === state.dir) names.push({ filename: leaf(path), longname: leaf(path), attrs: attrs(path), size: data.length })
          for (const path of directories) if (path !== '/' && parent(path) === state.dir) names.push({ filename: leaf(path), longname: leaf(path), attrs: attrs(path) })
          sftp.name(id, names)
        })
        sftp.on('OPEN', (id, path, flags, options) => {
          if ((flags & 8) || (flags & 32)) {
            if (!directories.has(parent(path))) { sftp.status(id, 2); return }
            if (flags & 32 && exists(path)) { sftp.status(id, 4); return }
            if (!exists(path)) {
              fileSystem.set(path, Buffer.alloc(0))
              if (options.mode !== undefined) permissions.set(path, options.mode & 0o7777)
            }
          }
          if (directories.has(path)) { sftp.status(id, 4); return }
          if (!fileSystem.has(path)) { sftp.status(id, 2); return }
          if (flags & 16) fileSystem.set(path, Buffer.alloc(0))
          sftp.handle(id, makeHandle({ path }))
        })
        sftp.on('WRITE', (id, key, offset, data) => {
          const state = handles.get(key.toString())
          if (!state?.path) { sftp.status(id, 4); return }
          const previous = fileSystem.get(state.path) ?? Buffer.alloc(0), next = Buffer.alloc(Math.max(previous.length, offset + data.length))
          previous.copy(next); data.copy(next, offset); fileSystem.set(state.path, next); sftp.status(id, 0)
        })
        sftp.on('READ', (id, key, offset, length) => {
          const state = handles.get(key.toString()), data = state?.path ? fileSystem.get(state.path) : null
          if (!data) { sftp.status(id, 4); return }
          if (offset >= data.length) sftp.status(id, 1); else sftp.data(id, data.subarray(offset, offset + length))
        })
        const respondAttrs = (id, path) => exists(path) ? sftp.attrs(id, attrs(path)) : sftp.status(id, 2)
        sftp.on('STAT', respondAttrs); sftp.on('LSTAT', respondAttrs)
        sftp.on('FSTAT', (id, key) => { const state = handles.get(key.toString()); if (state?.path) sftp.attrs(id, attrs(state.path)); else sftp.status(id, 4) })
        sftp.on('MKDIR', (id, path, options) => {
          if (!directories.has(parent(path))) sftp.status(id, 2)
          else if (exists(path)) sftp.status(id, 4)
          else {
            directories.add(path)
            if (options.mode !== undefined) permissions.set(path, options.mode & 0o7777)
            sftp.status(id, 0)
          }
        })
        sftp.on('RENAME', (id, from, to) => {
          if (!directories.has(parent(to))) { sftp.status(id, 2); return }
          if (fileSystem.has(from)) { const data = fileSystem.get(from); fileSystem.delete(from); fileSystem.set(to, data) }
          else if (directories.has(from)) {
            for (const path of [...directories]) if (path === from || path.startsWith(`${from}/`)) { directories.delete(path); directories.add(to + path.slice(from.length)) }
            for (const [path, data] of [...fileSystem]) if (path.startsWith(`${from}/`)) { fileSystem.delete(path); fileSystem.set(to + path.slice(from.length), data) }
          } else { sftp.status(id, 2); return }
          permissions.delete(to)
          for (const [path, mode] of [...permissions]) {
            if (path !== from && !path.startsWith(`${from}/`)) continue
            permissions.delete(path)
            permissions.set(to + path.slice(from.length), mode)
          }
          sftp.status(id, 0)
        })
        sftp.on('REMOVE', (id, path) => {
          if (fileSystem.delete(path)) { permissions.delete(path); sftp.status(id, 0) }
          else sftp.status(id, 2)
        })
        sftp.on('RMDIR', (id, path) => {
          const children = [...fileSystem.keys()].some(item => parent(item) === path) || [...directories].some(item => item !== path && parent(item) === path)
          if (!directories.has(path) || path === '/') sftp.status(id, 2)
          else if (children) sftp.status(id, 4)
          else { directories.delete(path); permissions.delete(path); sftp.status(id, 0) }
        })
        sftp.on('SETSTAT', (id, path, changes) => {
          if (!exists(path)) { sftp.status(id, 2); return }
          if (changes.mode !== undefined) permissions.set(path, changes.mode & 0o7777)
          sftp.status(id, 0)
        })
        sftp.on('CLOSE', (id, key) => { handles.delete(key.toString()); sftp.status(id, 0) })
        sftp.on('REALPATH', (id, path) => {
          const filename = path === '.' ? '/' : path
          if (exists(filename)) sftp.name(id, [{ filename, longname: filename, attrs: attrs(filename) }])
          else sftp.status(id, 2)
        })
      })
    })
    client.on('tcpip', (accept, reject, info) => {
      if (info.destIP !== '127.0.0.1' || ![sshPort, echoPort].includes(info.destPort)) { reject(); return }
      const socket = connectTcp(info.destPort, '127.0.0.1', () => {
        const stream = accept(); stream.pipe(socket).pipe(stream)
        stream.on('close', () => socket.destroy()); stream.on('error', () => socket.destroy())
      })
      socket.on('error', () => reject())
    })
  })
})
await new Promise(resolve => ssh.listen(0, '127.0.0.1', resolve))
sshPort = ssh.address().port
const port = sshPort

const env = {
  ...process.env, POSTERN_USER_DATA: profile,
  POSTERN_UPDATE_URL: `http://127.0.0.1:${updatePort}/`,
  POSTERN_UPDATE_PUBLIC_KEY: updatePublicKey,
  POSTERN_UPDATE_DOWNLOAD_DIR: updateDirectory
}
delete env.ELECTRON_RUN_AS_NODE
const launchOptions = desktopLaunch(env)
let app
const errors = []
const launch = async (restoring = false) => {
  app = await electron.launch(launchOptions)
  const page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.setDefaultTimeout(15000)
  if (restoring) await page.locator('.restored-pane:visible').first().waitFor()
  else await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
  return page
}
const until = async (check, timeout = 5000) => { const start = Date.now(); while (!check()) { if (Date.now() - start > timeout) throw new Error('Condition not met'); await new Promise(resolve => setTimeout(resolve, 30)) } }
const freePort = async () => {
  const server = createTcpServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const free = server.address().port; await new Promise(resolve => server.close(resolve)); return free
}
const readAtLeast = (socket, length) => new Promise((resolve, reject) => {
  let buffer = Buffer.alloc(0)
  const onData = chunk => { buffer = Buffer.concat([buffer, chunk]); if (buffer.length >= length) { socket.off('data', onData); resolve(buffer) } }
  socket.on('data', onData); socket.once('error', reject)
})
const echoThrough = async localPort => {
  const socket = connectTcp(localPort, '127.0.0.1')
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  socket.write('tunnel-payload')
  const data = await readAtLeast(socket, 14)
  socket.destroy()
  return data.toString()
}
const socksEcho = async localPort => {
  const socket = connectTcp(localPort, '127.0.0.1')
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  socket.write(Buffer.from([5, 1, 0]))
  await readAtLeast(socket, 2)
  socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, echoPort >> 8, echoPort & 255]))
  await readAtLeast(socket, 10)
  socket.write('socks-payload')
  const data = await readAtLeast(socket, 12)
  socket.destroy()
  return data.toString()
}

try {
  let page = await launch()
  const nav = page.getByRole('navigation', { name: '页面导航' })
  const pageHeader = page.locator('.page-panel:not([hidden]) .page-heading')
  const dialog = () => page.getByRole('dialog')

  async function saveIdentity() {
    await nav.getByRole('link', { name: '身份管理', exact: true }).click()
    await pageHeader.getByRole('button', { name: '新建身份', exact: true }).click()
    let modal = dialog()
    await modal.getByRole('button', { name: '密码', exact: true }).click()
    await modal.getByLabel('身份名称', { exact: true }).fill('Feature identity')
    await modal.getByLabel('默认用户名（可选）', { exact: true }).fill('tester')
    await modal.getByLabel('登录密码', { exact: true }).fill('feature-secret')
    await modal.getByRole('button', { name: '保存身份', exact: true }).click()
    await modal.waitFor({ state: 'hidden' })
  }
  async function addHost({ name, username = 'tester', jumpId = '', startupCommand = '', identity = true }) {
    await nav.getByRole('link', { name: '主机', exact: true }).click()
    await page.getByRole('button', { name: '添加主机', exact: true }).click()
    const modal = dialog()
    await modal.getByLabel('主机名称', { exact: true }).fill(name)
    await modal.getByLabel('主机地址', { exact: true }).fill('127.0.0.1')
    await modal.getByLabel('端口', { exact: true }).fill(String(port))
    await modal.getByLabel('用户名', { exact: true }).fill(username)
    await modal.getByLabel('分组', { exact: true }).fill('Features')
    if (identity) {
      const state = await page.evaluate(() => window.postern.initialize())
      const record = state.workspace.identities.find(item => item.name === 'Feature identity')
      await modal.getByLabel('身份凭据', { exact: true }).selectOption(record.id)
    }
    if (jumpId) await modal.getByLabel('跳板机', { exact: true }).selectOption(jumpId)
    if (startupCommand) await modal.getByLabel('启动命令（可选）', { exact: true }).fill(startupCommand)
    await modal.getByRole('button', { name: '保存主机', exact: true }).click()
    await modal.waitFor({ state: 'hidden' })
  }
  async function connectHost(name) {
    await page.locator('.tree-host').filter({ hasText: name }).getByRole('button', { name: `连接 ${name}`, exact: true }).click()
  }
  async function closeActiveSession() {
    const tab = page.locator('.session-tab.active')
    await tab.getByRole('button', { name: /关闭 .* 会话/ }).click()
    const confirmation = page.getByRole('dialog', { name: '关闭此连接？' })
    if (await confirmation.count()) await confirmation.getByRole('button', { name: '关闭连接', exact: true }).click()
    await tab.waitFor({ state: 'detached' })
  }
  async function activateSession(name) {
    await page.getByRole('tab').filter({ hasText: name }).click()
    await page.locator('.terminal-pane:not([hidden]) .connection-crumb').getByText('已连接', { exact: true }).waitFor()
  }

  const localShell = process.platform === 'win32' ? '命令提示符' : 'sh'
  await page.getByRole('button', { name: '选择本地 Shell', exact: true }).click()
  await page.getByRole('menuitem', { name: new RegExp('^' + localShell + '($|（默认）)') }).click()
  const localPane = page.locator('.terminal-pane:visible')
  await localPane.getByText('运行中', { exact: true }).waitFor()
  async function chooseTerminalAction(name) {
    await page.locator('.terminal-cell.is-active').getByRole('button', { name: '更多终端操作' }).click()
    await page.getByRole('menu', { name: '终端操作' }).getByRole('menuitem', { name, exact: true }).click()
  }
  await page.getByRole('button', { name: '更多终端操作' }).click()
  await page.getByRole('menu', { name: '终端操作' }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '广播输入' }).count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await localPane.getByRole('button', { name: '浏览远程文件' }).count(), 0)
  const localInput = localPane.locator('.xterm-helper-textarea')
  await localInput.focus()
  await page.keyboard.type(process.platform === 'win32' ? 'echo POSTERN_%PROCESSOR_ARCHITECTURE%' : "printf 'POSTERN_%s\\n' LOCAL_OK")
  await page.keyboard.press('Enter')
  await localPane.locator('.xterm-rows').getByText(/POSTERN_(LOCAL_OK|AMD64|ARM64|x86)/i).first().waitFor()
  await page.screenshot({ path: 'artifacts/features-local.png', scale: 'css', animations: 'disabled' })
  await page.keyboard.type('exit')
  await page.keyboard.press('Enter')
  await localPane.getByRole('button', { name: '重新启动', exact: true }).click()
  await localPane.getByText('运行中', { exact: true }).waitFor()
  await closeActiveSession()
  assert.equal(clients.size, 0)
  console.log('PASS: local PTY runs a real shell, receives input, exits and restarts without SSH')

  const quick = page.getByRole('dialog', { name: '快速连接' })
  const quickAddress = quick.getByLabel('连接地址', { exact: true })
  await page.getByRole('button', { name: '快速连接', exact: true }).click()
  await quickAddress.fill(`tester@127.0.0.1:${port}`)
  await quick.getByLabel('本次连接密码').fill('feature-secret')
  assert.equal(await quick.getByLabel('用户名').inputValue(), 'tester')
  assert.equal(await quick.getByLabel('端口').inputValue(), String(port))
  await quick.getByRole('button', { name: '连接', exact: true }).click()
  await activateSession(`127.0.0.1:${port}`)
  latestConnection.end()
  await page.getByRole('button', { name: '重新连接', exact: true }).click()
  const retryPassword = dialog().getByLabel('本次连接密码')
  assert.equal(await retryPassword.inputValue(), '')
  await retryPassword.fill('feature-secret')
  await retryPassword.press('Enter')
  await activateSession(`127.0.0.1:${port}`)
  await closeActiveSession()
  const afterQuick = await page.evaluate(async () => (await window.postern.initialize()).workspace)
  assert.equal(afterQuick.hosts.length, 0)
  assert.equal(afterQuick.identities.length, 0)
  console.log('PASS: temporary SSH connection reconnects with fresh credentials and leaves no saved host')

  await saveIdentity()
  console.log('PASS: feature identity saved')

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T')
  await quickAddress.fill(`ssh -p ${port} 127.0.0.1`)
  assert.equal(await quick.getByLabel('端口').inputValue(), String(port))
  await quick.getByLabel('身份凭据').selectOption({ index: 1 })
  assert.equal(await quick.getByLabel('用户名').inputValue(), 'tester')
  assert.equal(await quick.getByLabel('本次连接密码').count(), 0)
  await page.screenshot({ path: 'artifacts/features-quick.png', scale: 'css', animations: 'disabled' })
  await quick.getByRole('button', { name: '连接', exact: true }).click()
  await activateSession(`127.0.0.1:${port}`)
  await closeActiveSession()
  assert.equal(await page.evaluate(async () => (await window.postern.initialize()).workspace.hosts.length), 0)
  console.log('PASS: quick connect accelerator and saved identity work without adding a host')

  await addHost({ name: 'Jump host' })
  let state = await page.evaluate(() => window.postern.initialize())
  const identity = state.workspace.identities.find(item => item.name === 'Feature identity')
  const jump = state.workspace.hosts.find(item => item.name === 'Jump host')
  await page.locator('.tree-host').filter({ hasText: 'Jump host' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '仅连接 SFTP', exact: true }).click()
  await page.getByRole('button', { name: 'readme.txt', exact: true }).waitFor()
  assert.ok(latestConnection && !latestConnection.hasShell)
  await closeActiveSession()
  console.log('PASS: standalone SFTP opens without a shell')
  await connectHost('Jump host')
  await activateSession('Jump host')
  directories.add('/src')
  fileSystem.set('/src/app.ts', Buffer.from('first\nabcde\nlast'))
  await checkRemoteDevelopment({ app, page, client: latestConnection, echoPort, echoThrough, until, fileSystem })
  assert.ok(![...directories, ...fileSystem.keys()].some(path => path.startsWith('/src/.postern-trash/')))
  directories.delete('/src/.postern-trash')
  permissions.delete('/src/.postern-trash')
  directories.delete('/src')
  fileSystem.delete('/src/app.ts')
  await closeActiveSession()
  await until(() => clients.size === 0)
  await addHost({ name: 'Target host', jumpId: jump.id, startupCommand: 'echo started' })
  state = await page.evaluate(() => window.postern.initialize())
  const target = state.workspace.hosts.find(item => item.name === 'Target host')
  assert.equal(target.proxyJumpId, jump.id)
  assert.equal(target.startupCommand, 'echo started')
  await connectHost('Target host')
  await activateSession('Target host')
  await until(() => terminalInput.includes('echo started'))
  assert.ok(clients.size >= 2, 'The jump and target transports are both open')
  await page.screenshot({ path: 'artifacts/features-jump.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: host form advanced fields persist and a jump-host session connects')
  const live=[...clients].find(c=>c.hasShell&&c.typed.includes('echo started'))
  live.completeTest=true
  live.terminal.write('\r\n\x1b]7;file://test/srv/app\x07\x1b]133;A\x07demo$ \x1b]133;B\x07')
  await page.locator('.terminal-pane:visible .shell-info').getByText('/srv/app').waitFor()
  await page.locator('.terminal-pane:visible .xterm-helper-textarea').focus()
  await page.keyboard.type('cat /rea',{delay:30})
  await page.getByRole('option',{name:'cat /readme.txt',exact:true}).waitFor()
  await page.keyboard.press('Tab')
  await until(()=>live.typed.includes('cat /readme.txt'))
  assert.ok(!live.typed.includes('cat /readme.txt\r'))
  live.completeTest=false
  live.terminal.write('\r\n\x1b]133;C\x07\x1b]133;D;1\x07')
  await page.locator('.terminal-pane:visible .shell-info').getByText(/退出码 1/).waitFor()
  console.log('PASS: remote OSC directory, SFTP path suggestion through jump and command exit status')

  await addHost({ name: 'MFA host', username: 'mfa', identity: false })
  await connectHost('MFA host')
  let modal = page.getByRole('dialog', { name: '连接 MFA host' })
  await modal.getByLabel('本次连接密码', { exact: true }).fill('feature-secret')
  await modal.getByRole('button', { name: '连接主机', exact: true }).click()
  modal = page.getByRole('dialog', { name: '服务器身份验证' })
  await modal.waitFor()
  assert.equal(await modal.locator('input').count(), 2)
  await page.screenshot({ path: 'artifacts/features-mfa.png', scale: 'css', animations: 'disabled' })
  await modal.locator('input').nth(0).fill('feature-secret')
  await modal.locator('input').nth(1).fill('123456')
  await modal.getByRole('button', { name: '提交验证', exact: true }).click()
  await page.locator('.terminal-pane:not([hidden]) .connection-crumb').getByText('已连接', { exact: true }).waitFor()
  const mfaConnection = latestConnection

  await connectHost('Jump host')
  await activateSession('Jump host')
  const previousTerminal = await page.locator('.terminal-pane:not([hidden]) .xterm').elementHandle()
  latestConnection.end()
  await page.getByRole('button', { name: '重新连接', exact: true }).click()
  await activateSession('Jump host')
  assert.ok(await previousTerminal.evaluate(node => node.isConnected))
  console.log('PASS: reconnect reuses the same xterm instance')
  const shellClients = [...clients].filter(client => client.hasShell)
  assert.equal(shellClients.length, 3)
  await nav.getByRole('link', { name: '命令片段', exact: true }).click()
  await pageHeader.getByRole('button', { name: '新建片段', exact: true }).click()
  await dialog().getByLabel('名称', { exact: true }).fill('Directory check')
  await dialog().getByLabel('命令', { exact: true }).fill('pwd')
  await dialog().getByRole('button', { name: '保存片段' }).click()
  await page.getByRole('button', { name: '批量执行' }).click()
  await dialog().getByText('Jump host', { exact: true }).click()
  await dialog().getByText('Target host', { exact: true }).click()
  await dialog().getByRole('button', { name: '核对目标' }).click()
  assert.equal(shellClients.filter(c => c.lastSnippet).length, 0)
  await page.screenshot({ path: 'artifacts/features-batch.png', scale: 'css', animations: 'disabled' })
  await dialog().getByRole('button', { name: '执行到 2 个终端' }).click()
  await dialog().getByRole('button', { name: '完成', exact: true }).click()
  assert.equal(shellClients.filter(c => c.lastSnippet === 'pwd').length, 2)
  assert.equal(mfaConnection.lastSnippet, undefined)
  await activateSession('Jump host')
  await chooseTerminalAction('广播输入')
  await dialog().getByText('Target host', { exact: true }).click()
  await dialog().getByRole('button', { name: '开启广播' }).click()
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  await page.locator('.broadcast-bar').waitFor()
  const activeTabLabel = page.locator('.session-tab.active')
  await activeTabLabel.press('F2')
  await page.getByLabel('标签名称', { exact: true }).fill('构建')
  await page.getByLabel('标签名称', { exact: true }).press('Enter')
  await page.locator('.broadcast-bar').getByText(/构建 · Jump host/).waitFor()
  await activeTabLabel.press('F2')
  await page.getByLabel('标签名称', { exact: true }).fill('')
  await page.getByLabel('标签名称', { exact: true }).press('Enter')
  const broadcastInput = page.locator('.terminal-pane:not([hidden]) .xterm-helper-textarea')
  await broadcastInput.focus()
  await page.keyboard.type('group-check')
  await page.keyboard.press('Enter')
  await until(() => shellClients.filter(c => c.typed.includes('group-check\r')).length === 2)
  assert.equal(mfaConnection.typed.includes('group-check'), false)
  const simulatePaste = text => broadcastInput.evaluate((element, value) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } })
    element.dispatchEvent(event)
  }, text)
  await simulatePaste('discarded-text')
  await dialog().getByRole('button', { name: '取消' }).click()
  await dialog().waitFor({ state: 'detached' })
  assert.equal(shellClients.some(c => c.typed.includes('discarded-text')), false)
  await simulatePaste('approved-text')
  await dialog().getByRole('button', { name: '粘贴', exact: true }).click()
  await dialog().waitFor({ state: 'detached' })
  await until(() => shellClients.filter(c => c.typed.includes('approved-text')).length === 2)
  assert.ok(shellClients.every(c => c.typed.split('approved-text').length <= 2))
  assert.equal(mfaConnection.typed.includes('approved-text'), false)
  await page.screenshot({ path: 'artifacts/features-broadcast.png', scale: 'css', animations: 'disabled' })
  await activateSession('MFA host')
  await page.locator('.broadcast-bar').waitFor({ state: 'detached' })
  await page.getByText('输入广播已停止', { exact: true }).waitFor()
  await activateSession('Jump host')
  await broadcastInput.focus()
  await page.keyboard.type('single-check')
  await until(() => latestConnection.typed.includes('single-check'))
  assert.equal(shellClients.filter(c => c.typed.includes('single-check')).length, 1)
  await page.locator('.toast').waitFor({ state: 'detached' })
  console.log('PASS: batch and broadcast reached exactly two selected terminals, leaving the group stopped broadcast')
  const sessionTab = name => page.getByRole('tab').filter({ hasText: name })
  async function openSessionMenu(tab) {
    // Reveal clipped tabs before the right-click. A pending tab strip scroll dismisses the menu.
    await tab.evaluate(element => element.scrollIntoView({ block: 'nearest', inline: 'center' }))
    await tab.click({ button: 'right' })
  }
  const jumpSession = await sessionTab('Jump host').getAttribute('data-motion-key')
  const mfaSession = await sessionTab('MFA host').getAttribute('data-motion-key')
  const targetSession = await sessionTab('Target host').getAttribute('data-motion-key')
  const picker = page.getByRole('dialog', { name: '选择分屏会话', exact: true })
  const firstPane = picker.getByRole('combobox', { name: '窗格 1', exact: true })
  const secondPane = picker.getByRole('combobox', { name: '窗格 2', exact: true })
  const startSplit = picker.getByRole('button', { name: '开始分屏', exact: true })

  await openSessionMenu(sessionTab('MFA host'))
  await page.getByRole('menuitem', { name: '在分屏中打开', exact: true }).click()
  assert.equal(await firstPane.inputValue(), jumpSession)
  assert.equal(await secondPane.inputValue(), mfaSession)
  await picker.getByRole('button', { name: '取消', exact: true }).click()
  await picker.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.terminals.split').count(), 0)
  assert.equal(await sessionTab('Jump host').getAttribute('aria-selected'), 'true')

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.focus()
    const modifiers = [process.platform === 'darwin' ? 'meta' : 'control', 'shift']
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'D', modifiers })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'D', modifiers })
  })
  await picker.waitFor()
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P')
  const splitCommand = page.getByRole('dialog', { name: '命令面板' }).getByLabel('搜索命令', { exact: true })
  await splitCommand.fill('分屏显示')
  await splitCommand.press('Enter')
  await picker.waitFor()
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  assert.equal(await page.locator('dialog[open]').count(), 0)

  await page.getByRole('button', { name: '分屏显示', exact: true }).click()
  assert.equal(await firstPane.inputValue(), jumpSession)
  assert.equal(await secondPane.inputValue(), '')
  assert.equal(await startSplit.isDisabled(), true)
  await firstPane.selectOption(mfaSession)
  await secondPane.selectOption(targetSession)
  assert.equal(await page.locator('.terminal-pane:not([hidden])').count(), 1)
  await page.screenshot({ path: 'artifacts/split-session-picker.png', scale: 'css', animations: 'disabled' })
  await startSplit.click()
  await picker.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane:not([hidden])').length === 2)
  const visiblePanes = await page.locator('.terminals.split .terminal-pane:not([hidden])').evaluateAll(elements =>
    elements.sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order)).map(element => element.getAttribute('aria-label'))
  )
  assert.deepEqual(visiblePanes, ['MFA host 终端', 'Target host 终端'])
  await page.locator('section[aria-label="Target host 终端"]').click()
  await page.waitForFunction(() => document.querySelector('.session-tab.active')?.textContent.includes('Target host'))
  await page.screenshot({ path: 'artifacts/features-split.png', scale: 'css', animations: 'disabled' })
  await page.locator('.statusbar-split button').click()
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane:not([hidden])').length === 1)
  console.log('PASS: split picker cancels context-menu choices and opens two selected live sessions in order')

  const panes = page.locator('.terminal-pane:not([hidden])')
  const tabs = page.locator('.session-tab')
  const openSessions = await tabs.count()
  const initialClients = new Set(clients)
  const terminalEdge = { left: [0.08, 0.5], right: [0.92, 0.5], top: [0.5, 0.08], bottom: [0.5, 0.92] }

  async function dragTab(name, target, edge, capture = false) {
    const source = sessionTab(name)
    // Wait for a stable, hit-testable tab after the previous split collapses.
    await source.hover()
    await source.evaluate(tab => Promise.all(tab.getAnimations().map(a => a.finished.catch(() => {}))))
    const tab = await source.boundingBox()
    const pane = await target.boundingBox()
    assert.ok(tab && pane, 'The dragged tab and destination pane should be visible')
    const [x, y] = edge ? terminalEdge[edge] : [0.5, 0.5]
    const destinationX = pane.x + pane.width * x, destinationY = pane.y + pane.height * y
    const startX = tab.x + tab.width / 2, startY = tab.y + tab.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    try {
      // Begin the gesture inside the tab before crossing into another pane.
      await page.mouse.move(startX + Math.min(24, tab.width / 3), startY, { steps: 6 })
      await source.and(page.locator('.session-tab.dragging')).waitFor({ state: 'attached' })
      await page.mouse.move(destinationX, destinationY, { steps: 12 })
      await page.mouse.move(destinationX + 1, destinationY)
      if (edge) await target.locator(`.split-drop-preview[data-edge="${edge}"]`).waitFor()
      if (capture) await page.screenshot({ path: 'artifacts/drag-split-preview.png', scale: 'css', animations: 'disabled' })
    } finally {
      await page.mouse.up()
    }
  }

  for (const edge of ['left', 'right', 'top', 'bottom']) {
    await activateSession('Target host')
    await dragTab('Jump host', panes, edge, edge === 'right')
    const horizontal = edge === 'left' || edge === 'right'
    await page.locator(`.terminals.split[data-direction="${horizontal ? 'columns' : 'rows'}"]`).waitFor()
    const jumpPane = await page.getByRole('region', { name: 'Jump host 终端', exact: true }).boundingBox()
    const targetPane = await page.getByRole('region', { name: 'Target host 终端', exact: true }).boundingBox()
    assert.equal(await panes.count(), 2)
    assert.ok(jumpPane && targetPane)
    const position = horizontal ? 'x' : 'y'
    assert.equal(jumpPane[position] < targetPane[position], edge === 'left' || edge === 'top')
    assert.equal(await tabs.count(), openSessions)
    assert.equal(clients.size, initialClients.size)
    assert.ok([...initialClients].every(client => clients.has(client)), 'Rearranging panes must reuse their SSH connections')
    await page.locator('.statusbar-split button').click()
  }

  const beforeReorder = await tabs.evaluateAll(elements => elements.map(el => el.dataset.motionKey))
  await dragTab('Jump host', sessionTab('Target host'))
  await page.waitForFunction(id => document.querySelector('.session-tab')?.dataset.motionKey === id, jumpSession)
  const afterReorder = await tabs.evaluateAll(elements => elements.map(el => el.dataset.motionKey))
  assert.deepEqual(afterReorder, [jumpSession, ...beforeReorder.filter(id => id !== jumpSession)])
  assert.equal(await panes.count(), 1)

  await activateSession('Jump host')
  await dragTab('Jump host', panes, 'bottom')
  await page.locator('.terminals.split[data-direction="rows"]').waitFor()
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.terminal-pane:not([hidden]) .connection-crumb [role="status"]'))
    .filter(status => status.textContent === '已连接').length === 2)
  assert.equal(await sessionTab('Jump host').count(), 2)
  assert.equal(await tabs.count(), openSessions + 1)
  assert.deepEqual(await panes.evaluateAll(elements => elements.map(el => el.getAttribute('aria-label'))), ['Jump host 终端', 'Jump host 终端'])
  assert.equal(clients.size, initialClients.size + 1)
  assert.ok([...initialClients].every(client => clients.has(client)))
  await page.locator('.statusbar-split button').click()
  const duplicateTab = sessionTab('Jump host').and(page.locator(`.session-tab:not([data-motion-key="${jumpSession}"])`))
  await duplicateTab.click()
  await closeActiveSession()

  await activateSession('MFA host')
  await dragTab('MFA host', panes, 'right')
  const duplicatePassword = dialog().filter({ has: page.locator('input[type="password"]') })
  await duplicatePassword.getByRole('button', { name: '取消', exact: true }).click()
  await duplicatePassword.waitFor({ state: 'detached' })
  assert.equal(await tabs.count(), openSessions)
  assert.equal(await panes.count(), 1)
  assert.equal(await sessionTab('MFA host').getAttribute('aria-selected'), 'true')
  assert.equal(await page.locator('.terminals.split').count(), 0)
  console.log('PASS: dropping tabs on four edges positions live panes, reorders tabs and duplicates a session only after credentials are available')
  await activateSession('MFA host')
  const originalPane = await page.locator('.terminal-pane:not([hidden]) .xterm').elementHandle()
  mfaConnection.end()
  await page.getByRole('button', { name: '重新连接', exact: true }).click()
  await page.getByRole('dialog', { name: '连接 MFA host' }).getByRole('button', { name: '取消' }).click()
  assert.ok(await originalPane.evaluate(node => node.isConnected))
  console.log('PASS: MFA connection and cancelled password retry preserve the terminal')

  await closeActiveSession()
  await activateSession('Target host')
  const tabCount = await page.locator('.session-tab').count()
  await page.locator('.terminal-pane:not([hidden]) .xterm-helper-textarea').press('Control+W')
  await page.locator('.terminal-pane:not([hidden]) .xterm-helper-textarea').press('Control+C')
  await page.waitForTimeout(150)
  assert.equal(await page.locator('.session-tab').count(), tabCount, 'Shell control keys must not close sessions')
  console.log('PASS: terminal control keys are not stolen by application accelerators')

  await activateSession('Target host')
  console.log('SFTP step: session active')
  const sftpSession = new URL(page.url()).hash.replace('#/sessions/', '')
  const pickFileOrFolder = path => app.evaluate(({ dialog: system }, file) => {
    system.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, path)
  await nav.getByRole('link', { name: 'SFTP 文件', exact: true }).click()
  const remoteFiles = page.getByRole('region', { name: '远程文件', exact: true })
  const localFiles = page.getByRole('region', { name: '本地文件', exact: true })
  console.log('SFTP step: page opened')
  await remoteFiles.getByRole('button', { name: 'readme.txt', exact: true }).waitFor()
  console.log('SFTP step: root listed')
  await remoteFiles.locator('tr').filter({ hasText: 'readme.txt' }).getByText('-0644', { exact: true }).filter({ visible: true }).waitFor()
  console.log('SFTP step: mode shown')
  await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
  modal = dialog()
  await modal.getByLabel('文件夹名称', { exact: true }).fill('ops')
  await modal.getByRole('button', { name: '创建', exact: true }).click()
  const opsRow = remoteFiles.locator('tr').filter({ hasText: 'ops' })
  await opsRow.waitFor()
  console.log('SFTP step: folder created')
  await opsRow.getByText('d0755', { exact: true }).filter({ visible: true }).waitFor()
  await page.getByRole('button', { name: 'ops', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程目录路径"]').value === '/ops')
  console.log('SFTP step: entered folder')
  await pickFileOrFolder(uploadFile)
  await page.getByRole('button', { name: '上传文件', exact: true }).click()
  await page.getByText('feature-upload.txt 已上传', { exact: true }).waitFor()
  console.log('SFTP step: uploaded')
  await page.getByRole('button', { name: 'feature-upload.txt', exact: true }).waitFor()
  console.log('SFTP step: uploaded file listed')
  await page.getByLabel('选择 feature-upload.txt', { exact: true }).check()
  await page.getByRole('button', { name: '重命名', exact: true }).click()
  modal = dialog()
  await modal.getByLabel('新名称', { exact: true }).fill('renamed.txt')
  await modal.getByRole('button', { name: '重命名', exact: true }).click()
  await page.getByRole('button', { name: 'renamed.txt', exact: true }).waitFor()
  console.log('SFTP step: renamed')
  const selectRenamed = remoteFiles.getByLabel('选择 renamed.txt', { exact: true })
  await selectRenamed.check()
  await page.getByRole('button', { name: '修改权限', exact: true }).click()
  modal = page.getByRole('dialog', { name: '修改权限' })
  await modal.getByLabel('八进制权限', { exact: true }).fill('640')
  assert.equal(await modal.getByLabel('所属组读').isChecked(), true)
  assert.equal(await modal.getByLabel('其他用户读').isChecked(), false)
  await modal.getByRole('button', { name: '应用', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await remoteFiles.locator('tr').filter({ hasText: 'renamed.txt' }).getByText('-0640', { exact: true }).filter({ visible: true }).waitFor()
  assert.equal(attrs('/ops/renamed.txt').mode, 0o100640)

  await selectRenamed.check()
  await page.getByRole('button', { name: '编辑文本', exact: true }).click()
  modal = page.getByRole('dialog', { name: '编辑文本' })
  const editor = modal.getByLabel('远程文件内容', { exact: true })
  assert.equal(await editor.inputValue(), 'feature upload payload')
  const edited = '已更新\nline two\n'
  await app.evaluate(({shell})=>{shell.openPath=async file=>{globalThis.posternDraftPath=file;return ''}})
  await modal.getByRole('button',{name:'外部编辑',exact:true}).click()
  await modal.getByRole('button',{name:'读回修改',exact:true}).waitFor()
  const tempDraft=await app.evaluate(()=>globalThis.posternDraftPath)
  assert.equal(await readFile(tempDraft,'utf8'),'feature upload payload')
  await writeFile(tempDraft,edited)
  await modal.getByText(/已检测到外部编辑器保存/).waitFor()
  await modal.locator('.sftp-diff .addition').filter({hasText:'line two'}).waitFor()
  assert.equal(fileSystem.get('/ops/renamed.txt').toString(),'feature upload payload')
  await modal.getByRole('button',{name:'读回修改',exact:true}).click()
  await modal.getByRole('button',{name:'外部编辑',exact:true}).waitFor()
  assert.equal(await editor.inputValue(),edited)
  await modal.getByRole('button', { name: '保存', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await remoteFiles.getByRole('button', { name: '插入路径', exact: true, disabled: false }).waitFor()
  assert.equal(await selectRenamed.isChecked(), true, 'Saving a file keeps it selected for the next terminal action')
  assert.equal(fileSystem.get('/ops/renamed.txt').toString(), edited)
  assert.equal(attrs('/ops/renamed.txt').mode, 0o100640)
  assert.equal([...fileSystem.keys()].some(path => path.startsWith('/ops/.postern-')), false)
  console.log('PASS: remote chmod and UTF-8 text editing preserve mode through file replacement')

  await selectRenamed.check()
  await page.getByRole('button', { name: '编辑文本', exact: true }).click()
  assert.equal(await editor.inputValue(), edited)
  await editor.fill('stale draft')
  fileSystem.set('/ops/renamed.txt', Buffer.from('changed elsewhere'))
  await modal.getByRole('button', { name: '保存', exact: true }).click()
  await modal.getByRole('alert').filter({ hasText: '远程文件已被修改' }).waitFor()
  assert.equal(fileSystem.get('/ops/renamed.txt').toString(), 'changed elsewhere')
  assert.equal(await editor.inputValue(), 'stale draft')
  await modal.getByRole('button',{name:'比较远端'}).click()
  await modal.locator('.sftp-diff .addition').filter({hasText:'stale draft'}).waitFor()
  await modal.locator('.sftp-diff .removal').waitFor()
  assert.equal(await editor.inputValue(),'stale draft')
  await modal.getByRole('button', { name: '取消', exact: true }).click()
  await modal.getByRole('button', { name: '放弃更改', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  console.log('PASS: stale editor save preserves the newer remote file and the unsaved draft')

  await selectRenamed.check()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  modal = page.getByRole('dialog', { name: '删除所选项目？' })
  await modal.getByRole('button', { name: '永久删除', exact: true }).click()
  await page.getByRole('button', { name: 'renamed.txt', exact: true }).waitFor({ state: 'detached' })

  await pickFileOrFolder(uploadTree)
  await page.getByRole('button', { name: '上传文件夹', exact: true }).click()
  await remoteFiles.getByRole('button', { name: 'feature-tree', exact: true }).waitFor()
  assert.equal(fileSystem.get('/ops/feature-tree/note.txt').toString(), 'directory upload')
  assert.deepEqual(fileSystem.get('/ops/feature-tree/nested/bytes.bin'), binaryPayload)
  assert.ok(directories.has('/ops/feature-tree/nested/empty'))

  const grant = await page.evaluate(id => window.postern.chooseLocalFolder(id), sftpSession)
  assert.equal(grant.path, '')
  const listGranted = path => page.evaluate(({ id, rootId, path }) =>
    window.postern.listLocalFiles(id, { rootId, path }), { id: sftpSession, rootId: grant.rootId, path })
  assert.deepEqual((await listGranted('nested')).files.map(item => item.name).sort(), ['bytes.bin', 'empty'])
  await assert.rejects(listGranted('..'))
  await pickFileOrFolder(localFolder)
  await localFiles.getByRole('button', { name: '选择本地文件夹', exact: true }).click()
  await localFiles.getByRole('button', { name: 'local-only.txt', exact: true }).waitFor()
  await assert.rejects(listGranted('nested'), /重新选择本地文件夹/)
  const directoryMenu = async name => {
    await page.getByRole('button', { name: '目录工具', exact: true }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  await directoryMenu('配对当前目录')
  await page.locator('.directory-linked').waitFor()
  await directoryMenu('比较目录与增量传输')
  const comparison = page.getByRole('dialog')
  await comparison.getByLabel('校验同大小文件的内容').check()
  await comparison.getByRole('button', { name: '开始比较' }).click()
  assert.equal(await comparison.getByRole('checkbox', { name: '选择 local-only.txt' }).isChecked(), true)
  assert.equal(fileSystem.has('/ops/local-only.txt'), false)
  await comparison.getByRole('button', { name: '关闭对话框' }).click()
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  await directoryMenu('解除目录配对')
  await page.locator('.directory-linked').waitFor({ state: 'detached' })
  console.log('PASS: verified directory review stays read-only before confirmation')
  await localFiles.getByRole('button', { name: '上传 local-only.txt', exact: true }).click()
  await remoteFiles.getByRole('button', { name: 'local-only.txt', exact: true }).waitFor()
  assert.equal(fileSystem.get('/ops/local-only.txt').toString(), 'authorized local file')
  console.log('PASS: local file picker scopes access, revokes old grants and supports pane uploads')

  await remoteFiles.getByRole('button', { name: '下载 feature-tree', exact: true }).click()
  await localFiles.getByRole('button', { name: 'feature-tree', exact: true }).waitFor()
  const downloadedTree = resolve(localFolder, 'feature-tree')
  assert.equal(await readFile(resolve(downloadedTree, 'note.txt'), 'utf8'), 'directory upload')
  assert.deepEqual(await readFile(resolve(downloadedTree, 'nested', 'bytes.bin')), binaryPayload)
  assert.deepEqual(await readdir(resolve(downloadedTree, 'nested', 'empty')), [])
  console.log('PASS: recursive SFTP upload and download preserve binary data and empty directories')

  await page.getByRole('button', { name: '上级目录', exact: true }).click()
  await page.getByLabel('远程目录路径', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程目录路径"]').value === '/')
  console.log('SFTP step: back at root')
  await page.getByLabel('选择 ops', { exact: true }).check()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  modal = page.getByRole('dialog', { name: '删除所选项目？' })
  await modal.getByRole('button', { name: '永久删除', exact: true }).click()
  await page.getByRole('button', { name: 'ops', exact: true }).waitFor({ state: 'detached' })
  assert.deepEqual([...directories], ['/'])
  assert.deepEqual([...fileSystem.keys()], ['/readme.txt'])
  console.log('SFTP step: folder deleted')
  await page.screenshot({ path: 'artifacts/features-sftp.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: create, upload into, rename and recursively remove SFTP entries')

  await nav.getByRole('link', { name: '端口转发', exact: true }).click()
  console.log('Tunnel step: page open')
  const localPort = await freePort()
  await page.getByRole('button', { name: '新建隧道', exact: true }).click()
  modal = dialog()
  await modal.getByLabel('隧道名称').fill('Local echo')
  await modal.getByLabel('本机监听端口', { exact: true }).fill(String(localPort))
  await modal.getByLabel('目标端口', { exact: true }).fill(String(echoPort))
  await modal.getByRole('button', { name: '建立隧道', exact: true }).click()
  let row = page.locator('.forward-row').filter({ hasText: `127.0.0.1:${localPort}` })
  await row.getByRole('button', { name: '停止' }).waitFor()
  console.log('Tunnel step: local created')
  assert.equal(await echoThrough(localPort), 'tunnel-payload')
  await row.getByRole('button', { name: '加入收藏' }).click()
  await row.getByRole('button', { name: '取消收藏' }).waitFor()
  await row.getByRole('button', { name: '重新启动' }).click()
  await row.getByText('运行中', { exact: true }).waitFor()
  assert.equal(await echoThrough(localPort), 'tunnel-payload')
  await row.getByRole('button', { name: '停止', exact: true }).click()
  await row.getByRole('button', { name: '启动', exact: true }).waitFor()

  const socksPort = await freePort()
  await page.getByRole('button', { name: '新建隧道', exact: true }).click()
  modal = dialog()
  await modal.getByRole('button', { name: '动态 SOCKS5', exact: true }).click()
  await modal.getByLabel('本机 SOCKS5 端口', { exact: true }).fill(String(socksPort))
  await modal.getByRole('button', { name: '建立隧道', exact: true }).click()
  row = page.locator('.forward-row').filter({ hasText: `127.0.0.1:${socksPort}` })
  await row.getByRole('button', { name: '停止' }).waitFor()
  console.log('Tunnel step: dynamic created')
  assert.equal(await socksEcho(socksPort), 'socks-payload')
  await row.getByRole('button', { name: '停止', exact: true }).click()
  await row.getByRole('button', { name: '启动', exact: true }).waitFor()

  const bindPort = await freePort()
  await page.getByRole('button', { name: '新建隧道', exact: true }).click()
  modal = dialog()
  await modal.getByRole('button', { name: '远程转发', exact: true }).click()
  await modal.getByLabel('远端监听端口', { exact: true }).fill(String(bindPort))
  await modal.getByLabel('本机目标端口', { exact: true }).fill(String(echoPort))
  await modal.getByRole('button', { name: '建立隧道', exact: true }).click()
  row = page.locator('.forward-row').filter({ hasText: `服务器 127.0.0.1:${bindPort}` })
  await row.getByRole('button', { name: '停止' }).waitFor()
  console.log('Tunnel step: remote created')
  await row.getByRole('button', { name: '重新启动' }).click()
  await row.getByText('运行中', { exact: true }).waitFor()
  const shellConnection = [...clients].find(client => client.hasShell)
  assert.ok(shellConnection, 'A shell transport is available for remote forwarding')
  const forwarded = await new Promise((resolve, reject) => {
    shellConnection.forwardOut('127.0.0.1', bindPort, '203.0.113.7', 40000, (error, channel) => {
      if (error) { reject(error); return }
      channel.on('data', data => { resolve(data.toString()); channel.close() })
      channel.on('error', reject)
      channel.write('remote-payload')
    })
  })
  assert.equal(forwarded, 'remote-payload')
  await row.getByRole('button', { name: '停止', exact: true }).click()
  await row.getByRole('button', { name: '启动', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/features-tunnels.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: local, dynamic SOCKS5 and remote tunnels carry real traffic through the UI')

  await activateSession('Target host')
  await app.evaluate(({ dialog: system }, file) => { system.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, logFile)
  await chooseTerminalAction('记录会话日志')
  modal = page.getByRole('dialog', { name: '开始记录会话日志？' })
  await modal.getByText('日志以明文保存完整终端输出，可能包含命令、路径或密码。文件只保存在本机，请妥善保管。', { exact: true }).waitFor()
  await modal.getByRole('button', { name: '选择保存位置', exact: true }).click()
  await page.getByText('正在记录会话日志', { exact: true }).waitFor()
  const sessionId = new URL(page.url()).hash.replace('#/sessions/', '')
  await page.evaluate(id => window.postern.write(id, 'log-check\r'), sessionId)
  await until(() => terminalInput.includes('log-check'))
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: '停止记录会话日志', exact: true }).click()
  await page.getByText('会话日志已停止', { exact: true }).waitFor()
  const log = await readFile(logFile, 'utf8')
  assert.ok(log.includes('# Postern session log'))
  assert.ok(log.includes('log-check'))
  console.log('PASS: session transcript logging writes the real terminal stream')
  await page.locator('.terminal-pane:not([hidden]) .xterm-helper-textarea').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+Shift+F')
  await page.getByLabel('搜索终端内容', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.terminal-search').waitFor({ state: 'detached' })
  console.log('PASS: terminal search opens from the native application menu')

  await nav.getByRole('link', { name: '偏好设置', exact: true }).click()
  await page.getByText('信任的服务器', { exact: true }).waitFor()
  await page.getByText(`[127.0.0.1]:${port}`, { exact: true }).waitFor()
  await writeFile(configFile, `Host imported-feature\n  HostName imported.example.com\n  User deploy\n  Port 2222\n`)
  await app.evaluate(({ dialog: system }, file) => { system.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, configFile)
  await page.getByRole('button', { name: '导入 OpenSSH 配置', exact: true }).click()
  await page.getByText('已导入 1 台主机', { exact: true }).waitFor()
  state = await page.evaluate(() => window.postern.initialize())
  assert.ok(state.workspace.hosts.some(host => host.name === 'imported-feature' && host.address === 'imported.example.com' && host.port === 2222))
  const knownKey = Buffer.from('feature-known-key').toString('base64')
  await writeFile(knownHostsFile, `[import.example]:2222 ssh-ed25519 ${knownKey}\n`)
  await app.evaluate(({ dialog: system }, file) => { system.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, knownHostsFile)
  await page.getByRole('button', { name: '导入 known_hosts', exact: true }).click()
  await page.getByText('已导入 1 个指纹', { exact: true }).waitFor()
  await page.getByText('[import.example]:2222', { exact: true }).waitFor()
  const importedHostRow = page.locator('.known-host-list li').filter({ hasText: '[import.example]:2222' })
  await importedHostRow.getByRole('button', { name: '移除', exact: true }).click()
  await page.getByRole('dialog', { name: '移除信任的服务器？' }).getByRole('button', { name: '移除指纹', exact: true }).click()
  await page.getByText('已移除信任的服务器', { exact: true }).waitFor()
  await page.getByText('[import.example]:2222', { exact: true }).waitFor({ state: 'detached' })
  console.log('PASS: OpenSSH config and known_hosts import, plus fingerprint removal, work in Settings')
  const updateStatus = await page.evaluate(() => window.postern.updateStatus())
  if (updateStatus.configured) {
    await page.getByRole('button', { name: '检查更新', exact: true }).click()
    await page.getByText('发现 Postern 1.0.1', { exact: false }).waitFor()
    await page.screenshot({ path: 'artifacts/features-update.png', scale: 'css', animations: 'disabled' })
    await page.getByRole('button', { name: '下载更新', exact: true }).click()
    await page.getByText(`已下载 update-artifact.bin`, { exact: false }).waitFor()
    assert.deepEqual(await readFile(resolve(updateDirectory, 'update-artifact.bin')), updateArtifact)
    console.log('PASS: signed update manifests are verified and downloaded artifacts match SHA-256')
  } else {
    await page.getByText('此构建未配置更新通道', { exact: false }).waitFor()
    console.log('SKIP: signed update channel is not configured in this build')
  }

  await nav.getByRole('link', { name: '加密备份', exact: true }).click()
  await page.getByRole('button', { name: '配置 WebDAV', exact: true }).click()
  modal = page.getByRole('dialog', { name: 'WebDAV 云端备份' })
  await modal.getByLabel('WebDAV 目录地址', { exact: true }).fill(`http://127.0.0.1:${webdavPort}/dav/`)
  await modal.getByLabel('账号', { exact: true }).fill('dav-user')
  await modal.getByLabel('应用密码', { exact: true }).fill('dav-app-password')
  await modal.getByRole('button', { name: '保存配置', exact: true }).click()
  await page.getByText('WebDAV 配置已保存', { exact: true }).waitFor()
  await page.getByText(`http://127.0.0.1:${webdavPort}/dav/`, { exact: false }).waitFor()
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  await page.getByText('WebDAV 连接正常', { exact: true }).waitFor()
  await page.getByRole('button', { name: '立即备份', exact: true }).click()
  modal = page.getByRole('dialog', { name: '备份到云端' })
  await modal.getByLabel('备份口令', { exact: true }).fill('feature-cloud-passphrase')
  await modal.getByLabel('再次输入口令', { exact: true }).fill('feature-cloud-passphrase')
  await modal.getByRole('button', { name: '上传到云端', exact: true }).click()
  await page.getByText('云端备份已完成', { exact: true }).waitFor()
  assert.equal(JSON.parse(webdavBody).format, 'postern-encrypted')
  assert.ok(!webdavBody.includes('feature-secret'))
  assert.ok(!webdavBody.includes('Target host'))
  await page.screenshot({ path: 'artifacts/features-cloud.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('button', { name: '云端恢复', exact: true }).click()
  modal = page.getByRole('dialog', { name: '从云端恢复' })
  await modal.getByLabel('备份口令', { exact: true }).fill('feature-cloud-passphrase')
  await modal.getByRole('button', { name: '从云端读取', exact: true }).click()
  await page.getByText('备份已恢复，工作区已更新', { exact: true }).waitFor()
  state = await page.evaluate(() => window.postern.initialize())
  assert.ok(state.workspace.hosts.some(host => host.name === 'Target host'))
  assert.equal(state.workspace.cloud.endpoint, `http://127.0.0.1:${webdavPort}/dav/`)
  assert.equal(await page.locator('.session-tab').count(), 0)
  console.log('PASS: manual WebDAV backup stores only an encrypted envelope and restores the workspace')

  await page.getByRole('button', { name: process.platform === 'darwin' ? '命令面板 (⌘⇧P)' : '命令面板 (Ctrl+Shift+P)', exact: true }).click()
  const palette = page.locator('.command-palette')
  await palette.waitFor()
  await palette.getByLabel('搜索命令', { exact: true }).fill('偏好设置')
  await page.screenshot({ path: 'artifacts/features-command-palette.png', scale: 'css', animations: 'disabled' })
  await palette.getByLabel('搜索命令', { exact: true }).press('Enter')
  await page.getByRole('heading', { name: '偏好设置', exact: true, level: 1 }).waitFor()
  console.log('PASS: command palette filters commands and navigates pages')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P')
  await palette.waitFor()
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'detached' })
  console.log('PASS: command palette opens from the native keyboard shortcut')

  const windowSize = () => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    const { width, height } = window.getBounds()
    return { width, height, content: window.getContentSize() }
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 80, y: 80, width: 1100, height: 760 }))
  await page.waitForTimeout(700)
  const beforeRestart = await windowSize()
  await app.close(); app = undefined
  const windowState = JSON.parse(await readFile(windowStateFile, 'utf8'))
  const expected = process.platform === 'win32' ? beforeRestart.content : [1100, 760]
  assert.deepEqual([windowState.width, windowState.height], expected)
  page = await launch()
  assert.deepEqual(await windowSize(), beforeRestart, 'Outer and client sizes must both survive a restart')
  console.log('PASS: window size is persisted and restored after restart')

  await connectHost('Jump host')
  await activateSession('Jump host')
  await dragTab('Jump host', page.locator('.terminal-pane:not([hidden])'), 'bottom')
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane .status-dot.online').length === 2)
  assert.equal(await sessionTab('Jump host').nth(1).getAttribute('aria-selected'), 'true')
  const originalClients = [...clients]
  const splitAgain = async (index, count) => {
    await page.locator('.terminal-pane:visible').nth(index).getByRole('button', { name: '继续分屏' }).click()
    const dialog = page.getByRole('dialog', { name: '选择分屏会话' })
    await dialog.getByLabel('窗格 2', { exact: true }).selectOption({ label: '在同一主机新开会话' })
    await dialog.getByRole('button', { name: '右侧', exact: true }).click()
    await dialog.getByRole('button', { name: '开始分屏' }).click()
    await page.waitForFunction(n => document.querySelectorAll('.terminal-pane .status-dot.online').length === n, count)
  }
  await splitAgain(0, 3)
  await splitAgain(1, 4)
  // Let the automatic sidebar collapse settle before measuring the divider.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime))
    .map(a => a.finished.catch(() => {}))))
  const widths = () => page.locator('.terminals.split .terminal-pane:visible').evaluateAll(items => items.map(el => el.clientWidth))
  const beforeResize = await widths()
  const handle = page.getByRole('separator', { name: '调整窗格宽度' }).first()
  const grip = await handle.boundingBox()
  const centerX = grip.x + grip.width / 2, centerY = grip.y + grip.height / 2
  await page.mouse.move(centerX, centerY)
  await page.mouse.down()
  try {
    await page.mouse.move(centerX + 90, centerY, { steps: 6 })
    await page.locator('.terminals.is-resizing').waitFor()
  } finally {
    await page.mouse.up()
  }
  await page.waitForFunction(width =>
    document.querySelector('.terminals.split .terminal-pane:not([hidden])')?.clientWidth > width + 75, beforeResize[0])
  const resized = await widths()
  const activeTab = await page.locator('.session-tab.active').boundingBox()
  const tabStrip = await page.locator('.session-tabs').boundingBox()
  assert.ok(activeTab.x >= tabStrip.x - 1 && activeTab.x + activeTab.width <= tabStrip.x + tabStrip.width + 1)
  assert.ok(resized[0] > beforeResize[0] + 75)
  assert.equal(resized[1], beforeResize[1])
  assert.ok(originalClients.every(client => clients.has(client)))
  await page.screenshot({ path: 'artifacts/features-nested.png', scale: 'css', animations: 'disabled' })
  const source = page.locator('.session-tab.active')
  const pane = page.locator('.terminal-cell.is-active')
  const xterm = await pane.locator('.xterm').elementHandle()
  const peers = [...clients]
  await source.locator('.tab-name').dblclick()
  const nameField = page.getByRole('textbox', { name: '标签名称' })
  await nameField.fill('前端日志')
  await nameField.press('Enter')
  assert.equal(await source.locator('.tab-name').innerText(), '前端日志')
  assert.equal(await page.locator('.session-tab').filter({ hasText: 'Jump host' }).count(), 3)
  assert.equal(await page.locator('.tree-host').filter({ hasText: 'Jump host' }).count(), 1)
  await openSessionMenu(source)
  await page.getByRole('menuitem', { name: '重命名标签' }).click()
  await nameField.fill('临时改动')
  await nameField.press('Escape')
  assert.equal(await source.locator('.tab-name').innerText(), '前端日志')
  await pane.getByRole('button', { name: '放大窗格' }).click()
  assert.equal(await page.locator('.terminal-pane:visible').count(), 1)
  assert.equal(await page.getByRole('separator', { name: '调整窗格宽度' }).count(), 0)
  assert.equal(await pane.locator('.connection-crumb strong').textContent(), '前端日志')
  assert.ok((await pane.locator('.crumb-endpoint').textContent()).includes('Jump host'))
  await page.screenshot({ path: 'artifacts/terminal-zoom.png', scale: 'css', animations: 'disabled' })
  await pane.getByRole('button', { name: '还原分屏' }).click()
  assert.deepEqual(await widths(), resized)
  assert.ok(await xterm.evaluate(node => node.isConnected))
  assert.ok(peers.every(client => clients.has(client)))
  await pane.locator('.connection-crumb').dblclick()
  await pane.getByRole('button', { name: '还原分屏' }).waitFor()
  await page.locator('.session-tab').first().click()
  assert.deepEqual(await widths(), resized)
  await sessionTab('前端日志').click()
  assert.ok(await page.locator('.terminal-toolbar:visible').evaluateAll(bars =>
    bars.every(bar => bar.clientHeight <= 42 && bar.scrollWidth <= bar.clientWidth)))
  await page.screenshot({ path: 'artifacts/terminal-panes.png', scale: 'css', animations: 'disabled' })
  await source.locator('.tab-name').dblclick()
  await nameField.fill('')
  await nameField.press('Enter')
  assert.equal(await source.locator('.tab-name').innerText(), 'Jump host')
  console.log('PASS: per-tab names and temporary zoom preserve all four transports and split ratios')
  console.log('PASS: nested four-pane split resized an independent branch and preserved live SSH sessions')
  await app.close(); app = undefined
  const savedBounds = JSON.parse(await readFile(windowStateFile, 'utf8'))
  assert.equal(savedBounds.width, windowState.width)
  assert.equal(savedBounds.height, windowState.height)
  await until(() => clients.size === 0)
  page = await launch(true)
  assert.equal(await page.locator('.terminals.split[data-direction="rows"] .restored-pane:visible').count(), 4)
  assert.equal(await sessionTab('Jump host').nth(3).getAttribute('aria-selected'), 'true')
  assert.deepEqual(await widths(), resized)
  assert.equal(clients.size, 0)
  await page.screenshot({ path: 'artifacts/features-session-restore.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('button', { name: '批量重连 (4)' }).click()
  await page.getByRole('button', { name: '连接 4 个会话', exact: true }).click()
  // Wait for the dialog to restore focus before positioning the tab strip.
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane .status-dot.online').length === 4)
  assert.equal(clients.size, 4)
  await openSessionMenu(sessionTab('Jump host').nth(3))
  await page.getByRole('menuitem', { name: '移出分屏' }).click()
  assert.equal(await page.locator('.terminal-pane:visible').count(), 3)
  assert.equal(clients.size, 4)
  await page.locator('.session-tab.active').getByRole('button', { name: '关闭 Jump host 会话' }).click()
  await page.getByRole('button', { name: '关闭连接', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane:not([hidden])').length === 2)
  await until(() => clients.size === 3)
  assert.equal(await page.getByRole('separator', { name: '调整窗格宽度' }).count(), 1)
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  await page.getByRole('checkbox', { name: /启动时恢复会话布局/ }).uncheck()
  await app.close(); app = undefined
  page = await launch()
  assert.equal(await page.locator('.session-tab').count(), 0)
  console.log('PASS: restored split layout and focus without network access, confirmed batch reconnect, then disabled recovery')
  await page.getByRole('link', { name: '端口转发', exact: true }).click()
  await page.getByRole('button', { name: '收藏', exact: true }).click()
  const savedEcho = page.locator('.forward-row').filter({ hasText: 'Local echo' })
  await savedEcho.getByRole('button', { name: '启动' }).click()
  await savedEcho.getByText('运行中', { exact: true }).waitFor()
  assert.equal(await echoThrough(localPort), 'tunnel-payload')
  assert.ok(!latestConnection.hasShell)
  await savedEcho.getByRole('button', { name: '停止' }).click()
  await savedEcho.getByRole('button', { name: '编辑隧道' }).click()
  const tunnelName = dialog().getByLabel('隧道名称', { exact: true })
  await tunnelName.fill('Edited echo')
  await tunnelName.press('Tab')
  assert.equal(await tunnelName.inputValue(), 'Edited echo')
  await dialog().getByRole('button', { name: '保存规则' }).click()
  const changed = page.locator('.forward-row').filter({ hasText: 'Edited echo' })
  await changed.getByRole('button', { name: '删除隧道' }).click()
  await dialog().getByRole('button', { name: '删除规则' }).click()
  await changed.waitFor({ state: 'detached' })
  console.log('PASS: saved favorite survived backup and app restart; started without shell, edited and deleted')
  await page.getByRole('link', { name: '主机', exact: true }).click()
  const chooseBatch = async () => {
    await page.getByLabel('选择 Jump host', { exact: true }).check()
    await page.getByLabel('选择 Target host', { exact: true }).check()
  }
  await chooseBatch()
  await page.getByRole('button', { name: '移动分组' }).click()
  await dialog().getByLabel('目标分组').selectOption('new')
  await dialog().getByLabel('新分组名称').fill('Fleet')
  await dialog().getByRole('button', { name: '确认移动' }).click()
  await dialog().waitFor({ state: 'detached' })
  assert.equal((await page.evaluate(async () => (await window.postern.initialize()).workspace.hosts.filter(h => h.group === 'Fleet'))).length, 2)
  await chooseBatch()
  await page.getByRole('button', { name: '批量编辑' }).click()
  await dialog().getByLabel('修改备注').check()
  await dialog().getByLabel('备注', { exact: true }).fill('Test fleet')
  await dialog().getByRole('button', { name: '保存更改' }).click()
  await dialog().waitFor({ state: 'detached' })
  await chooseBatch()
  await page.getByRole('button', { name: '批量连接' }).click()
  await dialog().getByRole('button', { name: '连接 2 台主机' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.terminal-pane .status-dot.online').length === 2)
  await page.getByRole('link', { name: '主机', exact: true }).click()
  await page.getByRole('button', { name: '最近连接', exact: true }).click()
  assert.equal(await page.locator('.host-table tbody tr').count(), 2)
  await page.screenshot({ path: 'artifacts/features-host-usage.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: batch move, edit, connect, and per-host usage on successful SSH connections')

  assert.deepEqual(errors, [], 'No renderer exceptions')
  console.log('PASS: no renderer errors; all advanced feature checks complete')
} catch (error) {
  console.log('FEATURE FAILURE:', error?.message || error)
  if (app) { const pages = app.windows(); if (pages[0]) await pages[0].screenshot({ path: 'artifacts/features-failure.png', scale: 'css', animations: 'disabled' }).catch(() => {}) }
  throw error
} finally {
  if (app) await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 5000))])
  for (const client of clients) client.end()
  await new Promise(resolve => ssh.close(resolve))
  await new Promise(resolve => echo.close(resolve))
  await new Promise(resolve => webdav.close(resolve))
  await new Promise(resolve => updateServer.close(resolve))
}
