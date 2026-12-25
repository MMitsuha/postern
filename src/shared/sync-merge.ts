import { isDeepStrictEqual as equal } from 'node:util'
import { inheritHost } from './groups'
import { createWorkspace } from './defaults'
import { invalidProxyJumps, sameConnectionTarget, type Host } from './schema'
import { normalizeKnownHostPins, syncDocumentSchema, type SyncDocument, type SyncResult } from './sync'

type Conflicts = Set<string>

function chooseValue<T>(base: T, local: T, remote: T, path: string, conflicts: Conflicts): T {
  if (equal(local, remote) || equal(local, base)) return remote
  if (equal(remote, base)) return local
  conflicts.add(path)
  return remote
}

function mergeFields<T extends object>(base: T, local: T, remote: T, path: string, conflicts: Conflicts): T {
  const result = { ...remote }
  for (const key of Object.keys(remote) as Array<keyof T & string>) {
    result[key] = chooseValue(base[key], local[key], remote[key], path + '.' + key, conflicts)
  }
  return result
}

// A host's route, credentials and startup command must come from one device.
function mergeHost(base: Host, local: Host, remote: Host, path: string, conflicts: Conflicts): Host {
  const inherits = !!(base.inherit?.length || local.inherit?.length || remote.inherit?.length)
  const same = (a: Host, b: Host) => sameConnectionTarget(a,b) && (!inherits || (a.group === b.group && equal(a.inherit,b.inherit)))
  const target = same(remote, base) ? local : remote
  if (!same(local, base) && !same(remote, base) && !same(local, remote)) {
    conflicts.add(path + '.connection')
  }
  const metadata = ({ name, group, note, favorite, tags, inherit, appearance }: Host) => ({ name, group, note, favorite, tags, inherit, appearance })
  const result = { ...target, ...mergeFields(metadata(base), metadata(local), metadata(remote), path, conflicts) }
  if (inherits) { result.group = target.group; result.inherit = target.inherit }
  if (!result.appearance) delete (result as Host).appearance
  if (!result.tags) delete (result as Host).tags
  if (!result.inherit) delete (result as Host).inherit
  return result
}

function mergeRows<T extends { id: string }>(
  base: T[], local: T[], remote: T[], collection: string, conflicts: Conflicts,
  mergeExisting: (base: T, local: T, remote: T, path: string, conflicts: Conflicts) => T
): T[] {
  const originals = new Map(base.map(row => [row.id, row]))
  const submitted = new Map(local.map(row => [row.id, row]))
  const accepted = new Map(remote.map(row => [row.id, row]))
  const result: T[] = []
  for (const id of new Set([...accepted.keys(), ...submitted.keys()])) {
    const before = originals.get(id), left = submitted.get(id), right = accepted.get(id)
    const path = collection + '.' + id
    if (!before) {
      // A row with the same newly created ID has no shared fields to merge.
      if (left && right && !equal(left, right)) conflicts.add(path)
      result.push((right ?? left)!)
    } else if (left && right) {
      result.push(mergeExisting(before, left, right, path, conflicts))
    } else if (!equal(before, left ?? right)) {
      // The row was deleted on one device and edited on the other.
      conflicts.add(path)
    }
  }
  return result
}

function mergePins(base: SyncDocument['knownHosts'], local: SyncDocument['knownHosts'],
  remote: SyncDocument['knownHosts'], conflicts: Conflicts): SyncDocument['knownHosts'] {
  const pins = new Map<string, string>()
  const get = (record: Record<string, string>, key: string) => Object.hasOwn(record, key) ? normalizeKnownHostPins(record[key]) : undefined
  for (const address of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const before = get(base, address), left = get(local, address), right = get(remote, address)
    // An empty pin records a required re-verification. A stale request based
    // on an older revision must not repopulate the rejected fingerprint.
    if (left !== right && ((left && right) || (before !== '' && (left === '' || right === '')))) {
      pins.set(address, '')
      conflicts.add('knownHosts')
    } else if (before !== undefined && (left === undefined || right === undefined)) {
      if ((left ?? right) !== before) conflicts.add('knownHosts')
    } else {
      const pin = chooseValue(before, left, right, 'knownHosts', conflicts)
      if (pin !== undefined) pins.set(address, pin)
    }
  }
  return Object.fromEntries(pins)
}

export function mergeDocuments(base: SyncDocument | null, local: SyncDocument, remote: SyncDocument | null): Omit<SyncResult, 'revision'> {
  if (!remote) return { document: syncDocumentSchema.parse(local), conflicts: [] }
  const conflicts: Conflicts = new Set()
  const hosts = mergeRows(base?.hosts ?? [], local.hosts, remote.hosts, 'hosts', conflicts, mergeHost)
  const identities = mergeRows(base?.identities ?? [], local.identities, remote.identities, 'identities', conflicts,
    (before, left, right, path, issues) => {
      const chosen = chooseValue(before, left, right, path, issues)
      // Concurrent edits must not undo a new restriction on syncing secrets.
      if (before.syncMode !== 'metadata' && left.syncMode === 'metadata' && chosen.syncMode !== 'metadata') return left
      return chosen
    })
  const snippets = mergeRows(base?.snippets ?? [], local.snippets, remote.snippets, 'snippets', conflicts, mergeFields)
  const hostIds = new Set(hosts.map(host => host.id))
  const tunnels = mergeRows(base?.tunnels ?? [], local.tunnels ?? [], remote.tunnels ?? [], 'tunnels', conflicts,
    (before, left, right, path, issues) => {
      const target = ({ hostId, route }: typeof before) => ({ hostId, route })
      return {
        id: right.id, ...chooseValue(target(before), target(left), target(right), path + '.route', issues),
        name: chooseValue(before.name, left.name, right.name, path + '.name', issues),
        favorite: chooseValue(before.favorite, left.favorite, right.favorite, path + '.favorite', issues)
      }
    }).filter(rule => {
      if (hostIds.has(rule.hostId)) return true
      conflicts.add('tunnels.' + rule.id)
      return false
    })
  const identityIds = new Set(identities.map(identity => identity.id))
  const groups = mergeRows(base?.groups ?? [], local.groups ?? [], remote.groups ?? [], 'groups', conflicts, chooseValue)
    .map(group => {
      const next = { ...group }
      if (next.identityId && !identityIds.has(next.identityId)) { next.identityId = ''; conflicts.add('groups') }
      if (next.proxyJumpId && !hostIds.has(next.proxyJumpId)) { delete next.proxyJumpId; conflicts.add('groups') }
      return next
    })
  const effective = hosts.map(host => inheritHost(host, groups))
  const jumps = invalidProxyJumps(effective)
  const invalidJumps = new Set(jumps.missing)
  const acceptedTargets = new Map(remote.hosts.map(host => [host.id, host.proxyJumpId]))
  for (const cycle of jumps.cycles) {
    // The accepted graph is valid. At least one edge was added by this merge.
    const changedEdge = cycle.find((id, i) => acceptedTargets.get(id) !== cycle[(i + 1) % cycle.length])!
    invalidJumps.add(changedEdge)
  }
  const validHosts = effective.map(host => {
    if (invalidJumps.has(host.id)) {
      conflicts.add('hosts.' + host.id + '.proxyJumpId')
      host = { ...host, proxyJumpId: '', routeReview: true, ...(host.inherit && { inherit: host.inherit.filter(k => k !== 'proxyJumpId') }) }
    }
    if (!host.identityId || identityIds.has(host.identityId)) return host
    conflicts.add('hosts.' + host.id + '.identityId')
    return { ...host, identityId: '' }
  })
  const emptyCloud = { endpoint: '', username: '', password: '', lastBackup: '' }
  const before = base?.settings ?? createWorkspace().settings
  const { terminalColors: baseColors, ...baseSettings } = before
  const { terminalColors: localColors, ...localSettings } = local.settings
  const { terminalColors: remoteColors, ...remoteSettings } = remote.settings
  const terminalColors = baseColors && localColors && remoteColors
    ? mergeFields(baseColors, localColors, remoteColors, 'settings.terminalColors', conflicts)
    : chooseValue(baseColors, localColors, remoteColors, 'settings.terminalColors', conflicts)
  const document = syncDocumentSchema.parse({
    ...(groups.length && { groups }), hosts: validHosts, identities, snippets, ...(tunnels.length && { tunnels }),
    settings: { ...mergeFields(baseSettings, localSettings, remoteSettings, 'settings', conflicts), terminalColors },
    cloud: chooseValue(base?.cloud ?? emptyCloud, local.cloud, remote.cloud, 'cloud', conflicts),
    knownHosts: mergePins(base?.knownHosts ?? {}, local.knownHosts, remote.knownHosts, conflicts)
  })
  return { document, conflicts: [...conflicts] }
}
