import { app, BrowserWindow, dialog, ipcMain, Menu, session, type IpcMainInvokeEvent } from 'electron'
import { join, basename, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { Store } from './store'
import { SSHService } from './ssh'
import { decryptBackup, encryptBackup } from './crypto'
import { downloadBackup, testCloud, uploadBackup } from './cloud'
import { hostSchema, snippetSchema, identityInputSchema, settingsSchema, connectSchema, forwardSchema } from '../src/shared/schema'

if (process.env.POSTERN_USER_DATA) app.setPath('userData', process.env.POSTERN_USER_DATA)
if (process.platform === 'win32') app.setAppUserModelId('io.postern.desktop')
const ownsInstance = app.requestSingleInstanceLock()
if (!ownsInstance) app.quit()
let win: BrowserWindow | null = null
let ssh: SSHService
let store: Store
let closing = false
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
const idSchema = z.string().min(1).max(100)
const pathInput = z.object({ sessionId: idSchema, path: z.string().min(1).max(4096).refine(s => !s.includes('\0')) })
const backupInput = z.object({ passphrase: z.string().min(12).max(1024), target: z.enum(['cloud', 'file']) })
const restoreInput = z.object({ passphrase: z.string().min(1).max(1024), source: z.enum(['cloud', 'file']) })
function trusted(event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false
  const url = event.senderFrame.url
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
  try { return fileURLToPath(url) === join(__dirname, '../renderer/index.html') } catch { return false }
}
function handle<T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown): void {
  ipcMain.handle(channel, (event, input) => {
    if (!trusted(event)) throw new Error('请求来源不受信任。')
    const parsed = schema.safeParse(input)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || '参数无效。')
    return action(parsed.data)
  })
}
function registerIpc(): void {
  handle('app:initialize', z.undefined(), () => ({ workspace: store.snapshot(), platform: process.platform, secureStorage: store.secureStorage, version: app.getVersion() }))
  handle('host:save', hostSchema, host => store.transaction(() => {
    if (host.identityId && !store.workspace.identities.some(i => i.id === host.identityId)) throw new Error('所选身份已不存在。')
    const index = store.workspace.hosts.findIndex(h => h.id === host.id)
    if (index < 0) store.workspace.hosts.push(host); else store.workspace.hosts[index] = host
  }))
  handle('host:delete', idSchema, id => store.transaction(() => { store.workspace.hosts = store.workspace.hosts.filter(h => h.id !== id) }))
  handle('snippet:save', snippetSchema, snippet => store.transaction(() => { const index = store.workspace.snippets.findIndex(s => s.id === snippet.id); if (index < 0) store.workspace.snippets.push(snippet); else store.workspace.snippets[index] = snippet }))
  handle('snippet:delete', idSchema, id => store.transaction(() => { store.workspace.snippets = store.workspace.snippets.filter(s => s.id !== id) }))
  handle('identity:create', identityInputSchema, input => store.createIdentity(input))
  handle('identity:delete', idSchema, id => store.transaction(() => {
    if (store.workspace.hosts.some(h => h.identityId === id)) throw new Error('此身份仍被主机使用，请先修改这些主机的身份设置。')
    store.workspace.identities = store.workspace.identities.filter(i => i.id !== id); delete store.secrets[id]
  }))
  handle('identity:pick', z.undefined(), async () => {
    const result = await dialog.showOpenDialog(win!, { title: '导入 SSH 私钥', properties: ['openFile'] })
    if (result.canceled) return null
    if ((await stat(result.filePaths[0])).size > 100000) throw new Error('私钥文件过大。')
    return readFile(result.filePaths[0], 'utf8')
  })
  handle('settings:save', settingsSchema, settings => store.transaction(() => { store.workspace.settings = settings }))
  handle('cloud:save', z.object({ endpoint: z.string().max(2000), username: z.string().max(300), password: z.string().max(10000).optional() }), input => store.saveCloud(input))
  handle('cloud:test', z.undefined(), () => testCloud(store.credentials()))
  handle('backup:create', backupInput, async input => {
    let filePath: string | undefined
    if (input.target === 'file') {
      const result = await dialog.showSaveDialog(win!, { title: '导出加密备份', defaultPath: `Postern-${new Date().toISOString().slice(0, 10)}.postern`, filters: [{ name: 'Postern 加密备份', extensions: ['postern'] }] })
      if (result.canceled || !result.filePath) return { workspace: store.snapshot(), cancelled: true }
      filePath = result.filePath
    }
    const encrypted = await encryptBackup(store.backup(), input.passphrase)
    if (filePath) await writeFile(filePath, encrypted, { mode: 0o600 })
    else { await uploadBackup(store.credentials(), encrypted); await store.transaction(() => { store.workspace.cloud.lastBackup = new Date().toISOString() }) }
    return { workspace: store.snapshot(), cancelled: false }
  })
  handle('backup:restore', restoreInput, async input => {
    let contents: string
    if (input.source === 'file') {
      const result = await dialog.showOpenDialog(win!, { title: '选择加密备份', filters: [{ name: 'Postern 加密备份', extensions: ['postern'] }], properties: ['openFile'] })
      if (result.canceled) return { workspace: store.snapshot(), cancelled: true }
      if ((await stat(result.filePaths[0])).size > 20 * 1024 * 1024) throw new Error('备份文件超过 20 MB 限制。')
      contents = await readFile(result.filePaths[0], 'utf8')
    } else contents = await downloadBackup(store.credentials())
    const backup = await decryptBackup(contents, input.passphrase)
    const confirmation = await dialog.showMessageBox(win!, { type: 'warning', title: '恢复 Postern 备份', message: '用备份替换当前工作区？', detail: `备份时间：${backup.createdAt}\n包含 ${backup.workspace.hosts.length} 台主机、${backup.workspace.identities.length} 个身份。\n恢复将关闭所有连接，并替换主机、身份、命令和已信任指纹；WebDAV 配置保留。当前数据会先保存为本机恢复副本。`, buttons: ['取消', '恢复备份'], defaultId: 0, cancelId: 0 })
    if (confirmation.response !== 1) return { workspace: store.snapshot(), cancelled: true }
    const workspace = await store.restore(backup)
    ssh.closeAll()
    return { workspace, cancelled: false }
  })
  handle('ssh:connect', connectSchema, input => ssh.connect(input))
  handle('ssh:disconnect', idSchema, id => ssh.disconnect(id))
  handle('sftp:list', pathInput, input => ssh.listFiles(input.sessionId, input.path))
  handle('sftp:upload', pathInput, async input => {
    const result = await dialog.showOpenDialog(win!, { title: '上传文件', properties: ['openFile'] })
    if (result.canceled) return null
    const source = result.filePaths[0], target = posix.join(input.path, basename(source))
    const sftp = await ssh.getSftp(input.sessionId)
    await pipeline(createReadStream(source), sftp.createWriteStream(target, { flags: 'wx', mode: 0o600 }))
    return basename(source)
  })
  handle('sftp:download', pathInput, async input => {
    const result = await dialog.showSaveDialog(win!, { title: '下载文件', defaultPath: posix.basename(input.path) })
    if (result.canceled || !result.filePath) return false
    const sftp = await ssh.getSftp(input.sessionId)
    await pipeline(sftp.createReadStream(input.path), createWriteStream(result.filePath, { mode: 0o600 }))
    return true
  })
  handle('forward:start', forwardSchema, input => ssh.startForward(input))
  handle('forward:stop', idSchema, id => ssh.stopForward(id))
  ipcMain.on('ssh:write', (event, input) => { if (!trusted(event)) return; const p = z.object({ sessionId: idSchema, data: z.string().max(100000) }).safeParse(input); if (p.success) ssh.write(p.data.sessionId, p.data.data) })
  ipcMain.on('ssh:resize', (event, input) => { if (!trusted(event)) return; const p = z.object({ sessionId: idSchema, cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300) }).safeParse(input); if (p.success) ssh.resize(p.data.sessionId, p.data.cols, p.data.rows) })
  ipcMain.on('window:action', (event, action) => { if (!trusted(event)) return; if (action === 'minimize') win?.minimize(); else if (action === 'maximize') win?.isMaximized() ? win.unmaximize() : win?.maximize(); else if (action === 'close') win?.close() })
}
function createWindow(): void {
  win = new BrowserWindow({ width: 1440, height: 920, minWidth: 800, minHeight: 600, title: 'Postern', icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png'), backgroundColor: '#f3f2f2', frame: false, show: false, webPreferences: { preload: join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => ssh.closeAll())
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) ssh.closeAll() })
  win.once('ready-to-show', () => win?.show())
  win.on('close', event => {
    if (!closing && ssh.activeCount > 0 && store.workspace.settings.confirmClose) {
      event.preventDefault()
      void dialog.showMessageBox(win!, { type: 'question', message: `关闭 ${ssh.activeCount} 个 SSH 连接并退出？`, buttons: ['继续工作', '关闭连接并退出'], defaultId: 0, cancelId: 0 }).then(result => { if (result.response === 1) { closing = true; ssh.closeAll(); win?.close() } })
    } else ssh.closeAll()
  })
  win.on('closed', () => { win = null; closing = false })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}
if (ownsInstance) app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(webContents === win?.webContents && permission === 'clipboard-sanitized-write'))
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => webContents === win?.webContents && permission === 'clipboard-sanitized-write')
  store = new Store()
  await store.load()
  ssh = new SSHService(store, event => { if (win && !win.isDestroyed()) win.webContents.send('ssh:event', event) }, async (host, fingerprint) => {
    const result = await dialog.showMessageBox(win!, { type: 'question', title: '首次连接：核对主机指纹', message: `信任 ${host}？`, detail: `请通过服务器管理员或可信渠道核对此指纹：\n\n${fingerprint}\n\n确认后，Postern 将记住此服务器；后续指纹变化会阻止连接。`, buttons: ['取消', '信任并连接'], defaultId: 0, cancelId: 0 })
    return result.response === 1
  })
  registerIpc(); createWindow()
  app.on('activate', () => { if (!win) createWindow() })
}).catch(error => { dialog.showErrorBox('Postern 无法启动', `${error.message}\n\n原有数据未被重置。`); app.quit() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => ssh?.closeAll())
