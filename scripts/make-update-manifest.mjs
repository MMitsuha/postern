import { createHash, sign } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

function fail(message) { console.error(message); process.exit(1) }
function argument(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}
function argumentsOf(name) {
  const values = []
  for (let index = 0; index < process.argv.length; index++) {
    if (process.argv[index] === `--${name}`) values.push(process.argv[index + 1])
  }
  return values.filter(Boolean)
}

const version = argument('version')
const outputDirectory = resolve(argument('out') ?? 'release/update')
const notesFile = argument('notes-file')
const inlineNotes = argument('notes')
const baseUrl = argument('base-url')
const files = argumentsOf('file').map(value => {
  const separator = value.indexOf('=')
  if (separator <= 0) fail(`--file 需要 <target>=<path>，收到：${value}`)
  return { target: value.slice(0, separator), path: value.slice(separator + 1) }
})
if (!version || !files.length) {
  fail('用法：POSTERN_UPDATE_PRIVATE_KEY=<pem> node scripts/make-update-manifest.mjs --version 1.0.1 --file darwin-arm64=release/Postern-1.0.1-arm64.dmg [--base-url https://.../] [--notes "..."] [--out release/update]')
}
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) fail('版本号格式无效。')
const privateKeyPath = process.env.POSTERN_UPDATE_PRIVATE_KEY
if (!privateKeyPath) fail('请设置 POSTERN_UPDATE_PRIVATE_KEY 指向 Ed25519 私有密钥 PEM。')
const privateKey = await readFile(privateKeyPath, 'utf8')
const notes = notesFile ? await readFile(notesFile, 'utf8') : (inlineNotes ?? '')

const entries = {}
for (const file of files) {
  if (!/^[a-z0-9]+-[a-z0-9]+$/.test(file.target)) fail(`平台标识无效：${file.target}`)
  if (entries[file.target]) fail(`平台重复：${file.target}`)
  const path = resolve(file.path)
  const info = await stat(path)
  if (!info.isFile()) fail(`不是文件：${file.path}`)
  const data = await readFile(path)
  const name = basename(path)
  entries[file.target] = {
    url: baseUrl ? new URL(name, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString() : name,
    size: info.size,
    sha256: createHash('sha256').update(data).digest('hex')
  }
}

const manifest = {
  format: 'postern-update',
  manifestVersion: 1,
  version,
  publishedAt: new Date().toISOString(),
  notes,
  files: entries
}
const payload = JSON.stringify(manifest, null, 2)
const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
await mkdir(outputDirectory, { recursive: true })
await writeFile(resolve(outputDirectory, 'latest.json'), payload, { mode: 0o644 })
await writeFile(resolve(outputDirectory, 'latest.json.sig'), `${signature}\n`, { mode: 0o644 })
console.log(`已生成 ${resolve(outputDirectory, 'latest.json')} 与 latest.json.sig`)
console.log(`更新时间：${manifest.publishedAt}；平台：${Object.keys(entries).join(', ')}`)
console.log('将 latest.json、latest.json.sig 与对应更新包放在同一更新目录中，并在构建应用时设置 POSTERN_UPDATE_URL 与 POSTERN_UPDATE_PUBLIC_KEY。')
