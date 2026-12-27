import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, truncate, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { LocalFolders } from '../electron/sftp-local'
import { DirectoryPlans, makeDirectoryPair } from '../electron/directory-plans'
import { DirectoryJobs, directoryScope } from '../electron/directory-jobs'
import { Transfers } from '../electron/transfers'
import { counterpart, directoryPairSchema, maxDirectoryDepth, maxDirectoryEntries, maxVerifyFile, type DirectoryOptions } from '../src/shared/directory'
import type { TransferEvent } from '../src/shared/api'

const roots: string[] = []
async function temporary() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'postern-directory-')))
  roots.push(root)
  return root
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

const options: DirectoryOptions = { direction: 'upload', policy: 'skip', exclude: ['*.tmp', '.git'], verify: false }
const scope = 'a'.repeat(64)
async function setup(emit?: (event: TransferEvent) => void) {
  const local = await temporary(), remote = await temporary()
  function finish<T>(work: Promise<T>, callback: (error: Error | undefined, value?: T) => void) {
    void work.then(value => callback(undefined, value), error => callback(error.code === 'ENOENT' ? { ...error, code: 2 } : error))
  }
  const handles = new Set<Buffer>()
  const server = {
    lstat: (path, cb) => finish(lstat(join(remote, path)).then(info => ({
      ...info, mtime: Math.floor(info.mtimeMs / 1000), isFile: () => info.isFile(), isDirectory: () => info.isDirectory()
    })), cb),
    opendir: (path, cb) => { const handle = Buffer.from(path); handles.add(handle); cb(null, handle) },
    readdir: (handle, cb) => {
      if (!handles.delete(handle)) return cb({ code: 1 })
      finish(readdir(join(remote, handle.toString())).then(files => files.map(filename => ({ filename }))), cb)
    },
    close: (_handle, cb) => cb(),
    mkdir: (path, _attrs, cb) => finish(mkdir(join(remote, path)), cb),
    createReadStream: (path, opts) => createReadStream(join(remote, path), opts),
    createWriteStream: (path, opts) => createWriteStream(join(remote, path), opts),
    chmod: (path, mode, cb) => finish(chmod(join(remote, path), mode), cb),
    rename: (from, to, cb) => finish(rename(join(remote, from), join(remote, to)), cb),
    unlink: (path, cb) => finish(unlink(join(remote, path)), cb)
  } satisfies Record<string, (...args: any[]) => unknown>
  const sftp = server as unknown as SFTPWrapper
  const folders = new LocalFolders(), grant = await folders.choose(sftp, local)
  const events: TransferEvent[] = []
  const transfers = new Transfers(event => { events.push(event); emit?.(event) })
  const plans = new DirectoryPlans(folders, transfers)
  const scan = (settings: Partial<DirectoryOptions> = {}) => plans.compare(sftp, {
    sessionId: 'session', local: { rootId: grant.rootId, path: '' }, remote: '/', scanId: 'scan', options: { ...options, ...settings }
  })
  const apply = (id: string, rows: number[], overwrite = false) => plans.transfer(sftp, 'endpoint', { sessionId: 'session', id, rows, overwrite })
  return { local, remote, sftp, folders, grant, events, plans, scan, apply, transfers }
}

describe('paired directory scope', () => {
  it('only maps descendants by complete path components, including filesystem roots', () => {
    expect(counterpart('/repo', '/srv', '/repo/sub')).toBe('/srv/sub')
    expect(counterpart('/', '/srv', '/repo')).toBe('/srv/repo')
    expect(counterpart('/repo', '/', '/repo/sub')).toBe('/sub')
    expect(counterpart('/repo', '/', '/repo')).toBe('/')
    for (const path of ['/repos', '/repo/..', '/repo/a/../b', '/repo//b']) expect(counterpart('/repo', '/', path)).toBeNull()
  })

  it('persists only a label and identity, requires selection of the exact folder again and rejects a replacement', async () => {
    const { local, sftp, folders, grant } = await setup()
    await mkdir(join(local, 'work'))
    const pair = await makeDirectoryPair(folders, sftp, { rootId: grant.rootId, path: 'work' }, '/', scope)
    expect(directoryPairSchema.parse(pair)).toEqual({ local: 'work', remote: '/', identity: expect.any(String), scope })
    expect(JSON.stringify(pair)).not.toContain(local)
    expect(directoryPairSchema.safeParse({ ...pair, rootId: grant.rootId }).success).toBe(false)
    expect(directoryPairSchema.safeParse({ ...pair, local }).success).toBe(false)
    await expect(folders.choose(sftp, local, pair.identity)).rejects.toThrow(/不匹配/)
    expect(await folders.directory(sftp, grant)).toBe(local)
    const fresh = await folders.choose(sftp, join(local, 'work'), pair.identity)
    await rename(join(local, 'work'), join(local, 'moved'))
    await mkdir(join(local, 'work'))
    await expect(folders.directory(sftp, fresh)).rejects.toThrow(/已变化/)
    await expect(folders.choose(sftp, join(local, 'work'), pair.identity)).rejects.toThrow(/不匹配/)
  })

  it('encrypts reusable jobs, isolates host, login and route, and never serializes a grant', async () => {
    const { local, folders, sftp, grant } = await setup()
    const path = join(local, 'jobs.bin'), key = Buffer.alloc(32, 7)
    const store = new DirectoryJobs(path, key)
    const host = { id: 'example', username: 'exec', identityId: 'user-key' }
    const binding = directoryScope(host, 'target-via-jump')
    const pair = await makeDirectoryPair(folders, sftp, grant, '/', binding)
    const job = store.save('日常部署', pair, options)
    expect(() => new DirectoryJobs(path).save('拷贝', pair, options)).toThrow(/密钥库/)
    expect(() => new DirectoryJobs(path, Buffer.alloc(32)).save('拷贝', pair, options)).toThrow(/读取/)
    expect(await readFile(path, 'utf8')).not.toContain('日常部署')
    expect(JSON.stringify(job)).not.toContain(grant.rootId)
    const restored = new DirectoryJobs(path, key)
    expect(restored.list(binding)).toEqual([job])
    for (const other of [directoryScope({ ...host, id: 'other' }, 'target-via-jump'),
      directoryScope({ ...host, username: 'root' }, 'target-via-jump'), directoryScope(host, 'direct')]) {
      expect(restored.list(other)).toEqual([])
      expect(() => restored.remove(other, job.id)).toThrow()
    }
    restored.remove(binding, job.id)
    expect(new DirectoryJobs(path, key).list(binding)).toEqual([])
  })
})

describe('bounded incremental directory review', () => {
  it('keeps the remote trash out of the incremental transfer list even without exclusion rules', async () => {
    const { remote, scan } = await setup()
    await mkdir(join(remote, '.postern-trash'))
    await writeFile(join(remote, '.postern-trash', 'removed'), 'discarded')
    const result = await scan({ direction: 'download', exclude: [] })
    expect(result.excluded).toBe(1)
    expect(result.rows).toEqual([])
  })

  it('requires explicit parent rows and creates empty directories before dependent downloads', async () => {
    const { local, remote, scan, apply } = await setup()
    await mkdir(join(remote, 'project', 'docs', 'archive'), { recursive: true })
    await writeFile(join(remote, 'project', 'docs', 'guide'), 'guide')
    await writeFile(join(remote, 'project', 'docs', 'readme'), 'leave')
    const review = await scan({ direction: 'download' })
    expect(review.rows.map(row => row.path)).toEqual([
      'project', 'project/docs', 'project/docs/archive', 'project/docs/guide', 'project/docs/readme'
    ])
    await expect(apply(review.id, [3])).rejects.toThrow(/上级目录/)
    expect(await readdir(local)).toEqual([])
    expect((await apply(review.id, [3, 2, 1, 0])).failed).toEqual([])
    expect(await readdir(join(local, 'project', 'docs'))).toEqual(['archive', 'guide'])
    expect(await readFile(join(local, 'project', 'docs', 'guide'), 'utf8')).toBe('guide')
  })

  it.each(['upload', 'download'] as const)('does not merge a new parent created by someone else before %s', async direction => {
    const { local, remote, scan, apply } = await setup()
    const [source, target] = direction === 'upload' ? [local, remote] : [remote, local]
    await mkdir(join(source, 'docs'))
    await writeFile(join(source, 'docs', 'notes'), 'source')
    const review = await scan({ direction, policy: 'manual' })
    await mkdir(join(target, 'docs'))
    await writeFile(join(target, 'docs', 'notes'), 'another writer')
    const result = await apply(review.id, [0, 1], true)
    expect(result.failed).toMatchObject([{ name: 'docs' }])
    expect(result.names).toEqual([])
    expect(await readFile(join(target, 'docs', 'notes'), 'utf8')).toBe('another writer')
  })

  it.each(['upload', 'download'] as const)('selects newer sources only and skips file/directory conflicts for %s', async direction => {
    const { local, remote, scan, apply } = await setup()
    const [source, target] = direction === 'upload' ? [local, remote] : [remote, local]
    for (const path of ['a', 'b', 'c']) {
      await writeFile(join(source, path), 'source')
      await writeFile(join(target, path), 'target')
      await utimes(join(source, path), 1000, path === 'a' ? 2000 : 1000)
      await utimes(join(target, path), 1000, path === 'b' ? 2000 : 1000)
    }
    await mkdir(join(source, 'd'))
    await writeFile(join(source, 'd', 'ignored'), 'ignored')
    await writeFile(join(target, 'd'), 'not a folder')
    const review = await scan({ direction, policy: 'newer' })
    expect(review.rows.map(r => r.action)).toEqual(['overwrite', 'skip', 'skip', 'skip'])
    expect(review.rows[2].status).toBe('same')
    expect(review.rows[3].status).toBe('conflict')
    expect((await apply(review.id, [0], true)).failed).toEqual([])
    expect(await readFile(join(target, 'a'), 'utf8')).toBe('source')
    expect(await readFile(join(target, 'b'), 'utf8')).toBe('target')
  })

  it('rejects an upload target that appeared while the queue was paused, including on retry', async () => {
    let paused = ''
    const { local, remote, scan, apply, transfers } = await setup(event => {
      if (!paused && event.state === 'progress' && event.transferred > 0) {
        paused = event.id
        transfers.pause(event.id, true)
      }
    })
    await writeFile(join(local, 'large'), Buffer.alloc(512 * 1024))
    const review = await scan()
    const pending = apply(review.id, [0])
    await vi.waitFor(() => expect(paused).toBeTruthy())
    await writeFile(join(remote, 'large'), 'created during pause')
    transfers.pause(paused, false)
    expect((await pending).failed).toHaveLength(1)
    await expect(transfers.retry(paused)).rejects.toThrow(/变化/)
    expect(await readFile(join(remote, 'large'), 'utf8')).toBe('created during pause')
    transfers.cancelAll()
  })

  it('checks verified contents again before publishing a paused download with unchanged metadata', async () => {
    let paused = ''
    const { local, remote, scan, apply, transfers } = await setup(event => {
      if (!paused && event.state === 'progress' && event.transferred > 0) {
        paused = event.id
        transfers.pause(event.id, true)
      }
    })
    await writeFile(join(local, 'current'), 'keep')
    await writeFile(join(remote, 'current'), 'read')
    await utimes(join(remote, 'current'), 1000, 1000)
    const review = await scan({ direction: 'download', policy: 'manual', verify: true })
    const pending = apply(review.id, [0], true)
    await vi.waitFor(() => expect(paused).toBeTruthy())
    await writeFile(join(remote, 'current'), 'edit')
    await utimes(join(remote, 'current'), 1000, 1000)
    transfers.pause(paused, false)
    expect((await pending).failed).toHaveLength(1)
    expect(await readFile(join(local, 'current'), 'utf8')).toBe('keep')
    expect(await readdir(local)).toEqual(['current'])
  })

  it('invalidates replaced and expired reviews and cancels a blocked SFTP operation immediately', async () => {
    const { local, scan, apply, sftp, plans } = await setup()
    await writeFile(join(local, 'example'), 'source')
    const first = await scan(), second = await scan()
    await expect(apply(first.id, [0])).rejects.toThrow(/失效/)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20 * 60 * 1000)
    try { await expect(apply(second.id, [0])).rejects.toThrow(/失效/) }
    finally { clock.mockRestore() }
    let respond: (() => void) | undefined
    sftp.readdir = vi.fn((_handle, cb) => { respond = () => cb({ code: 1 }) })
    const pending = scan()
    await vi.waitFor(() => expect(respond).toBeDefined())
    plans.cancel(sftp, 'scan')
    try {
      await expect(Promise.race([pending, new Promise(resolve => setTimeout(resolve, 0))])).rejects.toThrow(/取消/)
    } finally { respond?.() }
  })

  it('skips verification beyond the byte budget, and bounds both depth and directory pages', async () => {
    const { local, remote, sftp, scan } = await setup()
    for (const root of [local, remote]) {
      await writeFile(join(root, 'large'), '')
      await truncate(join(root, 'large'), maxVerifyFile + 1)
    }
    const read = vi.spyOn(sftp, 'createReadStream')
    expect((await scan({ verify: true, policy: 'manual' })).rows[0]).toMatchObject({ status: 'unverified', action: 'skip' })
    expect(read).not.toHaveBeenCalled()
    await mkdir(join(local, ...Array(maxDirectoryDepth + 1).fill('sub')), { recursive: true })
    await expect(scan()).rejects.toThrow(/层/)
    sftp.readdir = vi.fn((_handle, cb) => cb(null, Array.from({ length: maxDirectoryEntries + 1 }, (_, i) => ({ filename: String(i) }))))
    await expect(scan()).rejects.toThrow(/最多/)
  })

  it('never writes during comparison and copies only the reviewed selection through Transfers', async () => {
    const { local, remote, scan, apply, events } = await setup()
    await mkdir(join(local, 'src'))
    await mkdir(join(local, '.git'))
    await writeFile(join(local, '.git', 'internal'), 'secret')
    await writeFile(join(local, 'src', 'a'), 'yes')
    await writeFile(join(local, 'src', 'b'), 'no')
    await writeFile(join(local, 'src', 'build.tmp'), 'ignore')
    await writeFile(join(remote, 'untouched'), 'keep')
    const review = await scan()
    expect(review.excluded).toBe(2)
    expect(review.rows.map(r => r.path)).toEqual(['src', 'src/a', 'src/b', 'untouched'])
    expect(review.rows.at(-1)?.action).toBe('skip')
    expect(await readdir(remote)).toEqual(['untouched'])
    expect(events).toEqual([])
    await writeFile(join(local, 'src', 'unseen'), 'no')
    const result = await apply(review.id, [0, 1])
    expect(result.failed).toEqual([])
    expect(await readdir(join(remote, 'src'))).toEqual(['a'])
    expect(await readFile(join(remote, 'src', 'a'), 'utf8')).toBe('yes')
    expect(events.at(-1)).toMatchObject({ direction: 'upload', state: 'done' })
    await expect(apply(review.id, [0, 1])).rejects.toThrow()
  })

  it('rechecks the reviewed target on stale overwrite and requires explicit approval', async () => {
    const { local, remote, scan, apply } = await setup()
    await writeFile(join(local, 'doc'), 'source')
    await writeFile(join(remote, 'doc'), 'old')
    const policy = { policy: 'manual' } as const
    const first = await scan(policy)
    expect(first.rows[0].action).toBe('overwrite')
    await expect(apply(first.id, [0])).rejects.toThrow(/确认/)
    const second = await scan(policy)
    await writeFile(join(remote, 'doc'), 'new target')
    expect((await apply(second.id, [0], true)).failed).toHaveLength(1)
    expect(await readFile(join(remote, 'doc'), 'utf8')).toBe('new target')
    const third = await scan(policy)
    expect((await apply(third.id, [0], true)).failed).toEqual([])
    expect(await readFile(join(remote, 'doc'), 'utf8')).toBe('source')
  })

  it('uses optional content verification and skips equal content even with different timestamps', async () => {
    const { local, remote, scan, apply } = await setup()
    for (const path of [join(local, 'same'), join(remote, 'same'), join(local, 'other'), join(remote, 'other')]) {
      await writeFile(path, path === join(remote, 'other') ? 'test' : 'data')
      await utimes(path, 1000, path === join(local, 'same') ? 2000 : 1000)
    }
    const review = await scan({ verify: true, direction: 'download', policy: 'manual' })
    expect(review.rows.map(row => [row.status, row.action])).toEqual([['different', 'overwrite'], ['same', 'skip']])
    await writeFile(join(remote, 'other'), 'vary')
    await utimes(join(remote, 'other'), 1000, 1000)
    expect((await apply(review.id, [0], true)).failed).toHaveLength(1)
    expect(await readFile(join(local, 'other'), 'utf8')).toBe('data')
  })

  it('recognizes empty files and holds uncertain timestamps for verification', async () => {
    const { local, remote, scan } = await setup()
    for (const root of [local, remote]) {
      await writeFile(join(root, 'empty'), '')
      await writeFile(join(root, 'unknown'), 'same')
      await utimes(join(root, 'unknown'), 0, 0)
    }
    await utimes(join(local, 'empty'), 1000, 1000)
    const unchecked = await scan({ policy: 'manual' })
    expect(unchecked.rows.map(row => [row.status, row.action])).toEqual([['same', 'skip'], ['uncertain', 'skip']])
    expect((await scan({ policy: 'manual', verify: true })).rows.map(row => row.status)).toEqual(['same', 'same'])
  })

  it('refuses ambiguous target names instead of merging them on case-insensitive filesystems', async () => {
    const { local, remote, scan } = await setup()
    await writeFile(join(local, 'Readme'), 'one')
    await writeFile(join(remote, 'README'), 'two')
    expect((await scan({ policy: 'manual' })).rows.map(row => [row.status, row.action]))
      .toEqual([['unsafe', 'skip'], ['unsafe', 'skip']])
  })

  it('checks a newly occupied destination, rejects skipped rows and supports a fresh download', async () => {
    const { local, remote, scan, apply } = await setup()
    await writeFile(join(remote, 'readme'), 'remote')
    const review = await scan({ direction: 'download' })
    await writeFile(join(local, 'readme'), 'created later')
    expect((await apply(review.id, [0])).failed).toHaveLength(1)
    expect(await readFile(join(local, 'readme'), 'utf8')).toBe('created later')
    const skip = await scan({ direction: 'download' })
    await expect(apply(skip.id, [0], true)).rejects.toThrow()
    await unlink(join(local, 'readme'))
    const fresh = await scan({ direction: 'download' })
    expect((await apply(fresh.id, [0])).failed).toEqual([])
    expect(await readFile(join(local, 'readme'), 'utf8')).toBe('remote')
  })

  it.skipIf(process.platform === 'win32')('does not follow links, including swapped parents and remote root components', async () => {
    const { local, remote, sftp, folders, grant, scan, apply } = await setup()
    const outside = await temporary()
    await mkdir(join(outside, 'real'))
    await symlink(outside, join(remote, 'linked'))
    await symlink(outside, join(local, 'local-link'))
    await expect(makeDirectoryPair(folders, sftp, grant, '/linked/real', scope)).rejects.toThrow()
    await mkdir(join(local, 'folder'))
    await mkdir(join(remote, 'folder'))
    await writeFile(join(local, 'folder', 'doc'), 'value')
    const review = await scan()
    expect(review.rows.filter(row => row.path.includes('link')).every(row => row.action === 'skip')).toBe(true)
    await rename(join(remote, 'folder'), join(remote, 'backup'))
    await symlink(outside, join(remote, 'folder'))
    expect((await apply(review.id, [review.rows.findIndex(row => row.path === 'folder/doc')])).failed).toHaveLength(1)
    expect(await readdir(outside)).toEqual(['real'])
  })

  it('discards cancelled scans and stale grants, and closes remote directory handles on invalid names', async () => {
    const { sftp, folders, scan, apply, plans, local } = await setup()
    await writeFile(join(local, 'doc'), 'never sent')
    const pending = scan()
    plans.cancel(sftp, 'scan')
    await expect(pending).rejects.toThrow(/取消/)
    const review = await scan()
    await folders.choose(sftp, await temporary())
    await expect(apply(review.id, [0])).rejects.toThrow()
    const other = await setup()
    const close = vi.spyOn(other.sftp, 'close')
    other.sftp.readdir = vi.fn((_handle, cb) => cb(null, [{ filename: '../outside' }]))
    await expect(other.scan()).rejects.toThrow(/无效/)
    expect(close).toHaveBeenCalledOnce()
  })
})
