import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const argument = process.argv[2]
if (!argument) {
  console.error('请提供 Postern 可执行文件路径，例如：npm run test:packaged -- release/win-unpacked/Postern.exe')
  process.exit(1)
}
const executable = resolve(argument)
try {
  if (!statSync(executable).isFile()) throw new Error('not a file')
} catch {
  console.error(`可执行文件不存在或不是普通文件：${executable}`)
  process.exit(1)
}

const root = fileURLToPath(new URL('../', import.meta.url))
function run(script, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, 'scripts', script), ...args], {
      cwd: root,
      env: { ...process.env, POSTERN_EXECUTABLE: executable },
      stdio: 'inherit'
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${script} 失败（${signal ?? `退出码 ${code}`}）。`))
    })
  })
}

try {
  const asar = process.platform === 'darwin' ? resolve(dirname(executable), '../Resources/app.asar') : join(dirname(executable), 'resources', 'app.asar')
  await run('check-package-licenses.mjs', [asar])
  await run('smoke.mjs')
  await run('motion.mjs')
  await run('features.mjs')
  if (process.argv.includes('--extended')) {
    await run('workspace-smoke.mjs')
    if (process.platform !== 'win32') await run('terminal-smoke.mjs')
    await run('sync-smoke.mjs')
    await run('integrations-smoke.mjs')
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
