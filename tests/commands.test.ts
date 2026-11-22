import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSchema } from '../src/shared/schema'
import { formatSshCommand } from '../src/shared/ssh-command'
import { normalizeSnippet, requiresMultilineConfirmation } from '../src/renderer/snippet'

const host = { id: 'host', name: 'Host', address: 'example.com', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
const hasPosixShell = spawnSync('sh', ['-c', 'true']).status === 0

describe('snippet payload safety', () => {
  it('requires confirmation when a whitespace-only trailing line still contains a newline', () => {
    expect(normalizeSnippet('echo UNCONFIRMED\n \n')).toBe('echo UNCONFIRMED\n ')
    expect(requiresMultilineConfirmation('echo UNCONFIRMED\n \n')).toBe(true)
  })

  it('requires confirmation for a leading newline', () => {
    expect(requiresMultilineConfirmation('\necho UNCONFIRMED')).toBe(true)
  })

  it('removes only trailing newline characters from a single-line payload', () => {
    expect(normalizeSnippet('echo safe \r\n')).toBe('echo safe ')
    expect(requiresMultilineConfirmation('echo safe \r\n')).toBe(false)
  })
})

describe('copied SSH commands', () => {
  it('keeps ordinary commands readable and unchanged', () => {
    expect(formatSshCommand(host)).toBe('ssh -p 22 -- tester@example.com')
  })

  it('quotes shell separators as literal username content', () => {
    expect(formatSshCommand({ ...host, username: 'root; touch /tmp/postern-copy; #' })).toBe("ssh -p 22 -- 'root; touch /tmp/postern-copy; #@example.com'")
  })

  it('quotes command substitutions and embedded single quotes literally', () => {
    expect(formatSshCommand({ ...host, username: 'root$(touch /tmp/postern-copy)' })).toBe("ssh -p 22 -- 'root$(touch /tmp/postern-copy)@example.com'")
    expect(formatSshCommand({ ...host, username: "o'right" })).toBe(`ssh -p 22 -- 'o'"'"'right@example.com'`)
  })

  it('rejects control characters instead of producing ambiguous commands', () => {
    expect(hostSchema.safeParse({ ...host, username: 'root\nwhoami' }).success).toBe(false)
    expect(hostSchema.safeParse({ ...host, username: 'root\u0000' }).success).toBe(false)
    expect(hostSchema.safeParse({ ...host, username: 'domain user' }).success).toBe(true)
  })

  it('uses native PowerShell quoting and an end-of-options marker', () => {
    expect(formatSshCommand({ ...host, username: "-oProxyCommand=notepad.exe 'x" }, 'powershell')).toBe("ssh -p 22 -- '-oProxyCommand=notepad.exe ''x@example.com'")
  })

  it.runIf(process.platform === 'win32')('passes exactly one literal target through actual PowerShell', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'postern-powershell-'))
    try {
      const fakeSsh = join(directory, 'fake-ssh.mjs')
      await writeFile(fakeSsh, 'console.log(JSON.stringify(process.argv.slice(2)))')
      const command = formatSshCommand({ ...host, username: "-oProxyCommand=notepad.exe 'x" }, 'powershell')
      const quote = (value: string) => `'${value.replaceAll("'", "''")}'`
      const script = `& ${quote(process.execPath)} ${quote(fakeSsh)} ${command.slice(4)}`
      const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' })
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual(['-p', '22', '--', "-oProxyCommand=notepad.exe 'x@example.com"])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it.runIf(hasPosixShell)('passes exactly one literal target through a POSIX shell', () => {
    const command = formatSshCommand({ ...host, username: "-oProxyCommand=notepad.exe 'x" }, 'posix')
    const script = `ssh() { printf '%s\\n' "$@"; }; ${command}`
    const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout.trimEnd().split('\n')).toEqual(['-p', '22', '--', "-oProxyCommand=notepad.exe 'x@example.com"])
  })
})
