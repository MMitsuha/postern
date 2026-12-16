import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

// Deployment settings can be present in CI. Both suites use plain HTTP on loopback,
// including when the offline-merge test restarts the service on the original port.
export async function startSyncFixture(directory, port = '0') {
  const child = spawn(process.execPath, ['.cache/sync-server/sync.mjs', 'serve'], {
    env: {
      ...process.env,
      MYSSH_SYNC_DIR: directory,
      MYSSH_SYNC_HOST: '127.0.0.1',
      MYSSH_SYNC_PORT: port,
      MYSSH_SYNC_SECURE_COOKIES: '0'
    },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true
  })
  const closed = once(child, 'close')
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }

  const lines = createInterface({ input: child.stdout })
  try {
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sync server startup timed out')), 12_000)
      lines.once('line', line => {
        clearTimeout(timer)
        const url = line.match(/http:\/\/127\.0\.0\.1:\d+$/)
        if (url) resolve(url[0])
        else reject(new Error('Unexpected sync server startup message: ' + line))
      })
      closed.then(([code, signal]) => {
        clearTimeout(timer)
        reject(new Error('Sync server exited during startup: ' + (signal ?? code)))
      }, reject)
    })
    return { endpoint, stop }
  } catch (error) {
    await stop()
    throw error
  } finally {
    lines.close()
  }
}
