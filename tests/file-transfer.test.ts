import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import type { SFTPWrapper } from 'ssh2'
import { downloadFile, uploadFile } from '../electron/file-transfer'

const directories: string[] = []
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'postern-transfer-'))
  directories.push(path)
  return path
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('safe SFTP destinations', () => {
  it('preserves an existing download and removes temporary files after a remote read failure', async () => {
    const root = await directory(), target = join(root, 'report.txt')
    await writeFile(target, 'original bytes')
    const sftp = {
      createReadStream: () => new Readable({
        read() {
          this.push('partial replacement')
          this.destroy(new Error('remote connection lost'))
        }
      })
    } as unknown as SFTPWrapper

    await expect(downloadFile(sftp, '/remote/report.txt', target)).rejects.toThrow('remote connection lost')
    expect(await readFile(target, 'utf8')).toBe('original bytes')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it('replaces a download only after the complete stream succeeds', async () => {
    const root = await directory(), target = join(root, 'report.txt')
    await writeFile(target, 'original bytes')
    const sftp = { createReadStream: () => Readable.from(['complete ', 'replacement']) } as unknown as SFTPWrapper

    await downloadFile(sftp, '/remote/report.txt', target)
    expect(await readFile(target, 'utf8')).toBe('complete replacement')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it('removes a partial exclusive remote upload after a write failure', async () => {
    const root = await directory(), source = join(root, 'upload.txt')
    await writeFile(source, 'upload bytes')
    let removed = '', options: { flags?: string } = {}
    const sftp = {
      createWriteStream: (_path: string, supplied: { flags?: string }) => {
        options = supplied
        return new Writable({
          construct(callback) { this.emit('open', 'remote-handle'); callback() },
          write(_chunk, _encoding, callback) { callback(new Error('remote disk full')) }
        })
      },
      unlink: (path: string, callback: (error?: Error) => void) => { removed = path; callback() }
    } as unknown as SFTPWrapper

    await expect(uploadFile(sftp, source, '/remote/upload.txt')).rejects.toThrow('remote disk full')
    expect(options.flags).toBe('wx')
    expect(removed).toBe('/remote/upload.txt')
  })

  it('never deletes an existing remote file when exclusive creation fails before opening', async () => {
    const root = await directory(), source = join(root, 'upload.txt')
    await writeFile(source, 'upload bytes')
    let unlinkCalled = false
    const sftp = {
      createWriteStream: () => new Writable({
        construct(callback) { callback(new Error('destination already exists')) },
        write(_chunk, _encoding, callback) { callback() }
      }),
      unlink: () => { unlinkCalled = true }
    } as unknown as SFTPWrapper

    await expect(uploadFile(sftp, source, '/remote/upload.txt')).rejects.toThrow('destination already exists')
    expect(unlinkCalled).toBe(false)
  })

  it('keeps successful upload bytes intact without requesting deletion', async () => {
    const root = await directory(), source = join(root, 'upload.txt')
    await writeFile(source, 'upload bytes')
    const chunks: Buffer[] = []
    let removed = false
    const sftp = {
      createWriteStream: () => new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback() } }),
      unlink: () => { removed = true }
    } as unknown as SFTPWrapper

    await uploadFile(sftp, source, '/remote/upload.txt')
    expect(Buffer.concat(chunks).toString()).toBe('upload bytes')
    expect(removed).toBe(false)
  })
})
