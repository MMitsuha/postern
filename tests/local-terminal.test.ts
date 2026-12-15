import { it, expect, vi } from 'vitest'
import { LocalTerminals, shellCandidates } from '../electron/local-terminal'
import { localOpenSchema } from '../src/shared/local-terminal'
import type { SessionEvent } from '../src/shared/api'

it('limits the renderer to profile IDs and validated terminal sizes', () => {
  const input = { sessionId: 'local', profileId: 'sh', cols: 80, rows: 24 }
  expect(localOpenSchema.safeParse(input).success).toBe(true)
  for (const extra of [{ args: ['extra'] }, { cwd: '/tmp' }, { profileId: '/tmp/shell' }, { rows: 0 }]) {
    expect(localOpenSchema.safeParse({ ...input, ...extra }).success).toBe(false)
  }
})

it('offers known system shells, including Windows PowerShell, cmd and WSL by absolute path', () => {
  const profiles = shellCandidates('win32', { SystemRoot: 'D:\\Windows', ProgramFiles: 'D:\\Apps' }, '')
  expect(profiles.map(item => item.id)).toEqual(['pwsh', 'powershell', 'cmd', 'wsl'])
  expect(profiles.find(item => item.id === 'wsl')?.file).toBe('D:\\Windows\\System32\\wsl.exe')
  const unix = shellCandidates('darwin', {}, '/bin/zsh')
  expect(unix[0].file).toBe('/bin/zsh')
  expect(unix.filter(item => item.file === '/bin/zsh')).toHaveLength(1)
})

it('runs an interactive PTY, resizes, reports exit and allows a fresh session', async () => {
  const events: SessionEvent[] = []
  const local = new LocalTerminals(event => events.push(event))
  const windows = process.platform === 'win32'
  const input = { sessionId: 'local-1', profileId: windows ? 'cmd' as const : 'sh' as const, cols: 80, rows: 24 }
  const output = () => events.map(event => event.type === 'data' ? event.data : '').join('')
  try {
    local.open(input)
    expect(() => local.open(input)).toThrow()
    expect(local.activeCount).toBe(1)
    local.resize(input.sessionId, 97, 31)
    local.write(input.sessionId, windows ? 'echo LOCAL_%PROCESSOR_ARCHITECTURE%\r' : 'test -t 0 && stty size\r')
    await vi.waitFor(() => expect(output()).toMatch(windows ? /LOCAL_(AMD64|ARM64|x86)/i : /31 97/), { timeout: 6000 })
    local.write(input.sessionId, 'exit\r')
    await vi.waitFor(() => expect(local.activeCount).toBe(0), { timeout: 6000 })
    expect(events.filter(event => event.type === 'closed')).toHaveLength(1)
    local.open(input)
    local.closeAll()
    expect(local.activeCount).toBe(0)
  } finally { local.closeAll() }
}, 15000)
