import { quickTargetSchema, type Host, type QuickTarget } from './schema'

type ParsedAddress = { address: string; username?: string; port?: number }

// Accept a short SSH command as text only. Never forward options or a command to a shell.
export function parseQuickAddress(input: string): ParsedAddress {
  const value = input.trim()
  const command = /^ssh\s+(?:-p\s*(\d+)\s+)?(?:--\s+)?(\S+)$/.exec(value)
  const target = command ? command[2] : value.replace(/^ssh:\/\//i, '')
  const parts = target.split('@')
  const addressPart = parts.pop()!
  const username = parts[0]
  if (parts.length > 1 || (username !== undefined && (!username || /[\s:/?#]/.test(username) || username.startsWith('-')))) {
    throw new Error('用户名无效，请将密码单独填写。')
  }
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(addressPart)
  const partsWithPort = bracketed ?? /^([^:]+):(\d+)$/.exec(addressPart)
  const address = partsWithPort?.[1] ?? addressPart
  if ((bracketed && !address.includes(':')) || !quickTargetSchema.shape.address.safeParse(address).success) {
    throw new Error('连接地址无效，请检查主机名、IP 地址和端口。')
  }
  if (command?.[1] && partsWithPort?.[2]) throw new Error('请勿重复指定端口。')
  const portText = command?.[1] ?? partsWithPort?.[2]
  const port = portText ? Number(portText) : undefined
  if (port !== undefined && !quickTargetSchema.shape.port.safeParse(port).success) throw new Error('端口应为 1 到 65535 之间的整数。')
  return { address, username, port }
}

export function quickHost(id: string, target: QuickTarget): Host & { temporary: true } {
  const { address, port, username, identityId } = target
  const name = port === 22 ? address : `${address.includes(':') ? '[' + address + ']' : address}:${port}`
  return {
    temporary: true, id, name, address, port, username, identityId,
    favorite: false, note: '', group: '', startupCommand: '', proxyJumpId: '', agentForward: false
  }
}
