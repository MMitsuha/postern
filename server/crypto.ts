import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024
} as const

export const STORAGE_KEY_CHECK_CONTEXT = 'myssh-sync-storage-v1'
export type TokenKind = 'desktop' | 'web'

function loadOrCreateStorageKey(directory: string, databasePath: string): Buffer {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const keyPath = join(directory, 'server.key')
  if (!existsSync(keyPath)) {
    if (existsSync(databasePath)) {
      throw new Error('已有同步数据库缺少 server.key，请从同一份备份恢复密钥。')
    }
    try {
      writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const key = readFileSync(keyPath)
  if (key.length !== 32) throw new Error('server.key 无效。')
  return key
}

export class ServerKeyring {
  private readonly key: Buffer
  private destroyed = false

  constructor(directory: string, databasePath = join(directory, 'sync.sqlite')) {
    this.key = loadOrCreateStorageKey(directory, databasePath)
  }

  static load(directory: string, databasePath?: string): ServerKeyring {
    return new ServerKeyring(directory, databasePath)
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error('密钥环已关闭。')
  }

  verifyKeyCheck(db: DatabaseSync): void {
    const check = this.hmac(STORAGE_KEY_CHECK_CONTEXT)
    db.prepare('INSERT OR IGNORE INTO metadata VALUES (?, ?)').run('key-check', check)
    const saved = db.prepare('SELECT value FROM metadata WHERE name = ?').get('key-check')
    const savedBytes = saved ? Buffer.from(saved.value as Uint8Array) : Buffer.alloc(0)
    if (savedBytes.length !== check.length || !timingSafeEqual(savedBytes, check)) {
      throw new Error('server.key 与此同步数据库不匹配。')
    }
  }

  seal(plaintext: string, context: string): Buffer {
    this.assertAlive()
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(context))
    return Buffer.concat([nonce, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }

  open(ciphertext: Uint8Array, context: string): string {
    this.assertAlive()
    if (ciphertext.byteLength < 28) {
      throw new Error('密文数据损坏。')
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, ciphertext.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(ciphertext.subarray(-16))
    return Buffer.concat([decipher.update(ciphertext.subarray(12, -16)), decipher.final()]).toString('utf8')
  }

  hmac(context: string, payload = ''): Buffer {
    this.assertAlive()
    const mac = createHmac('sha256', this.key)
    if (context) mac.update(context)
    if (payload) mac.update(payload)
    return mac.digest()
  }

  hmacHex(context: string, payload = ''): string {
    return this.hmac(context, payload).toString('hex')
  }

  csrfToken(secret: string): string {
    return this.hmacHex('web-csrf:' + secret)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.key.fill(0)
  }
}

export function hashPassword(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, SCRYPT_PARAMS, (err, hash) => (err ? reject(err) : resolve(hash)))
  })
}

export async function verifyPasswordHash(
  password: string,
  salt: Uint8Array,
  expected: Uint8Array
): Promise<boolean> {
  const actual = await hashPassword(password, salt)
  const expectedBuf = Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)
  return actual.length === expectedBuf.length && timingSafeEqual(actual, expectedBuf)
}

export function hashToken(token: string, kind: TokenKind): Buffer {
  return createHash('sha256').update(kind === 'web' ? 'web:' + token : token).digest()
}
