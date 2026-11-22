import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discoverProductionPackages, discoverRendererPackages } from './license-lib.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.cache', 'postern-licenses')
const bundledPackages = [...new Set([...await discoverRendererPackages(root), ...await discoverProductionPackages(root)])].sort()

async function installedNotice(name) {
  const directory = join(root, 'node_modules', ...name.split('/'))
  const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  let license
  for (const filename of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'LICENCE']) {
    try {
      license = await readFile(join(directory, filename), 'utf8')
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  if (!license?.trim()) throw new Error(`${name}@${metadata.version} 缺少再分发所需的许可文本。`)
  return { name, version: metadata.version, license: metadata.license, text: license.trim() }
}

const entries = []
for (const name of bundledPackages) entries.push(await installedNotice(name))
const project = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
entries.push({ name: 'Postern', version: project.version, license: project.license, text: (await readFile(join(root, 'LICENSE'), 'utf8')).trim() })

await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
const combined = entries.map(entry => `${entry.name}@${entry.version}\nLicense: ${typeof entry.license === 'string' ? entry.license : JSON.stringify(entry.license)}\n\n${entry.text}`).join('\n\n' + '='.repeat(78) + '\n\n') + '\n'
await writeFile(join(output, 'THIRD_PARTY_NOTICES.txt'), combined)
for (const entry of entries) {
  const filename = entry.name.replace(/^@/, '').replaceAll('/', '-') + '.txt'
  await writeFile(join(output, filename), `${entry.name}@${entry.version}\n\n${entry.text}\n`)
}
console.log(`Generated license notices for ${bundledPackages.length} bundled third-party packages.`)
