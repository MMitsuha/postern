import { randomBytes, randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { z } from 'zod'
import { joinResult, roomState, type TeamAction, type TeamOpen, type TeamResult } from '../src/shared/team'
import type { SessionEvent } from '../src/shared/api'
import { TeamClient, seal, unseal } from './team-client'
import type { Store } from './store'

type Link = {
  session: string
  id: string
  team: string
  host: boolean
  owner: string
  client: TeamClient
  key: Buffer
  control: string | null
  approved: string | null
  after: number
  queue: string
  timer?: NodeJS.Timeout
  socket?: WebSocket
  busy?: boolean
  wake?: boolean
  resized?: boolean
  retry?: number
  grant?: number
  pending?: { id: string; size: number; box: string }
  cols: number
  rows: number
  seen: Set<string>
}
const frame = z.strictObject({ id: z.string().uuid(), data: z.string().max(65536) })
export class Collaboration {
  private links = new Map<string, Link>()
  private epoch = 0
  constructor(
    private store: Store,
    private emit: (e: SessionEvent) => void,
    private forward: (id: string, data: string) => void,
    private canShare: (id: string) => boolean,
    private unlocked: () => boolean
  ) {}
  sharing(session: string) {
    return this.links.has(session)
  }
  guest(session: string) {
    return this.links.get(session)?.host === false
  }
  get guestCount() {
    return [...this.links.values()].filter((l) => !l.host).length
  }
  private state(link: Link) {
    this.emit({
      type: 'access',
      sessionId: link.session,
      sharing: link.host,
      writable: link.host ? !link.control : link.control === link.client.keys.me,
      room: link.id,
      team: link.team,
      cols: link.cols,
      rows: link.rows
    })
  }
  async action(a: TeamAction): Promise<TeamResult> {
    const client = new TeamClient(this.store)
    if (a.op === 'share') {
      if (!this.canShare(a.sessionId) || this.links.has(a.sessionId))
        throw new Error('请选择未共享且已连接的 SSH 终端。')
      const epoch = this.epoch
      const key = randomBytes(32),
        id = randomUUID()
      const invites = Object.fromEntries(
        a.guests.map((k) => [k, client.keys.wrap(k, 'room/' + id, key.toString('hex'))])
      )
      const { team, revision, cols, rows } = a
      await client.request({ op: 'start', id, team, revision, invites, cols, rows, name: '共享终端 ' + id.slice(0, 6) })
      if (!this.unlocked() || !this.canShare(a.sessionId) || this.links.has(a.sessionId) || epoch !== this.epoch) {
        await client.request({ op: 'stop', team, id })
        throw new Error('终端状态已变化。')
      }
      const link: Link = {
        host: true,
        session: a.sessionId,
        client,
        team,
        id,
        owner: client.keys.me,
        key,
        control: null,
        approved: null,
        after: 0,
        queue: '',
        cols,
        rows,
        seen: new Set()
      }
      this.links.set(link.session, link)
      this.state(link)
      this.connect(link)
      return { view: await client.view(team) }
    }
    if (a.op === 'control' || a.op === 'stop') {
      const link = [...this.links.values()].find((l) => l.host && l.id === a.id && l.team === a.team)
      if (link && a.op === 'stop') {
        await this.disconnect(link.session)
        return { view: await client.view(a.team) }
      }
      if (a.op === 'control') {
        if (!link) throw new Error('只能在发起共享的设备上交接输入权。')
        const previous = link.approved
        link.approved = a.key
        try {
          await client.request(a)
        } catch (e) {
          link.approved = previous
          throw e
        }
        link.control = a.key
        this.state(link)
        return { view: await client.view(a.team) }
      }
    }
    return client.action(a)
  }
  async join({ sessionId, target }: TeamOpen) {
    const epoch = this.epoch,
      client = new TeamClient(this.store)
    const { id, team } = target
    const { info, invite } = joinResult.parse(await client.request({ op: 'join', id, team }))
    if (epoch !== this.epoch || !this.unlocked()) throw new Error('会话已取消。')
    const hex = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(client.keys.read({ box: invite, sender: info.owner }, 'room/' + id))
    const link: Link = {
      session: sessionId,
      id,
      team,
      host: false,
      client,
      owner: info.owner,
      key: Buffer.from(hex, 'hex'),
      control: info.control,
      approved: null,
      after: 0,
      queue: '',
      cols: info.cols,
      rows: info.rows,
      seen: new Set()
    }
    this.links.set(sessionId, link)
    this.emit({ sessionId, type: 'ready' })
    this.state(link)
    this.connect(link)
  }
  private notice(l: Link, text: string) {
    this.emit({ type: 'data', sessionId: l.session, data: '\r\n[Postern] ' + text + '\r\n' })
  }
  private connect(l: Link) {
    if (this.links.get(l.session) !== l) return
    if (!l.client.current() || !this.unlocked()) {
      void this.disconnect(l.session)
      return
    }
    const socket = (l.socket = l.client.live())
    l.busy = false
    socket.on('open', () => {
      l.resized = true
      this.flush(l)
    })
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      if (this.links.get(l.session) !== l || l.socket !== socket) return
      clearTimeout(l.timer)
      l.busy = false
      if (!l.retry) this.notice(l, '协作连接中断，正在重连…')
      l.retry = (l.retry ?? 0) + 1
      if (l.retry > 12) {
        this.end(l, '重连超时。')
        return
      }
      l.timer = setTimeout(() => this.connect(l), Math.min(5000, 250 * 2 ** l.retry))
    })
    socket.on('message', (raw) => {
      if (this.links.get(l.session) !== l || l.socket !== socket) return
      try {
        if (!this.unlocked() || !l.client.current()) return this.end(l, '账号状态已改变。')
        if (raw.toString() === 'wake') {
          this.flush(l)
          return
        }
        const reply = JSON.parse(raw.toString())
        clearTimeout(l.timer)
        l.busy = false
        if (reply.status === 429) {
          l.timer = setTimeout(() => this.flush(l), 150)
          return
        }
        if (reply.status) return this.end(l, reply.message || '协作会话已关闭。')
        const result = roomState.parse(reply.state)
        if (l.retry) this.notice(l, '协作已重连。')
        l.retry = 0
        if (result.ack && l.pending?.id === result.ack) {
          l.queue = l.queue.slice(l.pending.size)
          l.pending = undefined
        }
        if (result.gap) this.notice(l, '断线期间输出超出缓存，请刷新终端画面。')
        if (!l.host && l.grant !== undefined && l.grant !== result.epoch && l.queue) {
          this.notice(l, '输入权发生变化，未确认的输入已停止发送，请核对远端状态。')
          l.queue = ''
          l.pending = undefined
        }
        l.grant = result.epoch
        if (l.control !== result.control || (!l.host && (l.cols !== result.cols || l.rows !== result.rows))) {
          if (!l.host) {
            l.cols = result.cols
            l.rows = result.rows
          }
          l.control = result.control
          this.state(l)
        }
        for (const e of result.events) {
          if (e.seq <= l.after) continue
          l.after = e.seq
          if (l.host && (e.from !== l.approved || e.from !== result.control)) continue
          const decoded = frame.parse(
            l.host
              ? l.client.keys.read({ sender: e.from, box: e.box }, 'input/' + l.id)
              : unseal(l.key, 'output/' + l.id, e.box)
          )
          if (l.seen.has(decoded.id)) continue
          l.seen.add(decoded.id)
          if (l.seen.size > 4096) l.seen.delete(l.seen.values().next().value!)
          if (l.host) this.forward(l.session, decoded.data)
          else this.emit({ type: 'data', sessionId: l.session, data: decoded.data })
        }
        if (l.queue || l.wake || (l.host && result.events.length)) this.flush(l)
        else l.timer = setTimeout(() => this.flush(l), 4000)
      } catch {
        this.end(l, '无法验证协作消息。')
      }
    })
  }
  private end(l: Link, message: string) {
    const unsent = !!l.queue
    l.queue = ''
    this.notice(l, message + (unsent ? ' 尚有未确认数据，请核对终端。' : ''))
    void this.disconnect(l.session)
  }
  private flush(l: Link) {
    if (this.links.get(l.session) !== l || l.socket?.readyState !== WebSocket.OPEN) return
    if (l.busy) {
      l.wake = true
      return
    }
    l.wake = false
    if (l.queue && !l.pending && (l.host || l.grant !== undefined)) {
      let size = Math.min(16000, l.queue.length)
      if (size < l.queue.length && /[\uD800-\uDBFF]/.test(l.queue[size - 1])) size--
      const payload = { id: randomUUID(), data: l.queue.slice(0, size) }
      const box = l.host
        ? seal(l.key, 'output/' + l.id, payload)
        : l.client.keys.wrap(l.owner, 'input/' + l.id, payload)
      l.pending = { id: payload.id, box, size }
    }
    const resize = l.host && l.resized ? { cols: l.cols, rows: l.rows } : {}
    l.resized = false
    l.busy = true
    clearTimeout(l.timer)
    const socket = l.socket
    l.timer = setTimeout(() => socket.terminate(), 8000)
    socket.send(
      JSON.stringify({
        op: 'tick',
        team: l.team,
        id: l.id,
        after: l.after,
        epoch: l.grant,
        packet: l.pending?.id,
        box: l.pending?.box,
        ...resize
      })
    )
  }
  output(id: string, data: string) {
    const l = this.links.get(id)
    if (!l?.host) return
    if (l.queue.length + data.length > 8000000) return this.end(l, '输出积压过多，已停止共享。')
    l.queue += data
    this.flush(l)
  }
  resize(id: string, cols: number, rows: number) {
    const l = this.links.get(id)
    if (l?.host) {
      l.cols = cols
      l.rows = rows
      l.resized = true
      this.flush(l)
    }
  }
  write(id: string, data: string) {
    const l = this.links.get(id)
    if (!l) return false
    if (l.host) return !!l.control
    if (l.control === l.client.keys.me) {
      if (l.queue.length + data.length > 8000000) this.end(l, '输入积压超过限制，已停止协作。')
      else {
        l.queue += data
        this.flush(l)
      }
    }
    return true
  }
  disconnect(id: string) {
    this.epoch++
    const l = this.links.get(id)
    if (!l) return
    this.links.delete(id)
    clearTimeout(l.timer)
    l.socket?.terminate()
    l.key.fill(0)
    if (l.host) {
      this.emit({ type: 'access', sessionId: id, sharing: false, writable: true })
      return l.client.request({ op: 'stop', team: l.team, id: l.id }).then(
        () => {},
        () => {}
      )
    } else this.emit({ type: 'closed', sessionId: id })
  }
  clear() {
    this.epoch++
    for (const key of this.links.keys()) this.disconnect(key)
  }
}
