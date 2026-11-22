import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWriteStream, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import type { SFTPWrapper } from 'ssh2'
import { atomicWriteFile, downloadFile } from '../electron/file-transfer'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, writeFile: vi.fn(actual.writeFile), rename: vi.fn(actual.rename) }
})
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, createWriteStream: vi.fn(actual.createWriteStream) }
})

const directories: string[] = []
async function existingFile() {
  const root = await mkdtemp(join(tmpdir(), 'postern-atomic-'))
  directories.push(root)
  const target = join(root, 'workspace.postern')
  await writeFile(target, 'known-good-backup')
  return { root, target }
}
afterEach(async () => {
  vi.clearAllMocks()
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('atomic backup writes', () => {
  it('preserves the previous backup and leaves no temporary file after an injected write failure', async () => {
    const { root, target } = await existingFile()
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('injected disk full'))

    await expect(atomicWriteFile(target, 'new backup')).rejects.toThrow('injected disk full')
    expect(await readFile(target, 'utf8')).toBe('known-good-backup')
    expect(await readdir(root)).toEqual(['workspace.postern'])
  })

  it('preserves the previous backup and removes the temporary file after an injected rename failure', async () => {
    const { root, target } = await existingFile()
    vi.mocked(rename).mockRejectedValueOnce(new Error('injected rename failure'))

    await expect(atomicWriteFile(target, 'new backup')).rejects.toThrow('injected rename failure')
    expect(await readFile(target, 'utf8')).toBe('known-good-backup')
    expect(await readdir(root)).toEqual(['workspace.postern'])
  })

  it('replaces the destination with exact bytes after a successful write', async () => {
    const { root, target } = await existingFile()
    await atomicWriteFile(target, 'new backup')
    expect(await readFile(target, 'utf8')).toBe('new backup')
    expect(await readdir(root)).toEqual(['workspace.postern'])
  })
})

describe('atomic download destination failures', () => {
  it('preserves existing bytes and cleans temporary output after a local partial-write failure', async () => {
    const { root, target } = await existingFile()
    vi.mocked(createWriteStream).mockImplementationOnce(path => new Writable({
      write(chunk, _encoding, callback) {
        try { writeFileSync(String(path), chunk, { flag: 'a' }); callback(new Error('injected local write failure')) }
        catch (error) { callback(error as Error) }
      }
    }) as unknown as ReturnType<typeof createWriteStream>)
    const sftp = { createReadStream: () => Readable.from(['partial replacement']) } as unknown as SFTPWrapper

    await expect(downloadFile(sftp, '/remote/file', target)).rejects.toThrow('injected local write failure')
    expect(await readFile(target, 'utf8')).toBe('known-good-backup')
    expect(await readdir(root)).toEqual(['workspace.postern'])
  })

  it('preserves existing bytes and cleans temporary output after a local rename failure', async () => {
    const { root, target } = await existingFile()
    vi.mocked(rename).mockRejectedValueOnce(new Error('injected local rename failure'))
    const sftp = { createReadStream: () => Readable.from(['complete replacement']) } as unknown as SFTPWrapper

    await expect(downloadFile(sftp, '/remote/file', target)).rejects.toThrow('injected local rename failure')
    expect(await readFile(target, 'utf8')).toBe('known-good-backup')
    expect(await readdir(root)).toEqual(['workspace.postern'])
  })
})
