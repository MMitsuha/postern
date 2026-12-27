import type { Candidate,ModelInput,Peripheral,Provider } from './integrations'
import type { DirectoryAPI } from './directory'
import type { FileHistoryAPI } from './file-history'
import type { RemoteSearchAPI } from './remote-search'
import type { RemoteTrashAPI } from './remote-trash'
import type { TmuxAPI } from './tmux'
import type { ContinuityAPI } from './continuity'
import type { ConnectInput, ForwardInput, Group, Host, Identity, IdentityInput, Settings, Snippet, Workspace } from './schema'
import type { SyncServerInfo } from './sync-protocol'
import type { Tunnel } from './schema'
import type { HostMutation } from './host-batch'
import type { LocalOpen, LocalProfile } from './local-terminal'
import type { UpdateInfo } from './update'

export type KeyboardPrompt = { prompt: string; echo: boolean }
export type SnippetRun = { sessionId: string; requestId: string; snippetId: string; command: string }
export type SnippetResult = {
  code: number | null; output: string; truncated: boolean; cancelled: boolean; timedOut: boolean
}
export type SessionEvent =
  | { sessionId: string; type: 'diagnostics'; stages: import('./connection-diagnostics').ConnectionStage[] }
  | { type:'access'; sessionId:string;sharing:boolean;writable:boolean;team?:string;room?:string;cols?:number;rows?:number }
  | { sessionId: string; type: 'data'; data?: string }
  | { sessionId: string; type: 'ready'; logPath?: string }
  | { sessionId: string; type: 'closed'; exitCode?: number; interrupted?: boolean }
  | { sessionId: string; type: 'error'; data?: string; interrupted?: boolean }
  | { sessionId: string; type: 'prompt'; requestId: string; host: string; name: string; instructions: string; prompts: KeyboardPrompt[] }
  | { sessionId: string; type: 'prompt-end'; requestId: string }
export type RemoteFile = { name: string; size: number; isDirectory: boolean; isSymlink: boolean; mode: number; modified: number }
export type LocalLocation = { rootId: string; path: string }
export type LocalFolder = LocalLocation & { label: string; files: RemoteFile[] }
export type ConflictPolicy = 'skip' | 'overwrite' | 'rename'
export type RemoteText = { text: string; revision: string }
export type Forward = ForwardInput & { id: string; ruleId?: string }
export type KnownHost = { host: string; fingerprints: string[] }
export type TransferEvent = {
  id: string
  sessionId: string
  direction: 'upload' | 'download' | 'copy'
  name: string
  transferred: number
  total: number
  state: 'start' | 'progress' | 'paused' | 'done' | 'error' | 'cancelled'
  error?: string
}
export type TransferFailure = { name: string; error: string }
export type UploadResult = { names: string[]; failed: TransferFailure[]; skipped?: number; cancelled: boolean }
export type DownloadResult = UploadResult
export type ImportResult = { workspace: Workspace; imported: number; skipped: number; warnings: string[] }
export type KnownHostsImportResult = { knownHosts: KnownHost[]; imported: number; skipped: number }
export type InitialState = { primary?:boolean;workspace: Workspace; platform: string; secureStorage: boolean; version: string; localProfiles: LocalProfile[] }
export type UpdateStatus = { configured: boolean; currentVersion: string; target: string }
export type UpdateProgress = { transferred: number; total: number }
export type SyncLogin = { endpoint: string; username: string; password: string; passphrase?: string }
export type SyncStatus = { endpoint: string; username: string; loggedIn: boolean; revision: number | null; lastSynced: string; protocol?: 2; deviceName?: string; workspaceId?: string }
export type SyncOutcome = { workspace: Workspace; status: SyncStatus; conflicts: string[] }
export type SyncEvent = ({ type: 'synced' } & SyncOutcome)
  | { type: 'switched'; status: SyncStatus; workspace: Workspace }
  | { type: 'error'; status: SyncStatus; error: string }
export type LockStatus = { enabled: boolean; locked: boolean; available: boolean; biometric: boolean; minutes: number }
export const outputAlerts = {
  keyword: '检测到关键词', regex: '检测到匹配的输出', quiet: '终端已停止输出', resume: '终端已恢复输出'
}
export type OutputAlert = keyof typeof outputAlerts
export interface PosternAPI extends DirectoryAPI, RemoteSearchAPI, FileHistoryAPI, RemoteTrashAPI, TmuxAPI, ContinuityAPI {
  editorDirty(dirty: boolean): void
  readRemoteChunk(sessionId: string, path: string, offset: number | 'tail'): Promise<import('./remote-preview').PreviewChunk>
  outputAlert(sessionId: string, kind: OutputAlert): Promise<void>
  sendPreview(input: import('./preview-invite').PreviewInviteRequest): Promise<number>
  taskDone(id:string,exit?:number):Promise<void>
  team(action:import('./team').TeamAction):Promise<import('./team').TeamResult>
  openTeam(input:import('./team').TeamOpen):Promise<void>
  stopSharing(id:string):Promise<void>
  generateCommand(input:ModelInput):Promise<string>
  schedule(input:Provider|import('./integrations').CloudAction|null|'status'|'check'):Promise<import('./integrations').ImportState>
  inventory(input:Provider):Promise<{rows:Candidate[];findings:import('./integrations').Finding[]}>
  applyCloud(input:{provider:Provider;host:string;before:string;after:string}):Promise<Workspace>
  readArchive(name:string):Promise<string>
  importCloud(rows:Candidate[]):Promise<{workspace:Workspace;imported:number}>
  serialPorts():Promise<string[]>
  openPeripheral(id:string,target:Peripheral,cols:number,rows:number):Promise<void>
  desktopOptions(input?: import('./desktop').DesktopOptions):Promise<import('./desktop').DesktopOptions>
  searchArchive(query:string):Promise<import('./desktop').LogMatch[]>
  revealArchive(name:string):Promise<void>
  lockStatus(): Promise<LockStatus>
  lockNow(): Promise<void>
  unlock(pin: string | null): Promise<LockStatus>
  configureLock(change: { current: string; pin: string; disable: boolean; biometric: boolean; minutes: number }): Promise<LockStatus>
  onLock(listener: (state: LockStatus) => void): () => void
  history(input: { host: string; command?: string; clear?: boolean; enabled?: boolean }): Promise<{ enabled: boolean; commands: string[] }>
  newWindow():Promise<void>
  onWorkspace(cb:(event:{workspace:Workspace;reset:boolean})=>void):()=>void
  initialize(): Promise<InitialState>
  editGroup(group: Group, original?: Group, remove?: boolean, apply?: boolean): Promise<Workspace>
  saveHost(host: Host, original?: Host): Promise<Workspace>
  deleteHost(id: string): Promise<Workspace>
  batchHosts(hosts: Host[], action: HostMutation): Promise<Workspace>
  saveSnippet(snippet: Snippet, original?: Snippet): Promise<Workspace>
  deleteSnippet(id: string): Promise<Workspace>
  runSnippet(input: SnippetRun): Promise<SnippetResult>
  cancelSnippet(sessionId: string, requestId: string): Promise<void>
  createIdentity(input: IdentityInput, original?: Identity): Promise<Workspace>
  renameIdentity(id: string, name: string): Promise<Workspace>
  deleteIdentity(id: string, original?: Identity): Promise<Workspace>
  pickPrivateKey(): Promise<string | null>
  saveSettings(settings: Settings): Promise<Workspace>
  syncInspect(endpoint: string): Promise<SyncServerInfo>
  syncStatus(): Promise<SyncStatus>
  syncLogin(input: SyncLogin): Promise<SyncStatus>
  syncRegister(input: SyncLogin): Promise<SyncStatus>
  syncRun(): Promise<SyncOutcome>
  syncLogout(): Promise<SyncStatus>
  onSyncEvent(callback: (event: SyncEvent) => void): () => void
  saveCloud(config: { endpoint: string; username: string; password?: string }): Promise<Workspace>
  testCloud(): Promise<void>
  backup(input: { passphrase: string; target: 'cloud' | 'file' }): Promise<{ workspace: Workspace; cancelled: boolean }>
  restore(input: { passphrase: string; source: 'cloud' | 'file' }): Promise<{ workspace: Workspace; cancelled: boolean }>
  connect(input: ConnectInput): Promise<void>
  openLocal(input: LocalOpen): Promise<void>
  disconnect(sessionId: string): Promise<void>
  write(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  onSession(callback: (event: SessionEvent) => void): () => void
  answerKeyboardPrompt(sessionId: string, requestId: string, responses: string[]): Promise<void>
  cancelKeyboardPrompt(sessionId: string, requestId: string): Promise<void>
  startSessionLog(sessionId: string): Promise<string | null>
  stopSessionLog(sessionId: string): Promise<string | null>
  homeDirectory(sessionId: string): Promise<string>
  listFiles(sessionId: string, path: string): Promise<RemoteFile[]>
  chooseLocalFolder(sessionId: string): Promise<LocalFolder | null>
  listLocalFiles(sessionId: string, local: LocalLocation): Promise<LocalFolder>
  upload(sessionId: string, path: string, conflict?: ConflictPolicy, folder?: boolean): Promise<UploadResult>
  uploadLocal(sessionId: string, path: string, local: LocalLocation, names: string[], conflict?: ConflictPolicy): Promise<UploadResult>
  uploadDropped(sessionId: string, path: string, files: File[], conflict?: ConflictPolicy): Promise<UploadResult>
  download(sessionId: string, paths: string[], conflict?: ConflictPolicy, local?: LocalLocation): Promise<DownloadResult>
  copyRemote(sessionId: string, paths: string[], targetSessionId: string, path: string, conflict?: ConflictPolicy): Promise<UploadResult>
  onExternalChange(callback:(id:string)=>void):()=>void
  editExternally(sessionId:string,text:string):Promise<string>
  readExternal(sessionId:string,id:string):Promise<string>
  closeExternal(id:string):Promise<void>
  readRemoteText(sessionId: string, path: string): Promise<RemoteText>
  saveRemoteText(sessionId: string, path: string, file: RemoteText): Promise<RemoteText>
  chmod(sessionId: string, path: string, mode: number): Promise<void>
  createDirectory(sessionId: string, path: string): Promise<void>
  rename(sessionId: string, from: string, to: string): Promise<void>
  remove(sessionId: string, paths: string[]): Promise<number>
  cancelTransfer(transferId: string): Promise<void>
  listTransfers(sessionId: string): Promise<TransferEvent[]>
  pauseTransfer(transferId: string, paused: boolean): Promise<void>
  retryTransfer(transferId: string): Promise<void>
  onTransfer(callback: (event: TransferEvent) => void): () => void
  startForward(input: ForwardInput): Promise<Forward>
  startPreview(sessionId: string, remoteHost: '127.0.0.1' | '::1', remotePort: number): Promise<Forward>
  saveTunnel(rule: Tunnel, original?: Tunnel): Promise<Workspace>
  deleteTunnel(rule: Tunnel): Promise<Workspace>
  startTunnel(sessionId: string, rule: Tunnel): Promise<Forward>
  stopForward(id: string): Promise<void>
  knownHosts(): Promise<KnownHost[]>
  forgetKnownHost(host: string): Promise<KnownHost[]>
  importSshConfig(): Promise<ImportResult | null>
  importKnownHosts(): Promise<KnownHostsImportResult | null>
  readClipboard(): Promise<string>
  openExternal(url: string): Promise<void>
  openDataFolder(): Promise<void>
  openLogFolder(): Promise<void>
  openLicensesFolder(): Promise<void>
  updateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateInfo | null>
  downloadUpdate(): Promise<{ name: string }>
  revealUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  onUpdateProgress(callback: (progress: UpdateProgress) => void): () => void
  logError(message: string): void
  window(action: 'minimize' | 'maximize' | 'close'): void
}
export interface PosternCommands { onCommand(callback: (command: string) => void): () => void }
declare global { interface Window { postern?: PosternAPI; posternCommands?: PosternCommands } }
