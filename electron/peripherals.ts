import { createConnection } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import type { Duplex } from 'node:stream'
import type { z } from 'zod'
import type { SessionEvent } from '../src/shared/api'
import type { ioSchema } from '../src/shared/integrations'

const escape = (bytes: Buffer) => Buffer.from(Array.from(bytes).flatMap((b) => (b === 255 ? [255, 255] : [b])))

export class Telnet {
  private state = 0
  private command = 0
  private sub: number[] = []
  private naws = false
  constructor(
    private send: (bytes: Buffer) => void,
    private cols: number,
    private rows: number
  ) {}
  resize(cols: number, rows: number) {
    this.cols = cols
    this.rows = rows
    if (this.naws)
      this.send(
        Buffer.concat([
          Buffer.from([255, 250, 31]),
          escape(Buffer.from([cols >> 8, cols, rows >> 8, rows])),
          Buffer.from([255, 240])
        ])
      )
  }
  input(text: string) {
    return escape(Buffer.from(text.replace(/\r(?!\n)/g, '\r\n')))
  }
  decode(bytes: Buffer) {
    const output: number[] = []
    for (const b of bytes) {
      switch (this.state) {
        case 0:
          if (b === 255) this.state = 1
          else if (b !== 0) output.push(b)
          break
        case 1:
          if (b === 255) output.push(b)
          this.state = b === 250 ? 3 : [251, 252, 253, 254].includes(b) ? 2 : 0
          this.command = b
          break
        case 2:
          if (this.command === 251) this.send(Buffer.from([255, [1, 3].includes(b) ? 253 : 254, b]))
          if (this.command === 253) {
            this.send(Buffer.from([255, [3, 24, 31].includes(b) ? 251 : 252, b]))
            if (b === 31) {
              this.naws = true
              this.resize(this.cols, this.rows)
            }
          }
          if (this.command === 254 && b === 31) this.naws = false
          this.state = 0
          break
        case 3:
          if (b === 255) this.state = 4
          else if (this.sub.length < 256) this.sub.push(b)
          break
        case 4:
          if (b === 240) {
            if (this.sub[0] === 24 && this.sub[1] === 1)
              this.send(Buffer.from([255, 250, 24, 0, ...Buffer.from('xterm-256color'), 255, 240]))
            this.sub = []
            this.state = 0
          } else this.state = 3
      }
    }
    return Buffer.from(output)
  }
}
type StreamEntry = { stream: Duplex; codec?: Telnet; label: string }
export class Peripherals {
  private sessions = new Map<string, StreamEntry>()
  private pending = new Set<string>()
  constructor(private emit: (event: SessionEvent) => void) {}
  get activeCount() {
    return this.sessions.size + this.pending.size
  }
  describe(id: string) {
    return this.sessions.get(id)?.label ?? (this.pending.has(id) ? '串口' : undefined)
  }
  async list() {
    const { autoDetect } = require('@serialport/bindings-cpp') as typeof import('@serialport/bindings-cpp')
    return (await autoDetect().list()).map((d: { path: string }) => d.path)
  }
  async open({ id, target, cols, rows }: z.infer<typeof ioSchema>) {
    if (this.describe(id)) throw new Error('会话已打开。')
    let stream: Duplex, codec: Telnet | undefined, label: string
    if (target.kind === 'telnet') {
      label = 'Telnet ' + target.address + ':' + target.port
      const socket = createConnection({ host: target.address, port: target.port })
      socket.setTimeout(20000, () => socket.destroy(new Error('Telnet 连接超时。')))
      socket.once('connect', () => socket.setTimeout(0))
      stream = socket
      codec = new Telnet((bytes) => socket.write(bytes), cols, rows)
    } else {
      this.pending.add(id)
      try {
        const { kind, ...config } = target
        if (!(await this.list()).includes(target.path) || !this.pending.has(id))
          throw new Error('串口不存在或连接已取消。')
        const { autoDetect } = require('@serialport/bindings-cpp') as typeof import('@serialport/bindings-cpp')
        const { SerialPortStream } = require('@serialport/stream') as typeof import('@serialport/stream')
        stream = new SerialPortStream({ binding: autoDetect(), ...config, lock: true })
        label = '串口 ' + target.path
      } finally {
        this.pending.delete(id)
      }
    }
    const decoder = new StringDecoder('utf8')
    this.sessions.set(id, { stream, codec, label })
    const active = () => this.sessions.get(id)?.stream === stream
    stream.once(target.kind === 'telnet' ? 'connect' : 'open', () => {
      if (active()) this.emit({ type: 'ready', sessionId: id })
    })
    stream.on('data', (bytes: Buffer) => {
      if (active()) this.emit({ type: 'data', sessionId: id, data: decoder.write(codec ? codec.decode(bytes) : bytes) })
    })
    stream.on('error', (e) => {
      if (active()) {
        this.emit({ type: 'error', sessionId: id, data: e.message })
        this.disconnect(id)
      }
    })
    stream.on('close', () => {
      if (active()) {
        this.sessions.delete(id)
        this.emit({ type: 'closed', sessionId: id })
      }
    })
  }
  write(id: string, data: string) {
    const e = this.sessions.get(id)
    e?.stream.write(e.codec ? e.codec.input(data) : data)
  }
  resize(id: string, cols: number, rows: number) {
    this.sessions.get(id)?.codec?.resize(cols, rows)
  }
  disconnect(id: string) {
    this.pending.delete(id)
    const e = this.sessions.get(id)
    this.sessions.delete(id)
    if (!e) return
    if ('close' in e.stream && typeof e.stream.close === 'function') e.stream.close(() => {})
    else e.stream.destroy()
  }
  closeAll() {
    this.pending.clear()
    for (const id of this.sessions.keys()) this.disconnect(id)
  }
}
