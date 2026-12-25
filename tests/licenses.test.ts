import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('redistribution notices', () => {
  it('includes the SSH runtime notices and full licenses for the bundled fonts', async () => {
    const generated = spawnSync(process.execPath, ['scripts/sync-licenses.mjs'], { encoding: 'utf8' })
    expect(generated.status, generated.stderr).toBe(0)
    const notices = await readFile('.cache/postern-licenses/THIRD_PARTY_NOTICES.txt', 'utf8')
    const productionPackages = ['ssh2', 'zod', 'asn1', 'bcrypt-pbkdf', 'buildcheck', 'cpu-features', 'nan', 'safer-buffer', 'tweetnacl']
    for (const name of productionPackages) {
      const metadata = JSON.parse(await readFile(join('node_modules', ...name.split('/'), 'package.json'), 'utf8'))
      expect(notices, `missing ${name}@${metadata.version}`).toContain(`${name}@${metadata.version}`)
    }
    const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
    for (const [path, entry] of Object.entries<{ dev?: boolean; optional?: boolean; version: string }>(lock.packages)) {
      if (entry.dev || entry.optional || !path.startsWith('node_modules/')) continue
      const name = path.split('node_modules/').at(-1)
      expect(notices, path).toContain(name + '@' + entry.version + '\n')
    }
    const msLicense = (await readFile('node_modules/ms/license.md', 'utf8')).trim()
    expect(notices).toContain(msLicense)
    for (const family of ['fira-code', 'inter', 'jetbrains-mono', 'noto-sans-sc', 'source-code-pro']) {
      const name = `@fontsource-variable/${family}`
      const directory = join('node_modules', name)
      const { version } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
      const license = (await readFile(join(directory, 'LICENSE'), 'utf8')).trim()
      expect(notices).toContain(`${name}@${version}\nLicense: OFL-1.1\n\n${license}`)
    }
  })

  it('discovers a future renderer import and its runtime dependency graph', async () => {
    const root = await mkdtemp(join(tmpdir(), 'postern-license-discovery-'))
    directories.push(root)
    await mkdir(join(root, 'src', 'renderer'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'new-renderer-package'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'nested-runtime-package'), { recursive: true })
    await writeFile(join(root, 'src', 'renderer', 'feature.ts'), "import value from 'new-renderer-package/subpath'\nexport default value\n")
    await writeFile(join(root, 'node_modules', 'new-renderer-package', 'package.json'), JSON.stringify({ name: 'new-renderer-package', version: '1.0.0', dependencies: { 'nested-runtime-package': '^2.0.0' } }))
    await writeFile(join(root, 'node_modules', 'nested-runtime-package', 'package.json'), JSON.stringify({ name: 'nested-runtime-package', version: '2.0.0' }))

    const modulePath = new URL('../scripts/license-lib.mjs', import.meta.url).href
    const { discoverRendererPackages } = await import(modulePath)
    expect(await discoverRendererPackages(root)).toEqual(['nested-runtime-package', 'new-renderer-package'])
  })

  it('removes obsolete generated notices before packaging', async () => {
    const stale = '.cache/postern-licenses/obsolete-package.txt'
    await mkdir('.cache/postern-licenses', { recursive: true })
    await writeFile(stale, 'obsolete package notice')
    const generated = spawnSync(process.execPath, ['scripts/sync-licenses.mjs'], { encoding: 'utf8' })
    expect(generated.status, generated.stderr).toBe(0)
    await expect(readFile(stale, 'utf8')).rejects.toThrow()
  })
})
