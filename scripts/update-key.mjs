import { generateKeyPairSync } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const output = process.argv[2]
if (!output) {
  console.error('用法：node scripts/update-key.mjs <私有密钥输出路径>')
  console.error('示例：node scripts/update-key.mjs .cache/update-private.pem')
  process.exit(1)
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' })
const spki = publicKey.export({ format: 'der', type: 'spki' })
const raw = spki.subarray(spki.length - 32)
const path = resolve(output)
await mkdir(dirname(path), { recursive: true, mode: 0o700 })
try {
  await writeFile(path, privatePem, { flag: 'wx', mode: 0o600 })
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.error(`私有密钥路径已存在，拒绝覆盖：${path}。如需生成新密钥，请指定其他路径。`)
  process.exit(1)
}
console.log(`POSTERN_UPDATE_PUBLIC_KEY=${raw.toString('base64')}`)
console.error(`私有密钥已写入 ${path}（mode 0600）。请离线保存并配置到发布环境的 POSTERN_UPDATE_PRIVATE_KEY。`)
