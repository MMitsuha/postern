import { once } from 'node:events'
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import { Client, Server, type SFTPWrapper } from 'ssh2'
import { expect, it, vi } from 'vitest'
import { registerSftp } from '../electron/sftp-ipc'
import { registerRemoteSearch } from '../electron/remote-search'
import type { RemoteSearchResult } from '../src/shared/remote-search'
import type { SSHService } from '../electron/ssh'
import { Transfers } from '../electron/transfers'
import type { DirectoryJob, DirectoryReview } from '../src/shared/directory'
import type { LocalLocation } from '../src/shared/api'

vi.mock('electron', () => ({ app: { getPath: vi.fn() }, dialog: { showOpenDialog: vi.fn() } }))

// One entry per page exercises the real SSH_FX_EOF response for readdir(handle).
function fixture() {
  const contents = new Map([
    ['/work/notes/current', Buffer.from('中文内容')],
    ['/work/same', Buffer.from('already here')],
    ['/work/ignored.log', Buffer.from('excluded')]
  ])
  const types = new Map([['/work', 0o40700], ['/work/notes', 0o40700], ['/work/link', 0o120777]])
  for (const path of contents.keys()) types.set(path, 0o100600)
  const attrs = (path: string) => ({
    mode: types.get(path)!, uid: 1000, gid: 1000, atime: 1000, mtime: 1000, size: contents.get(path)?.length ?? 0
  })
  const reads: string[] = [], directories: string[] = []
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'sec1', format: 'pem' })
  const server = new Server({ hostKeys: [key] }, connection => {
    connection.on('authentication', auth => auth.method === 'password' && auth.password === 'fixture' ? auth.accept() : auth.reject())
    connection.on('session', accept => accept().on('sftp', allow => {
      const channel = allow()
      const listings = new Map<string, string[]>()
      channel.on('LSTAT', (id, path) => types.has(path) ? channel.attrs(id, attrs(path)) : channel.status(id, 2))
      channel.on('OPENDIR', (id, path) => {
        directories.push(path)
        listings.set(path, [...types.keys()].filter(key => posix.dirname(key) === path))
        channel.handle(id, Buffer.from(path))
      })
      channel.on('READDIR', (id, handle) => {
        const path = listings.get(handle.toString())!.shift()
        if (!path) return channel.status(id, 1)
        const name = posix.basename(path)
        channel.name(id, [{ filename: name, longname: name, attrs: attrs(path) }])
      })
      channel.on('OPEN', (id, path) => { reads.push(path); channel.handle(id, Buffer.from(path)) })
      channel.on('FSTAT', (id, handle) => channel.attrs(id, attrs(handle.toString())))
      channel.on('READ', (id, handle, offset, length) => {
        const body = contents.get(handle.toString())
        if (!body || offset >= body.length) return channel.status(id, 1)
        channel.data(id, body.subarray(offset, offset + length))
      })
      channel.on('CLOSE', (id, handle) => { listings.delete(handle.toString()); channel.status(id, 0) })
    }))
  })
  return { server, reads, directories, contents }
}

it('pairs, saves, reauthorizes, reviews and downloads via validated IPC and an actual SFTP connection', async () => {
  const { server, reads, directories, contents } = fixture()
  const client = new Client()
  const root = await realpath(await mkdtemp(join(tmpdir(), 'postern-directory-ipc-')))
  const folder = join(root, 'work')
  try {
    await mkdir(folder)
    await writeFile(join(folder, 'same'), 'already here')
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    client.connect({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'tester', password: 'fixture' })
    await once(client, 'ready')
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)))

    vi.mocked(app.getPath).mockReturnValue(root)
    const picker = vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] })
    const host = { id: 'saved', username: 'tester', identityId: 'key' }
    let endpoint = 'fixture-via-route'
    const ssh = { getSftp: async () => sftp, describe: () => host, transferScope: () => endpoint } as unknown as SSHService
    const handlers = new Map<string, (input: unknown) => unknown>()
    registerSftp((name, schema, handler) => handlers.set(name, input => handler(schema.parse(input))),
      () => ({} as BrowserWindow), ssh, new Transfers(() => {}), Buffer.alloc(32, 8))
    async function invoke<T>(name: string, input: unknown) {
      return await handlers.get('sftp:' + name)!(input) as T
    }
    const sessionId = 'fixture'
    const { rootId } = await invoke<LocalLocation>('choose-local', sessionId)
    const pair = { sessionId, local: { rootId, path: '' }, remote: '/work' }
    const options = { direction: 'download', policy: 'manual', exclude: ['*.log'], verify: true }
    await expect(invoke('pair', { ...pair, local: { rootId: folder, path: '' } })).rejects.toThrow(/重新选择/)
    await expect(invoke('pair', { ...pair, remote: '/work/../outside' })).rejects.toThrow()
    const job = await invoke<DirectoryJob>('save-job', { ...pair, name: '取回资料', options })
    expect(await invoke('jobs', { sessionId })).toEqual([job])
    endpoint = 'changed-route'
    expect(await invoke('jobs', { sessionId })).toEqual([])
    await expect(invoke('authorize-pair', { sessionId, pair: job.pair })).rejects.toThrow(/线路/)
    expect(picker).toHaveBeenCalledOnce()
    endpoint = 'fixture-via-route'
    const authorized = await invoke<LocalLocation>('authorize-pair', { sessionId, pair: job.pair })
    expect(authorized.rootId).not.toBe(rootId)
    expect(reads).toEqual([])
    const scan = { ...pair, options, scanId: 'request' }
    await expect(invoke('compare', scan)).rejects.toThrow(/重新选择/)
    const review = await invoke<DirectoryReview>('compare', { ...scan, local: { rootId: authorized.rootId, path: '' } })
    expect(review.rows.map(row => [row.path, row.action])).toEqual([
      ['link', 'skip'], ['notes', 'create'], ['notes/current', 'create'], ['same', 'skip']
    ])
    expect(review.excluded).toBe(1)
    expect(directories).toEqual(['/work', '/work/notes'])
    expect(reads).toEqual(['/work/same'])
    const selection = { sessionId, id: review.id, rows: [1, 2], overwrite: false }
    await expect(invoke('transfer-directory', { ...selection, path: '../forged' })).rejects.toThrow()
    await expect(invoke('transfer-directory', { ...selection, sessionId: 'another' })).rejects.toThrow(/失效/)
    expect(await invoke('transfer-directory', selection)).toEqual({ names: ['notes', 'notes/current'], failed: [], cancelled: false })
    expect(await readFile(join(folder, 'notes', 'current'), 'utf8')).toBe('中文内容')
    expect(reads).toEqual(['/work/same', '/work/notes/current'])

    registerRemoteSearch((name, schema, handler) => handlers.set(name, input => handler(schema.parse(input))), ssh)
    const found = await invoke<RemoteSearchResult>('search-directory', {
      sessionId, searchId: 'remote-text', path: '/work', filename: 'current', extension: '', content: '内容'
    })
    expect(found.skipped).toBe(1) // link
    expect(found.files).toMatchObject([{ path: '/work/notes/current', lines: [{ line: 1, fragments: ['中文', ''] }] }])
    const { path, revision } = found.files[0]
    const reviewed = { sessionId, path, revision }
    await expect(invoke('read-search-file', reviewed)).resolves.toMatchObject({ text: '中文内容', revision })
    contents.set(path, Buffer.from('远端内容')) // same size, same attributes
    await expect(invoke('read-search-file', reviewed)).rejects.toThrow(/已变化/)
  } finally {
    client.end()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
