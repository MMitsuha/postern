import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { join, basename, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, userInfo } from 'node:os'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { atomicWriteFile, downloadFile, downloadSize, uploadFile, TransferCancelled } from './file-transfer'
import { Store, type ChooseWorkspace } from './store'
import { endpointSchema, inspectSyncServer, syncLoginSchema, syncRegisterSchema } from './sync'
import { LocalTerminals } from './local-terminal'
import { localOpenSchema } from '../src/shared/local-terminal'
import { SSHService } from './ssh'
import { decryptBackup, encryptBackup } from './crypto'
import { downloadBackup, testCloud } from './cloud'
import { SessionLogs } from './session-log'
import { Transfers } from './transfers'
import { initLogging, log, logError, logPath } from './log'
import { normalizeWindowState, type WindowState } from './window-state'
import { planDownloadTargets } from './download-paths'
import { UpdateService } from './update'
import { updateTarget, type UpdateInfo } from '../src/shared/update'
import { parseSshConfig } from '../src/shared/ssh-config'
import { planSshImport } from '../src/shared/ssh-import'
import { parseKnownHosts } from '../src/shared/known-hosts'
import { applyHostEdit, applySnippetEdit, sameIdentity } from '../src/shared/edit'
import { editTunnel, removeTunnel, sameTunnelTarget } from '../src/shared/tunnels'
import { tunnelSchema } from '../src/shared/schema'
import { terminalInputLimit } from '../src/shared/terminal-input'
import { maxFileSelection, hostSchema, snippetSchema, identitySchema, identityInputSchema, settingsSchema, connectSchema, forwardSchema } from '../src/shared/schema'
import type { KnownHost, SessionEvent } from '../src/shared/api'

declare const __POSTERN_UPDATE_URL__: string
declare const __POSTERN_UPDATE_PUBLIC_KEY__: string

if (process.env.POSTERN_USER_DATA) app.setPath('userData', process.env.POSTERN_USER_DATA)
if (process.platform === 'win32') app.setAppUserModelId('io.postern.desktop')
const ownsInstance = app.requestSingleInstanceLock()
if (!ownsInstance) app.quit()
const appIcon = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
let win: BrowserWindow | null = null
let ssh: SSHService
let local: LocalTerminals
const sessionCount = () => ssh.activeCount + local.activeCount
function closeSessions() { ssh.closeAll(); local.closeAll() }
function checkSession(id: string) {
  if (ssh.describe(id) || local.describe(id)) throw new Error('此会话已经打开。')
  if (sessionCount() >= 20) throw new Error('最多同时打开 20 个会话。')
}
let store: Store
let closing = false
let quitting = false
let closePromptOpen = false
let quitPromptOpen = false
let windowStateTimer: ReturnType<typeof setTimeout> | null = null
const sessionLogs = new SessionLogs()
let transfers: Transfers
let updates: UpdateService
let lastUpdateInfo: UpdateInfo | null = null
let lastUpdatePath = ''

let reportedCrash = false
process.on('uncaughtException', error => {
  logError('uncaughtException', error)
  if (!reportedCrash && app.isReady()) {
    reportedCrash = true
    dialog.showErrorBox('Postern 遇到未处理的错误', `${message(error)}\n\n日志：${logPath() || app.getPath('userData')}`)
  }
})
process.on('unhandledRejection', reason => logError('unhandledRejection', reason))

const idSchema = z.string().min(1).max(100)
const remotePath = z.string().min(1).max(4096).refine(value => !value.includes('\0'))
const pathInput = z.object({ sessionId: idSchema, path: remotePath })
const renameInput = z.object({ sessionId: idSchema, from: remotePath, to: remotePath })
const removeInput = z.object({ sessionId: idSchema, paths: z.array(remotePath).min(1).max(maxFileSelection) })
const downloadInput = z.object({ sessionId: idSchema, paths: z.array(remotePath).min(1).max(maxFileSelection) })
const promptInput = z.object({ sessionId: idSchema, requestId: idSchema, responses: z.array(z.string().max(10000)).max(16) })
const backupInput = z.object({ passphrase: z.string().min(12).max(1024), target: z.enum(['cloud', 'file']) })
const restoreInput = z.object({ passphrase: z.string().min(1).max(1024), source: z.enum(['cloud', 'file']) })

function trusted(event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false
  const url = event.senderFrame.url
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
  try { return fileURLToPath(url) === join(__dirname, '../renderer/index.html') } catch { return false }
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function handle<T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown): void {
  ipcMain.handle(channel, (event, input) => {
    if (!trusted(event)) throw new Error('请求来源不受信任。')
    const parsed = schema.safeParse(input)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || '参数无效。')
    return action(parsed.data)
  })
}
function knownHostList(): KnownHost[] {
  return Object.entries(store.knownHosts)
    .map(([host, value]) => ({ host, fingerprints: value.split('\n').filter(Boolean) }))
    .filter(entry => entry.fingerprints.length > 0)
    .sort((a, b) => a.host.localeCompare(b.host))
}
function safeUsername(): string { try { return userInfo().username } catch { return 'root' } }
function chooseWorkspace({ endpoint, username }: { endpoint: string; username: string }): ChooseWorkspace {
  return async () => {
    if (!win || win.isDestroyed()) return 'cancel'
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', title: '选择同步工作区', message: `如何关联账号 ${username}？`,
      detail: `服务器：${endpoint}\n\n仅使用新账号：关闭连接，保留本机恢复副本，切换到新账号的工作区。不会上传原有数据。\n\n合并并上传：本机主机、SSH 私钥和密码、信任指纹、命令片段、偏好及 WebDAV 凭据将与此账号同步。`,
      buttons: ['取消', '仅使用新账号', '合并并上传本机数据'], defaultId: 0, cancelId: 0
    })
    return response === 2 ? 'merge' : response === 1 ? 'separate' : 'cancel'
  }
}
function safeFilename(value: string): string { return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 80) || 'session' }
function licensesFolder(): string { return app.isPackaged ? join(process.resourcesPath, 'licenses') : join(app.getAppPath(), '.cache', 'postern-licenses') }

async function importSshConfig() {
  const result = await dialog.showOpenDialog(win!, { title: '导入 OpenSSH 配置', defaultPath: join(homedir(), '.ssh', 'config'), properties: ['openFile'] })
  if (result.canceled || !result.filePaths[0]) return null
  const info = await stat(result.filePaths[0])
  if (info.size > 2 * 1024 * 1024) throw new Error('配置文件超过 2 MB 限制。')
  const parsed = parseSshConfig(await readFile(result.filePaths[0], 'utf8'), { defaultUsername: safeUsername() })
  const plan = planSshImport(parsed.hosts, store.workspace.hosts, () => randomUUID())
  const workspace = plan.hosts.length ? await store.transaction(() => { store.workspace.hosts.push(...plan.hosts) }) : store.snapshot()
  log('info', `OpenSSH import: ${plan.hosts.length} hosts imported, ${plan.skipped} skipped`)
  return { workspace, imported: plan.hosts.length, skipped: plan.skipped, warnings: [...parsed.warnings, ...plan.warnings] }
}
async function importKnownHostsFile() {
  const result = await dialog.showOpenDialog(win!, { title: '导入 known_hosts', defaultPath: join(homedir(), '.ssh', 'known_hosts'), properties: ['openFile'] })
  if (result.canceled || !result.filePaths[0]) return null
  const info = await stat(result.filePaths[0])
  if (info.size > 5 * 1024 * 1024) throw new Error('known_hosts 超过 5 MB 限制。')
  const parsed = parseKnownHosts(await readFile(result.filePaths[0], 'utf8'))
  let imported = 0
  await store.transaction(() => {
    for (const entry of parsed.entries) {
      const existing = new Set((store.knownHosts[entry.host] ?? '').split('\n').filter(Boolean))
      if (existing.has(entry.fingerprint)) continue
      existing.add(entry.fingerprint)
      store.knownHosts[entry.host] = [...existing].join('\n')
      imported++
    }
  })
  log('info', `known_hosts import: ${imported} fingerprints imported`)
  return { knownHosts: knownHostList(), imported, skipped: parsed.skipped + parsed.entries.length - imported }
}

function sendCommand(command: string): void { if (win && !win.isDestroyed()) win.webContents.send('app:command', command) }
function buildMenu(): Menu {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') template.push({
    label: app.name,
    submenu: [
      { label: '关于 Postern', click: () => void showAbout() },
      { type: 'separator' }, { role: 'services' }, { type: 'separator' },
      { role: 'hide', label: '隐藏 Postern' }, { role: 'hideOthers', label: '隐藏其他' }, { role: 'unhide', label: '全部显示' },
      { type: 'separator' }, { role: 'quit', label: '退出 Postern' }
    ]
  })
  template.push({
    label: '文件',
    submenu: [
      { label: '新建主机', accelerator: isMac ? 'Cmd+N' : 'Ctrl+Shift+N', click: () => sendCommand('new-host') },
      { label: '本地终端', accelerator: isMac ? 'Cmd+Option+T' : 'Ctrl+Alt+T', click: () => sendCommand('local-terminal') },
      { label: '快速连接', accelerator: isMac ? 'Cmd+T' : 'Ctrl+Shift+T', click: () => sendCommand('quick-connect') },
      { label: '导入 OpenSSH 配置…', click: () => sendCommand('import-ssh-config') },
      { label: '导入 known_hosts…', click: () => sendCommand('import-known-hosts') },
      { type: 'separator' },
      { label: '关闭当前会话', accelerator: isMac ? 'Cmd+W' : 'Ctrl+Shift+W', click: () => sendCommand('close-session') },
      { type: 'separator' },
      { label: '偏好设置', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('open-settings') },
      ...(isMac ? [{ role: 'close' as const, label: '关闭窗口', accelerator: 'Cmd+Shift+W' }] : [{ label: '关闭窗口', click: () => win?.close() }, { label: '退出 Postern', click: () => app.quit() }])
    ]
  })
  template.push({
    label: '编辑',
    submenu: isMac ? [
      { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' },
      { role: 'pasteAndMatchStyle', label: '粘贴为纯文本' }, { role: 'delete', label: '删除' }, { role: 'selectAll', label: '全选' }
    ] : [
      // No application accelerators on Windows/Linux: Ctrl+C, Ctrl+V and Ctrl+W
      // must reach the terminal as SIGINT, paste and word-erase.
      { label: '撤销', click: () => win?.webContents.undo() }, { label: '重做', click: () => win?.webContents.redo() }, { type: 'separator' },
      { label: '剪切', click: () => win?.webContents.cut() }, { label: '复制', click: () => win?.webContents.copy() }, { label: '粘贴', click: () => win?.webContents.paste() },
      { type: 'separator' }, { label: '全选', click: () => win?.webContents.selectAll() }
    ]
  })
  template.push({
    label: '会话',
    submenu: [
      { label: '命令面板', accelerator: 'CmdOrCtrl+Shift+P', click: () => sendCommand('command-palette') },
      { label: '搜索终端内容', accelerator: isMac ? 'Cmd+F' : 'Ctrl+Shift+F', click: () => sendCommand('search-terminal') },
      { label: '重新连接当前会话', accelerator: isMac ? 'Cmd+Shift+R' : 'Ctrl+Shift+R', click: () => sendCommand('reconnect-session') },
      { label: '拆分当前窗格', accelerator: isMac ? 'Cmd+Shift+D' : 'Ctrl+Shift+D', click: () => sendCommand('toggle-split') },
      { type: 'separator' },
      { label: '记录会话日志', click: () => sendCommand('toggle-session-log') },
      { type: 'separator' },
      { label: '下一个会话', accelerator: 'Ctrl+Tab', click: () => sendCommand('next-session') },
      { label: '上一个会话', accelerator: 'Ctrl+Shift+Tab', click: () => sendCommand('previous-session') }
    ]
  })
  template.push({
    label: '视图',
    submenu: [
      { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
      { type: 'separator' }, { role: 'togglefullscreen', label: '切换全屏' },
      ...(app.isPackaged ? [] : [{ type: 'separator' as const }, { role: 'reload' as const, label: '重新加载' }, { role: 'toggleDevTools' as const, label: '开发者工具' }])
    ]
  })
  template.push({
    label: '窗口',
    submenu: process.platform === 'darwin'
      ? [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '缩放' }, { type: 'separator' }, { role: 'front', label: '前置全部窗口' }]
      : [{ label: '最小化', click: () => win?.minimize() }, { label: '关闭窗口', click: () => win?.close() }]
  })
  template.push({
    label: '帮助',
    submenu: [
      { label: '打开日志文件夹', click: () => void openFolderWithError(join(app.getPath('userData'), 'logs')) },
      { label: '打开数据文件夹', click: () => void openFolderWithError(app.getPath('userData')) },
      { label: '第三方许可', click: () => void openFolderWithError(licensesFolder()) },
      { type: 'separator' },
      { label: '关于 Postern', click: () => void showAbout() }
    ]
  })
  return Menu.buildFromTemplate(template)
}
async function showAbout(): Promise<void> {
  const options: Electron.MessageBoxOptions = {
    type: 'info', title: '关于 Postern', message: `Postern ${app.getVersion()}`,
    detail: `跨平台 SSH 工作区\n\nElectron ${process.versions.electron}\nChromium ${process.versions.chrome}\nNode.js ${process.versions.node}`,
    buttons: ['好'], defaultId: 0
  }
  await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
}
async function openFolder(path: string): Promise<void> {
  const error = await shell.openPath(path)
  if (error) throw new Error(`无法打开文件夹：${error}`)
}
async function openFolderWithError(path: string): Promise<void> {
  try { await openFolder(path) }
  catch (error) {
    const options: Electron.MessageBoxOptions = { type: 'error', title: '无法打开文件夹', message: message(error), buttons: ['好'] }
    await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  }
}
async function readWindowState(): Promise<WindowState> {
  const displays = screen.getAllDisplays().map(display => display.workArea)
  const primary = screen.getPrimaryDisplay().workArea
  const defaults = { width: Math.min(1440, primary.width), height: Math.min(920, primary.height), maximized: false }
  try {
    const saved = JSON.parse(await readFile(join(app.getPath('userData'), 'window-state.json'), 'utf8'))
    return normalizeWindowState(saved, displays, defaults)
  } catch { return normalizeWindowState(undefined, displays, defaults) }
}
function saveWindowState(): void {
  if (!win || win.isDestroyed()) return
  const bounds = win.getNormalBounds()
  void writeFile(join(app.getPath('userData'), 'window-state.json'), JSON.stringify({ ...bounds, maximized: win.isMaximized() })).catch(error => logError('window state', error))
}
function scheduleWindowStateSave(): void {
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(saveWindowState, 400)
}

function registerIpc(): void {
  handle('app:initialize', z.undefined(), () => ({ workspace: store.snapshot(), localProfiles: local.profiles, platform: process.platform, secureStorage: store.secureStorage, version: app.getVersion() }))
  handle('host:save', z.object({ host: hostSchema, original: hostSchema.optional() }), ({ host, original }) =>
    store.transaction(() => applyHostEdit(store.workspace, host, original)))
  handle('host:delete', idSchema, id => store.transaction(() => {
    if (store.workspace.tunnels?.some(rule => rule.hostId === id)) throw new Error('请先移除或修改关联的隧道规则。')
    const dependents = store.workspace.hosts.filter(host => host.proxyJumpId === id)
    if (dependents.length) throw new Error(`此主机正被 ${dependents.length} 台主机用作跳板机，请先修改这些主机。`)
    store.workspace.hosts = store.workspace.hosts.filter(host => host.id !== id)
  }))
  handle('snippet:save', z.object({ snippet: snippetSchema, original: snippetSchema.optional() }), ({ snippet, original }) =>
    store.transaction(() => applySnippetEdit(store.workspace, snippet, original)))
  handle('snippet:delete', idSchema, id => store.transaction(() => { store.workspace.snippets = store.workspace.snippets.filter(snippet => snippet.id !== id) }))
  handle('identity:create', identityInputSchema, input => store.createIdentity(input))
  handle('identity:rename', identitySchema.pick({ id: true, name: true }), ({ id, name }) => store.transaction(() => {
    const identity = store.workspace.identities.find(item => item.id === id)
    if (!identity) throw new Error('此身份已不存在。')
    identity.name = name
  }))
  handle('identity:delete', z.object({ id: idSchema, original: identitySchema.optional() }), ({ id, original }) => store.transaction(() => {
    const current = store.workspace.identities.find(identity => identity.id === id)
    if (!current || (original && !sameIdentity(current, original))) throw new Error('身份已更改或移除，请重新确认。')
    if (store.workspace.hosts.some(host => host.identityId === id)) throw new Error('此身份仍被主机使用，请先修改这些主机的身份设置。')
    store.workspace.identities = store.workspace.identities.filter(identity => identity.id !== id); delete store.secrets[id]
  }))
  handle('identity:pick', z.undefined(), async () => {
    const result = await dialog.showOpenDialog(win!, { title: '导入 SSH 私钥', properties: ['openFile'] })
    if (result.canceled) return null
    if ((await stat(result.filePaths[0])).size > 100000) throw new Error('私钥文件过大。')
    return readFile(result.filePaths[0], 'utf8')
  })
  handle('settings:save', settingsSchema, settings => store.transaction(() => { store.workspace.settings = settings }))
  handle('sync:inspect', endpointSchema, inspectSyncServer)
  handle('sync:status', z.undefined(), () => store.syncStatus())
  handle('sync:login', syncLoginSchema, input => store.syncLogin(input, chooseWorkspace(input)))
  handle('sync:register', syncRegisterSchema, input => store.syncRegister(input, chooseWorkspace(input)))
  handle('sync:run', z.undefined(), () => store.syncRun())
  handle('sync:logout', z.undefined(), () => store.syncLogout())
  handle('cloud:save', z.object({ endpoint: z.string().max(2000), username: z.string().max(300), password: z.string().max(10000).optional() }), input => store.saveCloud(input))
  handle('cloud:test', z.undefined(), () => testCloud(store.credentials()))
  handle('backup:create', backupInput, async input => {
    if (input.target === 'file') {
      const result = await dialog.showSaveDialog(win!, { title: '导出加密备份', defaultPath: `Postern-${new Date().toISOString().slice(0, 10)}.postern`, filters: [{ name: 'Postern 加密备份', extensions: ['postern'] }] })
      if (result.canceled || !result.filePath) return { workspace: store.snapshot(), cancelled: true }
      await atomicWriteFile(result.filePath, await encryptBackup(store.backup(), input.passphrase))
    } else await store.backupToCloud(input.passphrase)
    log('info', `encrypted backup created (${input.target})`)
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
    transfers.cancelAll(); await sessionLogs.stopAll(); closeSessions()
    log('info', 'workspace restored from encrypted backup')
    return { workspace, cancelled: false }
  })
  handle('local:open', localOpenSchema, input => {
    checkSession(input.sessionId)
    local.open(input)
  })
  handle('ssh:connect', connectSchema, async input => {
    checkSession(input.sessionId)
    try { await ssh.connect(input); log('info', `SSH session ${input.sessionId} connected`) }
    catch (error) { log('warn', `SSH session ${input.sessionId} failed: ${message(error)}`); throw error }
  })
  handle('ssh:disconnect', idSchema, async id => { await sessionLogs.stop(id); transfers.cancelForSession(id); local.disconnect(id); ssh.disconnect(id) })
  handle('snippet:run', z.strictObject({
    sessionId: idSchema, requestId: idSchema, snippetId: idSchema, command: snippetSchema.shape.command
  }), input => ssh.runSnippet(input))
  handle('snippet:cancel', z.strictObject({ sessionId: idSchema, requestId: idSchema }), input => ssh.cancelSnippet(input.sessionId, input.requestId))
  handle('ssh:prompt-answer', promptInput, input => ssh.answerPrompt(input.sessionId, input.requestId, input.responses))
  handle('ssh:prompt-cancel', z.object({ sessionId: idSchema, requestId: idSchema }), input => ssh.cancelPrompt(input.sessionId, input.requestId))
  handle('session:log-start', idSchema, async id => {
    const host = ssh.describe(id)
    const name = host?.name ?? local.describe(id)
    if (!name) throw new Error('请先连接此会话，再记录日志。')
    const result = await dialog.showSaveDialog(win!, { title: '记录会话日志', defaultPath: `Postern-${safeFilename(name)}-${new Date().toISOString().slice(0, 10)}.log`, filters: [{ name: '终端日志', extensions: ['log'] }] })
    if (result.canceled || !result.filePath) return null
    const label = name.replace(/[\r\n]+/g, ' ')
    const path = await sessionLogs.start(id, result.filePath, `${label} — ${host ? host.username + '@' + host.address + ':' + host.port : '本地终端'} — ${new Date().toISOString()}`)
    log('info', `session logging started for ${name}`)
    return path
  })
  handle('session:log-stop', idSchema, async id => {
    const path = await sessionLogs.stop(id)
    if (path) log('info', 'session logging stopped')
    return path
  })
  handle('sftp:home', idSchema, id => ssh.homeDirectory(id))
  handle('sftp:list', pathInput, input => ssh.listFiles(input.sessionId, input.path))
  handle('sftp:upload', pathInput, async input => {
    const result = await dialog.showOpenDialog(win!, { title: '上传文件', properties: ['openFile', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return { names: [], failed: [], cancelled: true }
    const sftp = await ssh.getSftp(input.sessionId)
    const names: string[] = [], failed: { name: string; error: string }[] = []
    for (const source of result.filePaths) {
      const name = basename(source), target = posix.join(input.path, name)
      try {
        const size = (await stat(source)).size
        await transfers.run('upload', input.sessionId, name, size, options => uploadFile(sftp, source, target, options))
        names.push(name)
      } catch (error) {
        if (error instanceof TransferCancelled) continue
        failed.push({ name, error: message(error) })
      }
    }
    return { names, failed, cancelled: false }
  })
  handle('sftp:download', downloadInput, async input => {
    let destination: string
    const single = input.paths.length === 1
    if (single) {
      const result = await dialog.showSaveDialog(win!, { title: '下载文件', defaultPath: posix.basename(input.paths[0]) })
      if (result.canceled || !result.filePath) return { names: [], failed: [], cancelled: true }
      destination = result.filePath
    } else {
      const result = await dialog.showOpenDialog(win!, { title: '选择下载文件夹', properties: ['openDirectory', 'createDirectory'] })
      if (result.canceled || !result.filePaths[0]) return { names: [], failed: [], cancelled: true }
      destination = result.filePaths[0]
    }
    const plan = planDownloadTargets(input.paths, destination, single)
    const failed: { name: string; error: string }[] = [...plan.skipped]
    const conflicts: string[] = []
    if (!single && plan.targets.length) {
      for (const item of plan.targets) {
        try { await stat(item.target); conflicts.push(item.name) } catch { /* new file */ }
      }
      if (conflicts.length) {
        const confirmation = await dialog.showMessageBox(win!, { type: 'warning', title: '替换同名文件？', message: `${conflicts.length} 个文件已存在于下载文件夹。`, detail: `将替换：${conflicts.slice(0, 8).join('、')}${conflicts.length > 8 ? '…' : ''}`, buttons: ['取消', '替换文件'], defaultId: 0, cancelId: 0 })
        if (confirmation.response !== 1) return { names: [], failed: [], cancelled: true }
      }
    }
    const sftp = await ssh.getSftp(input.sessionId)
    const names: string[] = []
    for (const item of plan.targets) {
      try {
        const total = await downloadSize(sftp, item.source)
        const overwrite = single || conflicts.includes(item.name)
        await transfers.run('download', input.sessionId, item.name, total, options => downloadFile(sftp, item.source, item.target, { ...options, overwrite }))
        names.push(item.name)
      } catch (error) {
        if (error instanceof TransferCancelled) continue
        failed.push({ name: item.name, error: message(error) })
      }
    }
    return { names, failed, cancelled: false }
  })
  handle('sftp:mkdir', pathInput, input => ssh.createDirectory(input.sessionId, input.path))
  handle('sftp:rename', renameInput, input => {
    const root = (value: string) => !value.startsWith('/') || posix.normalize(value) === '/'
    if (root(input.from) || root(input.to)) throw new Error('不能重命名根目录。')
    return ssh.rename(input.sessionId, input.from, input.to)
  })
  handle('sftp:remove', removeInput, input => ssh.remove(input.sessionId, input.paths))
  handle('sftp:cancel-transfer', idSchema, id => transfers.cancel(id))
  handle('forward:start', forwardSchema, input => ssh.startForward(input))
  handle('tunnel:save', z.object({ rule: tunnelSchema, original: tunnelSchema.optional() }), ({ rule, original }) =>
    store.transaction(() => {
      if (original && !sameTunnelTarget(original, rule) && ssh.hasTunnel(rule.id)) throw new Error('请先停止隧道再修改转发设置。')
      editTunnel(store.workspace, rule, original)
    }))
  handle('tunnel:delete', tunnelSchema, rule => store.transaction(() => {
    if (ssh.hasTunnel(rule.id)) throw new Error('请先停止隧道再删除。')
    removeTunnel(store.workspace, rule)
  }))
  handle('tunnel:start', z.object({ sessionId: idSchema, rule: tunnelSchema }), ({ sessionId, rule }) => ssh.startTunnel(sessionId, rule))
  handle('forward:stop', idSchema, id => ssh.stopForward(id))
  handle('known-hosts:list', z.undefined(), () => knownHostList())
  handle('known-hosts:forget', z.string().min(1).max(400), host => store.transaction(() => { delete store.knownHosts[host] }).then(() => knownHostList()))
  handle('import:ssh-config', z.undefined(), () => importSshConfig())
  handle('import:known-hosts', z.undefined(), () => importKnownHostsFile())
  handle('app:read-clipboard', z.undefined(), async () => {
    const text = await clipboard.readText()
    if (text.length > 1024 * 1024) throw new Error('剪贴板内容过长，请分段粘贴。')
    return text
  })
  handle('app:open-external', z.string().url().max(2000).refine(value => /^https?:$/.test(new URL(value).protocol), '只能打开网页链接。'), url => shell.openExternal(url))
  handle('app:open-data', z.undefined(), () => openFolder(app.getPath('userData')))
  handle('app:open-logs', z.undefined(), () => openFolder(join(app.getPath('userData'), 'logs')))
  handle('app:open-licenses', z.undefined(), () => openFolder(licensesFolder()))
  handle('update:status', z.undefined(), () => ({ configured: updates.configured, currentVersion: app.getVersion(), target: updates.checkingTarget }))
  handle('update:check', z.undefined(), async () => {
    lastUpdateInfo = await updates.check()
    if (lastUpdateInfo) log('info', `update available: ${lastUpdateInfo.version} (${lastUpdateInfo.target})`)
    return lastUpdateInfo
  })
  handle('update:download', z.undefined(), async () => {
    if (!lastUpdateInfo) throw new Error('请先检查更新。')
    const directory = (!app.isPackaged && process.env.POSTERN_UPDATE_DOWNLOAD_DIR) || join(app.getPath('downloads'), 'Postern Updates')
    const result = await updates.download(lastUpdateInfo, directory, progress => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', progress) })
    lastUpdatePath = join(directory, result.name)
    log('info', `update downloaded: ${lastUpdateInfo.version} (${lastUpdateInfo.target})`)
    return result
  })
  handle('update:reveal', z.undefined(), async () => {
    if (!lastUpdatePath) throw new Error('尚无可显示的更新包。')
    shell.showItemInFolder(lastUpdatePath)
  })
  handle('update:cancel', z.undefined(), () => updates.cancel())
  ipcMain.on('ssh:write', (event, input) => { if (!trusted(event)) return; const parsed = z.object({ sessionId: idSchema, data: z.string().max(terminalInputLimit) }).safeParse(input); if (parsed.success) (local.describe(parsed.data.sessionId) ? local : ssh).write(parsed.data.sessionId, parsed.data.data) })
  ipcMain.on('ssh:resize', (event, input) => { if (!trusted(event)) return; const parsed = z.object({ sessionId: idSchema, cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300) }).safeParse(input); if (parsed.success) (local.describe(parsed.data.sessionId) ? local : ssh).resize(parsed.data.sessionId, parsed.data.cols, parsed.data.rows) })
  ipcMain.on('app:log-error', (event, input) => { if (!trusted(event)) return; const parsed = z.string().max(20000).safeParse(input); if (parsed.success) log('error', `renderer: ${parsed.data}`) })
  ipcMain.on('window:action', (event, action) => {
    if (!trusted(event)) return
    if (action === 'minimize') win?.minimize()
    else if (action === 'maximize') win?.isMaximized() ? win.unmaximize() : win?.maximize()
    else if (action === 'close') win?.close()
  })
}

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#161b29' : '#f5f6fa'
}

function createWindow(state: WindowState): void {
  const isMac = process.platform === 'darwin'
  win = new BrowserWindow({
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    width: state.width, height: state.height, minWidth: 900, minHeight: 640,
    title: 'Postern', icon: appIcon,
    backgroundColor: windowBackground(), show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 15, y: 16 } } : { frame: false }),
    webPreferences: { preload: join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', (_event, details) => {
    logError('renderer process gone', new Error(details.reason))
    closeSessions()
    void sessionLogs.stopAll(); transfers.cancelAll()
    if (!closing) void dialog.showMessageBox(win!, { type: 'error', title: '界面进程已停止', message: 'Postern 的界面进程意外退出。', detail: `原因：${details.reason}\n\n可以重新加载界面；已建立的 SSH 连接已断开。`, buttons: ['退出', '重新加载'], defaultId: 1, cancelId: 0 }).then(result => { if (result.response === 1) win?.reload(); else win?.close() })
  })
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return
    void sessionLogs.stopAll(); transfers.cancelAll(); closeSessions()
  })
  win.once('ready-to-show', () => { if (state.maximized) win?.maximize(); win?.show() })
  win.on('resize', scheduleWindowStateSave)
  win.on('move', scheduleWindowStateSave)
  win.on('close', event => {
    saveWindowState()
    if (closePromptOpen) { event.preventDefault(); return }
    if (!closing && sessionCount() > 0 && store.workspace.settings.confirmClose) {
      event.preventDefault()
      closePromptOpen = true
      const action = process.platform === 'darwin' ? '关闭窗口' : '退出'
      void dialog.showMessageBox(win!, { type: 'question', message: `关闭 ${sessionCount()} 个会话并${action}？`, buttons: ['继续工作', `关闭连接并${action}`], defaultId: 0, cancelId: 0 }).then(async result => {
        closePromptOpen = false
        if (result.response === 1) {
          closing = true
          closeSessions(); transfers.cancelAll(); await sessionLogs.stopAll()
          win?.close()
        }
      })
    } else { closeSessions(); void sessionLogs.stopAll(); transfers.cancelAll() }
  })
  win.on('closed', () => { win = null; closing = false })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

if (ownsInstance) app.whenReady().then(async () => {
  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground())
  })
  await initLogging()
  if (!app.isPackaged) app.dock?.setIcon(appIcon)
  Menu.setApplicationMenu(buildMenu())
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(webContents === win?.webContents && permission === 'clipboard-sanitized-write'))
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => webContents === win?.webContents && permission === 'clipboard-sanitized-write')
  store = new Store()
  await store.load(true)
  store.startAutoSync(event => {
    if (event.type === 'switched') {
      transfers.cancelAll()
      closeSessions()
      void sessionLogs.stopAll()
    }
    if (win && !win.isDestroyed()) win.webContents.send('sync:event', event)
  })
  const bakedUpdateUrl = typeof __POSTERN_UPDATE_URL__ === 'string' ? __POSTERN_UPDATE_URL__ : ''
  const bakedUpdateKey = typeof __POSTERN_UPDATE_PUBLIC_KEY__ === 'string' ? __POSTERN_UPDATE_PUBLIC_KEY__ : ''
  updates = new UpdateService({
    url: (!app.isPackaged && process.env.POSTERN_UPDATE_URL) || bakedUpdateUrl,
    publicKey: (!app.isPackaged && process.env.POSTERN_UPDATE_PUBLIC_KEY) || bakedUpdateKey,
    currentVersion: app.getVersion(),
    target: updateTarget()
  })
  transfers = new Transfers(event => { if (win && !win.isDestroyed()) win.webContents.send('sftp:transfer', event) })
  function emitSession(event: SessionEvent) {
    if (event.type === 'data') sessionLogs.write(event.sessionId, event.data ?? '')
    if (event.type === 'closed' || event.type === 'error') { void sessionLogs.stop(event.sessionId); transfers.cancelForSession(event.sessionId) }
    if (win && !win.isDestroyed()) win.webContents.send('ssh:event', event)
  }
  local = new LocalTerminals(emitSession)
  ssh = new SSHService(store, emitSession, async (host, fingerprint, label) => {
    const result = await dialog.showMessageBox(win!, { type: 'question', title: '首次连接：核对主机指纹', message: `信任 ${label ?? host}？`, detail: `请通过服务器管理员或可信渠道核对此指纹：\n\n${fingerprint}\n\n${label ? `连接地址：${host}\n\n` : ''}确认后，Postern 将记住此服务器；后续指纹变化会阻止连接。`, buttons: ['取消', '信任并连接'], defaultId: 0, cancelId: 0 })
    return result.response === 1
  })
  registerIpc()
  createWindow(await readWindowState())
  app.on('activate', () => { if (!win) void readWindowState().then(createWindow) })
  log('info', 'Postern ready')
}).catch(error => {
  logError('startup', error)
  dialog.showErrorBox('Postern 无法启动', `${message(error)}\n\n原有数据未被重置。\n日志：${logPath()}`)
  app.quit()
})
app.on('before-quit', event => {
  if (quitting || !ssh || sessionCount() === 0 || !store?.workspace.settings.confirmClose) return
  event.preventDefault()
  if (quitPromptOpen || closePromptOpen) return
  quitPromptOpen = true
  const options = { type: 'question' as const, message: `关闭 ${sessionCount()} 个会话并退出？`, buttons: ['继续工作', '关闭连接并退出'], defaultId: 0, cancelId: 0 }
  void (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then(async result => {
    quitPromptOpen = false
    if (result.response !== 1) return
    quitting = true
    closeSessions(); transfers.cancelAll(); await sessionLogs.stopAll()
    app.quit()
  })
})
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => { store?.stopAutoSync(); ssh?.closeAll(); local?.closeAll(); void sessionLogs.stopAll(); transfers?.cancelAll(); updates?.cancel() })
