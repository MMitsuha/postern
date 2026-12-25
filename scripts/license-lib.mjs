import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { builtinModules } from 'node:module'

const builtins = new Set([...builtinModules, ...builtinModules.map(name => `node:${name}`)])

function packageName(specifier) {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/')
  return specifier.split('/')[0]
}

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await sourceFiles(path))
    else if (/\.(?:[cm]?[jt]sx?|css)$/.test(entry.name)) files.push(path)
  }
  return files
}

export async function discoverRendererPackages(root) {
  const imports = new Set()
  for (const path of await sourceFiles(join(root, 'src'))) {
    const source = await readFile(path, 'utf8')
    const patterns = [
      /^[ \t]*@?import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
      /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
    ]
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        const specifier = match[1]
        if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('virtual:') && !builtins.has(specifier)) imports.add(packageName(specifier))
      }
    }
  }
  const discovered = new Set()
  async function visit(name) {
    if (discovered.has(name)) return
    const metadataPath = join(root, 'node_modules', ...name.split('/'), 'package.json')
    let metadata
    try { metadata = JSON.parse(await readFile(metadataPath, 'utf8')) }
    catch (error) { throw new Error(`无法读取渲染器依赖 ${name}：${error.message}`) }
    discovered.add(name)
    for (const dependency of Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies })) await visit(dependency)
  }
  for (const name of [...imports].sort()) await visit(name)
  return [...discovered].sort()
}

export async function discoverProductionPackages(root) {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const packages = new Set()
  for (const [path, metadata] of Object.entries(lock.packages ?? {})) {
    if (metadata.dev === true) continue
    // Nested runtime dependencies can have a different version than the hoisted copy.
    if (!path.startsWith('node_modules/')) continue
    try { await readFile(join(root, path, 'package.json'), 'utf8') }
    catch (error) { if (error.code === 'ENOENT' && metadata.optional) continue; throw error }
    packages.add(path)
  }
  return [...packages].sort()
}
