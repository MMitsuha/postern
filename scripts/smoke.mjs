import { desktopLaunch } from './desktop-launch.mjs'
import { _electron as electron } from 'playwright'
import ssh2 from 'ssh2'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

import { fixtureHostKey } from './fixture-key.mjs'
const { Server } = ssh2

// Composite solid backgrounds, including translucent selected rows, before checking text.
async function assertReadable(page, ...selectors) {
  const samples = await page.evaluate(targets => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    function paint(color) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
    }
    function luminance() {
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, channel => {
        const value = channel / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    return targets.map(target => {
      const [selector, pseudo] = target.split('::')
      const element = document.querySelector(selector)
      if (!element) throw new Error('Missing text sample: ' + target)
      const style = getComputedStyle(element, pseudo ? '::' + pseudo : null)
      const layers = []
      for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
      paint('white')
      layers.forEach(paint)
      const bg = luminance()
      ctx.globalAlpha = Number(style.opacity)
      paint(style.color)
      ctx.globalAlpha = 1
      const fg = luminance()
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
      return { target, ratio, size: parseFloat(style.fontSize) }
    })
  }, selectors)
  for (const { target, ratio, size } of samples) {
    assert.ok(size >= 11, `${target} is only ${size}px`)
    assert.ok(ratio >= 4.5, `${target} has text contrast ${ratio.toFixed(2)}:1`)
  }
}

async function assertKeyboardOutline(locator) {
  const visible = await locator.evaluate(element => {
    const style = getComputedStyle(element)
    return style.outlineStyle !== 'none' && Math.round(parseFloat(style.outlineWidth) * devicePixelRatio) >= Math.floor(2 * devicePixelRatio)
  })
  assert.ok(visible, 'Keyboard navigation needs a visible 2px focus outline')
}

await mkdir('artifacts', { recursive: true })
const profile = await mkdtemp(resolve('artifacts/smoke-'))
const backupFile = resolve(profile, 'workspace.postern')
const uploadFile = resolve(profile, 'upload-fixture.txt')
const downloadFile = resolve(profile, 'downloaded-fixture.txt')
await writeFile(uploadFile, 'SFTP upload from Postern · 文件传输')
const remoteFiles = new Map([['/readme.txt', Buffer.from('SFTP download from Postern · 文件传输')]])
const clients = new Set()
let terminalInput = ''
const ssh = new Server({ hostKeys: [fixtureHostKey()] }, client => {
  clients.add(client); client.on('close', () => clients.delete(client)); client.on('error', () => {})
  client.on('authentication', ctx => ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'smoke-login-secret' ? ctx.accept() : ctx.reject())
  client.on('ready', () => client.on('session', accept => {
    const session = accept()
    session.on('pty', accept => accept?.())
    session.on('window-change', accept => accept?.())
    session.on('shell', accept => {
      const stream = accept()
      // Debian's logo uses bold ANSI white. Place the prompt on the last row.
      stream.write('POSTERN_SMOKE_SSH_READY\r\n\x1b[1;37m$\x1b[0m\x1b[999;1H> ')
      stream.on('data', data => { terminalInput += data.toString(); stream.write(`echo:${data.toString()}`) })
    })
    session.on('sftp', accept => {
      const sftp = accept(), handles = new Map(); let sequence = 0
      const attrs = data => ({ mode: 0o100600, uid: 1000, gid: 1000, size: data.length, atime: 1700000000, mtime: 1700000000 })
      sftp.on('LSTAT', (id, path) => {
        const data = remoteFiles.get(path)
        if (data) sftp.attrs(id, attrs(data))
        else sftp.status(id, 2)
      })
      const handle = state => { const buffer = Buffer.from(String(++sequence)); handles.set(buffer.toString(), state); return buffer }
      sftp.on('OPENDIR', (id, path) => path === '/' ? sftp.handle(id, handle({ directory: true, read: false })) : sftp.status(id, 2))
      sftp.on('READDIR', (id, key) => {
        const state = handles.get(key.toString())
        if (!state?.directory) { sftp.status(id, 4); return }
        if (state.read) { sftp.status(id, 1); return }
        state.read = true
        sftp.name(id, [...remoteFiles].map(([path, data]) => ({ filename: path.slice(1), longname: path.slice(1), attrs: attrs(data) })))
      })
      sftp.on('OPEN', (id, path, flags) => {
        if (flags & 8) { if (flags & 32 && remoteFiles.has(path)) { sftp.status(id, 4); return } remoteFiles.set(path, Buffer.alloc(0)) }
        if (!remoteFiles.has(path)) { sftp.status(id, 2); return }
        sftp.handle(id, handle({ path }))
      })
      sftp.on('WRITE', (id, key, offset, data) => {
        const state = handles.get(key.toString())
        if (!state?.path) { sftp.status(id, 4); return }
        const previous = remoteFiles.get(state.path), next = Buffer.alloc(Math.max(previous.length, offset + data.length))
        previous.copy(next); data.copy(next, offset); remoteFiles.set(state.path, next); sftp.status(id, 0)
      })
      sftp.on('READ', (id, key, offset, length) => {
        const state = handles.get(key.toString()), data = state?.path ? remoteFiles.get(state.path) : null
        if (!data) { sftp.status(id, 4); return }
        if (offset >= data.length) sftp.status(id, 1); else sftp.data(id, data.subarray(offset, offset + length))
      })
      sftp.on('FSTAT', (id, key) => { const state = handles.get(key.toString()), data = state?.path ? remoteFiles.get(state.path) : null; if (data) sftp.attrs(id, attrs(data)); else sftp.status(id, 4) })
      sftp.on('CLOSE', (id, key) => { handles.delete(key.toString()); sftp.status(id, 0) })
      sftp.on('REALPATH', (id, path) => sftp.name(id, [{ filename: path === '.' ? '/' : path, longname: path === '.' ? '/' : path, attrs: { mode: 0o040755, uid: 1000, gid: 1000, size: 0, atime: 1700000000, mtime: 1700000000 } }]))
    })
  }))
})
await new Promise(resolve => ssh.listen(0, '127.0.0.1', resolve))
const port = ssh.address().port
const env = { ...process.env, POSTERN_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
const launchOptions = desktopLaunch(env)
let app
const errors = []
try {
  app = await electron.launch(launchOptions)
  const page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  // Let Chromium read Electron's native theme instead of Playwright's emulated light mode.
  await page.emulateMedia({ colorScheme: null })
  const originalTheme = await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)
  const backgrounds = []
  try {
    for (const mode of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme }, mode)
      await page.waitForFunction(dark => matchMedia('(prefers-color-scheme: dark)').matches === dark, mode === 'dark')
      backgrounds.push(await page.locator('body').evaluate(body => getComputedStyle(body).backgroundColor))
    }
    assert.notEqual(backgrounds[0], backgrounds[1], 'Open workspace responds to native appearance changes')
  } finally {
    await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme }, originalTheme)
  }
  const fresh = await page.evaluate(() => window.postern.initialize())
  assert.deepEqual(fresh.workspace.hosts, [])
  assert.deepEqual(fresh.workspace.snippets, [])
  assert.deepEqual(fresh.workspace.identities, [])
  await page.getByRole('heading', { name: '暂无主机', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /^添加主机/ }).count(), 1, 'Only one add-host button is shown on first launch')
  assert.equal(await page.getByText(/示例|演示/).count(), 0)
  assert.equal(await page.locator('.host-detail').count(), 0, 'An empty workspace does not reserve an unused detail column')
  console.log('PASS: first launch has no preloaded hosts, snippets, identities or demonstration UI')
  assert.equal(await page.evaluate(() => !!window.postern), true, 'Isolated preload bridge available')
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'Node integration is disabled')
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-write' })).state), 'granted', 'App copy actions can write to the clipboard')
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-read' })).state), 'denied', 'Background clipboard reads stay blocked')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  }, backupFile)
  console.log('PASS: packaged renderer and isolated preload load')

  const nav = page.getByRole('navigation', { name: '页面导航' })
  assert.equal(await page.locator('#host-sidebar').getByRole('navigation', { name: '页面导航' }).count(), 1)
  const titlebar = page.getByRole('banner')
  assert.equal(await nav.getByRole('link').count(), 7)
  assert.equal(await titlebar.getByRole('button', { name: '后退', exact: true }).isDisabled(), true)
  const routes = [['身份管理', 'identities'], ['命令片段', 'snippets'], ['SFTP 文件', 'files'], ['端口转发', 'forwards'], ['加密备份', 'backup'], ['偏好设置', 'settings'], ['主机', 'hosts']]
  for (const [label, path] of routes) {
    await nav.getByRole('link', { name: label, exact: true }).click()
    await page.getByRole('heading', { name: label, exact: true, level: 1 }).waitFor()
    assert.equal(new URL(page.url()).hash, `#/${path}`)
    assert.equal(await nav.getByRole('link', { name: label, exact: true }).getAttribute('aria-current'), 'page')
    assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1)
    assert.equal(await page.getByText(/THE INDEX|PERSONAL KEYRING|PRIVATE BY DESIGN|SSH protocol 2|SAVED COMMANDS|AES-256-GCM|xterm-256color|系统加密已启用/).count(), 0)
  }
  await titlebar.getByRole('button', { name: '后退', exact: true }).click()
  await page.getByRole('heading', { name: '偏好设置', exact: true, level: 1 }).waitFor()
  await titlebar.getByRole('button', { name: '前进', exact: true }).click()
  await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  await page.keyboard.press('Alt+ArrowLeft')
  await page.getByRole('heading', { name: '偏好设置', exact: true, level: 1 }).waitFor()
  await page.keyboard.press('Alt+ArrowRight')
  await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  assert.equal(await page.getByLabel('搜索工作区主机').count(), 0)
  await page.screenshot({ path: 'artifacts/hosts-empty.png', scale: 'css', animations: 'disabled' })
  assert.equal(await page.getByText(/把工作区，妥善留一份|后续接入|云端备份，留给下一步|开始下一段专注/).count(), 0)
  await page.evaluate(() => { window.location.hash = '#/missing-page' })
  await page.waitForURL('**#/hosts')
  await page.evaluate(() => { window.location.hash = '#/sessions/closed-session' })
  await page.waitForURL('**#/hosts')
  await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  const originalSize = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0], size = window.getContentSize()
    window.setContentSize(900, 700)
    return size
  })
  await page.waitForFunction(() => window.innerWidth === 900)
  await nav.getByRole('link', { name: '偏好设置', exact: true }).click()
  const settingsPanel = page.locator('.page-panel:visible')
  const settingsScroll = await settingsPanel.evaluate(element => { element.scrollTop = 160; return element.scrollTop })
  assert.ok(settingsScroll > 100)
  await nav.getByRole('link', { name: '加密备份', exact: true }).click()
  await nav.getByRole('link', { name: '偏好设置', exact: true }).click()
  assert.equal(await settingsPanel.evaluate(element => element.scrollTop), settingsScroll, 'Each page retains its own scroll position')
  await nav.getByRole('link', { name: '主机', exact: true }).click()
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), originalSize)
  await page.waitForFunction(width => window.innerWidth === width, originalSize[0])
  console.log('PASS: seven linked pages, active navigation, back/forward, keyboard history and empty host list')


  await page.locator('.host-tree').click({ button: 'right' })
  const blankMenu = page.getByRole('menu', { name: '主机操作', exact: true })
  await blankMenu.getByRole('menuitem', { name: '添加主机', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  console.log('PASS: sidebar background context menu opens the add-host form')

  await page.getByRole('link', { name: '身份管理', exact: true }).click()
  const pageHeader = page.locator('.page-panel:not([hidden]) .page-heading')
  await pageHeader.getByRole('button', { name: '新建身份', exact: true }).click()
  let modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: '密码', exact: true }).click()
  await modal.getByLabel('身份名称', { exact: true }).fill('Smoke identity')
  await modal.getByLabel('默认用户名（可选）', { exact: true }).fill('tester')
  await modal.getByLabel('登录密码', { exact: true }).fill('smoke-login-secret')
  await modal.getByRole('button', { name: '保存身份', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Smoke identity', exact: true }).waitFor()
  const disk = await readFile(resolve(profile, 'workspace.json'), 'utf8')
  assert.ok(!disk.includes('smoke-login-secret'), 'Password must not appear in the persisted JSON')
  assert.ok(JSON.parse(disk).sealed.length > 0)
  console.log('PASS: save identity through UI, verify OS-encrypted persistence')

  await pageHeader.getByRole('button', { name: '新建身份', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByLabel('身份名称', { exact: true }).fill('Generated Ed25519')
  await modal.getByLabel('默认用户名（可选）', { exact: true }).fill('deploy')
  await modal.getByLabel('私钥口令（可选）', { exact: true }).fill('private-key-passphrase')
  await modal.getByRole('button', { name: '生成并保存', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await page.locator('.identity-folio pre').filter({ hasText: 'ssh-ed25519' }).waitFor()
  const state = await page.evaluate(() => window.postern.initialize())
  assert.ok(state.workspace.identities.find(i => i.name === 'Generated Ed25519').fingerprint.startsWith('SHA256:'))
  assert.ok(!JSON.stringify(state).includes('PRIVATE KEY'))
  await page.screenshot({ path: 'artifacts/identity-detail.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: generate password-protected Ed25519 key; private data never returned to renderer')

  await titlebar.getByRole('button', { name: '添加主机', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByLabel('主机名称', { exact: true }).fill('Smoke host')
  await modal.getByLabel('主机地址', { exact: true }).fill('127.0.0.1')
  await modal.getByLabel('端口', { exact: true }).fill(String(port))
  await modal.getByLabel('用户名', { exact: true }).fill('tester')
  await modal.getByLabel('分组', { exact: true }).fill('Verification')
  const identity = state.workspace.identities.find(i => i.name === 'Smoke identity')
  await modal.getByLabel('身份凭据', { exact: true }).selectOption(identity.id)
  await modal.getByRole('button', { name: '保存主机', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  const hostRow = page.locator('.tree-host').filter({ hasText: 'Smoke host' })
  const hostButton = hostRow.locator('.tree-host-main')
  const hostMenu = page.getByRole('menu', { name: 'Smoke host', exact: true })
  await hostButton.click()
  const workspaceSearch = page.getByLabel('搜索工作区主机', { exact: true })
  await workspaceSearch.fill('retain-filter')
  await nav.getByRole('link', { name: '加密备份', exact: true }).click()
  await nav.getByRole('link', { name: '主机', exact: true }).click()
  assert.equal(await workspaceSearch.inputValue(), 'retain-filter')
  await workspaceSearch.fill('')
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await assertReadable(page, '.sidebar-search input::placeholder', '.collection-search input::placeholder',
      '.sidebar-search kbd', '.palette-trigger kbd', '.host-group-count', '.tree-host.selected strong', '.tree-host.selected small')
    await page.screenshot({ path: `artifacts/hosts-${colorScheme}.png`, scale: 'css', animations: 'disabled' })
    await hostButton.press('Shift+F10')
    await hostMenu.waitFor()
    await assertKeyboardOutline(hostMenu.locator(':focus-visible'))
    await page.keyboard.press('End')
    await assertKeyboardOutline(hostMenu.locator('.danger:focus-visible'))
    await assertReadable(page, '.context-menu-item.danger:focus-visible')
    await page.keyboard.press('Escape')
    await hostMenu.waitFor({ state: 'hidden' })
    await titlebar.getByRole('button', { name: /^命令面板/ }).click()
    const search = page.getByLabel('搜索命令', { exact: true })
    await assertReadable(page, '.palette-search input::placeholder')
    await search.fill('Smoke host')
    await assertKeyboardOutline(page.locator('.palette-item[aria-selected="true"]'))
    await assertReadable(page, '.palette-item.selected small')
    await search.press('Escape')
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null })
  console.log('PASS: workspace text size, contrast and keyboard outlines in light and dark themes')
  console.log('PASS: the populated workspace retains the host filter across navigation')
  await hostRow.click({ button: 'right' })
  await hostMenu.waitFor()
  await hostMenu.getByRole('menuitem', { name: '仅连接 SFTP', exact: true }).waitFor()
  await hostMenu.getByRole('menuitem', { name: '仅连接端口转发', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/host-context-menu.png', scale: 'css', animations: 'disabled' })
  await hostMenu.getByRole('menuitem', { name: '加入收藏', exact: true }).click()
  await hostRow.locator('.star-filled').waitFor()
  await hostRow.click({ button: 'right' })
  await hostMenu.getByRole('menuitem', { name: '取消收藏', exact: true }).click()
  await hostRow.locator('.star-filled').waitFor({ state: 'hidden' })

  await hostButton.focus()
  await page.keyboard.press('Shift+F10')
  await hostMenu.waitFor()
  assert.equal(await hostMenu.getByRole('menuitem', { name: '连接主机', exact: true }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  modal = page.getByRole('dialog')
  await modal.getByLabel('备注（可选）', { exact: true }).fill('Edited through the sidebar context menu')
  await modal.getByRole('button', { name: '保存主机', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.hosts[0].note, 'Edited through the sidebar context menu')
  await hostButton.focus()
  await page.keyboard.press('Shift+F10')
  await hostMenu.waitFor()
  await page.keyboard.press('End')
  assert.equal(await hostMenu.getByRole('menuitem', { name: '删除主机', exact: true }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  await hostMenu.waitFor({ state: 'hidden' })
  assert.equal(await hostButton.evaluate(el => el === document.activeElement), true)

  // Verify copy actions without changing the user's system clipboard.
  await page.evaluate(() => {
    window.__clipboardWrites = []
    window.__clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator.clipboard, 'writeText')
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { window.__clipboardWrites.push(text) } })
  })
  try {
    await hostRow.click({ button: 'right' })
    await hostMenu.getByRole('menuitem', { name: '复制主机地址', exact: true }).click()
    await hostRow.click({ button: 'right' })
    await hostMenu.getByRole('menuitem', { name: '复制 SSH 命令', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.__clipboardWrites), ['127.0.0.1', `ssh -p ${port} -- tester@127.0.0.1`])
  } finally {
    await page.evaluate(() => {
      if (window.__clipboardDescriptor) Object.defineProperty(navigator.clipboard, 'writeText', window.__clipboardDescriptor)
      else delete navigator.clipboard.writeText
      delete window.__clipboardDescriptor; delete window.__clipboardWrites
    })
  }
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  await hostRow.evaluate((element, viewport) => element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: viewport.width - 2, clientY: viewport.height - 2, button: 2 })), viewport)
  await hostMenu.waitFor()
  const bounds = await hostMenu.boundingBox()
  assert.ok(bounds.x >= 8 && bounds.y >= 8 && bounds.x + bounds.width <= viewport.width - 7 && bounds.y + bounds.height <= viewport.height - 7)
  await page.getByRole('button', { name: '返回工作区', exact: true }).click()
  await hostMenu.waitFor({ state: 'hidden' })
  await hostRow.click({ button: 'right' })
  await hostMenu.getByRole('menuitem', { name: '删除主机', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.hosts.length, 1)
  console.log('PASS: host menu favorites, editing, copying, keyboard navigation, focus return, edge positioning and cancel-delete')
  await hostRow.click({ button: 'right' })
  await hostMenu.getByRole('menuitem', { name: '连接主机', exact: true }).click()
  await page.locator('.connection-crumb').getByText('已连接', { exact: true }).waitFor()
  const logoCell = page.locator('.xterm-rows').getByText('$', { exact: true })
  const contrast = await logoCell.evaluate(cell => {
    function luminance(rgb) {
      const [r, g, b] = rgb.match(/\d+/g).map(value => Number(value) / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const fg = luminance(getComputedStyle(cell).color)
    const bg = luminance(getComputedStyle(cell.closest('.xterm-scrollable-element')).backgroundColor)
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
  })
  const overflow = await page.locator('.xterm').evaluate(element => {
    const viewport = element.getBoundingClientRect()
    const grid = element.querySelector('.xterm-screen').getBoundingClientRect()
    return { bottom: grid.bottom - viewport.bottom, right: grid.right - viewport.right }
  })
  console.log('Terminal grid overflow (px) and bold white contrast:', overflow, contrast)
  assert.ok(overflow.bottom <= 1 && overflow.right <= 1, 'All terminal rows and columns must fit in the visible viewport')
  assert.ok(contrast >= 4.5, 'Bold white logo characters must be legible on the paper background')
  await page.locator('.xterm-helper-textarea').fill('')
  await page.locator('.xterm-helper-textarea').pressSequentially('hello-postern')
  await page.locator('.xterm-helper-textarea').press('Enter')
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.hosts.length, 1)
  await hostRow.click({ button: 'right' })
  await hostMenu.waitFor()
  assert.equal(await page.locator('.terminal-pane:not([hidden])').count(), 1, 'Right-click does not switch away from the active terminal')
  await page.keyboard.press('Escape')
  await page.screenshot({ path: 'artifacts/real-ssh.png', scale: 'css', animations: 'disabled' })
  console.log('PASS: add a real host, trust native host prompt, connect to a real local SSH server')

  const terminalHash = new URL(page.url()).hash
  const connectedClient = [...clients][0]
  assert.match(terminalHash, /^#\/sessions\//)
  await page.locator('.xterm').evaluate(element => { element.dataset.navigationMarker = 'persistent-terminal' })
  for (const [label] of routes) await nav.getByRole('link', { name: label, exact: true }).click()
  await page.evaluate(() => { window.location.hash = '#/files' })
  await page.getByRole('heading', { name: 'SFTP 文件', exact: true, level: 1 }).waitFor()
  await page.getByRole('button', { name: 'readme.txt', exact: true }).waitFor()
  await page.getByRole('tab').filter({ hasText: 'Smoke host' }).click()
  await page.locator('.connection-crumb').getByText('已连接', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, terminalHash)
  assert.equal(clients.size, 1)
  assert.equal([...clients][0], connectedClient, 'Navigation must keep the original SSH transport alive')
  assert.equal(await page.locator('.xterm').getAttribute('data-navigation-marker'), 'persistent-terminal')
  await titlebar.getByRole('button', { name: '后退', exact: true }).click()
  await page.getByRole('heading', { name: 'SFTP 文件', exact: true, level: 1 }).waitFor()
  await titlebar.getByRole('button', { name: '前进', exact: true }).click()
  await page.locator('.connection-crumb').getByText('已连接', { exact: true }).waitFor()
  console.log('PASS: native hash links and page history preserve the same SSH connection and terminal instance')
  await page.getByRole('button', { name: /^命令面板/ }).click()
  const searchCommand = page.getByLabel('搜索命令', { exact: true })
  await searchCommand.fill('搜索当前终端')
  await searchCommand.press('Enter')
  await page.getByLabel('搜索终端内容', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, terminalHash)
  await page.getByLabel('搜索终端内容', { exact: true }).press('Escape')
  await page.locator('.terminal-search').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.sidebar-slot').getBoundingClientRect().width < 1)
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await page.waitForFunction(() => Math.abs(document.querySelector('.sidebar-slot').getBoundingClientRect().width - document.querySelector('.sidebar').getBoundingClientRect().width) < 1)
  await page.getByRole('button', { name: /搜索终端/, exact: true }).click()
  await page.getByLabel('搜索终端内容', { exact: true }).fill('hello-postern')
  await page.getByLabel('搜索终端内容', { exact: true }).press('Escape')
  await page.locator('.terminal-search').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.xterm-helper-textarea').evaluate(element => element === document.activeElement), true, 'Closing animated search returns focus to the terminal')
  await page.keyboard.type('after-motion')
  await page.keyboard.press('Enter')
  assert.equal([...clients][0], connectedClient, 'Sidebar and search motion preserve the SSH transport')
  console.log('PASS: animated sidebar resizing and terminal search preserve connection and keyboard focus')



  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.uploadFile] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.downloadFile })
  }, { uploadFile, downloadFile })
  await page.getByRole('link', { name: 'SFTP 文件', exact: true }).click()
  await page.getByRole('button', { name: 'readme.txt', exact: true }).waitFor()
  await page.getByRole('button', { name: '下载 readme.txt', exact: true }).click()
  await page.getByText('downloaded-fixture.txt 已下载', { exact: true }).waitFor()
  assert.equal(await readFile(downloadFile, 'utf8'), remoteFiles.get('/readme.txt').toString())
  await page.getByRole('button', { name: '上传文件', exact: true }).click()
  await page.getByText('upload-fixture.txt 已上传', { exact: true }).waitFor()
  assert.equal(remoteFiles.get('/upload-fixture.txt').toString(), await readFile(uploadFile, 'utf8'))
  await page.getByRole('button', { name: 'upload-fixture.txt', exact: true }).waitFor()
  await assertReadable(page, '.file-compact-meta', '.transfer-percent')
  await page.screenshot({ path: 'artifacts/sftp.png', scale: 'css', animations: 'disabled' })
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, backupFile)
  console.log('PASS: browse SFTP, upload and download real UTF-8 files with byte-for-byte verification')
  await page.getByLabel('远程目录路径', { exact: true }).fill('/unfinished-path')
  await nav.getByRole('link', { name: '命令片段', exact: true }).click()
  await nav.getByRole('link', { name: 'SFTP 文件', exact: true }).click()
  assert.equal(await page.getByLabel('远程目录路径', { exact: true }).inputValue(), '/unfinished-path')
  await page.getByLabel('远程目录路径', { exact: true }).fill('/')


  await page.getByRole('link', { name: '命令片段', exact: true }).click()
  await pageHeader.getByRole('button', { name: '新建片段', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByLabel('名称', { exact: true }).fill('Smoke snippet')
  await modal.getByLabel('分组', { exact: true }).fill('Tests')
  await modal.getByLabel('命令', { exact: true }).fill('echo smoke\n \n')
  await modal.getByRole('button', { name: '保存片段', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Smoke snippet', exact: true }).waitFor()
  const terminalInputBeforeSnippet = terminalInput
  await page.getByRole('button', { name: '插入终端', exact: true }).click()
  modal = page.getByRole('dialog', { name: '插入多行命令？', exact: true })
  await modal.waitFor()
  assert.equal(await modal.locator('.command-preview pre').textContent(), 'echo smoke\n ')
  assert.equal(await modal.locator('.command-preview pre').evaluate(element => getComputedStyle(element).whiteSpace), 'pre-wrap')
  await modal.getByText('多行命令在粘贴时可能立即执行，请先检查内容。', { exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/command-confirmation.png', scale: 'css', animations: 'disabled' })
  await modal.getByRole('button', { name: '取消', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  console.log('PASS: reusable command snippet and readable multiline confirmation remain available')

  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  assert.equal(terminalInput, terminalInputBeforeSnippet, 'Cancelling a multiline snippet must not send any terminal input')
  assert.notEqual(await page.locator('.theme-option.ink .theme-mini').evaluate(element => getComputedStyle(element).backgroundColor), await page.locator('.theme-option.paper .theme-mini').evaluate(element => getComputedStyle(element).backgroundColor))
  await page.getByRole('button', { name: '自定义', exact: true }).click()
  await page.getByLabel('前景色', { exact: true }).fill('#ccddee')
  await page.getByLabel('背景色', { exact: true }).fill('#123456')
  await page.getByLabel('光标颜色', { exact: true }).fill('#ffccee')
  await page.getByLabel('界面字体', { exact: true }).selectOption('noto-sans-sc')
  await page.getByLabel('终端字体', { exact: true }).selectOption('fira-code')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.getByRole('tab').filter({ hasText: 'Smoke host' }).click()
  assert.match(await nav.evaluate(element => getComputedStyle(element).fontFamily), /Noto Sans SC Variable/)
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.xterm-rows')).fontFamily.includes('Fira Code Variable'))
  const fontsLoaded = await page.evaluate(async () => {
    const families = ['Noto Sans SC', 'Inter', 'Fira Code', 'JetBrains Mono', 'Source Code Pro']
    return Promise.all(families.map(async family => {
      const faces = await document.fonts.load(`16px "${family} Variable"`, family === 'Noto Sans SC' ? '偏好设置' : 'W')
      return faces.length > 0 && faces.every(face => face.status === 'loaded')
    }))
  })
  assert.ok(fontsLoaded.every(Boolean), 'Bundled Chinese and Latin font faces load from the desktop renderer')
  const terminalColors = await page.locator('.xterm').evaluate(element => {
    const rect = element.getBoundingClientRect()
    const gutter = document.elementFromPoint(rect.left - 3, rect.top + 10)
    return {
      foreground: getComputedStyle(element.querySelector('.xterm-rows')).color,
      background: getComputedStyle(element.querySelector('.xterm-scrollable-element')).backgroundColor,
      gutter: getComputedStyle(gutter).backgroundColor
    }
  })
  assert.deepEqual(terminalColors, { foreground: 'rgb(204, 221, 238)', background: 'rgb(18, 52, 86)', gutter: 'rgb(18, 52, 86)' })
  await page.waitForFunction(() => {
    const cursor = document.querySelector('.xterm-cursor-bar')
    return cursor && getComputedStyle(cursor).boxShadow.includes('rgb(255, 204, 238)')
  })
  assert.equal(await page.locator('.xterm').getAttribute('data-navigation-marker'), 'persistent-terminal')
  assert.deepEqual([...clients], [connectedClient], 'Changing the terminal palette preserves the SSH connection')
  await nav.getByRole('link', { name: '偏好设置', exact: true }).click()
  await page.getByRole('button', { name: '墨色', exact: true }).click()
  await nav.getByRole('link', { name: '命令片段', exact: true }).click()
  await nav.getByRole('link', { name: '偏好设置', exact: true }).click()
  assert.match(await page.getByRole('button', { name: '墨色', exact: true }).getAttribute('class'), /selected/)
  assert.equal(await page.getByRole('button', { name: '保存设置', exact: true }).isEnabled(), true, 'Unsaved preferences survive navigation')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.getByText('偏好设置已保存', { exact: true }).waitFor()
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.settings.terminalTheme, 'ink')
  console.log('PASS: save terminal preferences')

  await page.getByRole('link', { name: '加密备份', exact: true }).click()
  await page.screenshot({ path: 'artifacts/backup-actions.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('button', { name: '导出加密备份', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByLabel('备份口令', { exact: true }).fill('smoke-backup-passphrase')
  await modal.getByLabel('再次输入口令', { exact: true }).fill('smoke-backup-passphrase')
  await modal.getByRole('button', { name: '选择保存位置', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  const backup = await readFile(backupFile, 'utf8')
  assert.ok(!backup.includes('smoke-login-secret'))
  assert.ok(!backup.includes('Smoke host'))
  assert.ok(!backup.includes('smoke-backup-passphrase'))
  assert.equal(JSON.parse(backup).format, 'postern-encrypted')
  const beforeRestore = await page.evaluate(() => window.postern.initialize())
  await hostRow.click({ button: 'right' })
  await hostMenu.getByRole('menuitem', { name: '删除主机', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: '移除主机', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.hosts.length, 0)
  await page.getByRole('button', { name: '从备份恢复', exact: true }).click()
  modal = page.getByRole('dialog')
  await modal.getByLabel('备份口令', { exact: true }).fill('wrong-backup-passphrase')
  await modal.getByRole('button', { name: '选择备份文件', exact: true }).click()
  await modal.getByRole('alert').filter({ hasText: '口令不正确' }).waitFor()
  assert.equal((await page.evaluate(() => window.postern.initialize())).workspace.hosts.length, 0)
  await modal.getByLabel('备份口令', { exact: true }).fill('smoke-backup-passphrase')
  await modal.getByRole('button', { name: '选择备份文件', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  const restored = await page.evaluate(() => window.postern.initialize())
  assert.equal(restored.workspace.hosts.length, 1)
  assert.equal(restored.workspace.identities.length, 2)
  assert.equal(restored.workspace.snippets.length, 1)
  assert.equal(restored.workspace.settings.terminalTheme, 'ink')
  console.log('PASS: encrypted export; wrong passphrase preserves data; complete restore succeeds')

  await app.close(); app = undefined
  app = await electron.launch(launchOptions)
  const restarted = await app.firstWindow()
  restarted.on('pageerror', error => errors.push(error.message))
  await restarted.getByRole('heading', { name: '主机', exact: true }).waitFor()
  const persisted = await restarted.evaluate(() => window.postern.initialize())
  assert.equal(persisted.workspace.hosts.length, 1)
  assert.equal(persisted.workspace.identities.length, 2)
  assert.equal(persisted.workspace.settings.terminalTheme, 'ink')
  assert.equal(persisted.workspace.settings.uiFontFamily, 'noto-sans-sc')
  assert.equal(persisted.workspace.settings.fontFamily, 'fira-code')
  console.log('PASS: workspace and credentials survive a full application restart')
  assert.deepEqual(errors, [], 'No renderer exceptions')
  console.log('PASS: no renderer errors; all desktop smoke checks complete')
} catch (error) {
  if (app) { const pages = app.windows(); if (pages[0]) await pages[0].screenshot({ path: 'artifacts/smoke-failure.png', scale: 'css', animations: 'disabled' }).catch(() => {}) }
  throw error
} finally {
  if (app) await app.close()
  for (const client of clients) client.end()
  await new Promise(resolve => ssh.close(resolve))
}
