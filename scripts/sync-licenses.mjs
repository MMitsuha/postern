import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discoverProductionPackages, discoverRendererPackages } from './license-lib.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.cache', 'postern-licenses')
const rendererPaths = (await discoverRendererPackages(root)).map(name => 'node_modules/' + name)
const bundledPackages = [...new Set([...rendererPaths, ...await discoverProductionPackages(root)])].sort()

async function installedNotice(path) {
  const directory = join(root, path)
  const { name, version, license: licenseId } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  // Use the spelling present on disk, including packages shipping license.md on Linux.
  const files = await readdir(directory)
  const filename = ['license', 'license.txt', 'license.md', 'licence', 'licence.txt', 'licence.md']
    .map(candidate => files.find(file => file.toLowerCase() === candidate))
    .find(Boolean)
  const license = filename && await readFile(join(directory, filename), 'utf8')
  if (!license?.trim()) throw new Error(`${name}@${version} 缺少再分发所需的许可文本。`)
  return { name, version, license: licenseId, text: license.trim() }
}

const versions = new Map()
for (const path of bundledPackages) {
  const entry = await installedNotice(path)
  versions.set(entry.name + '@' + entry.version, entry)
}
const entries = [...versions.values()]
const project = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
entries.push({ name: 'Postern', version: project.version, license: project.license, text: (await readFile(join(root, 'LICENSE'), 'utf8')).trim() })

await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
const combined = entries.map(entry => `${entry.name}@${entry.version}\nLicense: ${typeof entry.license === 'string' ? entry.license : JSON.stringify(entry.license)}\n\n${entry.text}`).join('\n\n' + '='.repeat(78) + '\n\n') + '\n'
await writeFile(join(output, 'THIRD_PARTY_NOTICES.txt'), combined)
for (const entry of entries) {
  const multi = entries.some(other => other !== entry && other.name === entry.name)
  const filename = entry.name.replace(/^@/, '').replaceAll('/', '-') + (multi ? '-' + entry.version : '') + '.txt'
  await writeFile(join(output, filename), `${entry.name}@${entry.version}\n\n${entry.text}\n`)
}
console.log(`Generated license notices for ${versions.size} bundled third-party packages.`)
