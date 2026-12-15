import { describe, expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { syncDocumentSchema, type SyncDocument } from '../src/shared/sync'
import { mergeDocuments } from '../src/shared/sync-merge'

function document(): SyncDocument {
  return {
    settings: createWorkspace().settings,
    hosts: [{ id: 'h', name: 'Prod', address: 'example.org', port: 22, username: 'u', identityId: 'i', note: '', group: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }],
    identities: [{ id: 'i', name: 'Login', kind: 'password', username: 'u', createdAt: '', publicKey: '', fingerprint: '', secret: { password: 'credential' } }],
    snippets: [{ id: 's', name: 'List', group: '', command: 'ls' }],
    cloud: { endpoint: '', username: '', password: '', lastBackup: '' },
    knownHosts: {}
  }
}

describe('sync wire validation', () => {
  it('only accepts WebDAV URLs the desktop can apply', () => {
    const doc = document()
    for (const endpoint of ['invalid', 'http://example.org', 'https://user@example.org', 'https://example.org/?token=unsafe']) {
      expect(syncDocumentSchema.safeParse({ ...doc, cloud: { ...doc.cloud, endpoint } }).success).toBe(false)
    }
    for (const endpoint of ['', 'http://localhost:7000/', 'https://example.org/dav']) {
      expect(syncDocumentSchema.safeParse({ ...doc, cloud: { ...doc.cloud, endpoint } }).success).toBe(true)
    }
  })
  it('requires full settings, unique ids, complete credentials and valid host references', () => {
    const doc = document()
    expect(syncDocumentSchema.parse(doc)).toEqual(doc)
    for (const input of [
      { ...doc, settings: {} }, { ...doc, snippets: [...doc.snippets, ...doc.snippets] },
      { ...doc, identities: [] }, { ...doc, identities: [{ ...doc.identities[0], secret: {} }] },
      { ...doc, syncPassword: 'irrelevant' }
    ]) expect(syncDocumentSchema.safeParse(input).success).toBe(false)
  })
})

describe('server three-way merge', () => {
  it('merges tunnel favorites independently of route edits and drops orphaned rules', () => {
    const base = document()
    base.tunnels = [{ id: 't', name: 'web', hostId: 'h', favorite: false, route: { kind: 'dynamic', localPort: 1080 } }]
    const local = structuredClone(base), remote = structuredClone(base)
    local.tunnels![0].favorite = true
    remote.tunnels![0].route = { kind: 'dynamic', localPort: 1081 }
    expect(mergeDocuments(base, local, remote).document.tunnels).toEqual([{ ...remote.tunnels![0], favorite: true }])
    remote.hosts = []
    delete remote.tunnels
    expect(mergeDocuments(base, local, remote).document.tunnels ?? []).toEqual([])
  })
  it('never splices a startup command onto another device’s destination', () => {
    const base = document(), a = document(), b = document()
    a.hosts[0].startupCommand = 'pwd'
    a.hosts[0].favorite = true
    b.hosts[0].address = 'new.example'
    for (const [local, remote] of [[a, b], [b, a]]) {
      const result = mergeDocuments(base, local, remote)
      expect(result.document.hosts[0]).toEqual({ ...remote.hosts[0], favorite: true })
      expect(result.conflicts).toEqual(['hosts.h.connection'])
    }
  })
  it('round-trips terminal preferences, merges edits to separate colors, and canonicalizes imported pin sets', () => {
    const base = document()
    base.settings.terminalTheme = 'custom'
    base.settings.terminalColors = { foreground: '#ffffff', background: '#222222', cursor: '#eeeeee' }
    const pins = Array.from({ length: 10 }, (_, i) => 'SHA256:' + String(i).repeat(43))
    base.knownHosts['[prod]:22'] = pins.join('\n')
    const local = structuredClone(base), remote = structuredClone(base)
    local.settings.terminalColors!.cursor = '#ff0000'
    local.settings.rightClickAction = 'paste'
    remote.settings.terminalColors!.background = '#000000'
    remote.knownHosts['[prod]:22'] = [...pins].reverse().join('\n')
    const merged = mergeDocuments(base, local, remote)
    expect(merged.conflicts).toEqual([])
    expect(merged.document.settings).toMatchObject({ rightClickAction: 'paste', terminalColors: { background: '#000000', cursor: '#ff0000' } })
    expect(merged.document.knownHosts).toEqual(base.knownHosts)
  })
  it('rejects invalid jump graphs and repairs cycles or missing gateways produced by concurrent edits', () => {
    const base = document()
    base.hosts.push({ ...base.hosts[0], id: 'jump' })
    const local = structuredClone(base), remote = structuredClone(base)
    remote.hosts[0].proxyJumpId = 'jump'
    local.hosts[1].proxyJumpId = 'h'
    const cycle = structuredClone(remote)
    cycle.hosts[1].proxyJumpId = 'h'
    expect(syncDocumentSchema.safeParse(cycle).success).toBe(false)
    expect(mergeDocuments(base, local, remote)).toEqual({ document: { ...remote, hosts: [remote.hosts[0], { ...remote.hosts[1], routeReview: true }] }, conflicts: ['hosts.jump.proxyJumpId'] })
    local.hosts.pop()
    const merged = mergeDocuments(base, local, remote)
    expect(merged.document.hosts).toEqual([{ ...base.hosts[0], routeReview: true }])
    expect(merged.conflicts).toEqual(['hosts.h.proxyJumpId'])
  })
  it('seeds the account including credentials and keeps both devices’ first-contact additions', () => {
    const local = document(), remote = document()
    expect(mergeDocuments(null, local, null)).toEqual({ document: local, conflicts: [] })
    local.settings.fontSize = 17
    remote.settings.terminalTheme = 'ink'
    remote.hosts[0].note = 'already saved'
    local.hosts.push({ ...local.hosts[0], id: 'local' })
    remote.hosts.push({ ...remote.hosts[0], id: 'remote' })
    const merged = mergeDocuments(null, local, remote)
    expect(merged.document.settings).toMatchObject({ fontSize: 17, terminalTheme: 'ink' })
    expect(merged.document.hosts.map(host => host.id)).toEqual(['h', 'remote', 'local'])
    expect(merged.document.hosts[0].note).toBe('already saved')
    expect(merged.conflicts).toEqual(['hosts.h'])
  })
  it('merges independent fields and keeps the accepted value for concurrent edits even on retry', () => {
    const base = document(), local = document(), remote = document()
    local.hosts[0].favorite = true
    local.hosts[0].port = 2222
    remote.hosts[0].note = 'new note'
    remote.hosts[0].port = 1234
    local.settings.fontSize = 13
    remote.settings.fontSize = 15
    const merged = mergeDocuments(base, local, remote)
    expect(merged.document.hosts[0]).toMatchObject({ favorite: true, note: 'new note', port: 1234 })
    expect(merged.document.settings.fontSize).toBe(15)
    expect(merged.conflicts.sort()).toEqual(['hosts.h.connection', 'settings.fontSize'])
    expect(mergeDocuments(base, local, merged.document).document).toEqual(merged.document)
  })
  it('deletes edited records and clears host references after identity deletion', () => {
    const base = document(), local = document(), remote = document()
    remote.identities = []
    remote.hosts[0].identityId = ''
    local.identities[0].name = 'changed'
    local.hosts.push({ ...local.hosts[0], id: 'new' })
    remote.snippets[0].command = 'pwd'
    local.snippets = []
    const merged = mergeDocuments(base, local, remote)
    expect(merged.document.identities).toEqual([])
    expect(merged.document.hosts.map(host => host.identityId)).toEqual(['', ''])
    expect(merged.document.snippets).toEqual([])
    expect(merged.conflicts.sort()).toEqual(['hosts.new.identityId', 'identities.i', 'snippets.s'])
  })
  it('merges identity metadata and credentials as a unit, and WebDAV account credentials as a unit', () => {
    const base = document(), local = document(), remote = document()
    local.identities[0].name = 'local edit'
    remote.identities[0].secret.password = 'remote credential'
    local.cloud.endpoint = 'https://local.example/'
    remote.cloud = { endpoint: 'https://remote.example/', username: 'user', password: 'cloud credential', lastBackup: '' }
    const merged = mergeDocuments(base, local, remote)
    expect(merged.document.identities).toEqual(remote.identities)
    expect(merged.document.cloud).toEqual(remote.cloud)
    expect(merged.conflicts.sort()).toEqual(['cloud', 'identities.i'])
  })
  it('invalidates differing pins and keeps the marker across stale replay until locally reverified', () => {
    const base = document(), local = document(), remote = document()
    local.knownHosts = { 'example.org:22': 'SHA256:first', 'local:22': 'SHA256:local' }
    remote.knownHosts = { 'example.org:22': 'SHA256:second', 'remote:22': 'SHA256:remote' }
    const merged = mergeDocuments(null, local, remote)
    expect(merged.document.knownHosts).toEqual({ 'example.org:22': '', 'local:22': 'SHA256:local', 'remote:22': 'SHA256:remote' })
    expect(merged.conflicts).toContain('knownHosts')
    expect(mergeDocuments(base, local, merged.document).document).toEqual(merged.document)
    const reverified = structuredClone(merged.document)
    reverified.knownHosts['example.org:22'] = 'SHA256:confirmed'
    expect(mergeDocuments(merged.document, reverified, merged.document).document).toEqual(reverified)
    expect(mergeDocuments(merged.document, merged.document, reverified).document).toEqual(reverified)
  })
})
