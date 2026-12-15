import { describe, expect, it } from 'vitest'
import { parseSshConfig } from '../src/shared/ssh-config'

describe('OpenSSH config parsing', () => {
  it('applies matching blocks before and after a concrete alias, one field at a time', () => {
    const parsed = parseSshConfig(`
Host prod-*
  User deploy
  Port 2200
Host prod-app
  HostName app.example
  User ignored
Host prod-??? !prod-api
  ProxyJump bastion
  Port 2222
Host prod-api prod-tools
  Port 2300
Host *
  IdentityFile ~/.ssh/default
`)
    expect(parsed.hosts).toEqual([
      { alias: 'prod-app', address: 'app.example', username: 'deploy', port: 2200, proxyJump: 'bastion', identityFile: '~/.ssh/default' },
      { alias: 'prod-api', address: 'prod-api', username: 'deploy', port: 2200, proxyJump: '', identityFile: '~/.ssh/default' },
      { alias: 'prod-tools', address: 'prod-tools', username: 'deploy', port: 2200, proxyJump: '', identityFile: '~/.ssh/default' }
    ])
  })
  it('requires a positive match, honors exclusions across the whole block and treats dots literally', () => {
    const parsed = parseSshConfig(`
Host !edge
  User invalid
Host *.dev explicit !skip.* !edge
  User team
Host * !edge !skip.dev
  ProxyJump edge
Host edge db.dev dbXdev skip.dev
  User rest
`)
    expect(parsed.hosts.map(({ alias, username, proxyJump }) => [alias, username, proxyJump])).toEqual([
      ['explicit', 'team', 'edge'], ['edge', 'rest', ''], ['db.dev', 'team', 'edge'],
      ['dbXdev', 'rest', 'edge'], ['skip.dev', 'rest', '']
    ])
  })
  it('matches the original alias, expands HostName %h and never creates hosts from patterns alone', () => {
    const parsed = parseSshConfig(`
Host web-*
  HostName %h.example
Host *.example
  User wrong
Host WEB-*
  User wrong-case
Host web-01
  User WebUser
`)
    expect(parsed.hosts).toEqual([
      { alias: 'web-01', address: 'web-01.example', username: 'WebUser', port: 22, proxyJump: '', identityFile: '' }
    ])
  })
  it('takes the first matching value even within a block and fills later defaults', () => {
    const parsed = parseSshConfig('Host *\n User shared\nHost app\n User deploy\n Port 2200\n Port 2201\nHost *\n ProxyJump gateway')
    expect(parsed.hosts[0]).toMatchObject({ username: 'shared', port: 2200, proxyJump: 'gateway' })
  })
  it('reads aliases, wildcard defaults, quoting, key=value and ProxyJump', () => {
    const parsed = parseSshConfig(`
# Global wildcard defaults
Host *
  User deploy
  Port 2222

Host web db
  HostName 10.0.0.10 # production pair
  User admin
  IdentityFile ~/.ssh/id_ed25519
  ProxyJump bastion

Host bastion
  HostName jump.example.com
  Port 2200
  User jumper

Host wildcard-*
  HostName ignored.example.com

Host quoted
  HostName "example.org"
  IdentityFile "/path/with space/key"

Host=equals
  HostName=equal.example.com
  Port=2201

Match host internal
  User skipped
`, { defaultUsername: 'fallback' })
    const byAlias = Object.fromEntries(parsed.hosts.map(host => [host.alias, host]))
    expect(byAlias.web).toEqual({ alias: 'web', address: '10.0.0.10', port: 2222, username: 'deploy', identityFile: '~/.ssh/id_ed25519', proxyJump: 'bastion' })
    expect(byAlias.db.address).toBe('10.0.0.10')
    expect(byAlias.bastion).toEqual({ alias: 'bastion', address: 'jump.example.com', port: 2222, username: 'deploy', identityFile: '', proxyJump: '' })
    expect(byAlias.quoted.address).toBe('example.org')
    expect(byAlias.quoted.identityFile).toBe('/path/with space/key')
    expect(byAlias.equals.address).toBe('equal.example.com')
    expect(byAlias.equals.port).toBe(2222)
    expect(byAlias.equals.username).toBe('deploy')
    expect(parsed.warnings.some(line => line.includes('通配主机'))).toBe(true)
    expect(parsed.warnings.some(line => line.includes('Match'))).toBe(true)
    expect(parsed.warnings.some(line => line.includes('IdentityFile'))).toBe(true)
  })

  it('isolates unmatched wildcard blocks from global defaults and concrete hosts on either side', () => {
    const parsed = parseSshConfig(`
User GlobalUser
Port 2222
Host before
Host *.dev
  User DevUser
  Port 2200
  HostName private.dev
  ProxyJump bastion
Host after
`)
    expect(parsed.hosts).toEqual([
      { alias: 'before', address: 'before', username: 'GlobalUser', port: 2222, identityFile: '', proxyJump: '' },
      { alias: 'after', address: 'after', username: 'GlobalUser', port: 2222, identityFile: '', proxyJump: '' }
    ])
    expect(parsed.warnings.join('\n')).toContain('*.dev')
  })

  it('preserves argument case and quoted values when the equals sign has optional whitespace', () => {
    const parsed = parseSshConfig(`
hOSt=WebNode
  hOStNaMe =Edge.Example.com
  uSer=CaseUser
  Port = 2201
  IdentityFile="~/.ssh/Case Key=A"
  ProxyJump= JumpUser@JumpBox
`)
    expect(parsed.hosts).toEqual([{
      alias: 'WebNode', address: 'Edge.Example.com', username: 'CaseUser', port: 2201,
      identityFile: '~/.ssh/Case Key=A', proxyJump: 'JumpUser@JumpBox'
    }])
  })

  it('reports unsupported directives and invalid ports without dropping hosts', () => {
    const parsed = parseSshConfig(`
Include ~/.ssh/other
Host broken
  HostName broken.example.com
  Port not-a-number
  ProxyCommand nc %h %p
`)
    expect(parsed.hosts).toHaveLength(1)
    expect(parsed.hosts[0].port).toBe(22)
    const warnings = parsed.warnings.join('\n')
    expect(warnings).toContain('Include')
    expect(warnings).toContain('ProxyCommand')
    expect(warnings).toContain('端口“not-a-number”无效')
  })

  it('keeps only the first duplicate alias and ignores comments inside quoted values', () => {
    const parsed = parseSshConfig(`
Host first
  HostName one.example.com
Host first
  HostName two.example.com
Host comment
  HostName "hash#kept.example.com"
`)
    expect(parsed.hosts.filter(host => host.alias === 'first')).toHaveLength(1)
    expect(parsed.hosts.find(host => host.alias === 'comment')?.address).toBe('hash#kept.example.com')
    expect(parsed.warnings.some(line => line.includes('重复出现'))).toBe(true)
  })
})
