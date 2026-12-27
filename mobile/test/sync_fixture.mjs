import { registerHooks } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { strict as assert } from 'node:assert'

// Load the product TypeScript modules directly; the desktop uses bundler resolution.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('?raw')) {
      const source = readFileSync(new URL(specifier, context.parentURL), 'utf8')
      return next('data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(source)), context)
    }
    return next(context.parentURL?.endsWith('.ts') && specifier.startsWith('.')
      ? specifier + '.ts' : specifier, context)
  }
})
const { createSyncServer } = await import('../../server/service.ts')
const { deriveSyncKey, sealWorkspace, openWorkspace, encryptedDocument } = await import('../../electron/crypto.ts')
const { syncDocumentSchema } = await import('../../src/shared/sync.ts')
const directory = mkdtempSync(join(tmpdir(), 'postern-sync-test-'))
const { server, store, close } = createSyncServer(directory)
const password = 'sample-user-password'
const { workspaceId } = await store.accounts.create('tester', password, { session: {kind: 'desktop', label: 'Mac'} })
const key = await deriveSyncKey('test-only-sync-passphrase', workspaceId)
const host = { id: 'a', name: 'Alpha', address: 'a.example', port: 22, username: 'alice', group: '', favorite: false, identityId: 'one', note: 'desktop', startupCommand: 'pwd', agentForward: true }
const identity = { id: 'one', kind: 'password', name: 'Dev', username: '', fingerprint: '', publicKey: '', createdAt: '', secret: { password: 'ssh-only-secret' } }
const { vault, ...empty } = encryptedDocument('')
const initial = syncDocumentSchema.parse({
  ...empty, hosts: [host, { ...host, id: 'b', address: 'b.example', proxyJumpId: 'a', identityId: 'two' },
    { ...host, id: 'blocked', address: 'blocked.example', routeReview: true }],
  identities: [identity, { ...identity, id: 'two', kind: 'key', secret: { privateKey: 'fake-key', passphrase: 'ssh-key-phrase' } }],
  cloud: { ...empty.cloud, password: 'cloud-secret' }, knownHosts: { '[a.example]:22': 'SHA256:abc\nSHA256:def' },
  snippets: [{ id: 'c', name: 'status', command: 'ls', group: '' }],
  tunnels: [{ id: 'd', name: 'tunnel', hostId: 'a', favorite: true, route: {kind:'dynamic', localPort: 3000} }]
})
function write(doc) {
  const document = encryptedDocument(sealWorkspace(doc, key))
  store.sync(1, { baseRevision: store.revision(1) || null, document }, 'Mac')
}
function read() {
  const outer = store.pull(1, 0).document
  assert.deepEqual(outer, encryptedDocument(outer.vault))
  return openWorkspace(outer, key)
}
write(initial)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
console.log(server.address().port)
try {
  for await (const command of createInterface({ input: process.stdin })) {
    if (command === 'stop') break
    if (command === 'desktop-notes' || command === 'phone-notes') {
      const {deviceNotes, sendDeviceNote, loadProjects, saveProjects} = await import('../../electron/continuity.ts')
      const {hostRef} = await import('../../src/shared/continuity.ts')
      const session = await store.accounts.login('tester', password, {kind:'desktop', label:'Mac'})
      const source = { endpoint:'http://127.0.0.1:' + server.address().port, workspace:workspaceId, key, token:session.token }
      if (command === 'desktop-notes') {
        await sendDeviceNote(source, host, { kind:'file', path:'/var/日志.txt', line:72 })
        await sendDeviceNote(source, host, { kind:'tmux', name:'build' })
        await saveProjects(source, 0, [{id:crypto.randomUUID(), name:'示例', snippetIds:['c'],
          entries:[{...hostRef(host), cwd:'/srv/site', ports:[{ name:'web', host:'::1', port:5173, protocol:'http' }]}]}])
      } else {
        const [command] = await deviceNotes(source)
        assert.equal(command.text,'echo 早上好')
        const projects = await loadProjects(source)
        assert.equal(projects.revision, 2)
        assert.equal(projects.items[0].name, '手机更新')
        assert.equal(projects.items[0].entries[0].ports[0].port, 5173)
      }
    } else if (command === 'preview') {
      const { sendPreviewInvite } = await import('../../electron/preview-invite.ts')
      const session = await store.accounts.login('tester',password,{kind:'desktop',label:'Mac'})
      await sendPreviewInvite({ endpoint: 'http://127.0.0.1:' + server.address().port, token: session.token, workspace: workspaceId, key },
        host, { host: '127.0.0.1', port: 5173, protocol: 'http', minutes: 5 })
    } else if(command==='mobile'){
      const {workspace_id}=store.db.prepare('SELECT workspace_id FROM users WHERE id=2').get()
      const remoteKey=await deriveSyncKey('device-passphrase',workspace_id)
      const doc=openWorkspace(store.pull(2,0).document,remoteKey)
      assert.equal(doc.snippets[0].command,'date')
      assert.equal(doc.tunnels[0].route.localPort,4500)
      assert.equal(doc.identities[0].secret.password,'one')
      assert.equal(doc.hosts[0].identityId,doc.identities[0].id)
      doc.snippets[0].command='pwd'
      doc.tunnels[0].route.localPort=4501
      store.sync(2,{baseRevision:store.revision(2),document:encryptedDocument(sealWorkspace(doc,remoteKey)),requestId:'abcdef01'.repeat(8)},'desktop')
    } else if(command==='invite'){
      const {TeamClient}=await import('../../electron/team-client.ts')
      const session=await store.accounts.login('tester',password,{kind:'desktop',label:'Mac'})
      const client=new TeamClient({teamSession:()=>({endpoint:'http://127.0.0.1:'+server.address().port,workspace:workspaceId,key,token:session.token}),workspace:initial,secrets:{one:{password:'team-private'}}})
      await client.list()
      const team=(await client.action({op:'create',name:'interop'})).view.id
      await client.action({op:'add',team,revision:1,username:'phone',role:'editor'})
      const view=(await client.action({op:'publish',team,revision:2,kind:'host',source:initial.hosts[0].id,credential:true})).view
      await client.action({op:'allow',team,revision:3,id:view.items[0].id,key:view.members.find(m=>m.username==='phone').key,enabled:true})
    } else if (command === 'rotation' || command === 'restored') {
      const { TeamClient } = await import('../../electron/team-client.ts')
      const session = await store.accounts.login('tester', password, { kind: 'desktop', label: 'Mac' })
      const client = new TeamClient({ teamSession: () => ({ endpoint: 'http://127.0.0.1:' + server.address().port, workspace: workspaceId, key, token: session.token }) })
      const team = (await client.list()).find(t => t.name === 'collaboration').id
      const { items } = await client.view(team)
      const resolved = await client.resolve(team, items[0].id, items[0].asset)
      if (command === 'rotation') {
        assert.equal(resolved.asset.name, 'rotated')
        assert.equal(resolved.secret.password, 'two')
      } else {
        assert.equal(resolved.asset.name, 'original')
        assert.equal(resolved.secret, undefined)
      }
    } else if (command === 'race') {
      // Simulate a desktop update between the mobile pull and push.
      server.prependListener('request', function race(request) {
        if (request.url !== '/v2/push') return
        server.off('request', race)
        const doc = read()
        doc.hosts[0].group = 'remote'
        write(doc)
      })
    } else if (command === 'check') {
      const doc = read()
      const extra = doc.hosts.pop()
      assert.equal(extra.address, 'phone.example')
      assert.equal(extra.identityId, '')
      assert.deepEqual(doc, { ...initial, hosts: [{...initial.hosts[0], group: 'remote', favorite: true}, ...initial.hosts.slice(1)] })
    } else if (command === 'deleted') {
      assert.equal(read().hosts.length, 3)
    } else if (command === 'revoke') {
      const mobile = store.accounts.sessions(1, 0).find(s => s.label === 'iPhone')
      store.accounts.revoke(1, mobile.id)
    } else throw new Error('unexpected command')
    console.log('ok')
  }
} finally {
  close()
  store.close()
  rmSync(directory, { recursive: true, force: true })
}
