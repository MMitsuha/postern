import { accessSync, constants, statSync } from 'node:fs'
import { basename, isAbsolute, win32 } from 'node:path'
import { homedir, userInfo } from 'node:os'
import type { NativeTerminal } from './native'
import type { IPty } from 'node-pty'
import type { SessionEvent } from '../src/shared/api'
import type { LocalOpen, LocalProfile } from '../src/shared/local-terminal'

type Shell = LocalProfile & { file: string; args: string[] }

export function shellCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, login: string): Shell[] {
  if (platform === 'win32') {
    const system = win32.join(env.SystemRoot || 'C:\\Windows', 'System32')
    return [
      { id: 'pwsh', label: 'PowerShell 7', file: win32.join(env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'), args: ['-NoLogo'] },
      { id: 'powershell', label: 'Windows PowerShell', file: win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] },
      { id: 'cmd', label: '命令提示符', file: win32.join(system, 'cmd.exe'), args: [] },
      { id: 'wsl', label: 'WSL', file: win32.join(system, 'wsl.exe'), args: ['--cd', '~'] }
    ]
  }
  const shells: Shell[] = []
  function add(id: Shell['id'], file: string) {
    if (!isAbsolute(file) || shells.some(shell => shell.file === file)) return
    const label = basename(file)
    shells.push({ id, label, file, args: ['bash', 'zsh', 'fish'].includes(label) ? ['-l'] : [] })
  }
  const loginName = basename(login)
  const known = ['zsh', 'bash', 'fish', 'sh'] as const
  if (login && !['false', 'nologin'].includes(loginName)) add(known.find(name => name === loginName) ?? 'login', login)
  for (const name of known) {
    for (const dir of ['/bin', '/usr/bin', '/opt/homebrew/bin', '/usr/local/bin']) add(name, dir + '/' + name)
  }
  return shells
}

function discoverShells() {
  const shells = new Map<Shell['id'], Shell>()
  let login = ''
  try { login = userInfo().shell || '' } catch { /* use the system candidates */ }
  for (const entry of shellCandidates(process.platform, process.env, login)) {
    if (shells.has(entry.id)) continue
    try {
      accessSync(entry.file, constants.X_OK)
      if (statSync(entry.file).isFile()) shells.set(entry.id, entry)
    } catch { /* not installed */ }
  }
  return shells
}

export class LocalTerminals {
  private readonly shells = discoverShells()
  private readonly terms = new Map<string, { pty: IPty; shell: NativeTerminal }>()
  constructor(private emit: (event: SessionEvent) => void) {}

  get profiles(): LocalProfile[] { return Array.from(this.shells.values(), ({ id, label }) => ({ id, label })) }
  get activeCount() { return this.terms.size }
  describe(id: string) { return this.terms.get(id)?.shell.label }
  open({ sessionId, profileId, cols, rows }: LocalOpen) {
    if (this.terms.has(sessionId)) throw new Error('此终端已打开。')
    const shell = this.shells.get(profileId)
    if (!shell) throw new Error('本机未找到所选 Shell。')
    this.openProcess({sessionId,cols,rows},shell)
  }
  openProcess({sessionId,cols,rows}: Pick<LocalOpen,'sessionId'|'cols'|'rows'>,shell:NativeTerminal) {
    if (this.terms.has(sessionId)) throw new Error('此终端已打开。')
    const env = { ...process.env, ...shell.env }
    for (const key of Object.keys(env)) {
      if (/^(POSTERN_|ELECTRON_|NODE_OPTIONS$|NODE_EXTRA_CA_CERTS$|VSCODE_INSPECTOR_OPTIONS$)/i.test(key)) delete env[key]
    }
    if ('id' in shell && process.platform !== 'win32') env.SHELL = shell.file
    env.TERM_PROGRAM = 'Postern'
    env.COLORTERM = 'truecolor'
    // Load the native module only on demand so SSH remains available if it fails.
    const { spawn } = require('node-pty') as typeof import('node-pty')
    const pty = spawn(shell.file, shell.args, { name: 'xterm-256color', cwd: homedir(), cols, rows, env })
    const entry = { pty, shell: { ...shell, env:undefined } }
    this.terms.set(sessionId, entry)
    pty.onData(data => {
      if (this.terms.get(sessionId) === entry) this.emit({ type: 'data', sessionId, data })
    })
    pty.onExit(({ exitCode }) => {
      if (this.terms.get(sessionId) !== entry) return
      this.terms.delete(sessionId)
      entry.shell.cleanup?.()
      this.emit({ type: 'closed', sessionId, exitCode })
    })
    this.emit({ type: 'ready', sessionId })
  }
  write(id: string, data: string) { this.terms.get(id)?.pty.write(data) }
  resize(id: string, cols: number, rows: number) { this.terms.get(id)?.pty.resize(cols, rows) }
  disconnect(id: string) {
    const entry = this.terms.get(id)
    if (!entry) return
    this.terms.delete(id)
    entry.shell.cleanup?.()
    try { entry.pty.kill() } catch { /* process already exited */ }
  }
  closeAll() { for (const id of this.terms.keys()) this.disconnect(id) }
}
