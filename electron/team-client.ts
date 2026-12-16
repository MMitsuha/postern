import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
  randomUUID
} from 'node:crypto'
import WebSocket from 'ws'
import { isDeepStrictEqual } from 'node:util'
import {
  assetSchema,
  credentialSchema,
  memberSchema,
  snapshot,
  summaries,
  summary,
  viewSchema,
  type Asset,
  type Envelope,
  type TeamOp,
  type TeamView,
  type TeamAction,
  type TeamResult,
  type TeamWire
} from '../src/shared/team'
import { syncEndpoint } from './sync'
import type { Store } from './store'

export function seal(key: Buffer, context: string, value: unknown) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}
export function unseal(key: Buffer, context: string, box: string): unknown {
  const data = Buffer.from(box, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  decipher.setAAD(Buffer.from(context))
  decipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'))
}
export class TeamKeys {
  private privateKey
  readonly me: string
  constructor(key: string, workspace: string) {
    const seed = createHmac('sha256', Buffer.from(key, 'hex'))
      .update('postern/team/x25519/v1/' + workspace)
      .digest()
    this.privateKey = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), seed]),
      type: 'pkcs8',
      format: 'der'
    })
    this.me = createPublicKey(this.privateKey).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex')
  }
  private shared(peer: string, context: string) {
    const publicKey = createPublicKey({
      key: Buffer.from('302a300506032b656e032100' + peer, 'hex'),
      type: 'spki',
      format: 'der'
    })
    return createHmac('sha256', diffieHellman({ privateKey: this.privateKey, publicKey }))
      .update(context)
      .digest()
  }
  wrap(to: string, context: string, value: unknown) {
    const label = [context, this.me, to].join(':')
    return seal(this.shared(to, label), label, value)
  }
  read(envelope: Envelope, context: string) {
    const label = [context, envelope.sender, this.me].join(':')
    return unseal(this.shared(envelope.sender, label), label, envelope.box)
  }
}

type Session = ReturnType<Store['teamSession']>
export class TeamClient {
  readonly keys: TeamKeys
  private session: Session
  constructor(private store: Store) {
    this.session = store.teamSession()
    this.keys = new TeamKeys(this.session.key, this.session.workspace)
  }
  current() {
    try {
      return this.store.teamSession().token === this.session.token
    } catch {
      return false
    }
  }
  live() {
    const url = syncEndpoint(this.session.endpoint).replace(/^http/, 'ws') + '/v2/live'
    return new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + this.session.token },
      maxPayload: 2000000,
      perMessageDeflate: false,
      handshakeTimeout: 7000
    })
  }
  async request(body: TeamOp) {
    if (!this.current()) throw new Error('团队账号已切换。')
    const response = await fetch(syncEndpoint(this.session.endpoint) + '/v2/team', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(body.op === 'tick' ? 6000 : 25000),
      headers: { Authorization: 'Bearer ' + this.session.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const raw = await response.text()
    if (raw.length > 20000000 || !this.current()) throw new Error('请求已过期或响应过大。')
    let result
    try {
      result = JSON.parse(raw)
    } catch {
      throw new Error('请升级团队同步服务。')
    }
    if (!response.ok) throw new Error(result?.error || '团队服务请求失败。')
    return result as unknown
  }
  async list() {
    return summaries.parse(await this.request({ op: 'register', key: this.keys.me }))
  }
  async wire(team: string) {
    return viewSchema.parse(await this.request({ op: 'view', team }))
  }
  decode(item: TeamWire['items'][number], team: string) {
    return assetSchema.parse(this.keys.read(item.data, team + '/' + item.id + '/asset'))
  }
  private credential(item: TeamWire['items'][number], team: string) {
    if (!item.secret) throw new Error('尚未获得该凭据的授权。')
    const value = credentialSchema.parse(this.keys.read(item.secret, team + '/' + item.id + '/secret'))
    if (!isDeepStrictEqual(value.asset, this.decode(item, team))) throw new Error('凭据与主机不匹配。')
    return value
  }
  async view(team: string): Promise<TeamView> {
    const wire = await this.wire(team)
    return {
      ...wire,
      me: this.keys.me,
      items: wire.items.map((item) => ({
        id: item.id,
        asset: this.decode(item, team),
        available: !!item.secret,
        granted: item.granted
      }))
    }
  }
  async resolve(team: string, id: string, expected: Asset) {
    const wire = await this.wire(team)
    const item = wire.items.find((i) => i.id === id)
    if (!item) throw new Error('共享主机已移除。')
    const asset = this.decode(item, team)
    if (asset.kind !== 'host' || !isDeepStrictEqual(asset, expected)) throw new Error('主机已变更，请刷新。')
    return { asset, secret: item.secret ? this.credential(item, team).secret : undefined }
  }
  async action(a: Exclude<TeamAction, { op: 'share' }>): Promise<TeamResult> {
    if (a.op === 'list') return { list: await this.list() }
    if (a.op === 'create') {
      await this.list()
      const team = summary.parse(await this.request(a))
      return { list: await this.list(), view: await this.view(team.id) }
    }
    if (a.op === 'delete') {
      await this.request(a)
      return { list: await this.list() }
    }
    const team = a.team
    if (a.op === 'edit' || a.op === 'restore') {
      const wire = await this.wire(team)
      if (a.revision !== wire.revision) throw new Error('团队已变化，请刷新。')
      const owner = wire.members.find((m) => m.role === 'owner')!.key
      const encode = (item: TeamWire['items'][number], asset: Asset, identity?: string) => {
        const id = item.id
        const data = Object.fromEntries(
          wire.members.map((m) => [m.key, this.keys.wrap(m.key, team + '/' + id + '/asset', asset)])
        )
        let value = item.secret ? this.credential(item, team).secret : undefined
        if (identity) {
          const record = this.store.workspace.identities.find((i) => i.id === identity)
          if (
            !record ||
            record.kind === 'agent' ||
            (record.syncMode && record.syncMode !== 'full') ||
            asset.kind !== 'host'
          )
            throw new Error('请选择允许完整同步的密码或私钥。')
          value = this.store.secrets[identity]
          if (!value?.password && !value?.privateKey) throw new Error('凭据不可用。')
        }
        const recipients = a.op === 'restore' ? [owner] : [...new Set([owner, ...item.granted])]
        const secrets = value
          ? Object.fromEntries(
              recipients.map((k) => [k, this.keys.wrap(k, team + '/' + id + '/secret', { asset, secret: value })])
            )
          : {}
        return { id, kind: asset.kind, data, secrets }
      }
      if (a.op === 'edit') {
        const item = wire.items.find((i) => i.id === a.id)
        if (!item || item.kind !== a.asset.kind) throw new Error('条目已变化。')
        await this.request({ op: 'replace', team, revision: a.revision, row: encode(item, a.asset, a.identity) })
      } else {
        const old = snapshot.parse(await this.request({ op: 'snapshot', team, version: a.version }))
        await this.request({ ...a, items: old.map((item) => encode(item, this.decode(item, team))) })
      }
      return { view: await this.view(team) }
    }
    if (a.op === 'add' || a.op === 'allow' || a.op === 'publish') {
      const wire = await this.wire(team)
      const revision = a.revision
      if (revision !== wire.revision) throw new Error('团队已更新，请刷新。')
      if (a.op === 'add') {
        const member = memberSchema.parse(await this.request({ op: 'lookup', team, username: a.username }))
        const data = Object.fromEntries(
          wire.items.map((i) => [i.id, this.keys.wrap(member.key, team + '/' + i.id + '/asset', this.decode(i, team))])
        )
        await this.request({ op: 'invite', team, revision, role: a.role, key: member.key, data })
      } else if (a.op === 'allow') {
        const item = wire.items.find((i) => i.id === a.id)
        if (!item || !wire.members.some((m) => m.key === a.key)) throw new Error('成员或条目已移除。')
        const secret = a.enabled
          ? this.keys.wrap(a.key, team + '/' + a.id + '/secret', this.credential(item, team))
          : null
        await this.request({ op: 'grant', team, revision, id: a.id, key: a.key, secret })
      } else {
        const id = randomUUID(),
          w = this.store.workspace
        let asset: Asset, secret: string | undefined
        if (a.kind === 'host') {
          const host = w.hosts.find((h) => h.id === a.source)
          if (!host || host.proxyJumpId || host.proxy || host.transport || host.routeReview)
            throw new Error('仅能发布普通 SSH 直连主机。')
          const { name, address, port, username, group } = host
          asset = { kind: 'host', name, address, port, username, group }
          if (a.credential) {
            const identity = w.identities.find((i) => i.id === host.identityId)
            const value = this.store.secrets[host.identityId]
            if (
              !identity ||
              identity.kind === 'agent' ||
              (identity.syncMode && identity.syncMode !== 'full') ||
              (!value?.password && !value?.privateKey)
            )
              throw new Error('凭据不可用，或此身份限制了同步。')
            secret = this.keys.wrap(this.keys.me, team + '/' + id + '/secret', { asset, secret: value })
          }
        } else {
          const snippet = w.snippets.find((s) => s.id === a.source)
          if (!snippet) throw new Error('片段不存在。')
          asset = { kind: 'snippet', name: snippet.name, group: snippet.group, command: snippet.command }
        }
        const data = Object.fromEntries(
          wire.members.map((m) => [m.key, this.keys.wrap(m.key, team + '/' + id + '/asset', asset)])
        )
        await this.request({ op: 'put', team, revision, id, kind: a.kind, data, secret })
      }
    } else if (a.op !== 'view') await this.request(a)
    return { view: await this.view(team) }
  }
}
