import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { z } from 'zod'
import { backupSchema, type Backup } from '../src/shared/schema'

const MAX_BACKUP_BYTES = 20 * 1024 * 1024
const aad = Buffer.from('postern-vault:1:scrypt:aes-256-gcm')
const envelopeSchema = z.object({
  format: z.literal('postern-encrypted'), version: z.literal(1), kdf: z.literal('scrypt'),
  salt: z.string().regex(/^[0-9a-f]{32}$/), iv: z.string().regex(/^[0-9a-f]{24}$/),
  tag: z.string().regex(/^[0-9a-f]{32}$/), data: z.string().min(1).max(MAX_BACKUP_BYTES).regex(/^[A-Za-z0-9+/]+={0,2}$/)
})
function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)))
}
export async function encryptBackup(payload: Backup, passphrase: string): Promise<string> {
  if (passphrase.length < 12 || passphrase.length > 1024) throw new Error('备份口令需要 12–1024 个字符。')
  const plaintext = JSON.stringify(backupSchema.parse(payload))
  if (Buffer.byteLength(plaintext) > 14 * 1024 * 1024) throw new Error('备份内容过大。')
  const salt = randomBytes(16), iv = randomBytes(12)
  const key = await deriveKey(passphrase, salt)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad)
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return JSON.stringify({ format: 'postern-encrypted', version: 1, kdf: 'scrypt', salt: salt.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('base64') })
  } finally { key.fill(0) }
}
export async function decryptBackup(text: string, passphrase: string): Promise<Backup> {
  if (Buffer.byteLength(text) > MAX_BACKUP_BYTES || passphrase.length > 1024) throw new Error('备份文件超过限制。')
  const envelope = envelopeSchema.safeParse(JSON.parse(text))
  if (!envelope.success) throw new Error('无法识别此备份格式。')
  const e = envelope.data
  const key = await deriveKey(passphrase, Buffer.from(e.salt, 'hex'))
  let plaintext: string
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(e.iv, 'hex'))
    decipher.setAAD(aad)
    decipher.setAuthTag(Buffer.from(e.tag, 'hex'))
    plaintext = Buffer.concat([decipher.update(Buffer.from(e.data, 'base64')), decipher.final()]).toString('utf8')
  } catch { throw new Error('备份口令不正确，或文件已被修改。') }
  finally { key.fill(0) }
  return backupSchema.parse(JSON.parse(plaintext))
}
