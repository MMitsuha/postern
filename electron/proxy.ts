import { connect, isIP, Socket } from 'node:net'
import type { Host } from '../src/shared/schema'

type Proxy = NonNullable<Host['proxy']>

// Read exactly the greeting, leaving any coalesced SSH banner buffered for ssh2.
export function openProxy(proxy: Proxy, target: Host, password: string, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: proxy.address, port: proxy.port })
    let buffer = Buffer.alloc(0),
      stage = 0
    const abort = () => fail(new Error('代理连接已取消。'))
    const timer = setTimeout(() => fail(new Error('代理握手超时。')), 20000)
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.off('data', receive)
      socket.off('error', fail)
      socket.off('close', closed)
    }
    function closed() {
      fail(new Error('代理已关闭连接。'))
    }
    function fail(error: Error) {
      cleanup()
      socket.destroy()
      reject(error)
    }
    function done(length: number) {
      socket.pause()
      cleanup()
      if (buffer.length > length) socket.unshift(buffer.subarray(length))
      resolve(socket)
    }
    function request() {
      const name = Buffer.from(target.address)
      if (name.length > 255) return fail(new Error('主机名过长。'))
      const port = Buffer.from([target.port >> 8, target.port & 255])
      const address =
        isIP(target.address) === 4
          ? Buffer.from([1, ...target.address.split('.').map(Number)])
          : isIP(target.address) === 6
            ? ipv6(target.address)
            : Buffer.concat([Buffer.from([3, name.length]), name])
      stage = 2
      socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address, port]))
    }
    function receive(chunk: Buffer) {
      buffer = Buffer.concat([buffer, chunk])
      if (proxy.kind === 'http') {
        const end = buffer.indexOf('\r\n\r\n')
        if (end > 16384 || (end < 0 && buffer.length > 16384)) return fail(new Error('HTTP 代理响应过长。'))
        if (end < 0) return
        if (!/^HTTP\/1\.[01] 200(?: |\r)/.test(buffer.toString('latin1')))
          return fail(new Error('HTTP 代理拒绝 CONNECT，请核对权限与凭据。'))
        return done(end + 4)
      }
      if (buffer.length < 2) return
      if (stage === 0) {
        if (buffer[0] !== 5 || buffer[1] !== (proxy.user ? 2 : 0)) return fail(new Error('SOCKS5 认证方式不匹配。'))
        buffer = buffer.subarray(2)
        if (!proxy.user) return request()
        const user = Buffer.from(proxy.user),
          secret = Buffer.from(password)
        if (user.length > 255 || !secret.length || secret.length > 255)
          return fail(new Error('SOCKS5 用户名和密码须为 1 至 255 字节。'))
        stage = 1
        socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([secret.length]), secret]))
        return
      }
      if (stage === 1) {
        if (buffer[0] !== 1 || buffer[1]) return fail(new Error('SOCKS5 认证失败。'))
        buffer = buffer.subarray(2)
        return request()
      }
      if (buffer.length < 5) return
      const n = buffer[3] === 1 ? 10 : buffer[3] === 4 ? 22 : buffer[3] === 3 ? 7 + buffer[4] : 0
      if (buffer[0] !== 5 || buffer[1] || buffer[2] || !n) return fail(new Error('SOCKS5 代理无法连接目标。'))
      if (buffer.length >= n) done(n)
    }
    socket.once('error', fail).once('close', closed).on('data', receive)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    if (proxy.kind === 'socks5') socket.write(Buffer.from([5, 1, proxy.user ? 2 : 0]))
    else {
      const destination =
        (target.address.includes(':') ? '[' + target.address + ']' : target.address) + ':' + target.port
      const auth = proxy.user
        ? 'Proxy-Authorization: Basic ' + Buffer.from(proxy.user + ':' + password).toString('base64') + '\r\n'
        : ''
      socket.write('CONNECT ' + destination + ' HTTP/1.1\r\nHost: ' + destination + '\r\n' + auth + '\r\n')
    }
  })
}

function ipv6(host: string) {
  const [left, right = ''] = host.split('::')
  const fields = (part: string) =>
    part
      .split(':')
      .filter(Boolean)
      .flatMap((word) =>
        word.includes('.') ? word.split('.').map(Number) : [parseInt(word, 16) >> 8, parseInt(word, 16) & 255]
      )
  const a = fields(left),
    b = fields(right)
  return Buffer.from([4, ...a, ...Array(16 - a.length - b.length).fill(0), ...b])
}
