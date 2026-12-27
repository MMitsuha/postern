import { posix } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { registerSftp } from '../electron/sftp-ipc'
import { cancelRemoteWrites } from '../electron/sftp-remote'
import type { SSHService } from '../electron/ssh'
import { Transfers } from '../electron/transfers'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: {} }))

const directory = 0o40700, file = 0o100600
const bin = '/work/sub/.postern-trash'

function fixture() {
  const modes = new Map([
    ['/', directory], ['/selected', file], ['/work', directory], ['/work/sub', directory],
    ['/work/sub/doc', file], ['/work/sub/.postern-trash.old', file], [bin, directory], [bin + '/batch', directory]
  ])
  const names = (path: string) => [...modes.keys()].filter(name => name !== '/' && posix.dirname(name) === path)
    .map(name => posix.basename(name))
  const mutations: string[] = []
  const sftp = {
    realpath: (path, callback) => callback(null, path.replace('/shortcut', bin)),
    lstat: (path, callback) => {
      const mode = modes.get(path)
      if (!mode) return callback({ code: 2 })
      callback(null, { mode, uid: 1000, isDirectory: () => mode === directory })
    },
    readdir: (path, callback) => callback(null, names(path).map(filename => ({ filename }))),
    rmdir: (path, callback) => {
      if (modes.get(path) !== directory || names(path).length) return callback(new Error('目录非空'))
      mutations.push(path)
      modes.delete(path)
      callback()
    },
    unlink: (path, callback) => {
      if (modes.get(path) === directory) return callback(new Error('目录'))
      mutations.push(path)
      modes.delete(path)
      callback()
    }
  } satisfies Record<string, (...args: any[]) => void>
  const getSftp = vi.fn(async () => sftp)
  const ssh = { getSftp, listFiles: async (_session: string, path: string) => names(path).map(name => ({ name })) }
  const handlers = new Map<string, (input: unknown) => unknown>()
  registerSftp((name, schema, action) => handlers.set(name, input => action(schema.parse(input))),
    () => ({} as BrowserWindow), ssh as unknown as SSHService, new Transfers(() => {}))
  async function invoke(operation: string, data: object) {
    return await handlers.get('sftp:' + operation)!({ sessionId: 's', ...data })
  }
  return { invoke, mutations, modes, sftp, getSftp }
}

it('hides the reserved directory from ordinary listings while preserving similar names', async () => {
  const { invoke, modes } = fixture()
  modes.set('/.POSTERN-TRASH', directory)
  expect(await invoke('list', { path: '/' })).toEqual([{ name: 'selected' }, { name: 'work' }])
  expect(await invoke('list', { path: '/work/sub' })).toEqual([{ name: 'doc' }, { name: '.postern-trash.old' }])
  await expect(invoke('list', { path: '/shortcut' })).rejects.toThrow('回收站')
  await expect(invoke('read-text', { path: '/shortcut/batch/file' })).rejects.toThrow('回收站')
})

it('allows regular directories on servers without REALPATH while refusing unresolved aliases', async () => {
  const { invoke, sftp, modes } = fixture()
  sftp.realpath = (_path, done) => done({ code: 8 })
  modes.set('/shortcut', 0o120777)
  expect(await invoke('list', { path: '/work' })).toEqual([{ name: 'sub' }])
  await expect(invoke('list', { path: '/shortcut' })).rejects.toThrow('符号链接')
})

it('blocks direct reserved paths before requesting a transfer, preview, ordinary operation or directory pair', async () => {
  const { invoke, getSftp } = fixture()
  for (const path of ['/.postern-trash', '/.POSTERN-TRASH/batch', bin + '/batch/item', '/a//.postern-trash/../x']) {
    for (const name of ['list', 'read-text', 'file-history', 'mkdir', 'upload']) {
      await expect(invoke(name, { path })).rejects.toThrow('回收站')
    }
    await expect(invoke('read-chunk', { path, offset: 0 })).rejects.toThrow('回收站')
    await expect(invoke('chmod', { path, mode: 0o600 })).rejects.toThrow('回收站')
    await expect(invoke('rename', { from: path, to: '/doc' })).rejects.toThrow('回收站')
    await expect(invoke('rename', { from: '/doc', to: path })).rejects.toThrow('回收站')
    await expect(invoke('remove', { paths: ['/selected', path] })).rejects.toThrow('回收站')
    await expect(invoke('download', { paths: [path] })).rejects.toThrow('回收站')
    await expect(invoke('copy', { paths: [path], path: '/dest', targetSessionId: 'b' })).rejects.toThrow('回收站')
    await expect(invoke('copy', { paths: ['/doc'], path, targetSessionId: 'b' })).rejects.toThrow('回收站')
    await expect(invoke('pair', { remote: path, local: { rootId: 'a', path: '' } })).rejects.toThrow()
  }
  expect(getSftp).not.toHaveBeenCalled()
})

it('rejects an entire permanent deletion selection if any descendant still contains trash', async () => {
  const { invoke, mutations, modes } = fixture()
  modes.set(bin + '/batch/file', file)
  await expect(invoke('remove', { paths: ['/selected', '/work'] })).rejects.toThrow('回收站')
  expect(modes.has('/selected')).toBe(true)
  expect(modes.has(bin + '/batch/file')).toBe(true)
  expect(mutations).toEqual([])
  await expect(invoke('remove', { paths: ['/'] })).rejects.toThrow('根目录')
  await expect(invoke('remove', { paths: ['/work/../selected'] })).rejects.toThrow()
  expect(mutations).toEqual([])
})

it('allows normal permanent removal when only an empty private container remains after restores', async () => {
  const { invoke, mutations, modes } = fixture()
  modes.delete(bin + '/batch')
  expect(await invoke('remove', { paths: ['/work'] })).toBe(4)
  expect(mutations).toEqual([bin, '/work/sub/doc', '/work/sub/.postern-trash.old', '/work/sub', '/work'])
  expect(modes.has('/selected')).toBe(true)
})

it('only clears abandoned empty private batches, never unknown entries or recovered data', async () => {
  const { invoke, mutations, modes } = fixture()
  const abandoned = bin + '/1798000000000-ee1d27fd-1802-40df-9a1b-f2a0c25815a5'
  modes.set(abandoned, directory)
  await expect(invoke('remove', { paths: ['/work'] })).rejects.toThrow('回收站')
  modes.delete(bin + '/batch')
  modes.set(abandoned + '/real-file', file)
  await expect(invoke('remove', { paths: ['/work'] })).rejects.toThrow('回收站')
  expect(mutations).toEqual([])
  modes.delete(abandoned + '/real-file')
  await invoke('remove', { paths: ['/work'] })
  expect(mutations.slice(0, 2)).toEqual([abandoned, bin])
})

it('does not sweep up a new trash batch created after the deletion review', async () => {
  const { invoke, modes, sftp, mutations } = fixture()
  modes.delete(bin + '/batch')
  const rmdir = sftp.rmdir
  sftp.rmdir = (path, done) => {
    modes.set(bin + '/new-batch', directory)
    rmdir(path, done)
  }
  await expect(invoke('remove', { paths: ['/work'] })).rejects.toThrow('目录非空')
  expect(modes.has(bin + '/new-batch')).toBe(true)
  expect(mutations).toEqual([])
})

it('stops before deletion if the app locked while checking the parent', async () => {
  const { invoke, sftp, mutations } = fixture()
  const lstat = sftp.lstat
  sftp.lstat = (path, done) => {
    if (path === '/selected') cancelRemoteWrites()
    lstat(path, done)
  }
  await expect(invoke('remove', { paths: ['/selected'] })).rejects.toThrow('锁定')
  expect(mutations).toEqual([])
})
