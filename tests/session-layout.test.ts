import { expect, it } from 'vitest'
import { captureLayout, restoreLayout, canResumeTogether } from '../src/renderer/session-layout'
import type { Session } from '../src/renderer/types'
import { localHost } from '../src/renderer/types'
import type { Host } from '../src/shared/schema'
import { insertPane, paneIds, resizeSplit } from '../src/renderer/split-layout'

const host: Host = {
  id: 'h', name: 'example', address: 'private.example', username: 'private-user', port: 22, note: '', group: '',
  identityId: 'identity', favorite: false, agentForward: false, startupCommand: 'private-command', proxyJumpId: ''
}
const first: Session = { id: 'one', host, status: 'connected', password: 'one-off-password' }
const second: Session = { ...first, id: 'two' }
const temporary: Session = { ...first, id: 'temp', host: { ...host, temporary: true } }

it('restores local tabs without launching a shell or turning them into SSH targets', async () => {
  const profile = { id: 'bash' as const, label: 'bash' }
  const local = { ...second, host: localHost(profile) }
  const snapshot = await captureLayout([first, local], [host], local.id, insertPane(null, first.id, local.id, 'right'))
  const restored = await restoreLayout(snapshot, [host], [profile])
  expect(restored.sessions[1]).toMatchObject({ status: 'restored', host: { local: profile } })
  expect(canResumeTogether(restored.sessions[1], [host])).toBe(false)
  expect(restored.split).not.toBeNull()
  expect((await restoreLayout(snapshot, [host], [])).sessions).toHaveLength(1)
})

it('restores duplicate tabs, focus, split order and orientation without retaining credentials or quick connections', async () => {
  const snapshot = await captureLayout([first, temporary, second], [host], 'two', insertPane(null, 'two', 'one', 'bottom'))
  expect(snapshot).not.toMatch(/private|one-off|temp|identity/)
  const result = await restoreLayout(snapshot, [host])
  expect(result.sessions.map(s => s.status)).toEqual(['restored', 'restored'])
  const [a, b] = result.sessions
  expect(a.id).not.toBe(b.id)
  expect(result.active).toBe(b.id)
  expect(result.split).toEqual({ first: b.id, second: a.id, direction: 'rows', ratio: 0.5 })
  expect(a.password).toBeUndefined()
})

it('drops deleted or changed targets, repairs dangling splits and ignores display name changes', async () => {
  const other = { ...host, id: 'other' }
  const snapshot = await captureLayout([first, { ...second, host: other }], [host, other], first.id, insertPane(null, 'one', 'two', 'right'))
  const renamed = { ...other, name: 'renamed' }
  for (const hosts of [[renamed], [renamed, { ...host, port: 23 }], [renamed, { ...host, startupCommand: 'changed' }]]) {
    const result = await restoreLayout(snapshot, hosts)
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].host.name).toBe('renamed')
    expect(result.split).toBeNull()
    expect(result.active).toBe(result.sessions[0].id)
  }
})

it('restores nested ratios, prunes quick tabs and migrates legacy pairs', async () => {
  const third = { ...first, id: 'three' }
  const split = insertPane(null, 'one', 'two', 'right')
  const nested = resizeSplit(insertPane(split, 'two', 'three', 'top'), '1', 0.35)
  const snapshot = await captureLayout([first, second, temporary, third], [host], 'three', insertPane(nested, 'one', 'temp', 'left'))
  const { sessions: [a, b, c], split: restored } = await restoreLayout(snapshot, [host])
  expect(paneIds(restored!)).toEqual([a.id, c.id, b.id])
  expect(restored?.second).toMatchObject({ direction: 'rows', ratio: 0.35 })
  const legacy = { ...JSON.parse(snapshot!), version: 1, split: { ids: [1, 0] } }
  const migrated = await restoreLayout(JSON.stringify(legacy), [host])
  expect(migrated.split).toEqual({ direction: 'columns', ratio: 0.5, first: migrated.sessions[1].id, second: migrated.sessions[0].id })
})

it('discards stale jump chains and restores standalone tool modes', async () => {
  const gateway = { ...host, id: 'gateway' }
  const target = { ...host, proxyJumpId: gateway.id }
  const session: Session = { ...first, host: target, tool: 'files', route: [gateway] }
  const snapshot = await captureLayout([session], [gateway, target], 'one', null)
  expect(await captureLayout([session], [{ ...gateway, port: 2200 }, target], 'one', null)).toBeNull()
  expect((await restoreLayout(snapshot, [gateway, target])).sessions[0].tool).toBe('files')
  expect((await restoreLayout(snapshot, [{ ...gateway, address: 'different' }, target])).sessions).toEqual([])
})

it('fails closed on corrupt snapshots and never stores temporary-only layouts', async () => {
  expect(await captureLayout([temporary], [host], 'temp', null)).toBeNull()
  for (const text of [null, '{', '{"version":2}', '{"version":1,"tabs":[{}]}']) {
    expect((await restoreLayout(text, [host])).sessions).toHaveLength(0)
  }
})

it('only batches unchanged saved sessions without startup commands, jumps or agent forwarding', () => {
  const simple = { ...host, startupCommand: '' }
  const restored: Session = { ...first, host: simple, status: 'restored' }
  expect(canResumeTogether(restored, [simple])).toBe(true)
  expect(canResumeTogether(restored, [{ ...simple, port: 2200 }])).toBe(false)
  for (const item of [host, { ...simple, agentForward: true }, { ...simple, proxyJumpId: 'gateway' }, { ...simple, identityId: '' }]) {
    expect(canResumeTogether({ ...restored, host: item }, [item])).toBe(false)
  }
})
