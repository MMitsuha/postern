import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isIP } from 'node:net'
import type { Client } from 'ssh2'
import type { Host } from '../src/shared/schema'

export type NativeTerminal = {
  file: string
  args: string[]
  label: string
  env?: NodeJS.ProcessEnv
  cleanup?: () => void
}

export function moshParams(reply: string, ip: string, file: string): NativeTerminal {
  const match = /^MOSH CONNECT (\d{1,5}) ([A-Za-z0-9+/]{22})\r?$/m.exec(reply)
  if (!match || !Number(match[1]) || Number(match[1]) > 65535 || !isIP(ip))
    throw new Error('Mosh 握手失败，请确认远端已安装 mosh-server 并使用 UTF-8。')
  return { file, args: [ip, match[1]], env: { MOSH_KEY: match[2] }, label: 'Mosh' }
}

export async function startMosh(client: Client, ip: string): Promise<NativeTerminal> {
  const file = ['/opt/homebrew/bin/mosh-client', '/usr/local/bin/mosh-client', '/usr/bin/mosh-client'].find((p) =>
    existsSync(p)
  )
  if (!file) throw new Error('未找到 mosh-client，请安装 Mosh 或选择 SSH。')
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Mosh 握手超时。')), 20000)
    client.exec('mosh-server new -s -c 256', (error, stream) => {
      if (error) {
        clearTimeout(timer)
        reject(error)
        return
      }
      let reply = ''
      stream.on('data', (chunk: Buffer) => {
        if (reply.length < 8192) reply += chunk.toString('ascii')
      })
      stream.stderr.resume()
      stream.on('error', reject)
      stream.once('close', () => {
        clearTimeout(timer)
        try {
          resolve(moshParams(reply, ip, file))
        } catch (e) {
          reject(e)
        }
      })
    })
  })
}

const quote = (path: string) => {
  if (/[\r\n"%$]/.test(path)) throw new Error('路径包含 OpenSSH 配置特殊字符。')
  return '"' + path.replaceAll('\\', '/') + '"'
}

export async function nativeSSH(
  host: Host,
  raw: Buffer,
  pick: (label: string) => Promise<string>
): Promise<NativeTerminal> {
  const cert = host.transport === 'certificate'
  const key = await pick(cert ? '选择与证书配对的私钥' : '选择 FIDO2 密钥句柄文件（如 id_ed25519_sk）')
  const certificate = cert ? await pick('选择 SSH 用户证书（如 id_ed25519-cert.pub）') : undefined
  const algorithm = raw.subarray(4, 4 + raw.readUInt32BE(0)).toString()
  if (!/^[a-zA-Z0-9@._-]+$/.test(algorithm)) throw new Error('无效的服务器密钥类型。')
  const allowed = cert ? '*-cert-v01@openssh.com' : 'sk-ssh-ed25519@openssh.com,sk-ecdsa-sha2-nistp256@openssh.com'
  if (certificate && !/^[\w@.-]+-cert-v01@openssh\.com\s/.test(await readFile(certificate, 'utf8')))
    throw new Error('请选择 OpenSSH 用户证书。')
  const dir = await mkdtemp(join(tmpdir(), 'postern-ssh-'))
  const cleanup = () => {
    void rm(dir, { recursive: true, force: true }).catch(() => {})
  }
  try {
    const trust = join(dir, 'known_hosts')
    await writeFile(trust, 'postern-verified ' + algorithm + ' ' + raw.toString('base64') + '\n', { mode: 0o600 })
    const hostKeys = algorithm === 'ssh-rsa' ? 'rsa-sha2-512,rsa-sha2-256' : algorithm
    const options = [
      'HostKeyAlgorithms=' + hostKeys,
      'HostKeyAlias=postern-verified',
      'StrictHostKeyChecking=yes',
      'UpdateHostKeys=no',
      'GlobalKnownHostsFile=none',
      'UserKnownHostsFile=' + quote(trust),
      'IdentitiesOnly=yes',
      'IdentityAgent=none',
      'PreferredAuthentications=publickey',
      'PubkeyAcceptedAlgorithms=' + allowed,
      'ServerAliveInterval=20',
      'ServerAliveCountMax=3'
    ]
    if (certificate) options.push('CertificateFile=' + quote(certificate))
    return {
      file:
        process.platform === 'win32'
          ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
          : '/usr/bin/ssh',
      args: [
        '-F',
        'none',
        '-tt',
        ...options.flatMap((v) => ['-o', v]),
        '-i',
        key,
        '-p',
        String(host.port),
        '-l',
        host.username,
        '--',
        host.address
      ],
      label: cert ? 'OpenSSH 证书' : 'FIDO2',
      cleanup
    }
  } catch (e) {
    cleanup()
    throw e
  }
}
