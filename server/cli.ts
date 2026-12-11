import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { createSyncServer } from './service'
import { SyncStore } from './store'

async function readPassword() {
  if (process.env.MYSSH_SYNC_PASSWORD !== undefined) return process.env.MYSSH_SYNC_PASSWORD
  if (!process.stdin.isTTY) throw new Error('请在终端输入密码，或设置 MYSSH_SYNC_PASSWORD。')
  const muted = new Writable({ write(_data, _encoding, done) { done() } })
  const input = createInterface({ input: process.stdin, output: muted, terminal: true })
  process.stdout.write('账号密码（至少 12 个字符，输入隐藏）：')
  try { return await input.question('') }
  finally { input.close(); process.stdout.write('\n') }
}

async function main() {
  const directory = resolve(process.env.MYSSH_SYNC_DIR || join(homedir(), '.myssh-sync'))
  const [, , command, username, ...extra] = process.argv
  if (['create-user', 'create-admin', 'reset-password'].includes(command) && username && !extra.length) {
    const password = await readPassword()
    const store = new SyncStore(directory)
    try {
      if (command === 'reset-password') await store.accounts.resetPassword(username, password)
      else await store.accounts.create(username, password, { admin: command === 'create-admin' })
    }
    finally { store.close() }
    console.log(command === 'reset-password' ? '密码已重置，所有会话已退出。' : '账号已创建。')
  } else if (command === 'serve' && !username) {
    const host = process.env.MYSSH_SYNC_HOST || '127.0.0.1'
    const port = Number(process.env.MYSSH_SYNC_PORT ?? 8787)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MYSSH_SYNC_PORT 无效。')
    const { server, store, close } = createSyncServer(directory, { secureCookies: process.env.MYSSH_SYNC_SECURE_COOKIES === '1' })
    server.once('close', () => store.close())
    await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, host, ok) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('同步服务监听失败。')
    const hostname = address.family === 'IPv6' ? `[${address.address}]` : address.address
    console.log(`Postern 同步控制台已启动 http://${hostname}:${address.port}`)
    console.warn('直接通过 HTTP 连接时，账号密码和同步数据将以明文传输。跨设备连接建议使用 HTTPS 反向代理。')
    process.once('SIGTERM', close)
    process.once('SIGINT', close)
  } else { throw new Error('用法：sync.mjs serve | create-user <用户名> | create-admin <用户名> | reset-password <用户名>') }
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '同步服务启动失败。')
  process.exitCode = 1
})
