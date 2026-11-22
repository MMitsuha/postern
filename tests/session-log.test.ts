import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionLogs } from '../electron/session-log'

const directories: string[] = []
async function directory() { const path = await mkdtemp(join(tmpdir(), 'postern-log-')); directories.push(path); return path }
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

describe('session transcript logging', () => {
  it('writes a header and raw terminal data, then stops cleanly', async () => {
    const root = await directory(), path = join(root, 'session.log'), logs = new SessionLogs()
    expect(await logs.start('session-a', path, 'Demo host — tester@example.com')).toBe(path)
    logs.write('session-a', 'hello\r\n')
    logs.write('session-a', 'world\r\n')
    expect(logs.path('session-a')).toBe(path)
    expect(await logs.stop('session-a')).toBe(path)
    const contents = await readFile(path, 'utf8')
    expect(contents).toContain('# Demo host — tester@example.com')
    expect(contents).toContain('hello\r\nworld\r\n')
    expect(await logs.stop('session-a')).toBeNull()
  })
  it('rejects a second log for one session and reports unreadable destinations', async () => {
    const root = await directory(), logs = new SessionLogs()
    await logs.start('session-a', join(root, 'one.log'), 'header')
    await expect(logs.start('session-a', join(root, 'two.log'), 'header')).rejects.toThrow('已经在记录')
    await logs.stopAll()
    await expect(logs.start('session-b', join(root, 'missing', 'nested.log'), 'header')).rejects.toThrow()
  })
  it('stops every active log', async () => {
    const root = await directory(), logs = new SessionLogs()
    await logs.start('a', join(root, 'a.log'), 'a')
    await logs.start('b', join(root, 'b.log'), 'b')
    await logs.stopAll()
    expect(logs.path('a')).toBeNull(); expect(logs.path('b')).toBeNull()
    expect(await readFile(join(root, 'a.log'), 'utf8')).toContain('# a')
  })
})
