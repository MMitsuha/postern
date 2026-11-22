import type { Host } from './schema'

export type CommandShell = 'posix' | 'powershell'

function isSimpleArgument(value: string): boolean {
  return /^[A-Za-z0-9_.,:@%+\-]+$/.test(value)
}
function posixArgument(value: string): string {
  if (isSimpleArgument(value)) return value
  return `'${value.replaceAll("'", `'"'"'`)}'`
}
function powerShellArgument(value: string): string {
  if (isSimpleArgument(value)) return value
  return `'${value.replaceAll("'", "''")}'`
}

export function formatSshCommand(host: Pick<Host, 'port' | 'username' | 'address'>, shell: CommandShell = 'posix'): string {
  const target = `${host.username}@${host.address}`
  return `ssh -p ${host.port} -- ${shell === 'powershell' ? powerShellArgument(target) : posixArgument(target)}`
}
