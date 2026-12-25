import { expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionLogs } from '../electron/session-log'
import { utimes } from 'node:fs/promises'
import { archiveFile, searchArchive, pruneArchives, readArchive } from '../electron/archive'
import { ExternalEdits } from '../electron/external-edit'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { nativeSSH, moshParams } from '../electron/native'
import { initialDesktop, shortcutMap } from '../src/shared/desktop'
import { sameConnectionTarget, hostSchema } from '../src/shared/schema'

it.runIf(existsSync('/usr/bin/ssh') && existsSync('/usr/bin/ssh-keygen'))(
  'builds a strict certificate-only OpenSSH profile with a local signed fixture',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'postern cert-'))
    const user = join(dir, 'user'),
      ca = join(dir, 'ca')
    try {
      for (const path of [user, ca]) execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path])
      execFileSync('/usr/bin/ssh-keygen', ['-q', '-s', ca, '-I', 'test', '-n', 'ops', user + '.pub'])
      const raw = Buffer.from((await readFile(ca + '.pub', 'utf8')).split(' ')[1], 'base64')
      const host = hostSchema.parse({
        id: 'fixture',
        name: 'test',
        username: 'ops',
        port: 9922,
        address: '127.0.0.1',
        group: '',
        identityId: '',
        favorite: false,
        note: '',
        transport: 'certificate'
      })
      const paths = [user, user + '-cert.pub']
      const program = await nativeSSH(host, raw, async () => paths.shift()!)
      try {
        const config = execFileSync(program.file, ['-G', ...program.args], { encoding: 'utf8' })
        expect(config).toContain('certificatefile ' + user + '-cert.pub')
        expect(config).toContain('preferredauthentications publickey')
        expect(config).toMatch(/pubkeyacceptedalgorithms [^\n]*ssh-ed25519-cert-v01@openssh.com/)
      } finally {
        program.cleanup?.()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)

it('keeps Mosh session secrets out of process arguments', () => {
  const secret = 'a'.repeat(22)
  const program = moshParams('MOSH CONNECT 60320 ' + secret + '\r\n', '127.0.0.1', 'mosh-client')
  expect(program.args).toEqual(['127.0.0.1', '60320'])
  expect(program.env?.MOSH_KEY).toBe(secret)
  expect(() => moshParams('MOSH CONNECT 0 invalid', '127.0.0.1', 'client')).toThrow()
})
it('prevents duplicate shortcuts and overriding terminal interrupt', () => {
  expect(shortcutMap(initialDesktop, true)['toggle-split']).toBe('Cmd+Shift+D')
  expect(() => shortcutMap({ autoLog: false, shortcuts: { 'new-host': 'Ctrl+Shift+T' } }, false)).toThrow()
  expect(() => shortcutMap({ autoLog: false, shortcuts: { 'new-host': 'Ctrl+C' } }, false)).toThrow()
})
it('will not restore a changed proxy or transport', () => {
  const host = hostSchema.parse({
    id: '1',
    address: 'host',
    username: 'u',
    port: 22,
    identityId: '',
    group: '',
    favorite: false,
    note: '',
    name: 'web'
  })
  expect(
    sameConnectionTarget(host, { ...host, proxy: { kind: 'http', address: 'localhost', port: 80, user: '' } })
  ).toBe(false)
  expect(sameConnectionTarget(host, { ...host, transport: 'mosh' })).toBe(false)
})
it('encrypts auto logs, authenticates search and prunes closed archives by age and capacity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'p4-logs-'))
  try {
    const path = await archiveFile(dir, true),
      logs = new SessionLogs(),
      key = Buffer.alloc(32, 2)
    await logs.start('s', path, 'server', { key, limit: 8 * 1048576, cleanup: () => {} })
    logs.write('s', 'demo-secret')
    logs.write('s', '-text\\n')
    await logs.stop('s')
    expect(await readFile(path, 'utf8')).not.toContain('demo-secret')
    expect((await searchArchive(dir, 'demo-secret-text', key))[0].text).toContain('demo-secret-text')
    expect(await readArchive(dir, path.split(/[\\/]/).at(-1)!, key)).toContain('demo-secret-text')
    await expect(searchArchive(dir, 'demo', Buffer.alloc(32))).rejects.toThrow()
    await utimes(path, 0, 0)
    await pruneArchives(dir, new Set([path]), 1, 1)
    expect(existsSync(path)).toBe(true)
    await pruneArchives(dir, new Set(), 1, 1)
    expect(existsSync(path)).toBe(false)
    const oversized = await archiveFile(dir, true)
    await writeFile(oversized, Buffer.alloc(1100000))
    await pruneArchives(dir, new Set(), 30, 1)
    expect(existsSync(oversized)).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('searches output and the final partial line, ignoring terminal styles', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'postern-test-'))
  try {
    await writeFile(await archiveFile(dir), '# session\n# user\nhello\x1b[32mworld\x1b[0m\nHELLOWORLD')
    expect((await searchArchive(dir, 'helloworld')).map((row) => row.line)).toEqual([3, 4])
    expect((await searchArchive(dir, ''))[0].text).toBe('# user')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('imports only the current external draft and removes it on close', async () => {
  let file = ''
  const editor = new ExternalEdits(async (path) => {
    file = path
    return ''
  })
  const id = await editor.start('one', 'hello')
  expect(file.endsWith('.txt')).toBe(true)
  await writeFile(file, 'updated')
  await expect(editor.read('two', id)).rejects.toThrow()
  expect(await editor.read('one', id)).toBe('updated')
  await editor.close(id)
  await expect(readFile(file)).rejects.toThrow()
})
