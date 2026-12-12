import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = resolve('scripts/update-key.mjs')

describe('update signing key generation', () => {
  let cwd: string
  beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), 'postern-update-key-')) })
  afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

  function generate(path: string) {
    return spawnSync(process.execPath, [script, path], { cwd, encoding: 'utf8' })
  }

  it('creates the default .cache directory and prints the matching public key only', async () => {
    const output = '.cache/update-private.pem'
    const result = generate(output)
    expect(result.status, result.stderr).toBe(0)
    const path = join(cwd, output)
    const spki = createPublicKey(await readFile(path)).export({ type: 'spki', format: 'der' })
    expect(result.stdout.trim()).toBe(`POSTERN_UPDATE_PUBLIC_KEY=${spki.subarray(-32).toString('base64')}`)
    expect(result.stderr).not.toContain('-----BEGIN PRIVATE KEY-----')
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('refuses a second run without replacing the first key or publishing a new public key', async () => {
    const output = 'update-private.pem'
    expect(generate(output).status).toBe(0)
    const key = await readFile(join(cwd, output))
    const result = generate(output)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('已存在')
    expect(await readFile(join(cwd, output))).toEqual(key)
  })
})
