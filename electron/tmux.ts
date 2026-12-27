import type { BrowserWindow } from 'electron'
import { StringDecoder } from 'node:string_decoder'
import type { Client, ClientChannel } from 'ssh2'
import type { z } from 'zod'
import { tmuxNameHint, tmuxRequest, validTmuxName, type TmuxEvent, type TmuxRequest, type TmuxSession } from '../src/shared/tmux'
import type { SSHService } from './ssh'

type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void
type Operation = Extract<TmuxRequest, { action: 'list' | 'create' | 'rename' | 'attach' }>
type Channel = { clientId?: string; stream?: ClientChannel; cancel(): void }

export function registerTmux(handle: Register, ssh: SSHService, allowed: (id: string, owner: BrowserWindow) => boolean,
  requestingWindow: () => BrowserWindow) {
  handle('tmux:action', tmuxRequest, async input => {
    const owner = requestingWindow()
    const current = () => !owner.isDestroyed() && allowed(input.sessionId, owner)
    if (!current()) throw new Error('请在已解锁的个人 SSH 窗口中使用 tmux。')
    const result = await ssh.tmux(input, event => {
      if (current()) owner.webContents.send('tmux:event', event)
    })
    if (!current()) throw new Error('连接已变化，请重试。')
    return result
  })
}

// Never route these commands through an interactive shell. '=' also disables
// tmux's default fallback to a similarly named session if the target vanishes.
function command(input: Operation) {
  if (input.action === 'list') return "tmux list-sessions -F '#{session_windows} #{session_attached} #{session_name}'"
  if (!validTmuxName(input.name) || (input.action === 'rename' && !validTmuxName(input.newName))) {
    throw new Error(tmuxNameHint)
  }
  switch (input.action) {
    case 'create': return "tmux new-session -d -s '" + input.name + "'"
    case 'rename': return "tmux rename-session -t '=" + input.name + "' '" + input.newName + "'"
    case 'attach': return "tmux attach-session -t '=" + input.name + "'"
  }
}

const empty = /no server running on|no sessions|(?:error connecting to|failed to connect to server).*No such file or directory/i

function failure(code: number | undefined, message: string) {
  if (code === 127 || /tmux: (?:command )?not found|(?:command not found|unknown command): tmux/i.test(message)) {
    return new Error('远端未找到 tmux，请检查是否已安装并可通过 SSH 运行。')
  }
  if (/duplicate session|session already exists/i.test(message)) return new Error('此名称的 tmux 会话已存在，请使用其他名称。')
  if (empty.test(message) || /can't find session|session not found/i.test(message)) {
    return new Error('指定的 tmux 会话已不存在，请刷新列表。')
  }
  return new Error('tmux 操作失败，请检查远端终端设置和访问权限。')
}

function sessions(text: string): TmuxSession[] {
  if (!text) return []
  const seen = new Set<string>()
  return text.replace(/\r?\n$/, '').split(/\r?\n/).map(line => {
    const fields = /^(\d{1,9}) (\d{1,9}) ([^\p{Cc}]+)$/u.exec(line)
    if (!fields || seen.has(fields[3])) throw new Error('无法识别远端 tmux 会话列表。')
    seen.add(fields[3])
    return { name: fields[3], windows: Number(fields[1]), clients: Number(fields[2]) }
  })
}

// Each authenticated SSH connection owns at most one pending operation or PTY.
// A stale renderer write can never fall through to the original shell.
export class TmuxClient {
  private current?: Channel
  constructor(private client: Client) {}
  get busy() { return !!this.current }
  close() { this.current?.cancel() }

  async run(input: TmuxRequest, emit: (event: TmuxEvent) => void): Promise<TmuxSession[] | void> {
    const active = this.current
    if (input.action === 'detach') {
      if (active?.clientId === input.clientId) active.cancel()
      return
    }
    if (input.action === 'write' || input.action === 'resize') {
      if (!active?.stream || active.clientId !== input.clientId) throw new Error('tmux 客户端已分离。')
      if (input.action === 'write') active.stream.write(input.data)
      else active.stream.setWindow(input.rows, input.cols, 0, 0)
      return
    }
    if (active) throw new Error('此终端已有 tmux 操作。')
    const cmd = command(input)
    const target = input.action === 'attach' ? { sessionId: input.sessionId, clientId: input.clientId } : undefined
    const pty = input.action === 'attach' ? { term: 'xterm-256color', cols: input.cols, rows: input.rows } : false
    return new Promise<TmuxSession[] | void>((resolve, reject) => {
      let stdout = '', stderr = '', bytes = 0
      const out = new StringDecoder('utf8'), err = new StringDecoder('utf8')
      const channel: Channel = {
        clientId: target?.clientId,
        cancel: () => finish(new Error('tmux 操作已取消。'), true)
      }
      this.current = channel
      const timer = setTimeout(() => finish(new Error('tmux 操作超时，请刷新列表确认状态。')), 15_000)
      const finish = (error?: Error, cancelled = false) => {
        if (this.current !== channel) return
        this.current = undefined
        clearTimeout(timer)
        if (error) channel.stream?.close()
        if (target && channel.stream) {
          if (!cancelled) emit({ ...target, type: 'closed', error: error?.message })
        } else if (error) reject(error)
        else if (input.action === 'list') {
          try { resolve(sessions(stdout)) } catch (e) { reject(e) }
        } else resolve()
      }
      const read = (data: Buffer, diagnostic: boolean) => {
        if (this.current !== channel) return
        const text = (diagnostic ? err : out).write(data)
        if (target) {
          // A PTY merges stderr into stdout. Keep only a short startup diagnostic
          // until the first redraw, never the contents of the interactive screen.
          if (bytes < 1024) {
            if (text.includes('\x1b')) { stderr = ''; bytes = 1024 }
            else { stderr += text.slice(0, 1024 - bytes); bytes += data.length }
          }
          if (text) emit({ ...target, type: 'data', data: text })
          return
        }
        bytes += data.length
        if (bytes > 65536) { finish(new Error('tmux 输出过大，已停止读取。')); return }
        if (diagnostic) stderr += text
        else stdout += text
      }
      try {
        this.client.exec(cmd, { pty }, (error, stream) => {
          if (error) { finish(error); return }
          stream.on('error', (e: Error) => finish(e))
          if (this.current !== channel) { stream.close(); return }
          channel.stream = stream
          stream.on('data', (data: Buffer) => read(data, false))
          stream.stderr.on('data', (data: Buffer) => read(data, true))
          stream.on('close', (code?: number) => {
            if (this.current !== channel) return
            if (code !== 0 && !(input.action === 'list' && empty.test(stderr))) finish(failure(code, stderr))
            else finish()
          })
          if (target) { clearTimeout(timer); resolve() }
          else stream.end()
        })
      } catch (e) { finish(e as Error) }
    })
  }
}
