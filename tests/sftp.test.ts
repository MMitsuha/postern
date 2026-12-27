import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { LocalFolders, localChild } from '../electron/sftp-local'
import { chmod as changeMode, maxTextBytes, readRemoteText, saveRemoteText } from '../electron/sftp-remote'
import { transferFiles } from '../electron/sftp-transfer'
import { TransferIndex } from '../electron/transfer-index'
import { UploadCache } from '../electron/upload-resume'
import { Transfers } from '../electron/transfers'
import type { TransferEvent } from '../src/shared/api'

const roots: string[] = []
async function directory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'postern-sftp-')))
  roots.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function remote() {
  const root = await directory()
  const local = (path: string) => join(root, path)
  function finish<T>(work: Promise<T>, callback: (error: Error | undefined, value?: T) => void) {
    void work.then(value => callback(undefined, value), error => callback(error.code === 'ENOENT' ? { ...error, code: 2 } : error))
  }
  const sftp = {
    realpath: (path, cb) => finish(realpath(local(path)), cb),
    lstat: (path, cb) => finish(lstat(local(path)).then(info => ({ ...info, mtime: info.mtimeMs,
      isFile: () => info.isFile(), isDirectory: () => info.isDirectory() })), cb),
    mkdir: (path, _attrs, cb) => finish(mkdir(local(path)), cb),
    readdir: (path, cb) => finish(readdir(local(path)).then(files => files.map(filename => ({ filename }))), cb),
    createReadStream: path => createReadStream(local(path)),
    createWriteStream: (path, options) => createWriteStream(local(path), options),
    chmod: (path, mode, cb) => finish(chmod(local(path), mode), cb),
    rename: (from, to, cb) => finish(rename(local(from), local(to)), cb),
    unlink: (path, cb) => finish(unlink(local(path)), cb)
  } satisfies Record<string, (...args: any[]) => unknown>
  return { sftp: sftp as unknown as SFTPWrapper, local }
}

describe('resuming uploads',()=>{
  it.each([false,true])('checks remote bytes on retry, modified=%s',async changed=>{
    const files=await remote(),dir=await directory()
    const source=join(dir,'large'), data=Buffer.alloc(1024*1024,7)
    await writeFile(source,data)
    const index=join(dir,'resume-index'),key=Buffer.alloc(32,5)
    const cache=new UploadCache(new TransferIndex(index,key))
    const abort=new AbortController()
    await expect(cache.upload('test',files.sftp,source,'/doc','/doc',{total:data.length,signal:abort.signal,
      onProgress:n=>{if(n>=256*1024)abort.abort('disconnected')}})).rejects.toThrow()
    const parts=await readdir(files.local('/'))
    expect(parts).toHaveLength(1)
    const part=files.local('/'+parts[0]),size=(await lstat(part)).size
    expect(size).toBeGreaterThan(0)
    if(changed)await writeFile(part,Buffer.alloc(size,2))
    const progress:number[]=[]
    const restarted=new UploadCache(new TransferIndex(index,key))
    await restarted.upload('test',files.sftp,source,'/doc','/doc',{total:data.length,onProgress:n=>progress.push(n)})
    expect(new TransferIndex(index,key).list()).toHaveLength(0)
    expect(progress[0]).toBe(changed?0:size)
    expect((await readFile(files.local('/doc'))).equals(data)).toBe(true)
  })
})

describe('recursive SFTP', () => {
  it('never reads nested remote trash while downloading or copying a folder to another host', async () => {
    const source = await remote(), target = await remote(), dir = await directory()
    const transfers = new Transfers(() => {})
    for (const hidden of ['.postern-trash', '.POSTERN-TRASH']) {
      const parent = hidden === '.postern-trash' ? '/docs' : '/docs/sub'
      await mkdir(source.local(parent + '/' + hidden + '/batch'), { recursive: true })
      await writeFile(source.local(parent + '/' + hidden + '/batch/secret'), 'private')
    }
    await writeFile(source.local('/docs/sub/.postern-trash.previous'), 'regular')
    const listing = vi.spyOn(source.sftp, 'readdir')
    const reads = vi.spyOn(source.sftp, 'createReadStream')
    const copy = { direction: 'copy', from: source.sftp, to: target.sftp, targetSessionId: 'other' } as const
    const download = { direction: 'download', from: source.sftp, to: null } as const
    expect((await transferFiles(transfers, 's', copy, ['/docs'], '/')).failed).toEqual([])
    expect((await transferFiles(transfers, 's', download, ['/docs'], dir)).failed).toEqual([])
    for (const root of [target.local('/docs'), join(dir, 'docs')]) {
      expect(await readdir(root)).toEqual(['sub'])
      expect(await readdir(join(root, 'sub'))).toEqual(['.postern-trash.previous'])
      expect(await readFile(join(root, 'sub', '.postern-trash.previous'), 'utf8')).toBe('regular')
    }
    expect(listing.mock.calls.map(call => call[0])).toEqual(['/docs', '/docs/sub', '/docs', '/docs/sub'])
    expect(reads.mock.calls.map(call => call[0])).toEqual(['/docs/sub/.postern-trash.previous', '/docs/sub/.postern-trash.previous'])
    for (const path of ['/.postern-trash', '/docs/.postern-trash/batch/secret', '/docs/sub/.POSTERN-TRASH/']) {
      await expect(transferFiles(transfers, 's', copy, [path], '/')).rejects.toThrow('回收站')
      await expect(transferFiles(transfers, 's', download, [path], dir)).rejects.toThrow('回收站')
    }
    await expect(transferFiles(transfers, 's', copy, ['/docs'], '/.postern-trash/batch')).rejects.toThrow('回收站')
  })
  it('protects the reserved remote upload destination even when a local tree contains the same name', async () => {
    const { sftp, local } = await remote(), dir = await directory()
    const transfers = new Transfers(() => {})
    const route = { direction: 'upload', from: null, to: sftp } as const
    const tree = join(dir, 'docs'), bin = join(tree, '.postern-trash')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'private'), 'incoming')
    await writeFile(join(tree, 'active'), 'ordinary')
    await mkdir(local('/docs/.postern-trash'), { recursive: true })
    await writeFile(local('/docs/.postern-trash/private'), 'original')
    await expect(transferFiles(transfers, 's', route, [bin], '/docs')).rejects.toThrow('回收站')
    await expect(transferFiles(transfers, 's', route, [tree], '/docs/.postern-trash')).rejects.toThrow('回收站')
    expect((await transferFiles(transfers, 's', route, [tree], '/', 'overwrite')).failed).toEqual([])
    expect(await readFile(local('/docs/.postern-trash/private'), 'utf8')).toBe('original')
    expect(await readFile(local('/docs/active'), 'utf8')).toBe('ordinary')
  })
  it.skipIf(process.platform === 'win32')('blocks a typed source below a symlink to a remote trash folder', async () => {
    const { sftp, local } = await remote(), dir = await directory()
    await mkdir(local('/.postern-trash'))
    await writeFile(local('/.postern-trash/hidden'), 'retained')
    await symlink(local('/.postern-trash'), local('/shortcut'))
    const route = { direction: 'download', from: sftp, to: null } as const
    const result = await transferFiles(new Transfers(() => {}), 's', route, ['/shortcut/hidden'], dir)
    expect(result.failed[0].error).toContain('回收站')
    expect(await readdir(dir)).toEqual([])
  })
  it('renames a conflicting save-dialog target using the chosen basename only', async () => {
    const dir = await directory(), { sftp, local } = await remote()
    const target = join(dir, 'report.txt')
    await writeFile(target, 'original')
    await writeFile(local('/server-name.bin'), 'new')
    const route = { direction: 'download', from: sftp, to: null } as const
    const result = await transferFiles(new Transfers(() => {}), 's', route, ['/server-name.bin'], target, 'rename', true)
    expect(result.names).toEqual(['report (2).txt'])
    expect(await readFile(target, 'utf8')).toBe('original')
    expect(await readFile(join(dir, 'report (2).txt'), 'utf8')).toBe('new')
  })
  it('cancels a paused stream without publishing partial data or leaving temporary files', async () => {
    const dir = await directory(), { sftp, local } = await remote()
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => {
      events.push(event)
      if (event.state === 'progress' && event.transferred > 0) transfers.pause(event.id, true)
    })
    await writeFile(local('/large'), Buffer.alloc(256 * 1024))
    await writeFile(join(dir, 'large'), 'original')
    const job = transferFiles(transfers, 's', { direction: 'download', from: sftp, to: null }, ['/large'], dir, 'overwrite')
    await vi.waitFor(() => expect(events.at(-1)?.state).toBe('paused'))
    transfers.cancel(events[0].id)
    expect((await job).cancelled).toBe(true)
    expect(events.at(-1)?.state).toBe('cancelled')
    expect(await readdir(dir)).toEqual(['large'])
    expect(await readFile(join(dir, 'large'), 'utf8')).toBe('original')
  })
  it('uploads a tree once, streams it to another connection and downloads it with empty folders intact', async () => {
    const source = await directory(), target = await directory(), a = await remote(), b = await remote()
    const events: TransferEvent[] = []
    const transfers = new Transfers(event => events.push(event))
    await mkdir(join(source, 'docs', 'empty'), { recursive: true })
    await writeFile(join(source, 'docs', 'notes'), 'sample')
    await writeFile(join(source, 'docs', 'blank'), '')
    const uploaded = await transferFiles(transfers, 'a', { direction: 'upload', from: null, to: a.sftp }, [join(source, 'docs')], '/')
    expect(uploaded).toMatchObject({ names: ['docs'], failed: [] })
    expect(events.at(-1)).toMatchObject({ direction: 'upload', state: 'done', total: 6, transferred: 6 })
    const copied = await transferFiles(transfers, 'a', { direction: 'copy', from: a.sftp, to: b.sftp, targetSessionId: 'b' }, ['/docs'], '/')
    expect(copied.failed).toEqual([])
    const downloaded = await transferFiles(transfers, 'b', { direction: 'download', from: b.sftp, to: null }, ['/docs'], target)
    expect(downloaded.failed).toEqual([])
    expect(await readFile(join(target, 'docs', 'notes'), 'utf8')).toBe('sample')
    expect(await readFile(join(target, 'docs', 'blank'), 'utf8')).toBe('')
    expect(await readdir(join(target, 'docs', 'empty'))).toEqual([])
  })
  it('honors skip, rename and staged replacement for files on either side', async () => {
    const dir = await directory(), { local, sftp } = await remote()
    const transfers = new Transfers(() => {})
    const path = join(dir, 'one.txt')
    await writeFile(path, 'local')
    await writeFile(local('/one.txt'), 'remote')
    const upload = { direction: 'upload', from: null, to: sftp } as const
    const download = { direction: 'download', from: sftp, to: null } as const
    expect(await transferFiles(transfers, 'a', upload, [path], '/')).toMatchObject({ skipped: 1, names: [] })
    expect(await transferFiles(transfers, 'a', download, ['/one.txt'], dir)).toMatchObject({ skipped: 1, names: [] })
    expect(await transferFiles(transfers, 'a', upload, [path], '/', 'rename')).toMatchObject({ names: ['one (2).txt'] })
    expect(await transferFiles(transfers, 'a', download, ['/one.txt'], dir, 'rename')).toMatchObject({ names: ['one (2).txt'] })
    expect(await readFile(join(dir, 'one (2).txt'), 'utf8')).toBe('remote')
    expect(await readFile(local('/one (2).txt'), 'utf8')).toBe('local')
    expect((await transferFiles(transfers, 'a', upload, [path], '/', 'overwrite')).failed).toEqual([])
    expect(await readFile(local('/one.txt'), 'utf8')).toBe('local')
    await writeFile(local('/one.txt'), 'changed')
    expect((await transferFiles(transfers, 'a', download, ['/one.txt'], dir, 'overwrite')).failed).toEqual([])
    expect(await readFile(path, 'utf8')).toBe('changed')
  })
  it('rejects directory entries containing path separators', async () => {
    const { sftp, local } = await remote()
    await mkdir(local('/docs'))
    sftp.readdir = vi.fn((_path, done) => done(null, [{ filename: '../outside' }]))
    const result = await transferFiles(new Transfers(() => {}), 's', { direction: 'download', from: sftp, to: null }, ['/docs'], await directory())
    expect(result.failed[0].error).toContain('无效文件名')
  })
  it('confines local grants to one selected directory on one session and invalidates superseded grants', async () => {
    const root = await directory(), { sftp } = await remote(), other = await remote()
    await mkdir(join(root, 'nested'))
    const folders = new LocalFolders()
    const grant = await folders.choose(sftp, root)
    expect(grant.files[0]).toMatchObject({ name: 'nested', isDirectory: true })
    expect(await folders.directory(sftp, { ...grant, path: 'nested' })).toBe(join(root, 'nested'))
    await expect(folders.list(other.sftp, grant)).rejects.toThrow()
    for (const path of ['..', 'nested/..', '/', '../outside', 'nested\\..']) {
      await expect(folders.list(sftp, { ...grant, path })).rejects.toThrow()
      expect(() => localChild(root, path)).toThrow()
    }
    await folders.choose(sftp, await directory())
    await expect(folders.list(sftp, grant)).rejects.toThrow()
  })
  it.skipIf(process.platform === 'win32')('refuses traversal through local and remote symlinks', async () => {
    const root = await directory(), outside = await directory(), { sftp, local } = await remote()
    await symlink(outside, join(root, 'escape'))
    const folders = new LocalFolders(), grant = await folders.choose(sftp, root)
    await expect(folders.list(sftp, { ...grant, path: 'escape' })).rejects.toThrow()
    const transfers = new Transfers(() => {})
    const result = await transferFiles(transfers, 's', { direction: 'upload', from: null, to: sftp }, [root], '/')
    expect(result.failed[0].error).toContain('符号链接')
    await mkdir(local('/escape'))
    await writeFile(local('/escape/payload'), 'test')
    const download = await transferFiles(transfers, 's', { direction: 'download', from: sftp, to: null }, ['/escape'], root, 'overwrite')
    expect(download.failed).toHaveLength(1)
    expect(await readdir(outside)).toEqual([])
    await symlink(local('/escape/payload'), local('/link'))
    await expect(changeMode(sftp, '/link', 0o700)).rejects.toThrow()
    await expect(readRemoteText(sftp, '/link')).rejects.toThrow()
  })
})

describe('remote text and modes', () => {
  it('saves UTF-8 with CRLF and mode preserved; rejects stale revisions of the same byte length', async () => {
    const { sftp, local } = await remote()
    await writeFile(local('/doc'), '初稿\r\n')
    await changeMode(sftp, '/doc', 0o640)
    const file = await readRemoteText(sftp, '/doc')
    expect(file.text).toBe('初稿\r\n')
    const saved = await saveRemoteText(sftp, '/doc', { ...file, text: '改稿\n' })
    expect(await readFile(local('/doc'), 'utf8')).toBe('改稿\r\n')
    if (process.platform !== 'win32') expect((await lstat(local('/doc'))).mode & 0o777).toBe(0o640)
    expect(saved.revision).not.toEqual(file.revision)
    await expect(saveRemoteText(sftp, '/doc', file)).rejects.toThrow('已被修改')
    expect(await readdir(local('/'))).toEqual(['doc'])
  })
  it('preserves the original and removes staged data if rename fails', async () => {
    const { sftp, local } = await remote()
    await writeFile(local('/doc'), 'original')
    const file = await readRemoteText(sftp, '/doc')
    sftp.rename = vi.fn((_from, _to, callback) => callback(new Error('denied')))
    await expect(saveRemoteText(sftp, '/doc', { ...file, text: 'new' })).rejects.toThrow('denied')
    expect(await readFile(local('/doc'), 'utf8')).toBe('original')
    expect(await readdir(local('/'))).toEqual(['doc'])
  })
  it('rejects binary, invalid UTF-8, oversized text, and out-of-range permissions', async () => {
    const { sftp, local } = await remote()
    for (const data of [Buffer.from([0]), Buffer.from([0xff]), Buffer.alloc(maxTextBytes + 1)]) {
      await writeFile(local('/doc'), data)
      await expect(readRemoteText(sftp, '/doc')).rejects.toThrow()
    }
    await expect(changeMode(sftp, '/doc', 0o7777)).rejects.toThrow()
  })
})
