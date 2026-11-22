import { generateKeyPairSync } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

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
await writeFile(resolve(output), privatePem, { mode: 0o600 })
console.log(`POSTERN_UPDATE_PUBLIC_KEY=${raw.toString('base64')}`)
console.error(`私有密钥已写入 ${resolve(output)}（mode 0600）。请离线保存并配置到发布环境的 POSTERN_UPDATE_PRIVATE_KEY。`)
