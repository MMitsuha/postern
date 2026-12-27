import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { posix } from 'node:path'
import { Client, Server, type SFTPWrapper } from 'ssh2'
import { generateKey } from '../electron/keys'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { cancelRemoteTrash, registerRemoteTrash } from '../electron/remote-trash'
import type { RemoteFile } from '../src/shared/api'
import { canTrashSelection, type TrashReview } from '../src/shared/remote-trash'

// A loopback SFTP v3 server with an isolated in-memory filesystem. Reject
// replacement on RENAME, including when the target appears after LSTAT.
const modes = new Map<string, number>()
const writes: string[] = []
const client = new Client()
const file: RemoteFile = { name: '报告.txt', mode: 0o600, size: 4, modified: 42, isDirectory: false, isSymlink: false }
const folder: RemoteFile = { ...file, name: 'notes', isDirectory: true, mode: 0o755 }
const source = '/work/' + file.name
const root = '/work/.postern-trash'
const location = { sessionId: 'fixture', directory: '/work' }
const handlers = new Map<string, (input: unknown) => unknown>()
let server: Server, channel: SFTPWrapper, current: SFTPWrapper
let rejectMove = '', race = '', lockAfterStat = '', denied = '', unlocked = true
let onStat: ((path: string) => void) | undefined
const attrs = (path: string) => ({ mode: modes.get(path)!, uid: 1000, gid: 1000, atime: 42, mtime: 42, size: 4 })

beforeAll(async () => {
  server = new Server({ hostKeys: [(await generateKey({type: 'ed25519'})).private] }, connection => {
    connection.on('authentication', auth => auth.method === 'password' && auth.password === 'fixture' ? auth.accept() : auth.reject())
    connection.on('session', accept => accept().on('sftp', allow => {
      const sftp = allow()
      const folders = new Map<string, string[]>()
      sftp.on('LSTAT', (id, path) => {
        onStat?.(path)
        if (lockAfterStat && path.endsWith(lockAfterStat)) unlocked = false
        if (path === denied) return sftp.status(id, 3)
        if (modes.has(path)) sftp.attrs(id, attrs(path))
        else sftp.status(id, 2)
      })
      sftp.on('MKDIR', (id, path, options) => {
        writes.push('mkdir ' + path)
        if (modes.has(path)) return sftp.status(id, 4)
        modes.set(path, 0o40000 | Number(options.mode))
        sftp.status(id, 0)
      })
      sftp.on('RENAME', (id, from, to) => {
        writes.push('rename ' + from)
        if (race === to) modes.set(to, 0o100644)
        if (from === rejectMove) return sftp.status(id, 8)
        if (modes.has(to) || !modes.has(from)) return sftp.status(id, 4)
        for (const [path, mode] of [...modes]) {
          if (path !== from && !path.startsWith(from + '/')) continue
          modes.delete(path)
          modes.set(to + path.slice(from.length), mode)
        }
        sftp.status(id, 0)
      })
      sftp.on('RMDIR', (id, path) => {
        writes.push('rmdir ' + path)
        if ([...modes.keys()].some(name => name.startsWith(path + '/'))) return sftp.status(id, 4)
        modes.delete(path)
        sftp.status(id, 0)
      })
      sftp.on('REMOVE', (id, path) => { writes.push('remove ' + path); sftp.status(id, 8) })
      sftp.on('OPENDIR', (id, path) => {
        folders.set(path, [...modes.keys()].filter(child => posix.dirname(child) === path))
        sftp.handle(id, Buffer.from(path))
      })
      sftp.on('READDIR', (id, handle) => {
        const path = folders.get(handle.toString())!.shift()
        if (!path) return sftp.status(id, 1)
        const name = posix.basename(path)
        sftp.name(id, [{ filename: name, longname: name, attrs: attrs(path) }])
      })
      sftp.on('CLOSE', (id, handle) => { folders.delete(handle.toString()); sftp.status(id, 0) })
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  client.connect({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'tester', password: 'fixture' })
  await once(client, 'ready')
  channel = await openChannel()
  registerRemoteTrash((name, schema, action) => handlers.set(name, input => action(schema.parse(input))),
    { getSftp: async () => current }, () => unlocked)
})

function openChannel() {
  return new Promise<SFTPWrapper>((resolve, reject) => client.sftp((error, sftp) => error ? reject(error) : resolve(sftp)))
}

afterAll(async () => {
  client.end()
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  current = channel
  onStat = undefined
  unlocked = true
  rejectMove = race = lockAfterStat = denied = ''
  writes.length = 0
  modes.clear()
  modes.set('/work', 0o40755)
  modes.set(source, 0o100600)
  modes.set('/work/notes', 0o40755)
  modes.set('/work/notes/child', 0o100644)
})

async function invoke<T>(action: string, input: object): Promise<T> {
  return await handlers.get('sftp:trash-' + action)!({ ...location, ...input }) as T
}
const list = (items?: RemoteFile[]) => invoke<TrashReview>('list', { items })
const move = (review: TrashReview) => invoke<number>('move', { reviewId: review.reviewId })
const restore = (review: TrashReview, name = file.name) => invoke<void>('restore', {
  reviewId: review.reviewId, itemId: review.entries.find(item => item.name === name)!.id
})

it('only moves after review, preserves a whole tree and recovers original names after reconnect', async () => {
  expect((await list()).entries).toEqual([])
  const review = await list([file, folder])
  expect(writes).toEqual([])
  expect(await move(review)).toBe(2)
  expect(modes.get(root)).toBe(0o40700)
  expect(modes.has(source)).toBe(false)
  expect(modes.has('/work/notes/child')).toBe(false)
  await expect(move(review)).rejects.toThrow('重新打开')
  const original = await list()
  current = await openChannel()
  await expect(restore(original)).rejects.toThrow('重新打开')
  const fresh = await list()
  expect(fresh.entries.map(item => item.name).sort()).toEqual([folder.name, file.name])
  await restore(fresh, folder.name)
  expect(modes.get('/work/notes/child')).toBe(0o100644)
  await restore(await list())
  expect(modes.get(source)).toBe(0o100600)
  expect((await list()).entries).toEqual([])
  expect(writes.some(write => write.startsWith('remove '))).toBe(false)
  current.end()
})

it('keeps identical names from separate moves and rejects existing or racing restore targets', async () => {
  await move(await list([file]))
  modes.set(source, 0o100600)
  await move(await list([file]))
  modes.set(source, 0o120777)
  const review = await list()
  expect(review.entries).toHaveLength(2)
  const before = writes.length
  await expect(restore(review)).rejects.toThrow('目标位置已有')
  expect(writes.length).toBe(before)
  modes.delete(source)
  denied = source
  await expect(restore(await list())).rejects.toThrow()
  expect(writes.length).toBe(before)
  denied = ''
  race = source
  await expect(restore(await list())).rejects.toThrow('无法移动')
  expect(modes.get(source)).toBe(0o100644)
  expect((await list()).entries).toHaveLength(2)
})

it('refuses unsafe names, unsupported directories, links, and forged destinations before writing', async () => {
  expect(canTrashSelection('/work', [file])).toBe(true)
  for (const path of ['/', '/work/../root', '/work//a', root + '/batch']) {
    expect(canTrashSelection(path, [file])).toBe(false)
    await expect(invoke('list', { directory: path, items: [file] })).rejects.toThrow()
  }
  for (const name of ['.', '..', 'sub/a', 'sub\\a', '\0', '.postern-trash']) {
    await expect(list([{ ...file, name }])).rejects.toThrow()
  }
  await expect(list([file, file])).rejects.toThrow()
  await expect(list([{ ...file, isSymlink: true }])).rejects.toThrow()
  const review = await list([file])
  await expect(invoke('move', { reviewId: review.reviewId, path: '/other' })).rejects.toThrow()
  await expect(invoke('move', { reviewId: review.reviewId, sessionId: 'other' })).rejects.toThrow('重新打开')
  await expect(invoke('move', { reviewId: review.reviewId, directory: '/other' })).rejects.toThrow('重新打开')
  for (const mode of [0o40555, 0o40777, 0o120777]) {
    modes.set('/work', mode)
    await expect(list()).rejects.toThrow()
  }
  modes.set('/work', 0o40755)
  modes.set(source, 0o120777)
  await expect(list([file])).rejects.toThrow('已变化')
  for (const mode of [0o100600, 0o40755, 0o120777]) {
    modes.set(root, mode)
    await expect(list()).rejects.toThrow('权限')
  }
  expect(writes).toEqual([])
})

it('stops on a changed selection, device lock or unsupported rename, leaving originals untouched', async () => {
  const review = await list([file])
  modes.set(source, 0o100644)
  await expect(move(review)).rejects.toThrow('已变化')
  modes.set(source, 0o100600)
  const approved = await list([file])
  lockAfterStat = '/' + file.name
  await expect(move(approved)).rejects.toThrow('锁定')
  unlocked = true
  lockAfterStat = ''
  rejectMove = source
  await expect(move(await list([file]))).rejects.toThrow('无法移动')
  expect(writes.filter(write => /^(rename|remove) /.test(write))).toEqual(['rename ' + source])
  expect(modes.get(source)).toBe(0o100600)
})

it('discards pre-lock reviews and stops pending writes even when the app immediately unlocks', async () => {
  const stale = await list([file])
  cancelRemoteTrash()
  await expect(move(stale)).rejects.toThrow('重新打开')
  const approved = await list([file])
  onStat = path => { if (path === source) cancelRemoteTrash() }
  await expect(move(approved)).rejects.toThrow('锁定')
  expect(modes.get(source)).toBe(0o100600)
  expect(writes.some(write => /^(rename|remove) /.test(write))).toBe(false)
})

it('reports a partial batch and skips a substituted symlink on both listing and restore', async () => {
  rejectMove = '/work/notes'
  await expect(move(await list([file, folder]))).rejects.toThrow('已移入 1 项')
  const review = await list()
  expect(review.entries).toHaveLength(1)
  expect(modes.has('/work/notes/child')).toBe(true)
  const batch = [...modes.keys()].find(path => posix.dirname(path) === root)!
  modes.set(batch, 0o120777)
  await expect(restore(review)).rejects.toThrow('重新打开')
  expect(await list()).toMatchObject({ entries: [], skipped: 1 })
  expect(modes.has(source)).toBe(false)
  expect(writes.some(write => write.startsWith('remove '))).toBe(false)
})

it('lists recent batches in bounded pages and reaches older items without accepting a path cursor', async () => {
  modes.set(root, 0o40700)
  for (let index = 0; index < 13; index++) {
    const batch = root + '/' + String(1700000000000 + index) + '-' + crypto.randomUUID()
    modes.set(batch, 0o40700)
    modes.set(batch + '/' + file.name, 0o100600)
  }
  const first = await list()
  expect(first.earlier).toBeDefined()
  expect(first.entries.length).toBeLessThan(13)
  expect(first.entries[0].movedAt).toBe(1700000000012)
  const rest = await invoke<TrashReview>('list', { before: first.earlier })
  expect(first.entries.length + rest.entries.length).toBe(13)
  expect(rest.entries.at(-1)?.movedAt).toBe(1700000000000)
  await expect(invoke('list', { before: '../other' })).rejects.toThrow()
  expect(writes).toEqual([])
})
