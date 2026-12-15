import { chmod } from 'node:fs/promises'

// The macOS prebuilt helper can ship with the executable bit unset.
if (process.platform === 'darwin') {
  for (const arch of ['arm64', 'x64']) {
    const path = new URL(`../node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`, import.meta.url)
    await chmod(path, 0o755).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
