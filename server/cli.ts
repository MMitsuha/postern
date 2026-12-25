import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { pageSize, type AccountRow } from './accounts'
import { createLogger, loadServerConfig, type ServerConfig } from './config'
import { createSyncServer } from './service'
import { SyncStore } from './store'

const USAGE = [
  '用法：sync.mjs <命令> [参数]',
  '',
  '命令：',
  '  serve                      启动 Postern Vault 同步服务与 Web 控制台',
  '  create-user <用户名>       创建普通同步账号',
  '  create-admin <用户名>      创建管理员账号',
  '  reset-password <用户名>    重置账号密码并撤销全部会话',
  '  list-users                 列出所有账号及版本与会话概况',
  '  status                     查看同步服务与数据库状态',
  '  prune [--keep <N>]         清理过期会话、旧回执与多余审计日志（可选按账号保留最近 N 个版本）',
  '  backup <目标路径.sqlite>   执行 SQLite 热备份（请妥善保管 server.key）',
  '  --help                     显示此帮助信息'
].join('\n')

function readEnvPassword(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.POSTERN_SYNC_PASSWORD) return env.POSTERN_SYNC_PASSWORD
  if (env.MYSSH_SYNC_PASSWORD !== undefined) return env.MYSSH_SYNC_PASSWORD
  return env.POSTERN_SYNC_PASSWORD
}

async function readPassword(): Promise<string> {
  const fromEnv = readEnvPassword()
  if (fromEnv !== undefined) return fromEnv
  if (!process.stdin.isTTY) {
    throw new Error('请在终端输入密码，或设置 POSTERN_SYNC_PASSWORD / MYSSH_SYNC_PASSWORD。')
  }
  const muted = new Writable({ write(_data, _encoding, done) { done() } })
  const input = createInterface({ input: process.stdin, output: muted, terminal: true })
  process.stdout.write('账号密码（至少 12 个字符，输入隐藏）：')
  try {
    return await input.question('')
  } finally {
    input.close()
    process.stdout.write('\n')
  }
}

function openStore(config: ServerConfig): SyncStore {
  return new SyncStore(config.directory, {
    maxRevisions: config.maxRevisions,
    auditMaxRows: config.auditMaxRows
  })
}

function withStore<T>(config: ServerConfig, operation: (store: SyncStore) => T): T {
  const store = openStore(config)
  try {
    return operation(store)
  } finally {
    store.close()
  }
}

async function withStoreAsync<T>(config: ServerConfig, operation: (store: SyncStore) => Promise<T>): Promise<T> {
  const store = openStore(config)
  try {
    return await operation(store)
  } finally {
    store.close()
  }
}

function listAllUsers(store: SyncStore): AccountRow[] {
  const all: AccountRow[] = []
  let offset = 0
  for (;;) {
    const page = store.accounts.list(offset)
    all.push(...page.slice(0, pageSize))
    if (page.length <= pageSize) break
    offset += pageSize
  }
  return all
}

function formatUserTable(rows: AccountRow[]): string {
  if (rows.length === 0) return '暂无同步账号。'
  const headers = ['USERNAME', 'ROLE', 'STATUS', 'REVISION', 'SESSIONS']
  const records = rows.map(row => [
    row.name,
    row.admin ? 'admin' : 'user',
    row.disabled ? 'disabled' : 'active',
    row.revision ? `v${row.revision}` : '-',
    String(row.sessions)
  ])
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...records.map(record => record[index].length))
  )
  const formatRow = (columns: string[]) =>
    columns.map((column, index) => (index === columns.length - 1 ? column : column.padEnd(widths[index]))).join('  ')
  return [
    formatRow(headers),
    widths.map(width => '-'.repeat(width)).join('  '),
    ...records.map(formatRow),
    '',
    `共 ${rows.length} 个账号`
  ].join('\n')
}

function parseKeepOption(args: string[]): number | undefined {
  if (args.length === 0) return undefined
  let raw: string | undefined
  if (args.length === 2 && args[0] === '--keep') {
    raw = args[1]
  } else if (args.length === 1 && args[0].startsWith('--keep=')) {
    raw = args[0].slice('--keep='.length)
  } else {
    throw new Error(`参数无效。\n\n${USAGE}`)
  }
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error('--keep 必须为不小于 1 的整数。')
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('--keep 必须为不小于 1 的整数。')
  }
  return value
}

async function runServe(config: ServerConfig): Promise<void> {
  const logger = createLogger(config.logLevel)
  const { server, store, close } = createSyncServer(config.directory, { ...config, logger })
  const onSigterm = () => {
    logger.info('server.signal', { signal: 'SIGTERM' })
    close()
  }
  const onSigint = () => {
    logger.info('server.signal', { signal: 'SIGINT' })
    close()
  }
  const detachSignals = () => {
    process.off('SIGTERM', onSigterm)
    process.off('SIGINT', onSigint)
  }
  server.once('close', () => {
    detachSignals()
    store.close()
  })
  process.on('SIGTERM', onSigterm)
  process.once('SIGINT', onSigint)
  try {
    await new Promise<void>((ok, fail) => {
      server.once('error', fail)
      server.listen(config.port, config.host, ok)
    })
  } catch (error) {
    detachSignals()
    close()
    store.close()
    throw error
  }
  const address = server.address()
  if (!address || typeof address === 'string') {
    detachSignals()
    close()
    throw new Error('同步服务监听失败。')
  }
  const hostname = address.family === 'IPv6' ? `[${address.address}]` : address.address
  console.log(`Postern 同步控制台已启动 http://${hostname}:${address.port}`)
  if (!config.secureCookies) {
    console.warn('HTTP 会明文传输账号密码和令牌。跨设备连接需要 HTTPS 反向代理。')
  }
  logger.info('server.started', {
    host: address.address,
    port: address.port,
    directory: config.directory,
    secureCookies: config.secureCookies,
    trustProxy: config.trustProxy,
    maxRevisions: config.maxRevisions
  })
}

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv
  if (command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE)
    return
  }
  if (!command) throw new Error(USAGE)

  const config = loadServerConfig()

  switch (command) {
    case 'serve': {
      if (args.length > 0) throw new Error(`serve 不接受额外参数。\n\n${USAGE}`)
      await runServe(config)
      return
    }
    case 'create-user':
    case 'create-admin': {
      if (args.length !== 1 || !args[0]) throw new Error(`用法：sync.mjs ${command} <用户名>`)
      const username = args[0]
      const password = await readPassword()
      await withStoreAsync(config, async store => {
        const admin = command === 'create-admin'
        await store.accounts.create(username, password, { admin })
        const account = store.accounts.findByUsername(username)
        store.audit.record({
          user: account?.id ?? null,
          actorName: 'cli',
          action: 'admin_create_user',
          detail: admin ? `${account?.username ?? username}（管理员）` : (account?.username ?? username)
        })
      })
      console.log('账号已创建。')
      return
    }
    case 'reset-password': {
      if (args.length !== 1 || !args[0]) throw new Error('用法：sync.mjs reset-password <用户名>')
      const username = args[0]
      const password = await readPassword()
      await withStoreAsync(config, async store => {
        const userId = await store.accounts.resetPassword(username, password)
        store.audit.record({
          user: userId,
          actorName: 'cli',
          action: 'admin_reset_password',
          detail: username
        })
      })
      console.log('密码已重置，所有会话已退出。')
      return
    }
    case 'list-users': {
      if (args.length > 0) throw new Error(`list-users 不接受额外参数。\n\n${USAGE}`)
      const rows = withStore(config, store => listAllUsers(store))
      console.log(formatUserTable(rows))
      return
    }
    case 'status': {
      if (args.length > 0) throw new Error(`status 不接受额外参数。\n\n${USAGE}`)
      const summary = withStore(config, store => ({
        directory: config.directory,
        healthy: store.health(),
        ...store.stats(),
        registrationOpen: store.accounts.registrationOpen()
      }))
      console.log(JSON.stringify(summary, null, 2))
      return
    }
    case 'prune': {
      const keepRevisions = parseKeepOption(args)
      const result = withStore(config, store => {
        const pruned = store.prune({
          keepRevisions,
          receiptMaxAgeMs: config.receiptTtlMs
        })
        store.audit.record({
          user: null,
          actorName: 'cli',
          action: 'maintenance_prune',
          detail: `会话 -${pruned.expiredSessions}，回执 -${pruned.expiredReceipts}，版本 -${pruned.prunedRevisions}，审计 -${pruned.prunedAuditLogs}`
        })
        return pruned
      })
      console.log(JSON.stringify(result, null, 2))
      return
    }
    case 'backup': {
      if (args.length !== 1 || !args[0]) throw new Error('用法：sync.mjs backup <目标路径.sqlite>')
      const destination = resolve(args[0])
      withStore(config, store => {
        store.backupTo(destination)
      })
      console.log(`数据库热备份已完成：${destination}`)
      console.log(`重要提示：备份文件已加密，恢复时必须搭配密钥文件 ${join(config.directory, 'server.key')}，请务必妥善单独保管 server.key。`)
      return
    }
    default:
      throw new Error(`未知命令：${command}\n\n${USAGE}`)
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '同步服务启动失败。')
  process.exitCode = 1
})
