import type { ConnectInput, ForwardInput, Host, IdentityInput, Settings, Snippet, Workspace } from './schema'

export type SessionEvent = { sessionId: string; type: 'data' | 'ready' | 'closed' | 'error'; data?: string }
export type RemoteFile = { name: string; size: number; isDirectory: boolean; modified: number }
export type Forward = { id: string; sessionId: string; localPort: number; remoteHost: string; remotePort: number }
export type InitialState = { workspace: Workspace; platform: string; secureStorage: boolean; version: string }
export interface PosternAPI {
  initialize(): Promise<InitialState>
  saveHost(host: Host): Promise<Workspace>
  deleteHost(id: string): Promise<Workspace>
  saveSnippet(snippet: Snippet): Promise<Workspace>
  deleteSnippet(id: string): Promise<Workspace>
  createIdentity(input: IdentityInput): Promise<Workspace>
  deleteIdentity(id: string): Promise<Workspace>
  pickPrivateKey(): Promise<string | null>
  saveSettings(settings: Settings): Promise<Workspace>
  saveCloud(config: { endpoint: string; username: string; password?: string }): Promise<Workspace>
  testCloud(): Promise<void>
  backup(input: { passphrase: string; target: 'cloud' | 'file' }): Promise<{ workspace: Workspace; cancelled: boolean }>
  restore(input: { passphrase: string; source: 'cloud' | 'file' }): Promise<{ workspace: Workspace; cancelled: boolean }>
  connect(input: ConnectInput): Promise<void>
  disconnect(sessionId: string): Promise<void>
  write(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  onSession(callback: (event: SessionEvent) => void): () => void
  listFiles(sessionId: string, path: string): Promise<RemoteFile[]>
  upload(sessionId: string, path: string): Promise<string | null>
  download(sessionId: string, path: string): Promise<boolean>
  startForward(input: ForwardInput): Promise<Forward>
  stopForward(id: string): Promise<void>
  window(action: 'minimize' | 'maximize' | 'close'): void
}
declare global { interface Window { postern?: PosternAPI } }
