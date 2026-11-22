import { Client, type ClientChannel, type SFTPWrapper } from 'ssh2'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import type { ConnectInput, ForwardInput } from '../src/shared/schema'
import type { Forward, RemoteFile, SessionEvent } from '../src/shared/api'
import type { Store } from './store'

type Session = { client: Client; stream?: ClientChannel; sftp?: SFTPWrapper; ready: boolean }
export class SSHService {
  private sessions = new Map<string, Session>()
  private forwards = new Map<string, { info: Forward; server: Server; sockets: Set<Socket> }>()
  constructor(private store: Store, private emit: (event: SessionEvent) => void, private confirmHost: (host: string, fingerprint: string) => Promise<boolean>) {}
  get activeCount(): number { return this.sessions.size }

  async connect(input: ConnectInput): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new Error('此会话已经打开。')
    if (this.sessions.size >= 20) throw new Error('最多同时打开 20 个连接。')
    const host = this.store.workspace.hosts.find(h => h.id === input.hostId)
    if (!host) throw new Error('此主机不存在，请重新选择。')
    const identity = this.store.workspace.identities.find(i => i.id === host.identityId)
    const secret = identity ? this.store.secrets[identity.id] ?? {} : {}
    const useAgent = identity?.kind === 'agent'
    const agent = useAgent ? process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined) : undefined
    if (useAgent && !agent) throw new Error('未检测到 SSH agent，请先启动 agent 并载入密钥。')
    if (!useAgent && !secret.privateKey && !secret.password && !input.password) throw new Error('请为此主机选择身份凭据，或输入本次连接密码。')
    const client = new Client()
    const session: Session = { client, ready: false }
    this.sessions.set(input.sessionId, session)
    let verificationError = ''
    return new Promise<void>((resolve, reject) => {
      client.on('error', error => {
        const message = verificationError || (error.level === 'client-authentication' ? '身份验证失败，请检查用户名、密码或服务器上的公钥。' : error.message)
        if (this.isCurrent(input.sessionId, session)) {
          this.emit({ sessionId: input.sessionId, type: 'error', data: message })
          this.disconnectSession(input.sessionId, session)
        }
        reject(new Error(message))
      })
      client.on('close', () => {
        const replaced = this.sessions.has(input.sessionId) && !this.isCurrent(input.sessionId, session)
        if (!replaced) {
          this.disconnectSession(input.sessionId, session)
          this.emit({ sessionId: input.sessionId, type: 'closed' })
        }
        if (!session.ready) reject(new Error(verificationError || '连接在建立终端前关闭。'))
      })
      client.on('ready', () => {
        if (!this.isCurrent(input.sessionId, session)) { reject(new Error('连接已取消。')); return }
        client.shell({ term: 'xterm-256color', cols: input.cols, rows: input.rows }, (error, stream) => {
          if (error) { reject(error); this.disconnectSession(input.sessionId, session); return }
          if (!this.isCurrent(input.sessionId, session)) { stream.close(); reject(new Error('连接已取消。')); return }
          session.stream = stream; session.ready = true
          this.emit({ sessionId: input.sessionId, type: 'ready' })
          const decoder = new StringDecoder('utf8'), errorDecoder = new StringDecoder('utf8')
          stream.on('data', (data: Buffer) => { if (this.isCurrent(input.sessionId, session)) this.emit({ sessionId: input.sessionId, type: 'data', data: decoder.write(data) }) })
          stream.stderr.on('data', (data: Buffer) => { if (this.isCurrent(input.sessionId, session)) this.emit({ sessionId: input.sessionId, type: 'data', data: errorDecoder.write(data) }) })
          stream.on('close', () => {
            if (!this.isCurrent(input.sessionId, session)) return
            const rest = decoder.end() + errorDecoder.end()
            if (rest) this.emit({ sessionId: input.sessionId, type: 'data', data: rest })
            this.disconnectSession(input.sessionId, session)
          })
          stream.on('error', (error: Error) => {
            if (!this.isCurrent(input.sessionId, session)) return
            this.emit({ sessionId: input.sessionId, type: 'error', data: error.message })
            this.disconnectSession(input.sessionId, session)
          })
          resolve()
        })
      })
      try {
        client.connect({
          host: host.address, port: host.port, username: host.username,
          password: input.password ?? secret.password, privateKey: secret.privateKey, passphrase: secret.passphrase, agent,
          readyTimeout: 120000, keepaliveInterval: this.store.workspace.settings.keepaliveInterval * 1000, keepaliveCountMax: 3,
          hostVerifier: (raw: Buffer, accept: (valid: boolean) => void) => {
            if (!this.isCurrent(input.sessionId, session)) { verificationError = '连接已取消。'; accept(false); return }
            const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
            const address = `[${host.address}]:${host.port}`
            const known = this.store.knownHosts[address]
            if (known) {
              if (known !== fingerprint) verificationError = `服务器指纹发生变化，已阻止连接。请向管理员核实。\n已保存：${known}\n当前：${fingerprint}`
              accept(known === fingerprint); return
            }
            void this.confirmHost(address, fingerprint).then(async allowed => {
              if (!allowed || !this.isCurrent(input.sessionId, session)) { verificationError = '已取消信任此服务器。'; accept(false); return }
              await this.store.transaction(() => { this.store.knownHosts[address] = fingerprint })
              accept(true)
            }).catch(() => { verificationError = '无法保存服务器指纹。'; accept(false) })
          }
        })
      } catch (error) {
        this.disconnectSession(input.sessionId, session)
        reject(error)
      }
    })
  }
  private isCurrent(id: string, session: Session): boolean { return this.sessions.get(id) === session }
  write(id: string, data: string): void { this.sessions.get(id)?.stream?.write(data) }
  resize(id: string, cols: number, rows: number): void { this.sessions.get(id)?.stream?.setWindow(rows, cols, 0, 0) }
  disconnect(id: string): void {
    const session = this.sessions.get(id)
    if (session) this.disconnectSession(id, session)
  }
  private disconnectSession(id: string, session: Session): void {
    if (!this.isCurrent(id, session)) return
    this.sessions.delete(id)
    for (const [key, value] of this.forwards) if (value.info.sessionId === id) this.stopForward(key)
    session.sftp?.end(); session.stream?.close(); session.client.end()
  }
  closeAll(): void { for (const [id, session] of this.sessions) this.disconnectSession(id, session) }
  async getSftp(id: string): Promise<SFTPWrapper> {
    const session = this.sessions.get(id)
    if (!session?.ready) throw new Error('请先连接一台主机。')
    if (session.sftp) return session.sftp
    return new Promise((resolve, reject) => session.client.sftp((error, sftp) => {
      if (error) { reject(error); return }
      session.sftp = sftp
      sftp.on('error', () => { session.sftp = undefined })
      sftp.on('close', () => { session.sftp = undefined })
      resolve(sftp)
    }))
  }
  async listFiles(id: string, path: string): Promise<RemoteFile[]> {
    const sftp = await this.getSftp(id)
    return new Promise((resolve, reject) => sftp.readdir(path, (error, files) => error ? reject(error) : resolve(files.filter(f => !['.', '..'].includes(f.filename)).map(f => ({ name: f.filename, size: f.attrs.size, isDirectory: f.attrs.isDirectory(), modified: f.attrs.mtime })).sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)))))
  }
  async startForward(input: ForwardInput): Promise<Forward> {
    const session = this.sessions.get(input.sessionId)
    if (!session?.ready) throw new Error('请先连接主机，再建立隧道。')
    const id = randomUUID(), sockets = new Set<Socket>()
    const server = createServer(socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => socket.destroy())
      try {
        session.client.forwardOut('127.0.0.1', socket.remotePort ?? 0, input.remoteHost, input.remotePort, (error, stream) => {
          if (error) { socket.destroy(); return }
          stream.on('error', () => socket.destroy())
          socket.on('close', () => stream.close())
          stream.on('close', () => socket.destroy())
          socket.pipe(stream).pipe(socket)
        })
      } catch {
        socket.destroy()
      }
    })
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => { server.close(); reject(error) }
      server.once('error', onError)
      server.listen(input.localPort, '127.0.0.1', () => { server.off('error', onError); resolve() })
    })
    const info = { id, ...input }
    this.forwards.set(id, { info, server, sockets })
    server.on('error', () => this.stopForward(id))
    if (!this.isCurrent(input.sessionId, session)) { this.stopForward(id); throw new Error('SSH 连接已关闭。') }
    return info
  }
  stopForward(id: string): void {
    const entry = this.forwards.get(id)
    if (!entry) return
    entry.server.close(); for (const socket of entry.sockets) socket.destroy()
    this.forwards.delete(id)
  }
}
