import { createServer, type Server, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'

const HANDSHAKE_TIMEOUT = 15000
const MAX_GREETING = 257

function reply(socket: Socket, status: number): void {
  socket.end(Buffer.from([5, status, 0, 1, 0, 0, 0, 0, 0, 0]))
}

function formatIPv6(bytes: Buffer): string {
  const groups: string[] = []
  for (let index = 0; index < 16; index += 2) groups.push(bytes.readUInt16BE(index).toString(16))
  return groups.join(':')
}

// Starts a local SOCKS5 CONNECT proxy. Every accepted request is handed to the
// caller-provided SSH channel opener; no DNS or TCP traffic leaves the machine
// outside that SSH transport.
export async function startSocksProxy(options: {
  port: number
  connect: (host: string, port: number) => Promise<Duplex>
  onError?: (error: Error) => void
}): Promise<{ server: Server; close: () => void }> {
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(HANDSHAKE_TIMEOUT, () => socket.destroy())
    let buffer = Buffer.alloc(0)
    let greeted = false
    let connecting = false

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_GREETING + 300) { socket.destroy(); return }
      if (!greeted) {
        if (buffer.length < 2) return
        if (buffer[0] !== 5) { reply(socket, 7); return }
        const count = buffer[1]
        if (buffer.length < 2 + count) return
        const methods = buffer.subarray(2, 2 + count)
        if (!methods.includes(0)) { socket.end(Buffer.from([5, 0xff])); return }
        socket.write(Buffer.from([5, 0]))
        buffer = buffer.subarray(2 + count)
        greeted = true
      }
      if (connecting) return
      if (buffer.length < 4) return
      if (buffer[0] !== 5) { reply(socket, 7); return }
      if (buffer[1] !== 1) { reply(socket, 7); return }
      const type = buffer[3]
      let host = '', port = 0, consumed = 0
      if (type === 1) {
        if (buffer.length < 10) return
        host = [...buffer.subarray(4, 8)].join('.')
        port = buffer.readUInt16BE(8)
        consumed = 10
      } else if (type === 3) {
        if (buffer.length < 5) return
        const length = buffer[4]
        if (buffer.length < 5 + length + 2) return
        host = buffer.subarray(5, 5 + length).toString('utf8')
        port = buffer.readUInt16BE(5 + length)
        consumed = 5 + length + 2
      } else if (type === 4) {
        if (buffer.length < 22) return
        host = formatIPv6(buffer.subarray(4, 20))
        port = buffer.readUInt16BE(20)
        consumed = 22
      } else { reply(socket, 8); return }
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) { reply(socket, 8); return }
      const remainder = buffer.subarray(consumed)
      connecting = true
      socket.removeListener('data', onData)
      socket.pause()
      void options.connect(host, port).then(stream => {
        if (socket.destroyed) { stream.destroy(); return }
        socket.setTimeout(0)
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        if (remainder.length) stream.write(remainder)
        stream.on('error', () => socket.destroy())
        socket.on('close', () => stream.destroy())
        stream.on('close', () => socket.destroy())
        stream.pipe(socket).pipe(stream)
        socket.resume()
      }).catch(error => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)))
        reply(socket, 1)
      })
    }
    socket.on('data', onData)
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => { server.close(); reject(error) }
    server.once('error', onError)
    server.listen(options.port, '127.0.0.1', () => { server.off('error', onError); resolve() })
  })
  server.on('error', error => { options.onError?.(error); for (const socket of sockets) socket.destroy() })
  return {
    server,
    close: () => { server.close(); for (const socket of sockets) socket.destroy() }
  }
}
