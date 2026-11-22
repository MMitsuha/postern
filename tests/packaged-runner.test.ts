import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const runner = resolve('scripts/test-packaged.mjs')
function run(args: string[]) {
  return spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', env: { ...process.env, POSTERN_EXECUTABLE: '' } })
}

describe('packaged desktop test runner', () => {
  it('rejects a missing executable argument before launching tests', () => {
    const result = run([])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('请提供 Postern 可执行文件路径')
  })

  it('rejects a nonexistent executable before launching tests', () => {
    const result = run([resolve('artifacts/does-not-exist/Postern.exe')])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('可执行文件不存在')
  })
})
