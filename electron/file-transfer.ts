import { createReadStream, createWriteStream } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'

function temporaryPath(target: string): string {
  return join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
}

async function removeTemporary(path: string): Promise<void> {
  try { await unlink(path) } catch { /* The original failure is more useful to the caller. */ }
}

export async function atomicWriteFile(path: string, data: string | Uint8Array): Promise<void> {
  const temporary = temporaryPath(path)
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await removeTemporary(temporary)
    throw error
  }
}

export async function downloadFile(sftp: SFTPWrapper, source: string, target: string): Promise<void> {
  const temporary = temporaryPath(target)
  try {
    await pipeline(sftp.createReadStream(source), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
    await rename(temporary, target)
  } catch (error) {
    await removeTemporary(temporary)
    throw error
  }
}

export async function uploadFile(sftp: SFTPWrapper, source: string, target: string): Promise<void> {
  const output = sftp.createWriteStream(target, { flags: 'wx', mode: 0o600 })
  let opened = false
  output.once('open', () => { opened = true })
  try {
    await pipeline(createReadStream(source), output)
  } catch (error) {
    // An asynchronous exclusive-open failure must never unlink an existing remote file.
    if (opened) {
      await new Promise<void>(resolve => {
        try { sftp.unlink(target, () => resolve()) } catch { resolve() }
      })
    }
    throw error
  }
}
