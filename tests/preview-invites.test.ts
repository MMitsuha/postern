import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSyncServer } from '../server/service'
import { sendPreviewInvite } from '../electron/preview-invite'
import { previewInviteRequest } from '../src/shared/preview-invite'
import { hostSchema } from '../src/shared/schema'

const host = hostSchema.parse({ id: 'host-dev', name: 'machine', address: 'build.example.test', username: 'dev-user',
  port: 22, identityId: '', note: '', favorite: false, group: '' })
const target = { host: '127.0.0.1', port: 5173, protocol: 'http', minutes: 5 } as const
const session = { kind: 'desktop', label: 'test' } as const
const dirs: string[] = []
let app: ReturnType<typeof createSyncServer>
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'postern-previews-'))
  dirs.push(directory)
  app = createSyncServer(directory)
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw Error('No listener')
  const endpoint = 'http://127.0.0.1:' + addr.port
  const { token, workspaceId: workspace } = await app.store.accounts.create('preview', 'test-only-password', { session })
  const post = (body: unknown, bearer = token) => fetch(endpoint + '/v2/previews', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer }, body: JSON.stringify(body)
  })
  return { source: { token, workspace, key: randomBytes(32).toString('hex'), endpoint }, post }
}
afterEach(() => {
  vi.restoreAllMocks()
  app?.close()
  app?.store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('device preview invitations', () => {
  it('only delivers opaque invitations to devices on the same account without editing the vault', async () => {
    const { source, post } = await fixture()
    const phone = await app.store.accounts.login('preview', 'test-only-password', { ...session, label: 'phone' })
    const other = await app.store.accounts.create('unrelated', 'another-password', { session })
    const expiry = await sendPreviewInvite(source, host, target)
    expect(expiry).toBeGreaterThan(Date.now())
    const { items } = await (await post({ op: 'list' }, phone.token)).json()
    expect(items).toHaveLength(1)
    expect(items[0].expiresAt).toBe(expiry)
    expect(Object.keys(items[0]).sort()).toEqual(['box', 'expiresAt', 'id'])
    expect(JSON.stringify(items)).not.toContain(host.address)
    expect(await (await post({ op: 'list' }, other.token)).json()).toEqual({ items: [] })
    expect(app.store.revision(1)).toBe(0)
    expect((await post({ op: 'list' }, 'invalid')).status).toBe(401)
    app.store.accounts.revoke(1, app.store.accounts.authenticate(source.token, 'desktop').sessionId)
    expect(await (await post({ op: 'list' }, phone.token)).json()).toEqual({ items: [] })
  })

  it('removes an accepted invitation at its deadline even before the maintenance sweep', async () => {
    const { source, post } = await fixture()
    const expiry = await sendPreviewInvite(source, host, target)
    const now = vi.spyOn(Date, 'now').mockReturnValue(expiry - 1)
    expect((await (await post({ op: 'list' })).json()).items).toHaveLength(1)
    now.mockReturnValue(expiry)
    expect(await (await post({ op: 'list' })).json()).toEqual({ items: [] })
  })

  it('rejects expired, unbounded and non-loopback requests and limits the inbox', async () => {
    const { post } = await fixture()
    const row = { id: randomUUID(), box: randomBytes(180).toString('base64'), expiresAt: Date.now() + 60000 }
    for (const change of [{ expiresAt: 0 }, { expiresAt: Date.now() + 7200000 }, { path: '/private' }, { box: 'invalid' }]) {
      expect((await post({ op: 'send', ...row, ...change })).status).toBe(400)
    }
    for (let i = 0; i < 17; ++i) {
      expect((await post({ op: 'send', ...row, id: randomUUID() })).status).toBe(200)
    }
    expect((await (await post({ op: 'list' })).json()).items).toHaveLength(16)
    for (const change of [{ host: 'other.test' }, { port: 0 }, { protocol: 'file' }, { minutes: 99 }, { url: 'private' }]) {
      expect(previewInviteRequest.safeParse({ sessionId: 'a', ...target, ...change }).success).toBe(false)
    }
  })
})
