import { extractFile, listPackage } from '@electron/asar'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const argument = process.argv[2]
if (!argument) {
  console.error('请提供 app.asar 路径。')
  process.exit(1)
}
const archive = resolve(argument)
const noticesPath = join(dirname(archive), 'licenses', 'THIRD_PARTY_NOTICES.txt')
const notices = readFileSync(noticesPath, 'utf8')
const shipped = new Map()
for (const entry of listPackage(archive, {})) {
  const normalized = entry.replaceAll('\\', '/')
  const match = normalized.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/)
  if (!match) continue
  const metadata = JSON.parse(extractFile(archive, entry.replace(/^[\\/]+/, '')).toString('utf8'))
  shipped.set(`${metadata.name}@${metadata.version}`, match[1])
}
const missing = [...shipped.keys()].filter(id => !notices.includes(id)).sort()
if (missing.length) {
  console.error(`发布包缺少 ${missing.length} 个第三方汇总许可：\n${missing.join('\n')}`)
  process.exit(1)
}
if (!shipped.size) throw new Error('app.asar 中未找到生产依赖。')
console.log(`PASS: ${shipped.size} production packages have combined redistribution notices.`)
