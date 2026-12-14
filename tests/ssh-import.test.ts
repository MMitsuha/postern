import { describe, expect, it } from 'vitest'
import { planSshImport } from '../src/shared/ssh-import'
import { parseSshConfig, type OpenSshHost } from '../src/shared/ssh-config'
import type { Host } from '../src/shared/schema'

const entry = (alias: string, overrides: Partial<OpenSshHost> = {}): OpenSshHost => ({
  alias, address: `${alias}.example.com`, port: 22, username: 'deploy', identityFile: '', proxyJump: '', ...overrides
})
const existing: Host = {
  id: 'existing', name: 'Existing', address: 'existing.example.com', port: 22, username: 'root', group: '', identityId: '', note: '', favorite: false,
  proxyJumpId: '', startupCommand: '', agentForward: false
}
function factory() { let index = 0; return () => `new-${++index}` }

describe('OpenSSH import planning', () => {
  it('imports new hosts, resolves jumps by alias and address, and skips duplicates', () => {
    const jump = entry('jump', { address: '10.0.0.5', port: 2222, username: 'root' })
    const app = entry('app', { proxyJump: 'jump', identityFile: '~/.ssh/app' })
    const db = entry('db', { proxyJump: '10.0.0.5:2222' })
    const plan = planSshImport([jump, app, db, entry('Existing', { address: 'existing.example.com', username: 'root' })], [existing], factory())
    expect(plan.hosts).toHaveLength(3)
    expect(plan.skipped).toBe(1)
    const byName = Object.fromEntries(plan.hosts.map(host => [host.name, host]))
    expect(byName.app.proxyJumpId).toBe(byName.jump.id)
    expect(byName.db.proxyJumpId).toBe(byName.jump.id)
    expect(byName.app.note).toContain('~/.ssh/app')
    expect(byName.app.group).toBe('OpenSSH 导入')
    expect(plan.warnings).toEqual([])
  })
  it('reports alias jumps that conflict with the requested username or explicit port', () => {
    const plan = planSshImport([
      entry('jump', { username: 'Admin', port: 2200 }),
      entry('wrong-user', { proxyJump: 'admin@jump' }),
      entry('wrong-port', { proxyJump: 'jump:22' }),
      entry('wrong-both', { proxyJump: 'other@jump:2222' })
    ], [], factory())
    expect(plan.hosts.map(host => host.name)).toEqual(['jump'])
    expect(plan.skipped).toBe(3)
    expect(plan.warnings).toHaveLength(3)
    for (const requested of ['admin@jump', 'jump:22', 'other@jump:2222']) {
      expect(plan.warnings.some(line => line.includes(requested) && line.includes('跳过'))).toBe(true)
    }
  })
  it('resolves matching aliases across imported and existing hosts using only explicit constraints', () => {
    const plan = planSshImport([
      entry('existing', { username: 'Admin', port: 2200, address: 'other.example.com' }),
      entry('by-user', { proxyJump: 'Admin@Existing' }),
      entry('by-port', { proxyJump: 'EXISTING:2200' }),
      entry('by-both', { proxyJump: 'Admin@existing:2200' }),
      entry('default-port', { proxyJump: 'existing:22' })
    ], [existing], factory())
    const [jump, byUser, byPort, byBoth, defaultPort] = plan.hosts
    expect(byUser.proxyJumpId).toBe(jump.id)
    expect(byPort.proxyJumpId).toBe(jump.id)
    expect(byBoth.proxyJumpId).toBe(jump.id)
    expect(defaultPort.proxyJumpId).toBe(existing.id)
    expect(plan.warnings).toEqual([])
  })
  it('drops unresolvable and self-referential jumps with warnings', () => {
    const plan = planSshImport([
      entry('missing', { proxyJump: 'nowhere' }),
      entry('self', { proxyJump: 'self' })
    ], [], factory())
    expect(plan.hosts).toEqual([])
    expect(plan.skipped).toBe(2)
    expect(plan.warnings).toHaveLength(2)
  })
  it('breaks a cycle introduced by imported hosts', () => {
    const plan = planSshImport([
      entry('a', { proxyJump: 'b' }),
      entry('b', { proxyJump: 'a' })
    ], [], factory())
    expect(plan.hosts).toEqual([])
    expect(plan.warnings.some(line => line.includes('循环'))).toBe(true)
  })
  it('does not replace an explicitly requested path with the intermediate host’s own route', () => {
    const plan = planSshImport([entry('app', { proxyJump: 'jump,edge' }), entry('jump'), entry('edge', { proxyJump: 'other' }), entry('other')], [], factory())
    const byName = Object.fromEntries(plan.hosts.map(host => [host.name, host]))
    expect(byName.edge.proxyJumpId).toBe(byName.other.id)
    expect(plan.hosts.find(h => h.id === byName.app.proxyJumpId)?.proxyJumpId).toBe(byName.jump.id)
  })
  it('skips unsupported ProxyCommand routes instead of connecting directly', () => {
    const parsed = parseSshConfig('Host app\n ProxyCommand example %h\nHost safe\n ProxyCommand none')
    const result = planSshImport(parsed.hosts, [], factory())
    expect(result.hosts.map(h => h.name)).toEqual(['safe'])
    expect(result.skipped).toBe(1)
  })
  it('preserves all hops without changing the standalone gateway', () => {
    const plan = planSshImport([
      entry('jump'), entry('edge'),
      entry('app', { proxyJump: 'jump,edge' })
    ], [], factory())
    const byName = Object.fromEntries(plan.hosts.map(host => [host.name, host]))
    expect(byName.edge.proxyJumpId).toBe('')
    expect(plan.hosts.find(h => h.id === byName.app.proxyJumpId)).toMatchObject({
      address: 'edge.example.com', proxyJumpId: byName.jump.id
    })
  })
  it('does not fall back to direct connections through an unresolved gateway', () => {
    const plan = planSshImport([entry('app', { proxyJump: 'edge' }), entry('edge', { proxyJump: 'missing' })], [], factory())
    expect(plan.hosts).toEqual([])
    expect(plan.skipped).toBe(2)
  })
})
