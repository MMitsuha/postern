import {environment} from '../src/shared/environment'
import { openProxy } from './proxy'
import { ConnectionTrace } from './connection-diagnostics'
import { nativeSSH, startMosh, type NativeTerminal } from './native'
import { TmuxClient } from './tmux'
import type { TmuxEvent, TmuxRequest } from '../src/shared/tmux'
import { Client, type ClientChannel, type SFTPWrapper, type Stats } from 'ssh2'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { connect as connectSocket, createServer, type Socket } from 'node:net'
import { posix } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { gatewayRoute, sameGateways, matchesRoute } from '../src/shared/connection-route'
import { sameConnectionTarget, type ConnectInput, type ForwardInput, type Host, type Secret } from '../src/shared/schema'
import type { Forward, KeyboardPrompt, RemoteFile, SessionEvent, SnippetResult, SnippetRun } from '../src/shared/api'
import type { Store } from './store'
import { startSocksProxy } from './socks'
import { quickHost } from '../src/shared/quick-connect'
import type { Tunnel } from '../src/shared/schema'
import { sameRoute, sameTunnelTarget } from '../src/shared/tunnels'

type Prompt = { id: string; respond: (responses: string[]) => void; timer: NodeJS.Timeout }
type LocalForward = Extract<Forward, { kind: 'local' }>
type Session = {
  client: Client
  trace?: ConnectionTrace
  host: Host
  route?: Host[]
  trustRecords: Store['knownHosts']
  hops: Client[]
  stream?: ClientChannel
  sftp?: SFTPWrapper
  run?: { id: string; cancel: () => void }
  tmux?: TmuxClient
  pendingLocal?: Set<{ info: LocalForward; preview: boolean; start: Promise<Forward> }>
  ready: boolean
  prompt?: Prompt
  cancelReason?: string
  granted?:boolean
  connection?: Socket
  abort?: AbortController
}
type ConnectingSession = Session & { trace: ConnectionTrace }
type ForwardEntry =
  | { info: Forward; kind: 'local'; close: () => void }
  | { info: Forward; kind: 'remote'; close: () => void; stop: () => Promise<void> }
  | { info: Forward; kind: 'dynamic'; close: () => void }
type Auth = { username: string; password?: string; privateKey?: string; passphrase?: string; agent?: string; agentForward?: boolean }
type ChainHost = { host: Host; auth: Auth }

const PROMPT_TIMEOUT = 180000
const TRUST_CHANGED = '主机信任配置已更新，请重新连接。'
const knownHostAddress = (host: Host): string => `[${host.address}]:${host.port}`
const fingerprintsFor = (value: string | undefined): string[] => value ? value.split('\n').filter(Boolean) : []

function matchesPreview(target: LocalForward, candidate: Forward) {
  return candidate.kind === 'local' && candidate.sessionId === target.sessionId && candidate.remotePort === target.remotePort &&
    (candidate.remoteHost === target.remoteHost || (target.remoteHost === '127.0.0.1' && candidate.remoteHost.toLowerCase() === 'localhost'))
}

export class SSHService {
  private sessions = new Map<string, Session>()
  private forwards = new Map<string, ForwardEntry>()
  private starting = new Set<string>()
  constructor(private store: Store, private emit: (event: SessionEvent) => void, private confirmHost: (host: string, fingerprint: string, label?: string) => Promise<boolean>,
    private native?: { pick: (title:string) => Promise<string>; open: (input:ConnectInput, program:NativeTerminal) => void }) {}
  get activeCount(): number { return this.sessions.size }

  async connect(input: ConnectInput, granted?:Secret): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new Error('此会话已经打开。')
    const { sessionId } = input
    const trace = new ConnectionTrace(stages => this.emit({ sessionId, type: 'diagnostics', stages }))
    trace.begin('prepare')
    try { await this.establish(input, trace, granted) }
    catch (error) { trace.finish('failed'); throw error }
  }

  private async establish(input: ConnectInput, trace: ConnectionTrace, granted?: Secret): Promise<void> {
    if (this.sessions.size >= 20) throw new Error('最多同时打开 20 个连接。')
    const host = 'quickTarget' in input ? quickHost(input.sessionId, input.quickTarget)
      : this.store.workspace.hosts.find(h => h.id === input.hostId)
    if (!host) throw new Error('此主机不存在，请重新选择。')
    if ('expectedTarget' in input && input.expectedTarget && !sameConnectionTarget(host, input.expectedTarget)) throw new Error('主机连接配置已更改，请核对后重新连接。')
    if (host.identityId && !this.store.workspace.identities.some(identity => identity.id === host.identityId)) throw new Error('身份凭据已移除，请重新选择。')
    const route = gatewayRoute(host, this.store.workspace.hosts)
    if ('expectedRoute' in input && input.expectedRoute && !sameGateways(input.expectedRoute, route)) {
      throw new Error('跳板机配置已更改，请核对后重新连接。')
    }
    const chain = [...route, host]
    if (route.some(entry => entry.transport) || chain.slice(1).some(entry => entry.proxy)) throw new Error('请只在最外层跳板设置前置代理，跳板需使用 SSH。')
    if (host.transport && (!this.native || host.environment || route.length || host.proxy || host.agentForward || host.startupCommand.trim() || ('transportOnly' in input && input.transportOnly))) throw new Error('此终端仅支持直连，请使用普通 SSH 建立隧道或浏览文件。')
    const system = host.transport === 'certificate' || host.transport === 'fido2'
    const hosts: ChainHost[] = chain.map((entry, index) => ({
      host: entry,
      auth: granted && index === chain.length-1 ? {username:entry.username,...granted} : system ? { username: entry.username } : this.authFor(entry, index === chain.length - 1 ? input.password : undefined, index === chain.length - 1)
    }))
    const client = new Client()
    const trustRecords: Store['knownHosts'] = {}
    for (const address of chain.map(knownHostAddress)) trustRecords[address] = this.store.knownHosts[address]
    const session: ConnectingSession = { client, trace, host, granted:!!granted, route: structuredClone(route), trustRecords, hops: [], ready: false }
    this.sessions.set(input.sessionId, session)
    let pendingSock: import('node:stream').Readable | undefined
    try {
      const first = chain[0]
      if (first.proxy) {
        trace.begin(first.proxy.kind)
        session.abort = new AbortController()
        const secret = first.proxy.user ? await this.proxyPassword(input.sessionId, session, first.proxy) : ''
        pendingSock = session.connection = await openProxy(first.proxy, first, secret, session.abort.signal)
      } else if (host.transport === 'mosh') {
        pendingSock = session.connection = connectSocket({host:host.address,port:host.port})
      }
      if (!this.isCurrent(input.sessionId, session)) { session.connection?.destroy(); throw new Error('已取消连接。') }
      for (let index = 0; index < hosts.length; index++) {
        const target = index === hosts.length - 1
        const hopClient = target ? client : new Client()
        if (!target) session.hops.push(hopClient)
        await this.openClient(hopClient, hosts[index], pendingSock, session, input, target)
        if (!target) {
          trace.begin('forward', index + 1)
          pendingSock = await this.forwardStream(hopClient, hosts[index + 1].host)
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.disconnectSession(input.sessionId, session)
      throw new Error(session.cancelReason || message)
    }
  }

  private proxyPassword(sessionId:string, session:Session, proxy:NonNullable<Host['proxy']>): Promise<string> {
    return new Promise((resolve,reject) => {
      const id = randomUUID()
      const timer = setTimeout(() => session.prompt?.respond([]),PROMPT_TIMEOUT)
      session.prompt = { id,timer,respond: responses => {
        clearTimeout(timer)
        session.prompt = undefined
        this.emit({sessionId,type:'prompt-end',requestId:id})
        if (responses[0]) resolve(responses[0]); else reject(new Error('已取消代理认证。'))
      } }
      this.emit({sessionId,type:'prompt',requestId:id,name:'前置代理',host:proxy.user+'@'+proxy.address+':'+proxy.port,
        instructions:'代理认证未加密，仅在可信网络使用。密码仅供本次连接。',prompts:[{prompt:'代理密码',echo:false}]})
    })
  }

  private authFor(host: Host, temporaryPassword: string | undefined, target: boolean): Auth {
    const identity = this.store.workspace.identities.find(i => i.id === host.identityId)
    const secret: Secret = identity ? this.store.secrets[identity.id] ?? {} : {}
    const useAgent = identity?.kind === 'agent'
    const agentPath = process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined)
    const agent = useAgent || (target && host.agentForward) ? agentPath : undefined
    if (useAgent && !agent) throw new Error(target ? '未检测到 SSH agent，请先启动 agent 并载入密钥。' : `跳板机“${host.name}”需要可用的 SSH agent。`)
    const password = temporaryPassword ?? secret.password
    if (!useAgent && !secret.privateKey && !password) {
      throw new Error(target
        ? '请为此主机选择身份凭据，或输入本次连接密码。'
        : `跳板机“${host.name}”缺少身份凭据，请为它设置身份。`)
    }
    return {
      username: host.username,
      password,
      privateKey: secret.privateKey,
      passphrase: secret.passphrase,
      agent,
      agentForward: target && host.agentForward && !!agentPath
    }
  }

  private forwardStream(hop: Client, next: Host): Promise<import('node:stream').Readable> {
    return new Promise((resolve, reject) => {
      try {
        hop.forwardOut('127.0.0.1', 0, next.address, next.port, (error, stream) => {
          if (error) reject(new Error(`无法通过跳板机连接到 ${next.address}:${next.port}：${error.message}`))
          else resolve(stream)
        })
      } catch (error) { reject(error) }
    })
  }

  private openClient(client: Client, entry: ChainHost, sock: import('node:stream').Readable | undefined, session: ConnectingSession, input: ConnectInput, target: boolean): Promise<void> {
    const { host, auth } = entry
    const { trace } = session
    const gateway = target ? undefined : session.hops.length
    trace.begin('connect', gateway)
    const label = `${host.name}${target ? '' : '（跳板机）'} · ${host.username}@${host.address}:${host.port}`
    const address = knownHostAddress(host)
    let verificationError = ''
    let settled = false
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        if (error) reject(error); else resolve()
      }
      const launch = async (program:Promise<NativeTerminal>) => {
        try {
          const terminal = await program
          try {
            if (!this.isCurrent(input.sessionId, session) || !matchesRoute(host, session.route, this.store.workspace.hosts) ||
              this.store.knownHosts[address] !== session.trustRecords[address]) throw new Error('连接配置或信任状态已改变，请重试。')
            this.native!.open(input,terminal)
          } catch (e) { terminal.cleanup?.(); throw e }
          trace.finish('done')
          finish()
          this.disconnectSession(input.sessionId,session)
        } catch (e) { finish(e as Error) }
      }
      // Rekeys and already connected jumps must not restart the attempt.
      client.once('handshake', () => {
        if (!settled && this.isCurrent(input.sessionId, session)) trace.begin('authenticate', gateway)
      })
      client.on('error', (error: Error & { level?: string }) => {
        const message = session.cancelReason || verificationError || (error.level === 'client-authentication'
          ? (target ? '身份验证失败，请检查用户名、密码或服务器上的公钥。' : `跳板机“${host.name}”身份验证失败。`)
          : error.message)
        if (this.isCurrent(input.sessionId, session)) {
          // The owning window is released as soon as it receives an error.
          trace.finish('failed')
          this.emit({ sessionId: input.sessionId, type: 'error', data: message, ...(session.ready && !verificationError && !session.cancelReason && /ECONN|ETIMEDOUT|EPIPE|ENET|EHOST|keepalive|timeout|socket/i.test(message) && { interrupted:true }) })
          this.disconnectSession(input.sessionId, session)
        }
        finish(new Error(message))
      })
      client.on('close', () => {
        if (!this.isCurrent(input.sessionId, session)) { finish(new Error('连接已由另一会话替换。')); return }
        trace.finish('failed')
        const message = session.cancelReason || verificationError
          || (target ? '连接已关闭。' : `跳板机“${host.name}”的连接已断开。`)
        if (!target) this.emit({ sessionId: input.sessionId, type: 'error', data: message })
        else if (session.ready) this.emit({ sessionId: input.sessionId, type: 'closed', ...(host.retryNetwork && { interrupted:true }) })
        this.disconnectSession(input.sessionId, session)
        finish(new Error(message))
      })
      client.on('keyboard-interactive', (_name, instructions, _lang, prompts, finishPrompt) => {
        if (!this.isCurrent(input.sessionId, session)) { finishPrompt([]); return }
        if (prompts.length === 1 && /^\s*(?:password|passphrase)\s*[:：]?\s*$/i.test(prompts[0].prompt) && auth.password) { finishPrompt([auth.password]); return }
        if (session.prompt) session.prompt.respond([])
        const id = randomUUID()
        let responded = false
        const respond = (responses: string[]) => {
          if (responded) return
          responded = true
          clearTimeout(timer)
          if (session.prompt?.id === id) session.prompt = undefined
          this.emit({ sessionId: input.sessionId, type: 'prompt-end', requestId: id })
          try { finishPrompt(responses) } catch { /* the transport is already closing */ }
        }
        const timer = setTimeout(() => respond([]), PROMPT_TIMEOUT)
        session.prompt = { id, respond, timer }
        const keyboardPrompts: KeyboardPrompt[] = prompts.map(prompt => ({ prompt: prompt.prompt, echo: !!prompt.echo }))
        this.emit({ sessionId: input.sessionId, type: 'prompt', requestId: id, host: label, name: _name || '', instructions: instructions || '', prompts: keyboardPrompts })
      })
      client.on('ready', () => {
        if (!this.isCurrent(input.sessionId, session)) { client.end(); finish(new Error('连接已取消。')); return }
        if (!target) { finish(); return }
        if ('transportOnly' in input && input.transportOnly) {
          session.ready = true
          trace.finish('done')
          this.emit({ sessionId: input.sessionId, type: 'ready' })
          finish()
          return
        }
        if (host.transport === 'mosh') {
          trace.begin('native')
          void launch(startMosh(client,session.connection?.remoteAddress ?? ''))
          return
        }
        trace.begin('terminal')
        client.shell({ term: 'xterm-256color', cols: input.cols, rows: input.rows }, {env:environment(host.environment)}, (error, stream) => {
          if (error) {
            if (!this.isCurrent(input.sessionId, session)) { finish(error); return }
            trace.finish('failed')
            this.emit({ sessionId: input.sessionId, type: 'error', data: error.message })
            this.disconnectSession(input.sessionId, session)
            finish(error); return
          }
          if (!this.isCurrent(input.sessionId, session)) { stream.close(); finish(new Error('连接已取消。')); return }
          session.stream = stream; session.ready = true
          trace.finish('done')
          this.emit({ sessionId: input.sessionId, type: 'ready' })
          const decoder = new StringDecoder('utf8'), errorDecoder = new StringDecoder('utf8')
          stream.on('data', (data: Buffer) => { if (this.isCurrent(input.sessionId, session)) this.emit({ sessionId: input.sessionId, type: 'data', data: decoder.write(data) }) })
          stream.stderr.on('data', (data: Buffer) => { if (this.isCurrent(input.sessionId, session)) this.emit({ sessionId: input.sessionId, type: 'data', data: errorDecoder.write(data) }) })
          stream.on('close', () => {
            if (!this.isCurrent(input.sessionId, session)) return
            const rest = decoder.end() + errorDecoder.end()
            if (rest) this.emit({ sessionId: input.sessionId, type: 'data', data: rest })
            this.disconnectSession(input.sessionId, session)
            this.emit({ sessionId: input.sessionId, type: 'closed' })
          })
          stream.on('error', (error: Error) => {
            if (!this.isCurrent(input.sessionId, session)) return
            this.emit({ sessionId: input.sessionId, type: 'error', data: error.message })
            this.disconnectSession(input.sessionId, session)
          })
          if (host.startupCommand.trim()) {
            try { stream.write(host.startupCommand.trimEnd() + '\n') } catch { /* the shell may have exited immediately */ }
          }
          finish()
        })
      })
      try {
        const socketOptions = sock ? { sock } : { host: host.address, port: host.port }
        client.connect({
          ...socketOptions,
          username: auth.username,
          password: auth.password,
          privateKey: auth.privateKey,
          passphrase: auth.passphrase,
          agent: auth.agent,
          agentForward: auth.agentForward,
          tryKeyboard: true,
          readyTimeout: 300000,
          keepaliveInterval: this.store.workspace.settings.keepaliveInterval * 1000,
          keepaliveCountMax: 3,
          hostVerifier: (raw: Buffer, accept: (valid: boolean) => void) => {
            if (!this.isCurrent(input.sessionId, session)) { verificationError = '连接已取消。'; accept(false); return }
            if (!settled) trace.begin('verify', gateway)
            const verified = (ok:boolean) => {
              if (ok && (host.transport === 'certificate' || host.transport === 'fido2')) {
                trace.begin('native')
                void launch(nativeSSH(host,raw,this.native!.pick)).finally(() => accept(false))
              } else accept(ok)
            }
            const expectedTrust = session.trustRecords[address]
            if (expectedTrust !== this.store.knownHosts[address]) { verificationError = TRUST_CHANGED; accept(false); return }
            const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
            const known = fingerprintsFor(expectedTrust)
            if (known.length) {
              if (!known.includes(fingerprint)) verificationError = `服务器指纹发生变化，已阻止连接。请向管理员核实。\n已保存：${known.join('\n')}\n当前：${fingerprint}`
              verified(known.includes(fingerprint)); return
            }
            void this.confirmHost(address, fingerprint, target ? undefined : `${host.name}（跳板机）`).then(async allowed => {
              if (!allowed || !this.isCurrent(input.sessionId, session)) {
                verificationError = '已取消信任此服务器。'
                trace.finish('cancelled')
                accept(false)
                return
              }
              await this.store.transaction(() => {
                if (!this.isCurrent(input.sessionId, session) || expectedTrust !== this.store.knownHosts[address]) {
                  verificationError = TRUST_CHANGED
                  throw new Error(verificationError)
                }
                this.store.knownHosts[address] = fingerprint
              })
              if (this.store.knownHosts[address] !== fingerprint) { verificationError = TRUST_CHANGED; accept(false); return }
              // A later hop may connect to this same address.
              session.trustRecords[address] = fingerprint
              verified(this.isCurrent(input.sessionId, session))
            }).catch(() => { verificationError ||= '无法保存服务器指纹。'; accept(false) })
          }
        })
        if (sock === session.connection) session.connection?.resume()
      } catch (error) {
        this.disconnectSession(input.sessionId, session)
        finish(error as Error)
      }
    })
  }

  answerPrompt(sessionId: string, requestId: string, responses: string[]): void {
    const session = this.sessions.get(sessionId)
    if (!session?.prompt || session.prompt.id !== requestId) throw new Error('此验证请求已失效。')
    if (responses.some(response => response.length > 10000)) throw new Error('验证输入过长。')
    session.prompt.respond(responses)
  }
  cancelPrompt(sessionId: string, requestId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session?.prompt || session.prompt.id !== requestId) return
    session.cancelReason = '已取消身份验证。'
    session.trace?.finish('cancelled')
    session.prompt.respond([])
    this.disconnectSession(sessionId, session)
  }
  private isCurrent(id: string, session: Session): boolean { return this.sessions.get(id) === session }
  canShare(id:string){
    const session=this.sessions.get(id)
    return !!session?.stream && session.ready && !session.granted && !session.tmux?.busy
  }
  personalConnection(id: string): boolean {
    const session = this.sessions.get(id)
    return !!session?.ready && !session.granted
  }
  forwardSession(id:string){return this.forwards.get(id)?.info.sessionId}
  transferScope(id:string) {
    const s=this.sessions.get(id)
    if(!s) throw new Error('连接已关闭。')
    return JSON.stringify([...(s.route ?? []),s.host].map(h=>[h.address,h.port,h.username,h.proxy,s.trustRecords[knownHostAddress(h)]]))
  }
  describe(id: string): Host | undefined { return this.sessions.get(id)?.host }
  async tmux(input: TmuxRequest, emit: (event: TmuxEvent) => void) {
    const session = this.sessions.get(input.sessionId)
    if (!session?.stream || !this.personalConnection(input.sessionId)) throw new Error('请先连接个人 SSH 终端。')
    session.tmux ??= new TmuxClient(session.client)
    return session.tmux.run(input, emit)
  }
  lockTmux() {
    for (const session of this.sessions.values()) session.tmux?.close()
  }
  async runSnippet({ sessionId, requestId, snippetId, command }: SnippetRun): Promise<SnippetResult> {
    const session = this.sessions.get(sessionId)
    if (!session?.ready || !session.stream) throw new Error('终端未连接。')
    if (session.run) throw new Error('此终端正在执行其他片段。')
    const snippet = this.store.workspace.snippets.find(item => item.id === snippetId)
    if (!snippet || snippet.command !== command) throw new Error('片段已变更或删除，请重新确认。')
    if (!command.trim() || command.includes('\0')) throw new Error('命令片段无效。')
    return new Promise((resolve, reject) => {
      let stream: ClientChannel | undefined
      let finished = false, length = 0, truncated = false
      const chunks: Buffer[] = []
      const append = (chunk: Buffer) => {
        if (finished) return
        const remaining = 65536 - length
        if (chunk.length > remaining) truncated = true
        if (remaining > 0) {
          const part = chunk.subarray(0, remaining)
          chunks.push(part)
          length += part.length
        }
      }
      const finish = (code: number | null, reason?: 'cancel' | 'timeout' | Error) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        session.run = undefined
        if (reason && stream) stream.close()
        if (reason instanceof Error) { reject(reason); return }
        resolve({ code, output: Buffer.concat(chunks).toString('utf8'), truncated,
          cancelled: reason === 'cancel', timedOut: reason === 'timeout' })
      }
      const timer = setTimeout(() => finish(null, 'timeout'), 60_000)
      session.run = { id: requestId, cancel: () => finish(null, 'cancel') }
      try {
        session.client.exec(command.replace(/\r\n?/g, '\n'), (error, channel) => {
          if (error) { finish(null, error); return }
          channel.on('error', (err: Error) => finish(null, err))
          if (finished) { channel.close(); return }
          stream = channel
          channel.on('data', append)
          channel.stderr.on('data', append)
          channel.on('close', (code?: number) => finish(code ?? null))
          channel.end()
        })
      } catch (error) { finish(null, error as Error) }
    })
  }
  cancelSnippet(sessionId: string, requestId: string) {
    const run = this.sessions.get(sessionId)?.run
    if (run?.id === requestId) run.cancel()
  }
  write(id: string, data: string): void { this.sessions.get(id)?.stream?.write(data) }
  resize(id: string, cols: number, rows: number): void { this.sessions.get(id)?.stream?.setWindow(rows, cols, 0, 0) }
  disconnect(id: string): void {
    const session = this.sessions.get(id)
    session?.trace?.finish('cancelled')
    if (session) this.disconnectSession(id, session)
  }
  private disconnectSession(id: string, session: Session): void {
    if (!this.isCurrent(id, session)) return
    session.trace?.finish('failed')
    this.sessions.delete(id)
    session.abort?.abort()
    session.connection?.destroy()
    session.run?.cancel()
    session.tmux?.close()
    session.prompt?.respond([])
    for (const [key, value] of this.forwards) if (value.info.sessionId === id) this.disposeForward(key)
    session.sftp?.end(); session.stream?.close(); session.client.end()
    for (const hop of session.hops) hop.end()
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
  async homeDirectory(id: string): Promise<string> {
    const sftp = await this.getSftp(id)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('读取远程主目录超时。')), 3000)
      try {
        sftp.realpath('.', (error, path) => {
          clearTimeout(timer)
          if (error) reject(error); else resolve(path || '/')
        })
      } catch (error) { clearTimeout(timer); reject(error) }
    })
  }
  async listFiles(id: string, path: string): Promise<RemoteFile[]> {
    const sftp = await this.getSftp(id)
    return new Promise((resolve, reject) => sftp.readdir(path, (error, files) => {
      if (error) { reject(error); return }
      resolve(files.filter(file => !['.', '..'].includes(file.filename)).map(file => ({
        name: file.filename,
        size: file.attrs.size,
        isDirectory: file.attrs.isDirectory(),
        isSymlink: file.attrs.isSymbolicLink(),
        mode: file.attrs.mode & 0o7777,
        modified: file.attrs.mtime
      })).sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)))
    }))
  }
  async createDirectory(sessionId: string, path: string): Promise<void> {
    const sftp = await this.getSftp(sessionId)
    await new Promise<void>((resolve, reject) => sftp.mkdir(path, error => error ? reject(error) : resolve()))
  }
  async rename(sessionId: string, from: string, to: string): Promise<void> {
    const sftp = await this.getSftp(sessionId)
    await new Promise<void>((resolve, reject) => sftp.rename(from, to, error => error ? reject(error) : resolve()))
  }
  async remove(sessionId: string, paths: string[]): Promise<number> {
    const sftp = await this.getSftp(sessionId)
    let count = 0
    for (const path of paths) {
      if (!path.startsWith('/')) throw new Error('远程路径必须是绝对路径。')
      if (posix.normalize(path) === '/') throw new Error('不能删除根目录。')
      count += await this.removePath(sftp, path, 0)
    }
    return count
  }
  private async removePath(sftp: SFTPWrapper, path: string, depth: number): Promise<number> {
    if (depth > 64) throw new Error('目录层级过深，已停止删除。')
    const stats = await new Promise<Stats>((resolve, reject) => sftp.lstat(path, (error, value) => error ? reject(error) : resolve(value)))
    if (stats.isDirectory() && !stats.isSymbolicLink()) {
      const entries = await new Promise<{ filename: string; attrs: Stats }[]>((resolve, reject) => sftp.readdir(path, (error, value) => error ? reject(error) : resolve(value)))
      let count = 1
      for (const entry of entries) {
        if (entry.filename === '.' || entry.filename === '..') continue
        count += await this.removePath(sftp, `${path.replace(/\/$/, '')}/${entry.filename}`, depth + 1)
      }
      await new Promise<void>((resolve, reject) => sftp.rmdir(path, error => error ? reject(error) : resolve()))
      return count
    }
    await new Promise<void>((resolve, reject) => sftp.unlink(path, error => error ? reject(error) : resolve()))
    return 1
  }

  private ownsTunnel(sessionId: string, rule: Tunnel) {
    const session = this.sessions.get(sessionId)
    return !!session && !('temporary' in session.host) && session.host.id === rule.hostId &&
      matchesRoute(session.host, session.route, this.store.workspace.hosts)
  }
  hasTunnel(id: string) {
    if (this.starting.has(id)) return true
    const saved = this.store.workspace.tunnels?.find(rule => rule.id === id)
    for (const { info } of this.forwards.values()) {
      if (info.ruleId === id) return true
      // Saving a running preview creates a workspace rule without restarting its listener.
      if (!info.ruleId && info.kind === 'local' && saved && sameRoute(info, saved.route) && this.ownsTunnel(info.sessionId, saved)) return true
    }
    return false
  }
  async startTunnel(sessionId: string, rule: Tunnel): Promise<Forward> {
    const saved = this.store.workspace.tunnels?.find(item => item.id === rule.id)
    if (!saved || !sameTunnelTarget(saved, rule)) throw new Error('隧道规则已更改或删除，请重新核对。')
    if (!this.ownsTunnel(sessionId, saved)) throw new Error('当前会话与规则主机不匹配，请重新连接。')
    if (this.hasTunnel(rule.id)) throw new Error('此隧道已启动。')
    this.starting.add(rule.id)
    try { return await this.startForward({ ...saved.route, sessionId }, rule.id) }
    finally { this.starting.delete(rule.id) }
  }
  async startForward(input: ForwardInput, ruleId?: string): Promise<Forward> {
    const session = this.sessions.get(input.sessionId)
    if (!session?.ready) throw new Error('请先连接主机，再建立隧道。')
    const info: Forward = { id: randomUUID(), ...input, ...(ruleId && { ruleId }) }
    if (info.kind === 'local') return this.startLocalForward(info, session)
    if (info.kind === 'remote') await this.startRemoteForward(info, session)
    else await this.startDynamicForward(info, session)
    if (!this.isCurrent(input.sessionId, session)) { this.disposeForward(info.id); throw new Error('SSH 连接已关闭。') }
    return info
  }
  async startPreview(sessionId: string, remoteHost: '127.0.0.1' | '::1', remotePort: number): Promise<Forward> {
    const session = this.sessions.get(sessionId)
    if (!session?.ready) throw new Error('请先连接 SSH 主机，再打开预览。')
    if (remoteHost !== '127.0.0.1' && remoteHost !== '::1') throw new Error('预览仅支持回环地址。')
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error('预览端口应为 1 到 65535 之间的整数。')
    const target: LocalForward = {
      id: randomUUID(), kind: 'local', sessionId, remoteHost, remotePort, localPort: remotePort >= 1024 ? remotePort : 0
    }
    for (const { info } of this.forwards.values()) if (matchesPreview(target, info)) return info
    // The same tab ID can reconnect while the previous listener is still binding.
    for (const pending of session.pendingLocal ?? []) {
      if (pending.preview && matchesPreview(target, pending.info)) return pending.start
    }
    return this.startLocalForward(target, session, true)
  }
  private async startLocalForward(info: LocalForward, session: Session, preview = false): Promise<Forward> {
    const pending = session.pendingLocal ??= new Set()
    const entry = { info, preview, start: this.bindLocalForward(info, session, preview) }
    pending.add(entry)
    try { return await entry.start }
    finally { pending.delete(entry) }
  }
  private async bindLocalForward(info: LocalForward, session: Session, preview: boolean): Promise<Forward> {
    const sockets = new Set<Socket>()
    const server = createServer(socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => socket.destroy())
      try {
        session.client.forwardOut('127.0.0.1', socket.remotePort ?? 0, info.remoteHost, info.remotePort, (error, stream) => {
          if (error) { socket.destroy(); return }
          stream.on('error', () => socket.destroy())
          if (socket.destroyed) { stream.close(); return }
          socket.on('close', () => stream.close())
          stream.on('close', () => socket.destroy())
          socket.pipe(stream).pipe(socket)
        })
      } catch { socket.destroy() }
    })
    const close = () => {
      server.close()
      for (const socket of sockets) socket.destroy()
    }
    // Fixed ports take precedence. Recheck after each bind, including a failed preferred port.
    let port = info.localPort, bound = false
    for (;;) {
      if (preview) {
        for (const pending of session.pendingLocal ?? []) {
          if (pending.preview || !matchesPreview(info, pending.info)) continue
          try { await pending.start } catch { /* The manual caller receives the error. The preview can still bind. */ }
        }
      }
      if (!this.isCurrent(info.sessionId, session)) {
        if (bound) close()
        throw new Error('SSH 连接已关闭。')
      }
      if (preview) {
        for (const { info: live } of this.forwards.values()) {
          if (!matchesPreview(info, live)) continue
          if (bound) close()
          return live
        }
      }
      if (bound) break
      try {
        server.listen(port, '127.0.0.1')
        await once(server, 'listening')
        bound = true
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (!preview || !port || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw error
        port = 0
      }
    }
    const address = server.address()
    if (!address || typeof address === 'string') { close(); throw new Error('无法获取本地监听端口。') }
    info.localPort = address.port
    this.forwards.set(info.id, { info, kind: 'local', close })
    server.on('error', () => this.stopForward(info.id))
    return info
  }
  private async startRemoteForward(info: Forward, session: Session): Promise<void> {
    if (info.kind !== 'remote') return
    for (const { info: live } of this.forwards.values()) {
      if (live.kind === 'remote' && live.sessionId === info.sessionId &&
          live.bindAddress === info.bindAddress && live.bindPort === info.bindPort) {
        throw new Error('此远端监听地址已在使用中，请先停止原隧道。')
      }
    }
    const sockets = new Set<Socket>()
    const client = session.client
    let stopping = false
    let pending: Promise<void> | undefined
    let confirm: (() => void) | undefined
    const matches = (destIP: string, destPort: number) => destPort === info.bindPort &&
      (info.bindAddress === '0.0.0.0' || info.bindAddress === '::' || destIP === info.bindAddress)
    const onConnection = (details: { destIP: string; destPort: number }, accept: () => ClientChannel, reject: () => void) => {
      if (!matches(details.destIP, details.destPort)) return
      if (stopping) { reject(); return }
      let channel: ClientChannel
      try { channel = accept() } catch { return }
      const socket = connectSocket(info.targetPort, info.targetHost)
      sockets.add(socket)
      socket.on('close', () => { sockets.delete(socket); channel.close() })
      socket.on('error', () => { channel.close(); socket.destroy() })
      channel.on('error', () => socket.destroy())
      channel.on('close', () => socket.destroy())
      socket.pipe(channel).pipe(socket)
      socket.on('error', () => { /* already closed above */ })
    }
    await new Promise<void>((resolve, reject) => {
      try {
        client.forwardIn(info.bindAddress, info.bindPort, error => {
          if (error) { reject(new Error(`远端拒绝监听 ${info.bindAddress}:${info.bindPort}：${error.message}`)); return }
          client.on('tcp connection', onConnection)
          resolve()
        })
      } catch (error) { reject(error) }
    })
    this.forwards.set(info.id, {
      info, kind: 'remote',
      close: () => {
        client.removeListener('tcp connection', onConnection)
        for (const socket of sockets) socket.destroy()
        confirm?.()
      },
      stop: () => {
        if (pending) return pending
        // Stop local traffic immediately, but keep rejecting channels until the server confirms.
        stopping = true
        for (const socket of sockets) socket.destroy()
        pending = new Promise<void>((resolve, reject) => {
          const fail = (error: unknown) => {
            clearTimeout(timer)
            const reason = error instanceof Error ? error.message : String(error)
            reject(new Error(`无法确认远端已停止监听 ${info.bindAddress}:${info.bindPort}：${reason}。请重试或断开 SSH 连接。`))
          }
          const timer = setTimeout(() => fail('请求超时'), 5000)
          confirm = () => { clearTimeout(timer); resolve() }
          try {
            client.unforwardIn(info.bindAddress, info.bindPort, error => {
              // A late success also confirms a retry. Errors belong to their own attempt.
              if (error) fail(error)
              else this.disposeForward(info.id)
            })
          } catch (error) { fail(error) }
        }).finally(() => { pending = undefined; confirm = undefined })
        return pending
      }
    })
  }
  private async startDynamicForward(info: Forward, session: Session): Promise<void> {
    if (info.kind !== 'dynamic') return
    const proxy = await startSocksProxy({
      port: info.localPort,
      connect: (host, port) => new Promise((resolve, reject) => {
        try {
          session.client.forwardOut('127.0.0.1', 0, host, port, (error, stream) => error ? reject(error) : resolve(stream))
        } catch (error) { reject(error) }
      })
    })
    this.forwards.set(info.id, { info, kind: 'dynamic', close: proxy.close })
  }
  stopForward(id: string): void | Promise<void> {
    const entry = this.forwards.get(id)
    if (entry?.kind === 'remote') return entry.stop()
    this.disposeForward(id)
  }
  private disposeForward(id: string): void {
    const entry = this.forwards.get(id)
    if (!entry) return
    this.forwards.delete(id)
    entry.close()
  }
}
