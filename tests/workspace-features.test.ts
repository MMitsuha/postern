import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DeviceLock, CommandHistory } from '../electron/device'
import { Store } from '../electron/store'
import { identityInputSchema, hostSchema, groupSchema } from '../src/shared/schema'
import { syncDocumentSchema } from '../src/shared/sync'
import { mergeDocuments } from '../src/shared/sync-merge'
import { editGroup, groupPaths, inheritHost } from '../src/shared/groups'
import { applyHostEdit } from '../src/shared/edit'
import { applyHostBatch } from '../src/shared/host-batch'
import { echoedCommand, suggestions } from '../src/shared/commands'

vi.mock('electron', () => ({
  app: {}, systemPreferences: { canPromptTouchID: () => false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => Buffer.from(value),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString() })
  }
}))
const host = hostSchema.parse({ id:'one', name:'web', address:'example.org', port:22, username:'ops', group:'team/prod', note:'', favorite:false, identityId:'' })
let dir: string, store: Store
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(),'postern-features-'))
  store = new Store(dir)
  await store.load()
})
afterEach(async () => { await rm(dir,{recursive:true,force:true}) })

describe('device-only features', () => {
  it('starts locked, checks current password before a change, locks after idle time', async () => {
    const lock = new DeviceLock(dir,vi.fn())
    const setup = { pin:'fixture-only-123', current:'', biometric:false, minutes:1, disable:false }
    await lock.authenticate('',setup)
    expect(await readFile(join(dir,'device-lock.json'),'utf8')).not.toContain(setup.pin)
    const restarted = new DeviceLock(dir,vi.fn())
    await restarted.load()
    expect(restarted.locked).toBe(true)
    await restarted.authenticate(setup.pin)
    restarted.idle(59)
    expect(restarted.locked).toBe(false)
    restarted.idle(60)
    expect(restarted.locked).toBe(true)
    await expect(restarted.authenticate(null)).rejects.toThrow()
    await expect(lock.authenticate('wrong',{...setup,disable:true})).rejects.toThrow()
    expect(lock.status().enabled).toBe(true)
  })
  it('isolates history and removes it when disabled', async () => {
    const history = new CommandHistory(dir,true)
    const run = (command: string) => history.run({host:'a',command})
    expect((await run('pwd')).commands).toEqual([])
    await history.run({host:'a',enabled:true})
    await Promise.all([run('pwd'),run('ls'),run('pwd'),run('export TOKEN=test')])
    expect((await history.run({host:'a'})).commands).toEqual(['pwd','ls'])
    expect((await history.run({host:'b'})).commands).toEqual([])
    await history.run({host:'a',enabled:false})
    expect((await history.run({host:'a',enabled:true})).commands).toEqual([])
  })
  it('only accepts single-line echoed commands and ranks matching history before snippets', () => {
    expect(echoedCommand('user@server:~$ docker ps')).toBe('docker ps')
    for (const line of ['Password: sample', '$ echo TOKEN=x', '$ curl --password test', '$  hidden', '$ one\ntwo']) expect(echoedCommand(line)).toBe('')
    expect(suggestions('doc',['pwd','docker ps'],['docker ps','docker info','docker\nps'])).toEqual(['docker ps','docker info'])
  })
})

describe('group defaults and labels', () => {
  it('resolves parent and child settings, respecting explicit overrides in batch edits', () => {
    const w=store.workspace
    w.hosts=[{...host,tags:['web']},{...host,id:'jump',group:''}]
    editGroup(w,{id:'team',port:2222,proxyJumpId:'jump'},undefined,false,true)
    editGroup(w,{id:'team/prod',username:'deploy'},undefined,false,true)
    expect(groupPaths(w)).toEqual(['team','team/prod'])
    expect(groupSchema.parse({id:'team/prod'})).not.toHaveProperty('proxyJumpId')
    expect(w.hosts[0]).toMatchObject({port:2222,username:'deploy',proxyJumpId:'jump'})
    applyHostBatch(w,structuredClone([w.hosts[0]]),{kind:'edit',changes:{port:2000}})
    editGroup(w,{id:'team',port:2223,proxyJumpId:'jump'},w.groups![0])
    expect(w.hosts[0].port).toBe(2000)
    expect(inheritHost({...host,inherit:['port']},w.groups).port).toBe(2223)
    expect(()=>editGroup(w,{id:'team/prod',proxyJumpId:'one'},w.groups![0],false,true)).toThrow()
  })
  it('does not lose labels added during an unrelated edit, including on sync', () => {
    const w=store.workspace
    w.hosts=[host]
    const base=store['syncDocument']()
    w.hosts=[{...host,tags:['database']}]
    applyHostEdit(w,{...host,name:'changed'},host)
    expect(w.hosts[0].tags).toEqual(['database'])
    const merged=mergeDocuments(base,store['syncDocument'](),base)
    expect(merged.document.hosts[0].tags).toEqual(['database'])
  })
})

describe('identity replacement and selective sync', () => {
  const input=identityInputSchema.parse({name:'test', username:'ops', kind:'password',password:'fixture'})
  it('keeps the id and host links, and detects stale updates', async () => {
    const first=(await store.createIdentity(input)).identities[0]
    store.workspace.hosts=[{...host,identityId:first.id}]
    const next=await store.createIdentity({...input,password:'changed'},first)
    expect(next.hosts[0].identityId).toBe(first.id)
    expect(store.secrets[first.id].password).toBe('changed')
    await expect(store.createIdentity(input,first)).rejects.toThrow('变更')
  })
  it('rotates an SSH key in place and rejects a malformed replacement', async () => {
    const key=identityInputSchema.parse({name:'key',username:'ops',kind:'key',generate:true})
    const first=(await store.createIdentity(key)).identities[0]
    const second=(await store.createIdentity(key,first)).identities[0]
    expect(second.id).toBe(first.id)
    expect(second.fingerprint).not.toBe(first.fingerprint)
    await expect(store.createIdentity({...key,generate:false,privateKey:'broken'},second)).rejects.toThrow()
    expect(store.workspace.identities[0].fingerprint).toBe(second.fingerprint)
  })
  it('keeps local and metadata-only secrets out of payloads and preserves local links on pull', async () => {
    const local=(await store.createIdentity({...input,syncMode:'local'})).identities[0]
    const meta=(await store.createIdentity({...input,syncMode:'metadata'})).identities[1]
    store.workspace.hosts=[{...host,identityId:local.id},{...host,id:'two',identityId:meta.id}]
    const wire=store['syncDocument']()
    expect(JSON.stringify(wire)).not.toContain('fixture')
    expect(JSON.stringify(wire)).not.toContain(local.id)
    expect(wire.identities[0].secret).toEqual({})
    const target=new Store(dir)
    target['applySync'](wire)
    expect(target.secrets[meta.id]).toEqual({})
    expect(target.backup().workspace.hosts[0].identityId).toBe('')
    store['applySync'](wire)
    expect(store.workspace.hosts[0].identityId).toBe(local.id)
    expect(store.secrets[meta.id].password).toBe('fixture')
    expect(store.secrets[local.id].password).toBe('fixture')
    expect(syncDocumentSchema.safeParse({...wire,identities:[{...wire.identities[0],secret:{password:'bad'}}]}).success).toBe(false)
  })
})
