import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import type { SFTPWrapper } from 'ssh2'
import { downloadFile, downloadSize, uploadFile } from '../electron/file-transfer'
import { Transfers } from '../electron/transfers'
import type { TransferEvent } from '../src/shared/api'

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

    await downloadFile(sftp, '/remote/report.txt', target, { total: 20, overwrite: true })
    expect(await readFile(target, 'utf8')).toBe('complete replacement')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it.each([8, 2, 0])('rejects a clean EOF after 5 bytes when %i were declared, preserving the old file', async total => {
    const root = await directory(), target = join(root, 'report.txt')
    await writeFile(target, 'original bytes')
    const sftp = { createReadStream: () => Readable.from(['ab', 'cde']) } as unknown as SFTPWrapper
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))

    await expect(transfers.run('download', 'session', 'report.txt', total, options =>
      downloadFile(sftp, '/remote/report.txt', target, { ...options, overwrite: true })
    )).rejects.toThrow()
    expect(events.at(-1)).toMatchObject({ state: 'error', transferred: 5, total })
    expect(events.some(event => event.state === 'done')).toBe(false)
    expect(await readFile(target, 'utf8')).toBe('original bytes')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it.each([0, 1])('checks the server-reported size of %i bytes when no size was supplied', async size => {
    const root = await directory(), target = join(root, 'report.txt')
    const sftp = {
      stat: (_path: string, callback: (error: null, stats: { size: number }) => void) => callback(null, { size }),
      createReadStream: () => Readable.from(size === 0 ? ['x'] : [])
    } as unknown as SFTPWrapper

    await expect(downloadFile(sftp, '/remote/report.txt', target)).rejects.toThrow()
    expect(await readdir(root)).toEqual([])
  })

  it('publishes an empty download exclusively when the declared size is zero', async () => {
    const root = await directory(), target = join(root, 'report.txt')
    const sftp = { createReadStream: () => Readable.from([]) } as unknown as SFTPWrapper

    await downloadFile(sftp, '/remote/report.txt', target, { total: 0, overwrite: false })
    expect(await readFile(target, 'utf8')).toBe('')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it('reports every byte on completion when the remote size is unknown', async () => {
    const root = await directory(), target = join(root, 'report.txt')
    const sftp = {
      stat: (_path: string, callback: (error: Error) => void) => callback(new Error('stat unavailable')),
      createReadStream: () => Readable.from(['ab', 'cde'])
    } as unknown as SFTPWrapper
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))

    const total = await downloadSize(sftp, '/remote/report.txt')
    await transfers.run('download', 'session', 'report.txt', total, options =>
      downloadFile(sftp, '/remote/report.txt', target, { ...options, overwrite: false })
    )
    expect(events[0]).toMatchObject({ state: 'start', transferred: 0, total: 0 })
    expect(events.at(-1)).toMatchObject({ state: 'done', transferred: 5, total: 5 })
    expect(await readFile(target, 'utf8')).toBe('abcde')
    expect(await readdir(root)).toEqual(['report.txt'])
  })

  it('never replaces an unconfirmed destination created while the download is in progress', async () => {
    const root = await directory(), target = join(root, 'report.txt')
    const sftp = {
      createReadStream: () => Readable.from((async function* () {
        yield 'ab'
        await writeFile(target, 'other download')
        yield 'cde'
      })())
    } as unknown as SFTPWrapper

    await expect(downloadFile(sftp, '/remote/report.txt', target, { total: 5, overwrite: false })).rejects.toThrow()
    expect(await readFile(target, 'utf8')).toBe('other download')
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
