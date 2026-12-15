import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { LocalFolder, LocalLocation, RemoteFile } from '../src/shared/api'

export const downloadParts = new Set<string>()

export function localChild(directory: string, name: string): string {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name) || (process.platform === 'win32' && /:|[. ]$/.test(name))) {
    throw new Error('本地文件名无效。')
  }
  return join(directory, name)
}

export async function checkLocalDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path)) !== '') {
    throw new Error('本地目录已变化或包含符号链接，请重新选择。')
  }
}

// Bind grants to a live SFTP channel, not to a renderer-supplied path or a
// session id that can be reused after reconnecting.
export class LocalFolders {
  private grants = new WeakMap<SFTPWrapper, { rootId: string; root: string }>()

  async choose(sftp: SFTPWrapper, selected: string): Promise<LocalFolder> {
    const root = await realpath(selected), rootId = randomUUID()
    this.grants.set(sftp, { root, rootId })
    return this.list(sftp, { rootId, path: '' })
  }

  async directory(sftp: SFTPWrapper, local: LocalLocation): Promise<string> {
    const grant = this.grants.get(sftp)
    if (!grant || grant.rootId !== local.rootId) throw new Error('请重新选择本地文件夹。')
    let directory = grant.root
    if (local.path) for (const name of local.path.split('/')) directory = localChild(directory, name)
    await checkLocalDirectory(directory)
    return directory
  }

  async list(sftp: SFTPWrapper, local: LocalLocation): Promise<LocalFolder> {
    const directory = await this.directory(sftp, local)
    const files: RemoteFile[] = []
    for (const name of await readdir(directory)) {
      if (downloadParts.has(join(directory, name))) continue
      const info = await lstat(join(directory, name)).catch(() => null)
      if (!info) continue
      files.push({
        name, size: info.size, mode: info.mode & 0o7777, modified: Math.floor(info.mtimeMs / 1000),
        isDirectory: info.isDirectory(), isSymlink: info.isSymbolicLink()
      })
    }
    const grant = this.grants.get(sftp)
    if (!grant || grant.rootId !== local.rootId) throw new Error('本地目录已变化。')
    files.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    return { rootId: grant.rootId, path: local.path, label: basename(grant.root) || grant.root, files }
  }
}
