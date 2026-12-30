import { TeamClient } from './team-client'
import { sendPreviewInvite } from './preview-invite'
import { allowsMobilePreview, previewInviteRequest } from '../src/shared/preview-invite'
import { matchesRoute } from '../src/shared/connection-route'
import { Collaboration } from './collaboration'
import { clientOp,teamOpen } from '../src/shared/team'
import { AutoImport } from './auto-import'
import { Peripherals } from './peripherals'
import { generateCommand, importCandidates } from './integrations'
import { cloudAction, candidateSchema, modelSchema, providerSchema, ioSchema } from '../src/shared/integrations'
import { bindings, desktopSchema, initialDesktop, shortcutMap } from '../src/shared/desktop'
import { ExternalEdits } from './external-edit'
import {deviceKey} from './private-files'
import { archiveFile, searchArchive,pruneArchives,readArchive } from './archive'
import { DeviceLock, CommandHistory, configureLock, historyRequest } from './device'
import { app, Notification, safeStorage, powerMonitor, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, userInfo } from 'node:os'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { atomicWriteFile } from './file-transfer'
import { Store, type ChooseWorkspace } from './store'
import { endpointSchema, inspectSyncServer, syncLoginSchema, syncRegisterSchema } from './sync'
import { LocalTerminals } from './local-terminal'
import { localOpenSchema } from '../src/shared/local-terminal'
import { SSHService } from './ssh'
import { decryptBackup, encryptBackup } from './crypto'
import { downloadBackup, testCloud } from './cloud'
import { SessionLogs } from './session-log'
import {TransferIndex} from './transfer-index'
import { Transfers } from './transfers'
import { initLogging, log, logError, logPath } from './log'
import { normalizeWindowState, type WindowState } from './window-state'
import { registerSftp } from './sftp-ipc'
import { registerRemoteTrash, cancelRemoteTrash } from './remote-trash'
import { registerRemoteSearch, cancelRemoteSearches } from './remote-search'
import { registerTmux } from './tmux'
import { registerContinuity } from './continuity-ipc'
import { UpdateService } from './update'
import { updateTarget, type UpdateInfo } from '../src/shared/update'
import { parseSshConfig } from '../src/shared/ssh-config'
import { planSshImport } from '../src/shared/ssh-import'
import { parseKnownHosts } from '../src/shared/known-hosts'
import { applyHostEdit, applySnippetEdit, sameIdentity } from '../src/shared/edit'
import { applyHostBatch, hostBatchSchema } from '../src/shared/host-batch'
import { editTunnel, removeTunnel, sameTunnelTarget } from '../src/shared/tunnels'
import { editGroup } from '../src/shared/groups'
import { groupSchema, tunnelSchema } from '../src/shared/schema'
import { terminalInputLimit } from '../src/shared/terminal-input'
import { hostSchema, snippetSchema, identitySchema, identityInputSchema, settingsSchema, connectSchema, forwardSchema } from '../src/shared/schema'
import { outputAlerts, type KnownHost, type SessionEvent } from '../src/shared/api'

declare const __POSTERN_UPDATE_URL__: string
declare const __POSTERN_UPDATE_PUBLIC_KEY__: string

if (process.env.POSTERN_USER_DATA) app.setPath('userData', process.env.POSTERN_USER_DATA)
if (process.platform === 'win32') app.setAppUserModelId('io.postern.desktop')
const ownsInstance = app.requestSingleInstanceLock()
if (!ownsInstance) app.quit()
const appIcon = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
let lock: DeviceLock
let win: BrowserWindow | null = null
const windows=new Set<BrowserWindow>()
const normalContentSizes = new WeakMap<BrowserWindow, { width: number; height: number }>()
const draftWindows = new Set<BrowserWindow>()
const owners=new Map<string,BrowserWindow>()
const caller=new AsyncLocalStorage<BrowserWindow>()
function requestingWindow(){
  const owner=caller.getStore()??win
  if(!owner||owner.isDestroyed())throw new Error('窗口已关闭。')
  return owner
}
function broadcast(channel:string,value:unknown,except?:BrowserWindow){
  for(const w of windows)if(w!==except&&!w.isDestroyed())w.webContents.send(channel,value)
}
function routeEvent(channel:string,event:{sessionId:string}){
  const owner=owners.get(event.sessionId)
  if(owner&&!owner.isDestroyed())owner.webContents.send(channel,event)
}
function ownIds(owner:BrowserWindow){return [...owners].filter(([,w])=>w===owner).map(([id])=>id)}
function clearWindow(owner:BrowserWindow){
  draftWindows.delete(owner)
  drafts.clearOwner(owner)
  for(const id of ownIds(owner)){
    owners.delete(id)
    collaboration.disconnect(id)
    void sessionLogs.stop(id)
    drafts.clear(id)
    transfers.cancelForSession(id)
    peripherals.disconnect(id)
    local.disconnect(id)
    ssh.disconnect(id)
  }
}
let ssh: SSHService
let local: LocalTerminals
let peripherals:Peripherals
let collaboration:Collaboration
function transportFor(id:string){return peripherals.describe(id)?peripherals:local.describe(id)?local:ssh}
const sessionCount = () => ssh.activeCount + local.activeCount + peripherals.activeCount + collaboration.guestCount
function cancelFileOperations() {
  cancelRemoteSearches()
  cancelRemoteTrash()
}
function closeSessions() {
  cancelFileOperations()
  owners.clear()
  collaboration.clear()
  drafts.clear()
  ssh.closeAll()
  local.closeAll()
  peripherals.closeAll()
}
function checkSession(id: string) {
  if (ssh.describe(id) || local.describe(id) || peripherals.describe(id) || collaboration.guest(id)) throw new Error('此会话已经打开。')
  if (sessionCount() >= 20) throw new Error('最多同时打开 20 个会话。')
}
let store: Store
let quitting = false
let quitPromptOpen = false
let windowStateTimer: ReturnType<typeof setTimeout> | null = null
let desktop = initialDesktop
const archiveDir = () => join(app.getPath('userData'),'sessions')
const optionsFile = () => join(app.getPath('userData'),'desktop-options.json')
let privateKey:Buffer|undefined
function cleanupLogs(){
  if(privateKey)void pruneArchives(archiveDir(),sessionLogs.paths(),desktop.logDays,desktop.logMiB).catch(e=>logError('cleanup',e))
}
async function autoLog(id:string,label:string) {
  if (!desktop.autoLog) return
  if(!privateKey)throw new Error('无法加密自动日志，请解锁系统密钥库或关闭自动日志。')
  const path = await archiveFile(archiveDir(),true)
  await sessionLogs.start(id,path,label.replace(/[\r\n]/g,' ')+' — '+new Date().toISOString(),{key:privateKey,limit:Math.min(8, (desktop.logMiB??256)/4)*1048576,cleanup:cleanupLogs})
}
const drafts = new ExternalEdits(path=>shell.openPath(path))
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
const promptInput = z.object({ sessionId: idSchema, requestId: idSchema, responses: z.array(z.string().max(10000)).max(16) })
const backupInput = z.object({ passphrase: z.string().min(12).max(1024), target: z.enum(['cloud', 'file']) })
const restoreInput = z.object({ passphrase: z.string().min(1).max(1024), source: z.enum(['cloud', 'file']) })

function trusted(event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const owner=BrowserWindow.fromWebContents(event.sender)
  if(!owner||!windows.has(owner)||event.senderFrame!==event.sender.mainFrame)return false
  const url = event.senderFrame.url
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
  try { return fileURLToPath(url) === join(__dirname, '../renderer/index.html') } catch { return false }
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function handle<T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown): void {
  ipcMain.handle(channel, (event, input) => {
    if (!trusted(event)) throw new Error('请求来源不受信任。')
    if (lock.locked && channel !== 'lock:status' && channel !== 'lock:unlock') throw new Error('请先解锁 Postern。')
    const parsed = schema.safeParse(input)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || '参数无效。')
    const sender=BrowserWindow.fromWebContents(event.sender)!
    const args=parsed.data as {sessionId?:string;targetSessionId?:string;id?:string}
    const opening=['local:open','ssh:connect','tools:open','team:open'].includes(channel)
    const direct=['ssh:disconnect','session:log-start','session:log-stop','sftp:choose-local','sftp:home','sftp:list-transfers','team:stop'].includes(channel)
    const sessionId=direct?String(parsed.data):['tools:open','terminal:done'].includes(channel)?args?.id:args?.sessionId
    const related=channel==='forward:stop'?ssh.forwardSession(String(parsed.data))
      :['sftp:cancel-transfer','sftp:retry-transfer','sftp:pause-transfer'].includes(channel)?transfers.sessionFor(args?.id??String(parsed.data))
      :channel==='edit:close'?drafts.sessionFor(String(parsed.data)):undefined
    for(const id of [sessionId,args?.targetSessionId,related]){
      if(id&&owners.has(id)&&owners.get(id)!==sender)throw new Error('会话属于其他窗口。')
    }
    if(opening&&sessionId){
      if(owners.has(sessionId))throw new Error('会话已打开。')
      owners.set(sessionId,sender)
    }
    return caller.run(sender,async()=>{
      try{
        const result=await action(parsed.data)
        if (['sync:logout', 'sync:login', 'sync:register'].includes(channel)) broadcast('sync:account-reset', null)
        if(opening&&sessionId&&sender.isDestroyed()){
          transportFor(sessionId).disconnect(sessionId)
          collaboration.disconnect(sessionId)
          throw new Error('窗口已关闭。')
        }
        if(windows.size>1&&result&&typeof result==='object'&&channel!=='app:initialize'){
          const snapshot='workspace' in result?result.workspace:result
          if(snapshot&&typeof snapshot==='object'&&'hosts' in snapshot && 'identities' in snapshot){
            broadcast('workspace:changed',{workspace:store.snapshot(),reset:channel==='backup:restore'&&'cancelled' in result&&!result.cancelled},sender)
          }
        }
        return result
      }catch(e){
        if(opening&&sessionId&&owners.get(sessionId)===sender)owners.delete(sessionId)
        throw e
      }finally{
        if(channel==='ssh:disconnect'&&sessionId&&owners.get(sessionId)===sender)owners.delete(sessionId)
      }
    })
  })
}
function knownHostList(): KnownHost[] {
  return Object.entries(store.knownHosts)
    .map(([host, value]) => ({ host, fingerprints: value.split('\n').filter(Boolean) }))
    .filter(entry => entry.fingerprints.length > 0)
    .sort((a, b) => a.host.localeCompare(b.host))
}
function safeUsername(): string { try { return userInfo().username } catch { return 'root' } }
async function confirmDiscardDrafts() {
  if (!draftWindows.size) return true
  const choice = await dialog.showMessageBox(requestingWindow(), {
    type: 'warning', message: '放弃所有窗口未保存的远程文件草稿？',
    detail: '此操作将关闭现有连接。未保存的编辑不会写入远端或工作区恢复副本。',
    buttons: ['继续编辑', '放弃草稿并继续'], defaultId: 0, cancelId: 0
  })
  return choice.response === 1 && !lock.locked
}
function chooseWorkspace({ endpoint, username }: { endpoint: string; username: string }): ChooseWorkspace {
  return async () => {
    if (!win || win.isDestroyed()) return 'cancel'
    const { response } = await dialog.showMessageBox(requestingWindow(), {
      type: 'warning', title: '选择同步工作区', message: `如何关联账号 ${username}？`,
      detail: `服务器：${endpoint}\n\n仅使用新账号：关闭连接，保留本机恢复副本，切换到新账号的工作区。不会上传原有数据。\n\n合并并上传：本机主机、SSH 私钥和密码、信任指纹、命令片段、偏好及 WebDAV 凭据将与此账号同步。`,
      buttons: ['取消', '仅使用新账号', '合并并上传本机数据'], defaultId: 0, cancelId: 0
    })
    if (lock.locked) return 'cancel'
    return response === 2 ? 'merge' : response === 1 && await confirmDiscardDrafts() ? 'separate' : 'cancel'
  }
}
function safeFilename(value: string): string { return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 80) || 'session' }
function licensesFolder(): string { return app.isPackaged ? join(process.resourcesPath, 'licenses') : join(app.getAppPath(), '.cache', 'postern-licenses') }

async function importSshConfig() {
  const result = await dialog.showOpenDialog(requestingWindow(), { title: '导入 OpenSSH 配置', defaultPath: join(homedir(), '.ssh', 'config'), properties: ['openFile'] })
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
  const result = await dialog.showOpenDialog(requestingWindow(), { title: '导入 known_hosts', defaultPath: join(homedir(), '.ssh', 'known_hosts'), properties: ['openFile'] })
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

function sendCommand(command: string): void { if (!lock.locked && win && !win.isDestroyed()) win.webContents.send('app:command', command) }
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
      {label:'新建窗口',accelerator:'CmdOrCtrl+Shift+O',click:()=>{if(!lock.locked)void newWindow()}},
      { label: '新建主机', accelerator: isMac ? 'Cmd+N' : 'Ctrl+Shift+N', click: () => sendCommand('new-host') },
      { label: '本地终端', accelerator: isMac ? 'Cmd+Option+T' : 'Ctrl+Alt+T', click: () => sendCommand('local-terminal') },
      { label: '快速连接', accelerator: isMac ? 'Cmd+T' : 'Ctrl+Shift+T', click: () => sendCommand('quick-connect') },
      { label: '导入 OpenSSH 配置…', click: () => sendCommand('import-ssh-config') },
      { label: '导入 known_hosts…', click: () => sendCommand('import-known-hosts') },
      { type: 'separator' },
      { label: '关闭会话', accelerator: isMac ? 'Cmd+W' : 'Ctrl+Shift+W', click: () => sendCommand('close-session') },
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
      { label: '查找终端内容', accelerator: isMac ? 'Cmd+F' : 'Ctrl+Shift+F', click: () => sendCommand('search-terminal') },
      { label: '重新连接', accelerator: isMac ? 'Cmd+Shift+R' : 'Ctrl+Shift+R', click: () => sendCommand('reconnect-session') },
      { label: '拆分窗格', accelerator: isMac ? 'Cmd+Shift+D' : 'Ctrl+Shift+D', click: () => sendCommand('toggle-split') },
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
  const map = shortcutMap(desktop,isMac)
  for (const menu of template) if (Array.isArray(menu.submenu)) for (const item of menu.submenu) {
    const command = item.label && Object.entries(bindings).find(([,labels])=>labels[0]===item.label)?.[0]
    if (command) item.accelerator=map[command]
  }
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
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = null
  if (!win || win.isDestroyed()) return
  // Electron can quit immediately after the close handler. Publish the complete
  // snapshot synchronously so a restart can never read a truncated JSON file.
  const path = join(app.getPath('userData'), 'window-state.json')
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    const state = { ...win.getNormalBounds(), ...normalContentSizes.get(win), maximized: win.isMaximized() }
    writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* The write may not have created a file. */ }
    logError('window state', error)
  }
}
function scheduleWindowStateSave(): void {
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(saveWindowState, 400)
}

function registerIpc(): void {
  ipcMain.on('edit:dirty', (event, dirty) => {
    if (!trusted(event) || typeof dirty !== 'boolean') return
    const owner = BrowserWindow.fromWebContents(event.sender)!
    if (dirty) draftWindows.add(owner)
    else draftWindows.delete(owner)
  })
  const history = new CommandHistory(app.getPath('userData'), store.secureStorage)
  handle('team:action',clientOp,async action=>{
    if(action.op==='edit'||action.op==='restore'){
      const message=action.op==='restore'?'恢复团队库到版本 '+action.version+'？将清除成员凭据授权，保留当前成员。':
        action.asset.kind==='host'?'保存主机 '+action.asset.username+'@'+action.asset.address+':'+action.asset.port+' 并保留已有凭据授权？':'更新团队命令片段？'
      const result=await dialog.showMessageBox(requestingWindow(),{type:'warning',message,detail:'所有成员可看到更新的内容。请核对目标和关联身份。',buttons:['取消','确认'],defaultId:0,cancelId:0})
      if(result.response!==1||lock.locked)throw new Error('已取消。')
    }
    if(action.op==='share'||(action.op==='control'&&action.key)||(action.op==='allow'&&action.enabled)||(action.op==='publish'&&action.credential)){
      const message=action.op==='share'?'允许所选成员查看此后终端的全部输出？': action.op==='control'?'允许该成员在此终端输入和执行命令？':action.op==='allow'?'授权该成员使用此主机的登录凭据？':'将此主机的凭据加密发布到团队库？'
      const result=await dialog.showMessageBox(requestingWindow(),{type:'warning',message,detail:'仅向可信成员授权。已查看的内容或取得的凭据无法远程收回。',buttons:['取消','确认'],defaultId:0,cancelId:0})
      if(result.response!==1||lock.locked)throw new Error('已取消授权。')
    }
    return collaboration.action(action)
  })
  handle('team:stop',idSchema,id=>collaboration.disconnect(id))
  handle('team:open',teamOpen,async input=>{
    checkSession(input.sessionId)
    if(input.target.kind==='room')return collaboration.join(input)
    const client=new TeamClient(store)
    const {team,id,asset:expected}=input.target
    const {asset,secret}=await client.resolve(team,id,expected)
    checkSession(input.sessionId)
    if(lock.locked||!client.current())throw new Error('请重新验证账号。')
    if(!secret&&!input.password)throw new Error('尚未获授权，请重新打开并输入本次密码。')
    const {address,port,username}=asset
    // Keep team assets separate from personal sessions even for a one-time password.
    return ssh.connect({sessionId:input.sessionId,quickTarget:{address,port,username,identityId:''},cols:input.cols,rows:input.rows},secret ?? {password:input.password})
  })
  const schedule=new AutoImport(join(app.getPath('userData'),'inventory.bin'),store,()=>!lock.locked,()=>{
    broadcast('sync:event',{type:'synced',workspace:store.snapshot(),status:store.syncStatus(),conflicts:[]})
  })
  const loaded=schedule.load()
  void loaded.then(()=>setInterval(()=>void schedule.tick(),60000).unref())
  handle('tools:schedule',z.union([z.literal('status'),z.literal('check'),providerSchema,cloudAction,z.null()]),async action=>{
    await loaded
    if(action==='status')return schedule.state()
    if(action==='check')return schedule.tick(true)
    if(action&&'op' in action){
      if(action.op==='apply'){
        const result=await dialog.showMessageBox(requestingWindow(),{type:'warning',message:'确认将连接地址从 '+action.before+' 更新为 '+action.after+'？',detail:'请核对实例身份。新地址会沿用当前主机身份及启动命令，修改将按工作区设置同步。',buttons:['取消','确认更新'],defaultId:0,cancelId:0})
        if(result.response!==1||lock.locked)throw new Error('已取消。')
      }
      return schedule.action(action)
    }
    if(action){
      const result=await dialog.showMessageBox(requestingWindow(),{type:'question',message:'每 30 分钟自动导入新实例？',detail:'相同账号别名、厂商和区域将更新现有配置。将用系统密钥库保存此次云访问凭据，并导入当前筛选范围内所有新实例，不受勾选范围限制。',buttons:['取消','开启'],defaultId:0,cancelId:0})
      if(result.response!==1||lock.locked)throw new Error('已取消。')
    }
    return schedule.configure(action)
  })
  function terminalNotification(id: string, body: string) {
    const label=ssh.describe(id)?.name??local.describe(id)
    if(!label||!Notification.isSupported())return
    const message=new Notification({title:'Postern · '+label,body})
    const target=requestingWindow()
    message.on('click',()=>{if(target&&!target.isDestroyed()){target.show();target.focus();target.webContents.send('app:command','focus:'+id)}})
    message.show()
  }
  handle('terminal:done',z.object({id:idSchema,exit:z.number().int().optional()}),({id,exit})=>{
    terminalNotification(id, exit === undefined ? '任务已完成' : '任务已完成，退出码 ' + exit)
  })
  handle('terminal:alert', z.strictObject({sessionId: idSchema, kind: z.enum(['keyword','regex','quiet','resume'])}), ({sessionId,kind})=>{
    terminalNotification(sessionId, outputAlerts[kind])
  })
  handle('preview:send', previewInviteRequest, input => {
    const host = ssh.describe(input.sessionId)
    if (!host || !ssh.canShare(input.sessionId) || !allowsMobilePreview(host) || !matchesRoute(host, [], store.workspace.hosts)) {
      throw new Error('请连接已保存的个人直连主机后再发送预览。')
    }
    return sendPreviewInvite(store.teamSession(), host, input)
  })
  handle('tools:model',modelSchema,generateCommand)
  handle('tools:cloud',providerSchema,provider=>schedule.preview(provider))
  handle('tools:address',z.object({provider:providerSchema,host:idSchema,before:hostSchema.shape.address,after:hostSchema.shape.address}),async action=>{
    const result=await dialog.showMessageBox(requestingWindow(),{type:'warning',message:'确认将连接地址从 '+action.before+' 更新为 '+action.after+'？',detail:'请核对云实例与目标地址。新地址将沿用当前登录身份和启动命令。',buttons:['取消','确认更新'],defaultId:0,cancelId:0})
    if(result.response!==1||lock.locked)throw new Error('已取消。')
    return schedule.apply(action.provider,action)
  })
  handle('tools:import',z.array(candidateSchema).min(1).max(5000),async rows=>{
    let imported=0
    const workspace=await store.transaction(()=>{imported=importCandidates(store.workspace,rows)})
    return {workspace,imported}
  })
  handle('tools:ports',z.undefined(),()=>peripherals.list())
  handle('tools:open',ioSchema,async input=>{
    checkSession(input.id)
    await autoLog(input.id,input.target.kind)
    try{await peripherals.open(input)}catch(e){await sessionLogs.stop(input.id);throw e}
  })
  handle('desktop:options',desktopSchema.optional(),async options=>{
    if (options) {
      if(options.autoLog && !privateKey)throw new Error('自动日志依赖系统密钥库。')
      shortcutMap(options,process.platform==='darwin')
      await atomicWriteFile(optionsFile(),JSON.stringify(options))
      desktop=options
      cleanupLogs()
      Menu.setApplicationMenu(buildMenu())
    }
    return desktop
  })
  handle('archive:read',z.string().regex(/^[0-9a-fTZ.-]+\.plog$/),name=>readArchive(archiveDir(),name,privateKey))
  handle('archive:search',z.string().max(200),query=>searchArchive(archiveDir(),query,privateKey))
  handle('archive:reveal',z.string().regex(/^[0-9a-fTZ.-]+\.p?log$/),name=>shell.showItemInFolder(join(archiveDir(),name)))
  handle('lock:status', z.undefined(), () => lock.status())
  handle('lock:now', z.undefined(), () => lock.lock())
  handle('lock:settings', configureLock, change => lock.authenticate(change.current, change))
  handle('lock:unlock', z.string().max(128).nullable(), pin => lock.authenticate(pin))
  handle('history:run', historyRequest, input => history.run(input))
  handle('window:new',z.undefined(),()=>newWindow())
  handle('app:initialize', z.undefined(), () => ({ primary:requestingWindow()===windows.values().next().value,workspace: store.snapshot(), localProfiles: local.profiles, platform: process.platform, secureStorage: store.secureStorage, version: app.getVersion() }))
  handle('group:edit', z.object({ group: groupSchema, original: groupSchema.optional(), remove: z.boolean().optional(), apply: z.boolean().optional() }),
    ({ group, original, remove, apply }) => store.transaction(() => editGroup(store.workspace, group, original, remove, apply)))
  handle('host:save', z.object({ host: hostSchema, original: hostSchema.optional() }), ({ host, original }) =>
    store.transaction(() => applyHostEdit(store.workspace, host, original)))
  handle('host:batch', hostBatchSchema, ({ hosts, action }) =>
    store.transaction(() => applyHostBatch(store.workspace, hosts, action)))
  handle('host:delete', idSchema, id => store.transaction(() => {
    if (store.workspace.tunnels?.some(rule => rule.hostId === id)) throw new Error('请先移除或修改关联的隧道规则。')
    const dependents = store.workspace.hosts.filter(host => host.proxyJumpId === id)
    if (dependents.length) throw new Error(`此主机正被 ${dependents.length} 台主机用作跳板机，请先修改这些主机。`)
    store.workspace.hosts = store.workspace.hosts.filter(host => host.id !== id)
  }))
  handle('snippet:save', z.object({ snippet: snippetSchema, original: snippetSchema.optional() }), ({ snippet, original }) =>
    store.transaction(() => applySnippetEdit(store.workspace, snippet, original)))
  handle('snippet:delete', idSchema, id => store.transaction(() => { store.workspace.snippets = store.workspace.snippets.filter(snippet => snippet.id !== id) }))
  handle('identity:update', z.object({ input: identityInputSchema, original: identitySchema }), ({ input, original }) => store.createIdentity(input, original))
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
    const result = await dialog.showOpenDialog(requestingWindow(), { title: '导入 SSH 私钥', properties: ['openFile'] })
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
  handle('sync:logout', z.undefined(), () => {collaboration.clear();return store.syncLogout()})
  handle('cloud:save', z.object({ endpoint: z.string().max(2000), username: z.string().max(300), password: z.string().max(10000).optional() }), input => store.saveCloud(input))
  handle('cloud:test', z.undefined(), () => testCloud(store.credentials()))
  handle('backup:create', backupInput, async input => {
    if (input.target === 'file') {
      const result = await dialog.showSaveDialog(requestingWindow(), { title: '导出加密备份', defaultPath: `Postern-${new Date().toISOString().slice(0, 10)}.postern`, filters: [{ name: 'Postern 加密备份', extensions: ['postern'] }] })
      if (result.canceled || !result.filePath) return { workspace: store.snapshot(), cancelled: true }
      await atomicWriteFile(result.filePath, await encryptBackup(store.backup(), input.passphrase))
    } else await store.backupToCloud(input.passphrase)
    log('info', `encrypted backup created (${input.target})`)
    return { workspace: store.snapshot(), cancelled: false }
  })
  handle('backup:restore', restoreInput, async input => {
    let contents: string
    if (input.source === 'file') {
      const result = await dialog.showOpenDialog(requestingWindow(), { title: '选择加密备份', filters: [{ name: 'Postern 加密备份', extensions: ['postern'] }], properties: ['openFile'] })
      if (result.canceled) return { workspace: store.snapshot(), cancelled: true }
      if ((await stat(result.filePaths[0])).size > 20 * 1024 * 1024) throw new Error('备份文件超过 20 MB 限制。')
      contents = await readFile(result.filePaths[0], 'utf8')
    } else contents = await downloadBackup(store.credentials())
    const backup = await decryptBackup(contents, input.passphrase)
    const confirmation = await dialog.showMessageBox(requestingWindow(), { type: 'warning', title: '恢复 Postern 备份', message: '用备份替换当前工作区？', detail: `备份时间：${backup.createdAt}\n包含 ${backup.workspace.hosts.length} 台主机、${backup.workspace.identities.length} 个身份。\n恢复将关闭所有连接，并替换主机、身份、命令和已信任指纹；WebDAV 配置保留。当前数据会先保存为本机恢复副本。`, buttons: ['取消', '恢复备份'], defaultId: 0, cancelId: 0 })
    if (confirmation.response !== 1 || lock.locked || !await confirmDiscardDrafts()) return { workspace: store.snapshot(), cancelled: true }
    const workspace = await store.restore(backup)
    transfers.cancelAll(); await sessionLogs.stopAll(); closeSessions()
    log('info', 'workspace restored from encrypted backup')
    return { workspace, cancelled: false }
  })
  handle('local:open', localOpenSchema, async input => {
    checkSession(input.sessionId)
    await autoLog(input.sessionId,input.profileId)
    try { local.open(input) } catch (e) { await sessionLogs.stop(input.sessionId); throw e }
  })
  handle('ssh:connect', connectSchema, async input => {
    checkSession(input.sessionId)
    if (!('transportOnly' in input && input.transportOnly)) {
      const target='quickTarget' in input ? input.quickTarget : store.workspace.hosts.find(h=>h.id===input.hostId)
      if (target) await autoLog(input.sessionId,('name' in target ? target.name+' · ' : '')+target.username+'@'+target.address+':'+target.port)
    }
    try { await ssh.connect(input); log('info', `SSH session ${input.sessionId} connected`) }
    catch (error) { await sessionLogs.stop(input.sessionId); log('warn', `SSH session ${input.sessionId} failed: ${message(error)}`); throw error }
  })
  handle('ssh:disconnect', idSchema, async id => { collaboration.disconnect(id); await sessionLogs.stop(id); drafts.clear(id); transfers.cancelForSession(id); peripherals.disconnect(id); local.disconnect(id); ssh.disconnect(id) })
  handle('snippet:run', z.strictObject({
    sessionId: idSchema, requestId: idSchema, snippetId: idSchema, command: snippetSchema.shape.command
  }), input => ssh.runSnippet(input))
  handle('snippet:cancel', z.strictObject({ sessionId: idSchema, requestId: idSchema }), input => ssh.cancelSnippet(input.sessionId, input.requestId))
  handle('ssh:prompt-answer', promptInput, input => ssh.answerPrompt(input.sessionId, input.requestId, input.responses))
  handle('ssh:prompt-cancel', z.object({ sessionId: idSchema, requestId: idSchema }), input => ssh.cancelPrompt(input.sessionId, input.requestId))
  handle('session:log-start', idSchema, async id => {
    const host = ssh.describe(id)
    const name = host?.name ?? local.describe(id) ?? peripherals.describe(id)
    if (!name) throw new Error('请先连接此会话，再记录日志。')
    const result = await dialog.showSaveDialog(requestingWindow(), { title: '记录会话日志', defaultPath: `Postern-${safeFilename(name)}-${new Date().toISOString().slice(0, 10)}.log`, filters: [{ name: '终端日志', extensions: ['log'] }] })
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
  handle('edit:external', z.object({sessionId:idSchema,text:z.string().max(1048576)}),async ({sessionId,text})=>{
    if (!ssh.describe(sessionId)) throw new Error('请先连接。')
    const owner=requestingWindow()
    return drafts.start(sessionId,text,id=>{
      if(!owner.isDestroyed())owner.webContents.send('edit:changed',id)
    }, owner)
  })
  handle('edit:read',z.object({sessionId:idSchema,id:z.string().uuid()}),({sessionId,id})=>{
    if (!drafts.belongsTo(id, requestingWindow())) throw new Error('当前窗口没有此草稿。')
    return drafts.read(sessionId,id)
  })
  handle('edit:close',z.string().uuid(),id=>{
    if (drafts.belongsTo(id, requestingWindow())) return drafts.close(id)
  })
  registerSftp(handle, requestingWindow, ssh, transfers, privateKey)
  registerRemoteSearch(handle, ssh)
  registerRemoteTrash(handle, ssh, () => !lock.locked)
  registerTmux(handle, ssh, (id, owner) => !lock.locked && owners.get(id) === owner && !collaboration.sharing(id), requestingWindow)
  registerContinuity(handle, store, ssh, id => !lock.locked && (!id || (owners.get(id) === requestingWindow() && !collaboration.sharing(id))))
  handle('forward:start', forwardSchema, input => ssh.startForward(input))
  handle('forward:preview', z.strictObject({
    sessionId: idSchema, remoteHost: z.enum(['127.0.0.1', '::1']), remotePort: z.number().int().min(1).max(65535)
  }), ({ sessionId, remoteHost, remotePort }) => {
    if (owners.get(sessionId) !== requestingWindow()) throw new Error('当前窗口没有此会话，请先连接。')
    return ssh.startPreview(sessionId, remoteHost, remotePort)
  })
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
  ipcMain.on('ssh:write', (event, input) => { if (lock.locked || !trusted(event)) return; const parsed = z.object({ sessionId: idSchema, data: z.string().max(terminalInputLimit) }).safeParse(input); if (parsed.success && owners.get(parsed.data.sessionId)?.webContents===event.sender && !collaboration.write(parsed.data.sessionId,parsed.data.data)) transportFor(parsed.data.sessionId).write(parsed.data.sessionId, parsed.data.data) })
  ipcMain.on('ssh:resize', (event, input) => { if (lock.locked || !trusted(event)) return; const parsed = z.object({ sessionId: idSchema, cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300) }).safeParse(input); if (parsed.success && owners.get(parsed.data.sessionId)?.webContents===event.sender) {const {sessionId,cols,rows}=parsed.data;collaboration.resize(sessionId,cols,rows);transportFor(sessionId).resize(sessionId,cols,rows)} })
  ipcMain.on('app:log-error', (event, input) => { if (lock.locked || !trusted(event)) return; const parsed = z.string().max(20000).safeParse(input); if (parsed.success) log('error', `renderer: ${parsed.data}`) })
  ipcMain.on('window:action', (event, action) => {
    if (!trusted(event)) return
    const win=BrowserWindow.fromWebContents(event.sender)
    if (action === 'minimize') win?.minimize()
    else if (action === 'maximize') win?.isMaximized() ? win.unmaximize() : win?.maximize()
    else if (action === 'close') win?.close()
  })
}

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#161b29' : '#f5f6fa'
}

async function newWindow(){
  const current=win
  const state=await readWindowState()
  if(lock.locked)return
  if(current&&!current.isDestroyed()){
    const bounds=current.getNormalBounds()
    const area=screen.getDisplayMatching(bounds).workArea
    state.x=Math.max(area.x,Math.min(bounds.x+30,area.x+area.width-state.width))
    state.y=Math.max(area.y,Math.min(bounds.y+30,area.y+area.height-state.height))
    state.maximized=false
  }
  createWindow(state)
}

function createWindow(state: WindowState): void {
  const isMac = process.platform === 'darwin'
  const first=windows.size===0
  let closing=false,closePromptOpen=false
  const target=new BrowserWindow({
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    width: state.width, height: state.height, minWidth: 900, minHeight: 640,
    title: 'Postern', icon: appIcon,
    backgroundColor: windowBackground(), show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 15, y: 16 } } : { frame: false }),
    webPreferences: { preload: join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  })
  if (process.platform === 'win32') {
    // At fractional DPI, rounding the frameless window's outer bounds on every
    // restart grows the viewport. Keep its last normal client size across maximize.
    target.setContentSize(state.width, state.height)
    // The native resize can itself round by one DIP. Correct that once before
    // showing the window, without fighting larger OS size constraints.
    const [width, height] = target.getContentSize()
    const dx = state.width - width, dy = state.height - height
    if ((dx || dy) && Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
      target.setContentSize(state.width + dx, state.height + dy)
    }
    const rememberSize = () => {
      if (!target.isNormal()) return
      const [width, height] = target.getContentSize()
      normalContentSizes.set(target, { width, height })
    }
    rememberSize()
    target.on('resize', rememberSize)
  }
  windows.add(target)
  win=target
  if(first)lock.lock()
  target.on('focus',()=>{win=target})
  target.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  target.webContents.on('will-navigate',event=>event.preventDefault())
  target.webContents.on('render-process-gone',(_event,details)=>{
    logError('renderer process gone',new Error(details.reason))
    clearWindow(target)
    if(!closing)void dialog.showMessageBox(target,{type:'error',title:'界面进程已停止',message:'此窗口的连接已断开。',buttons:['关闭窗口','重新加载'],defaultId:1,cancelId:0}).then(result=>{
      if(target.isDestroyed())return
      if(result.response===1)target.reload()
      else target.close()
    })
  })
  target.webContents.on('did-start-navigation',(_event,_url,inPlace,main)=>{if(main&&!inPlace)clearWindow(target)})
  target.once('ready-to-show',()=>{if(state.maximized)target.maximize();target.show()})
  target.on('resize',scheduleWindowStateSave)
  target.on('move',scheduleWindowStateSave)
  target.on('close',event=>{
    if(target===win)saveWindowState()
    const count=ownIds(target).length
    if(closePromptOpen){event.preventDefault();return}
    const dirty = draftWindows.has(target)
    if(!quitting && !closing && (dirty || (count && store.workspace.settings.confirmClose))){
      event.preventDefault()
      closePromptOpen=true
      void dialog.showMessageBox(target,{type:'question',message:dirty ? '放弃未保存的远程文件草稿并关闭窗口？' : '关闭本窗口的 '+count+' 个会话？',buttons:['继续工作','关闭窗口'],defaultId:0,cancelId:0}).then(result=>{
        closePromptOpen=false
        if(result.response===1&&!target.isDestroyed()){closing=true;target.close()}
      })
    }else clearWindow(target)
  })
  target.on('closed',()=>{
    clearWindow(target)
    windows.delete(target)
    if(win===target)win=windows.values().next().value??null
  })
  if(!app.isPackaged&&process.env.ELECTRON_RENDERER_URL)void target.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void target.loadFile(join(__dirname,'../renderer/index.html'))
}

if (ownsInstance) app.whenReady().then(async () => {
  nativeTheme.on('updated', () => {
    for(const w of windows)if(!w.isDestroyed())w.setBackgroundColor(windowBackground())
  })
  await initLogging()
  if (!app.isPackaged) app.dock?.setIcon(appIcon)
  try {
    const saved = desktopSchema.parse(JSON.parse(await readFile(optionsFile(),'utf8')))
    shortcutMap(saved,process.platform==='darwin')
    desktop=saved
  } catch { desktop=initialDesktop }
  Menu.setApplicationMenu(buildMenu())
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback([...windows].some(w=>w.webContents===webContents) && permission === 'clipboard-sanitized-write'))
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => [...windows].some(w=>w.webContents===webContents) && permission === 'clipboard-sanitized-write')
  store = new Store()
  await store.load(true)
  if(store.secureStorage){
    try{privateKey=await deviceKey(join(app.getPath('userData'),'private-files.key'),safeStorage)}
    catch(e){logError('device key',e)}
  }
  cleanupLogs()
  setInterval(cleanupLogs,3600000).unref()
  lock = new DeviceLock(app.getPath('userData'), () => {
    if (lock.locked) {
      collaboration?.clear()
      ssh?.lockTmux()
      void drafts.lock()
      cancelFileOperations()
    }
    broadcast('lock:event',lock.status())
  })
  await lock.load()
  powerMonitor.on('suspend', () => lock.lock())
  powerMonitor.on('lock-screen', () => lock.lock())
  setInterval(() => lock.idle(powerMonitor.getSystemIdleTime()), 2000).unref()
  store.startAutoSync(event => {
    if (!event.status.loggedIn || event.type === 'switched') broadcast('sync:account-reset', null)
    if (event.type === 'switched') {
      transfers.cancelAll()
      closeSessions()
      void sessionLogs.stopAll()
    }
    broadcast('sync:event',event)
  })
  const bakedUpdateUrl = typeof __POSTERN_UPDATE_URL__ === 'string' ? __POSTERN_UPDATE_URL__ : ''
  const bakedUpdateKey = typeof __POSTERN_UPDATE_PUBLIC_KEY__ === 'string' ? __POSTERN_UPDATE_PUBLIC_KEY__ : ''
  updates = new UpdateService({
    url: (!app.isPackaged && process.env.POSTERN_UPDATE_URL) || bakedUpdateUrl,
    publicKey: (!app.isPackaged && process.env.POSTERN_UPDATE_PUBLIC_KEY) || bakedUpdateKey,
    currentVersion: app.getVersion(),
    target: updateTarget()
  })
  transfers = new Transfers(event => { routeEvent('sftp:transfer',event) },privateKey?new TransferIndex(join(app.getPath('userData'),'transfer-index.bin'),privateKey,e=>logError('transfer-index',e)):undefined)
  function emitSession(event: SessionEvent) {
    if (event.type==='ready') event.logPath=sessionLogs.path(event.sessionId) ?? undefined
    if(event.type==='data')collaboration.output(event.sessionId,event.data??'')
    if(event.type==='error'||event.type==='closed')collaboration.disconnect(event.sessionId)
    if (event.type === 'data') sessionLogs.write(event.sessionId, event.data ?? '')
    if (event.type === 'closed' || event.type === 'error') { void sessionLogs.stop(event.sessionId); transfers.cancelForSession(event.sessionId) }
    routeEvent('ssh:event',event)
    if(event.type==='closed'||event.type==='error')owners.delete(event.sessionId)
  }
  local = new LocalTerminals(emitSession)
  peripherals = new Peripherals(emitSession)
  ssh = new SSHService(store, emitSession, async (host, fingerprint, label) => {
    if (lock.locked) return false
    const result = await dialog.showMessageBox(requestingWindow(), { type: 'question', title: '首次连接：核对主机指纹', message: `信任 ${label ?? host}？`, detail: `请通过服务器管理员或可信渠道核对此指纹：\n\n${fingerprint}\n\n${label ? `连接地址：${host}\n\n` : ''}确认后，Postern 将记住此服务器；后续指纹变化会阻止连接。`, buttons: ['取消', '信任并连接'], defaultId: 0, cancelId: 0 })
    return !lock.locked && result.response === 1
  }, {
    pick:async title => {
      if (lock.locked) throw new Error('请先解锁。')
      const chosen = await dialog.showOpenDialog(requestingWindow(), {title,properties:['openFile']})
      if (!chosen.filePaths[0] || lock.locked) throw new Error('已取消选择。')
      return chosen.filePaths[0]
    },
    open:(input,program) => {
      if (lock.locked) throw new Error('请先解锁。')
      local.openProcess(input,program)
    }
  })
  collaboration=new Collaboration(store,emitSession,(id,data)=>{if(!lock.locked)ssh.write(id,data)},id=>ssh.canShare(id),()=>!lock.locked)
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
  if (quitting || !ssh || (!draftWindows.size && (sessionCount() === 0 || !store?.workspace.settings.confirmClose))) return
  event.preventDefault()
  if (quitPromptOpen) return
  quitPromptOpen = true
  const options = { type: 'question' as const, message: draftWindows.size ? '放弃所有窗口未保存的远程文件草稿并退出？' : `关闭 ${sessionCount()} 个会话并退出？`, buttons: ['继续工作', '关闭连接并退出'], defaultId: 0, cancelId: 0 }
  void (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then(async result => {
    quitPromptOpen = false
    if (result.response !== 1) return
    quitting = true
    closeSessions(); transfers.suspend(); await sessionLogs.stopAll()
    app.quit()
  })
})
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => { cancelFileOperations(); store?.stopAutoSync(); ssh?.closeAll(); local?.closeAll(); void sessionLogs.stopAll(); transfers?.suspend(); updates?.cancel() })
