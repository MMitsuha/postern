import { createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { SafeStorage } from 'electron'

export async function deviceKey(path: string, safeStorage: SafeStorage) {
  let encrypted: Buffer
  try {
    encrypted = await readFile(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    const key = randomBytes(32)
    await writeFile(path, await safeStorage.encryptStringAsync(key.toString('hex')), { flag: 'wx', mode: 0o600 })
    return key
  }
  const { result } = await safeStorage.decryptStringAsync(encrypted)
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error('设备密钥无效。')
  return Buffer.from(result, 'hex')
}

export function protect(master: Buffer, label: string, plain: string) {
  const key = createHmac('sha256', master).update(label).digest()
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, nonce)
  const payload = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString('base64')
}
export function reveal(master: Buffer, label: string, encoded: string) {
  const key = createHmac('sha256', master).update(label).digest()
  const bytes = Buffer.from(encoded, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
}
