import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, createReadStream, createWriteStream, lstat, rename, unlink, type Stats } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename as move, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import type { SFTPWrapper } from 'ssh2'
import type { SSHService } from '../electron/ssh'
import { registerSftp } from '../electron/sftp-ipc'
import { cancelRemoteSearches, registerRemoteSearch } from '../electron/remote-search'
import { cancelRemoteWrites } from '../electron/sftp-remote'
import { FileHistory } from '../electron/file-history'
import { Transfers } from '../electron/transfers'
import type { RemoteText } from '../src/shared/api'
import type { RemoteSearchResult } from '../src/shared/remote-search'
import type { FileHistoryState } from '../src/shared/file-history'

vi.mock('electron', () => ({ app: { getPath: vi.fn() }, dialog: {} }))

let root: string
const key = Buffer.alloc(32, 9)
const scope = 'host A'
const path = '/private.conf'
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'postern-file-versions-'))
  vi.mocked(app.getPath).mockReturnValue(root)
})
afterEach(async () => { cancelRemoteSearches(); await rm(root, { recursive: true, force: true }) })

describe('encrypted local versions', () => {
  it('is opt-in per identity and path, survives reopening and never stores the path or content in plaintext', async () => {
    const history = new FileHistory(root, key)
    history.capture(scope, path, 'ignored')
    expect(await readdir(root)).toEqual([])
    history.setEnabled(scope, path, true)
    history.capture(scope, '/other', 'ignored')
    history.capture('host B', path, 'ignored')
    history.capture(scope, path, '秘密 text')
    const otherWindow = new FileHistory(root, key)
    expect(otherWindow.list(scope, path).versions).toHaveLength(1)
    const [version] = otherWindow.list(scope, path).versions
    expect(version.bytes).toBe(Buffer.byteLength('秘密 text'))
    expect(version).not.toHaveProperty('text')
    expect(otherWindow.read(scope, path, version.id)).toEqual('秘密 text')
    expect(() => history.read(scope, '/other', version.id)).toThrow()
    expect(() => history.read('host B', path, version.id)).toThrow()
    expect(() => new FileHistory(root, Buffer.alloc(32, 1)).read(scope, path, version.id)).toThrow()
    for (const name of await readdir(root)) {
      const bytes = await readFile(join(root, name), 'utf8')
      expect(bytes).not.toContain('秘密 text')
      expect(bytes).not.toContain(path)
    }
    history.setEnabled(scope, path, false)
    history.capture(scope, path, 'ignored again')
    expect(otherWindow.list(scope, path)).toMatchObject({ enabled: false, versions: [version] })
    history.clear(scope, path)
    expect(otherWindow.list(scope, path)).toEqual({ enabled: false, versions: [] })
    expect(() => otherWindow.read(scope, path, version.id)).toThrow()
  })

  it('prunes old versions, keeps newest first and clears only the selected file', () => {
    const store = new FileHistory(root, key)
    store.setEnabled(scope, path, true)
    store.setEnabled(scope, '/b', true)
    store.capture(scope, '/b', 'other')
    for (let i = 0; i < 14; i++) store.capture(scope, path, 'version ' + i)
    const versions = store.list(scope, path).versions
    expect(versions).toHaveLength(10)
    expect(store.read(scope, path, versions[0].id)).toBe('version 13')
    expect(store.read(scope, path, versions[9].id)).toBe('version 4')
    expect(store.clear(scope, path)).toEqual({ enabled: true, versions: [] })
    expect(store.list(scope, '/b').versions).toHaveLength(1)
  })

  it('keeps ordinary edits working without a key but refuses to enable unencrypted history', async () => {
    const store = new FileHistory(root)
    store.capture(scope, path, 'do not store')
    expect(() => store.setEnabled(scope, path, true)).toThrow(/密钥/)
    expect(await readdir(root)).toHaveLength(0)
  })

  it('enforces the shared content budget, deleting evicted ciphertext and preserving each opt-in', async () => {
    const store = new FileHistory(root, key)
    const full = 'x'.repeat(1024 ** 2)
    for (let i = 0; i < 4; i++) {
      const path = '/doc-' + i
      store.setEnabled(scope, path, true)
      for (let j = 0; j < 9; j++) store.capture(scope, path, full)
    }
    expect(store.list(scope, '/doc-0').versions).toHaveLength(5)
    expect(store.list(scope, '/doc-0').enabled).toBe(true)
    expect(store.list(scope, '/doc-3').versions).toHaveLength(9)
    expect(await readdir(root)).toHaveLength(33)
  })
})

function ipc() {
  const local = (path: string) => join(root, path)
  const sftp = {
    realpath: (p: string, cb: (error: null, path: string) => void) => cb(null, p),
    lstat: (p: string, callback: (error: NodeJS.ErrnoException | null, info: Stats) => void) => lstat(local(p), callback),
    chmod: (p: string, mode: number, callback: Parameters<typeof chmod>[2]) => chmod(local(p), mode, callback),
    createReadStream: (p: string) => createReadStream(local(p)),
    createWriteStream: (p: string, options: Parameters<typeof createWriteStream>[1]) => createWriteStream(local(p), options),
    rename: (from: string, to: string, callback: Parameters<typeof rename>[2]) => rename(local(from), local(to), callback),
    unlink: (p: string, callback: Parameters<typeof unlink>[1]) => unlink(local(p), callback)
  }
  const host = { id: 'saved', username: 'tester', identityId: 'identity' }
  const ssh = { getSftp: async () => sftp, describe: () => host, transferScope: () => 'fixture/verified-key' } as unknown as SSHService
  const callbacks = new Map<string, (input: unknown) => unknown>()
  registerSftp((name, schema, handler) => callbacks.set(name, input => handler(schema.parse(input))),
    () => ({} as BrowserWindow), ssh, new Transfers(() => {}), key)
  registerRemoteSearch((name, schema, handler) => callbacks.set(name, input => handler(schema.parse(input))), ssh)
  async function invoke<T>(name: string, args = {}) {
    return await callbacks.get('sftp:' + name)!({ sessionId: 'ssh', ...(name !== 'cancel-search' && { path }), ...args }) as T
  }
  return { invoke, host, local, sftp, ssh }
}

async function reviewedFile() {
  const fixture = ipc()
  const { invoke, local, sftp } = fixture
  await mkdir(local('/work'))
  const path = '/work/doc', original = 'word word\r\n'
  await writeFile(local(path), original)
  await writeFile(local('/work/unreviewed'), original)
  let listed = false
  Object.assign(sftp, {
    opendir: (_path: string, cb: (error: null, handle: Buffer) => void) => { listed = false; cb(null, Buffer.from('work')) },
    readdir: (_handle: Buffer, cb: (error: null | { code: number }, rows?: { filename: string }[]) => void) => {
      if (listed) return cb({ code: 1 })
      listed = true
      cb(null, [{ filename: 'doc' }, { filename: 'unreviewed' }])
    },
    close: (_handle: Buffer, cb: () => void) => cb()
  })
  const query = { searchId: 'review', path: '/work', filename: 'doc', extension: '', content: 'word' }
  const result = await invoke<RemoteSearchResult>('search-directory', query)
  const revision = result.files[0].revision!
  const edit = { path, revision, searchId: query.searchId, directory: '/work', replacement: '$&' }
  await invoke('set-file-history', { path, enabled: true })
  return { ...fixture, edit, query, original }
}

it('requires the specific search, directory, channel, file and revision for a literal batch replacement', async () => {
  const { invoke, edit, original, local } = await reviewedFile()
  for (const change of [{ sessionId: 'other' }, { searchId: 'different' }, { directory: '/' }, { path: '/work/unreviewed' },
    { revision: 'b'.repeat(64) }, { path: '/work/../work/doc' }, { text: 'unapproved' }]) {
    await expect(invoke('save-search-file', { ...edit, ...change })).rejects.toThrow()
  }
  expect(await readFile(local(edit.path), 'utf8')).toBe(original)
  await invoke('save-search-file', edit)
  expect(await readFile(local(edit.path), 'utf8')).toBe('$& $&\r\n')
  const { versions } = await invoke<FileHistoryState>('file-history', { path: edit.path })
  expect(versions).toHaveLength(1)
  expect(await invoke('read-file-version', { path: edit.path, id: versions[0].id })).toBe(original)
})

it.each(['cancel', 'lock', 'channel', 'new search', 'symlink', 'remote edit'])('revalidates batch approval at publication after %s', async reason => {
  const { invoke, local, ssh, sftp, edit, original, query } = await reviewedFile()
  const applyMode = sftp.chmod
  sftp.chmod = (p, mode, callback) => {
    void (async () => {
      if (reason === 'lock') cancelRemoteSearches()
      if (reason === 'cancel') await invoke('cancel-search', { searchId: edit.searchId })
      if (reason === 'new search') await invoke('search-directory', query)
      if (reason === 'channel') {
        const next = { ...sftp }
        ssh.getSftp = async () => next as unknown as SFTPWrapper
      }
      if (reason === 'remote edit') await writeFile(local(edit.path), 'external')
      if (reason === 'symlink') {
        await move(local('/work'), local('/original'))
        await symlink('original', local('/work'))
      }
    })().then(() => applyMode(p, mode, callback), callback)
  }
  await expect(invoke('save-search-file', edit)).rejects.toThrow(/连接|锁定|取消|重新搜索|符号链接|已被修改/)
  expect(await readFile(local(edit.path), 'utf8')).toBe(reason === 'remote edit' ? 'external' : original)
  expect((await invoke<FileHistoryState>('file-history', { path: edit.path })).versions).toHaveLength(0)
})

it('expires a review when the write generation advances even if the channel and revision stay unchanged', async () => {
  const { invoke, edit, original, local } = await reviewedFile()
  cancelRemoteWrites()
  await expect(invoke('save-search-file', edit)).rejects.toThrow(/锁定|重新搜索/)
  expect(await readFile(local(edit.path), 'utf8')).toBe(original)
})

it('rejects a save begun just before lock even if the channel resolves after unlock', async () => {
  const { invoke, local } = ipc()
  await writeFile(local(path), 'one')
  const file = await invoke<RemoteText>('read-text')
  const stale = invoke('save-text', { file: { ...file, text: 'stale' } })
  cancelRemoteWrites()
  await expect(stale).rejects.toThrow(/锁定/)
  await invoke('save-text', { file: { ...file, text: 'fresh' } })
  expect(await readFile(local(path), 'utf8')).toBe('fresh')
})

it('serializes saves across host aliases on the same verified route, without blocking a different path', async () => {
  const { invoke, local, sftp, host, ssh } = ipc()
  await writeFile(local(path), 'one')
  await writeFile(local('/independent'), 'one')
  const file = await invoke<RemoteText>('read-text')
  const alias = { ...sftp }
  const other = { ...host, id: 'alias', identityId: 'different-key' }
  ssh.getSftp = async id => (id === 'second' ? alias : sftp) as unknown as SFTPWrapper
  ssh.describe = id => (id === 'second' ? other : host) as ReturnType<SSHService['describe']>
  await invoke('set-file-history', { enabled: true })
  let publish!: () => void
  const renameFile = sftp.rename
  const publishing = new Promise<void>(ready => {
    sftp.rename = (from, to, cb) => {
      if (to !== path) return renameFile(from, to, cb)
      publish = () => renameFile(from, to, cb)
      ready()
    }
  })
  const first = invoke('save-text', { file: { ...file, text: 'winner' } })
  await publishing
  const second = invoke('save-text', { sessionId: 'second', file: { ...file, text: 'loser' } })
  const results = Promise.allSettled([first, second])
  try {
    await invoke('save-text', { path: '/independent', file: { ...file, text: 'separate' } })
    expect(await readFile(local('/independent'), 'utf8')).toBe('separate')
  } finally { publish() }
  const [winner, loser] = await results
  expect(winner.status).toBe('fulfilled')
  expect(loser).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(/已被修改/) }) })
  expect(await readFile(local(path), 'utf8')).toBe('winner')
  expect((await invoke<FileHistoryState>('file-history')).versions).toHaveLength(1)
})

it.each(['channel', 'lock'])('does not publish a staged ordinary save after %s changes', async reason => {
  const { invoke, local, sftp, ssh } = ipc()
  await writeFile(local(path), 'original')
  const file = await invoke<RemoteText>('read-text')
  await invoke('set-file-history', { enabled: true })
  const applyMode = sftp.chmod
  sftp.chmod = (p, mode, callback) => {
    if (reason === 'lock') cancelRemoteSearches()
    else ssh.getSftp = async () => ({ ...sftp }) as unknown as SFTPWrapper
    applyMode(p, mode, callback)
  }
  await expect(invoke('save-text', { file: { ...file, text: 'changed' } })).rejects.toThrow(/连接|锁定|取消/)
  expect(await readFile(local(path), 'utf8')).toBe('original')
  expect((await readdir(root)).filter(name => name.startsWith('.postern-'))).toEqual([])
  expect((await invoke<FileHistoryState>('file-history')).versions).toHaveLength(0)
})

it.each([{ temporary: true }, { team: { kind: 'shared' } }, { sharedCredential: true }])(
  'refuses to enable orphaned local history for an unsaved or shared connection %o', async metadata => {
    const { invoke, host, local } = ipc()
    Object.assign(host, metadata)
    await expect(invoke('set-file-history', { enabled: true })).rejects.toThrow(/已保存|个人/)
    await writeFile(local(path), 'original')
    const file = await invoke<RemoteText>('read-text')
    await invoke('save-text', { file: { ...file, text: 'changed' } })
    expect(await readFile(local(path), 'utf8')).toBe('changed')
    expect(await readdir(root)).toEqual(['private.conf'])
  }
)

it('uses the shared save IPC, snapshots the verified preimage, and rejects stale restoration before replacement', async () => {
  const { invoke, host, local } = ipc()
  await writeFile(local(path), 'one')
  const one = await invoke<RemoteText>('read-text')
  await invoke('set-file-history', { enabled: true })
  await invoke('save-text', { file: one })
  expect((await invoke<FileHistoryState>('file-history')).versions).toHaveLength(0)
  const two = await invoke<RemoteText>('save-text', { file: { ...one, text: 'two' } })
  const { versions } = await invoke<FileHistoryState>('file-history')
  expect(versions).toHaveLength(1)
  const id = versions[0].id
  const draft = await invoke<string>('read-file-version', { id })
  expect(draft).toBe('one')
  expect(await readFile(local(path), 'utf8')).toBe('two')
  host.identityId = 'changed'
  await expect(invoke('read-file-version', { id })).rejects.toThrow()
  expect((await invoke<FileHistoryState>('file-history')).enabled).toBe(false)
  host.identityId = 'identity'
  await writeFile(local(path), 'new remote')
  await expect(invoke('save-text', { file: { ...two, text: draft } })).rejects.toThrow(/已被修改/)
  expect(await readFile(local(path), 'utf8')).toBe('new remote')
  expect((await invoke<FileHistoryState>('file-history')).versions).toEqual(versions)
})

it('leaves the remote file untouched if local history cannot be recorded', async () => {
  const { invoke, local } = ipc()
  await writeFile(local(path), 'original')
  const file = await invoke<RemoteText>('read-text')
  await invoke('set-file-history', { enabled: true })
  const capture = vi.spyOn(FileHistory.prototype, 'capture').mockImplementation(() => { throw new Error('disk full') })
  try {
    await expect(invoke('save-text', { file: { ...file, text: 'new' } })).rejects.toThrow()
    expect(await readFile(local(path), 'utf8')).toBe('original')
    expect((await readdir(root)).filter(name => name.startsWith('.postern-'))).toEqual([])
  } finally { capture.mockRestore() }
})

it('does not publish history for a stale replacement detected on the final check', async () => {
  const { invoke, local, sftp } = ipc()
  await writeFile(local(path), 'original')
  const file = await invoke<RemoteText>('read-text')
  await invoke('set-file-history', { enabled: true })
  const applyMode = sftp.chmod
  sftp.chmod = (p, mode, callback) => {
    void writeFile(local(path), 'changed while uploading').then(() => applyMode(p, mode, callback))
  }
  await expect(invoke('save-text', { file: { ...file, text: 'new' } })).rejects.toThrow(/已被修改/)
  expect(await readFile(local(path), 'utf8')).toBe('changed while uploading')
  expect((await invoke<FileHistoryState>('file-history')).versions).toHaveLength(0)
})
