import { it, expect, vi } from 'vitest'
import { writeFile, rename } from 'node:fs/promises'
import { ExternalEdits } from '../electron/external-edit'
import { ShellTracker } from '../src/renderer/shell-tracker'
import { argumentHints, directoryCommand, directoryFromOsc, pathHints, pathRequest } from '../src/shared/shell'
import { echoedCommand } from '../src/shared/commands'
import { createWorkspace } from '../src/shared/defaults'
import { editGroup, inheritHost } from '../src/shared/groups'
import { hostSchema, sameConnectionTarget } from '../src/shared/schema'
import { environment } from '../src/shared/environment'
import { applyHostEdit } from '../src/shared/edit'
import { captureLayout, restoreLayout } from '../src/renderer/session-layout'
import { generateCommand } from '../electron/integrations'

const host = hostSchema.parse({
  id: 'demo',
  address: 'app.test',
  name: 'app',
  port: 22,
  username: 'dev',
  identityId: '',
  group: 'dev/web',
  note: '',
  favorite: false
})

it('tracks prompt boundaries, directory and completion without duplicate notices', () => {
  let now = 100
  const update = vi.fn(),
    t = new ShellTracker(update, () => now)
  t.marker(133, 'A', 2, 1)
  t.marker(133, 'B', 2, 7)
  expect(t.column(2)).toBe(7)
  t.entered()
  t.marker(133, 'C', 3, 0)
  now += 6100
  t.marker(633, 'P;Cwd=/srv/app', 4, 0)
  t.marker(133, 'D;23', 4, 1)
  t.marker(633, 'D;23', 4, 1)
  expect(update.mock.calls.filter(([, done]) => done)).toHaveLength(1)
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ cwd: '/srv/app', exit: 23, running: false, elapsed: 6100 }),
    true
  )
  expect(directoryFromOsc(7, 'file://host/a%20b')).toBe('/a b')
  expect(directoryFromOsc(7, 'file://host/a%0Ab')).toBeUndefined()
})

it('suggests parameters and safely quotes remote file names', () => {
  expect(echoedCommand('user$ ssh -p 2222 demo')).toBe('ssh -p 2222 demo')
  expect(argumentHints('docker logs --ta')).toContain('docker logs --tail')
  expect(argumentHints('git log --one')).toContain('git log --oneline')
  expect(argumentHints('docker logs --tail --ta')).toEqual([])
  expect(pathRequest('cat file')).toBeUndefined()
  expect(pathRequest('cat ~/co')?.path).toBe('~/')
  expect(pathRequest('cat /etc/ho')?.path).toBe('/etc/')
  const req = pathRequest('cd sub/d', '/srv')!
  expect(req.path).toBe('/srv/sub/')
  expect(
    pathHints(req, [
      { name: 'data files', isDirectory: true },
      { name: 'd\nx', isDirectory: true },
      { name: 'dir.txt', isDirectory: false }
    ])
  ).toEqual(['cd sub/data\\ files/'])
  expect(directoryCommand("/tmp/a'b", 'Bash')).toBe("cd -- '/tmp/a'\\''b'")
  expect(() => directoryCommand('/tmp/bad\nexit', 'Zsh')).toThrow()
})

it('stores launch settings only for explicit templates and checks the target', async () => {
  const sessions = [{ id: 'term', host, status: 'connected' as const, shell: { cwd: '/srv' } }]
  const state = { term: { cwd: '/srv', command: 'pwd', shell: 'Bash' as const } }
  const text = await captureLayout(sessions, [host], 'term', null, state)
  expect((await restoreLayout(text, [host])).sessions[0].launch).toEqual(state.term)
  expect(await captureLayout(sessions, [host], 'term', null)).not.toContain('/srv')
  expect((await restoreLayout(text, [{ ...host, environment: 'LANG=C' }])).sessions).toEqual([])
})

it('merges per-group environment and proxies and isolates appearance overrides', () => {
  const w = createWorkspace()
  w.hosts = [host]
  const proxy = { kind: 'socks5' as const, user: '', address: 'localhost', port: 1080 }
  editGroup(w, { id: 'dev', environment: 'LANG=C\nTEAM=dev', proxy }, undefined, false, true)
  editGroup(w, { id: 'dev/web', environment: 'TEAM=web' }, undefined, false, true)
  expect(environment(w.hosts[0].environment)).toEqual({ LANG: 'C', TEAM: 'web' })
  expect(w.hosts[0].proxy).toEqual(proxy)
  const original = structuredClone(w.hosts[0])
  applyHostEdit(
    w,
    { ...original, appearance: { terminalTheme: 'ink', fontFamily: 'jetbrains', fontSize: 18 } },
    original
  )
  expect(w.settings.fontSize).toBe(14)
  expect(sameConnectionTarget(w.hosts[0], original)).toBe(true)
  expect(inheritHost({ ...host, inherit: [] }, w.groups).proxy).toBeUndefined()
  expect(() => environment('X=a\nX=b')).toThrow()
  expect(() => environment('bad key=value')).toThrow()
})

it('detects replacing the external file and keeps the draft session-bound', async () => {
  let path = ''
  const watcher = vi.fn()
  const edits = new ExternalEdits(async (p) => {
    path = p
    return ''
  })
  const id = await edits.start('session', 'first', watcher)
  try {
    await writeFile(path + '.replace', 'updated')
    await rename(path + '.replace', path)
    await vi.waitFor(() => expect(watcher).toHaveBeenCalledWith(id), { timeout: 5000 })
    expect(await edits.read('session', id)).toBe('updated')
    await expect(edits.read('other', id)).rejects.toThrow()
  } finally {
    await edits.close(id)
  }
})

it('returns multi-line text in analysis mode and sends only explicitly supplied context', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ message: { content: '错误解释\n检查目录' } }))
  vi.stubGlobal('fetch', request)
  try {
    const input = {
      endpoint: 'http://127.0.0.1:11434/api/chat',
      apiKey: '',
      model: 'local',
      shell: 'POSIX' as const,
      format: 'ollama' as const,
      prompt: 'permission denied',
      analysis: true
    }
    expect(await generateCommand(input)).toBe('错误解释\n检查目录')
    expect(JSON.parse(request.mock.calls[0][1].body).messages[1]).toEqual({
      role: 'user',
      content: 'permission denied'
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
