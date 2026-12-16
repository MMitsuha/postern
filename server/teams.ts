import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { RequestError, transaction } from './database'
import type { Actor } from './accounts'
import { ops, type RoomInfo, type TeamOp } from '../src/shared/team'

type Frame = { seq: number; from: string; box: string }
type Room = {
  info: RoomInfo
  session: string
  invites: Record<string, string>
  connections: Map<string, string>
  dropped: number
  epoch: number
  receipts: Map<string, string>
  latest: number
  seq: number
  output: Frame[]
  input: Frame[]
}
function check(condition: unknown, message = '无权执行此操作。', status = 403): asserts condition {
  if (!condition) throw new RequestError(status, message)
}
export class Teams {
  private rooms = new Map<string, Room>()
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS team_keys(user INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, pub TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS team_members(team TEXT REFERENCES teams(id) ON DELETE CASCADE, pub TEXT REFERENCES team_keys(pub) ON DELETE CASCADE, role TEXT NOT NULL, PRIMARY KEY(team,pub));
      CREATE TABLE IF NOT EXISTS team_history(team TEXT REFERENCES teams(id) ON DELETE CASCADE,version INTEGER,actor TEXT,action TEXT,time INTEGER,count INTEGER,items TEXT,PRIMARY KEY(team,version));
      CREATE TABLE IF NOT EXISTS team_items(team TEXT REFERENCES teams(id) ON DELETE CASCADE, id TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(team,id));
      CREATE TABLE IF NOT EXISTS team_copies(team TEXT NOT NULL, item TEXT NOT NULL, pub TEXT NOT NULL, sender TEXT NOT NULL, data TEXT NOT NULL, secret TEXT,
        PRIMARY KEY(team,item,pub), FOREIGN KEY(team,item) REFERENCES team_items(team,id) ON DELETE CASCADE, FOREIGN KEY(team,pub) REFERENCES team_members(team,pub) ON DELETE CASCADE);
    `)
  }
  run(actor: Actor, body: unknown) {
    const request = ops.parse(body)
    for (const [id, r] of this.rooms) if (Date.now() - r.latest > 90000) this.rooms.delete(id)
    return transaction(this.db, () => this.handle(actor, request))
  }
  private handle(actor: Actor, r: TeamOp): unknown {
    const sql = (text: string) => this.db.prepare(text)
    if (r.op === 'register') {
      sql('INSERT OR IGNORE INTO team_keys(user,pub) VALUES(?,?)').run(actor.user, r.key)
      check(
        sql('SELECT pub FROM team_keys WHERE user=?').get(actor.user)?.pub === r.key,
        '团队公钥与本机同步口令不匹配。',
        409
      )
      return sql(
        'SELECT id,name FROM teams JOIN team_members ON teams.id=team_members.team WHERE pub=? ORDER BY name'
      ).all(r.key)
    }
    const me = sql('SELECT pub FROM team_keys WHERE user=?').get(actor.user)?.pub
    check(typeof me === 'string')
    if (r.op === 'create') {
      check(
        Number(sql('SELECT count(*) n FROM teams WHERE owner=?').get(actor.user)?.n) < 50,
        '已达到团队数量限制。',
        400
      )
      const id = randomUUID()
      sql('INSERT INTO teams(id,name,owner) VALUES(?,?,?)').run(id, r.name, actor.user)
      sql("INSERT INTO team_members VALUES(?,?,'owner')").run(id, me)
      return { id, name: r.name }
    }
    const team = r.team
    const info = sql(
      'SELECT id,name,revision,role FROM teams JOIN team_members ON teams.id=team_members.team WHERE id=? AND pub=?'
    ).get(team, me)
    check(info)
    const owner = info.role === 'owner'
    const members = () =>
      sql(
        'SELECT users.name username,m.pub AS key,role FROM team_members m JOIN team_keys k ON k.pub=m.pub JOIN users ON users.id=k.user WHERE m.team=?'
      ).all(team)
    const inside = (key: string) => !!sql('SELECT 1 FROM team_members WHERE team=? AND pub=?').get(team, key)
    if ('revision' in r) check(info.revision === r.revision, '团队内容已更新，请刷新再试。', 409)
    if (r.op === 'lookup') {
      check(owner)
      const match = sql(
        "SELECT name username,pub AS key,'viewer' role FROM team_keys JOIN users ON user=users.id WHERE name=? AND disabled=0"
      ).get(r.username)
      check(match, '请对方先登录并打开团队页面。', 404)
      return match
    }
    if (r.op === 'snapshot') {
      check(owner)
      const row = sql('SELECT items FROM team_history WHERE team=? AND version=?').get(team, r.version)
      check(row, '版本已过期。', 404)
      return JSON.parse(String(row.items))
    }
    if (r.op === 'view') {
      const group = members()
      const keys = sql('SELECT item,pub FROM team_copies WHERE team=? AND secret IS NOT NULL').all(team)
      const items = sql(
        'SELECT i.id,kind,sender,data,secret FROM team_items i JOIN team_copies c ON i.team=c.team AND i.id=c.item WHERE i.team=? AND c.pub=?'
      )
        .all(team, me)
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          data: { sender: row.sender, box: row.data },
          ...(row.secret && { secret: { sender: group.find((g) => g.role === 'owner')!.key, box: row.secret } }),
          granted: owner ? keys.filter((k) => k.item === row.id).map((k) => k.pub) : []
        }))
      const rooms = [...this.rooms.values()]
        .map((v) => v.info)
        .filter((room) => room.team === team && (room.owner === me || room.guests.includes(me)))
      const history = owner
        ? sql('SELECT version,actor,action,time,count FROM team_history WHERE team=? ORDER BY version DESC').all(team)
        : []
      return { id: team, name: info.name, revision: info.revision, members: group, items, rooms, history }
    }
    if (r.op === 'start') {
      const guests = Object.keys(r.invites)
      check(
        info.role !== 'viewer' && guests.length && guests.length <= 30 && guests.every((k) => k !== me && inside(k))
      )
      check(this.rooms.size < 100 && !this.rooms.has(r.id), '当前协作会话已满。', 409)
      const room: RoomInfo = {
        owner: me,
        team,
        id: r.id,
        name: r.name,
        control: null,
        guests,
        cols: r.cols,
        rows: r.rows
      }
      this.rooms.set(r.id, {
        info: room,
        session: actor.sessionId,
        invites: r.invites,
        connections: new Map(),
        dropped: 0,
        epoch: 0,
        receipts: new Map(),
        latest: Date.now(),
        seq: 0,
        output: [],
        input: []
      })
      return room
    }
    if (r.op === 'tick' || r.op === 'control' || r.op === 'stop' || r.op === 'join') {
      const room = this.rooms.get(r.id)
      check(room && room.info.team === team, '会话已结束。', 404)
      const host = room.info.owner === me && room.session === actor.sessionId
      if (r.op === 'stop') {
        check(host || owner)
        this.rooms.delete(r.id)
        return {}
      }
      if (r.op === 'control') {
        check(host && (!r.key || (room.info.guests.includes(r.key) && inside(r.key))))
        room.epoch++
        room.info.control = r.key
        room.input = []
        return {}
      }
      if (r.op === 'join') {
        check(room.info.guests.includes(me))
        room.connections.set(me, actor.sessionId)
        return { info: room.info, invite: room.invites[me] }
      }
      check(host || room.connections.get(me) === actor.sessionId)
      if (host) {
        room.latest = Date.now()
        if (r.cols && r.rows) {
          room.info.cols = r.cols
          room.info.rows = r.rows
        }
      }
      if (host) room.input = room.input.filter((f) => f.seq > r.after)
      const duplicate = !!r.packet && room.receipts.get(me) === r.packet
      if (r.box && !duplicate) {
        check(host || (room.info.control === me && r.epoch === room.epoch))
        check(r.box.length <= 180000, '消息过大。', 413)
        const target = host ? room.output : room.input
        if (!host)
          check(
            target.length < 512 && target.reduce((size, f) => size + f.box.length, 0) + r.box.length <= 750000,
            '等待发起人接收输入。',
            429
          )
        if (r.packet) room.receipts.set(me, r.packet)
        target.push({ seq: ++room.seq, from: me, box: r.box })
        let size = target.reduce((sum, f) => sum + f.box.length, 0)
        while (size > 750000 || target.length > 512) {
          const discarded = target.shift()!
          room.dropped = discarded.seq
          size -= discarded.box.length
        }
      }
      const { cols, rows, control } = room.info
      return {
        cols,
        rows,
        control,
        ack: r.packet,
        epoch: room.epoch,
        gap: !host && r.after < room.dropped,
        events: (host ? room.input : room.output).filter((f) => f.seq > r.after)
      }
    }
    if (r.op === 'delete') {
      check(owner)
      sql('DELETE FROM teams WHERE id=?').run(team)
      for (const [id, room] of this.rooms) if (room.info.team === team) this.rooms.delete(id)
      return {}
    }
    const group = members()
    const ownerKey = String(group.find((m) => m.role === 'owner')!.key)
    // Save only the owner's encrypted copies. Never roll back membership or recipient grants.
    if (['put', 'replace', 'restore', 'remove'].includes(r.op)) {
      const previous = sql(
        'SELECT i.id,kind,sender,data,secret FROM team_items i JOIN team_copies c ON c.team=i.team AND c.item=i.id WHERE i.team=? AND pub=?'
      )
        .all(team, ownerKey)
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          data: { sender: row.sender, box: row.data },
          ...(row.secret && { secret: { sender: ownerKey, box: row.secret } }),
          granted: []
        }))
      sql('INSERT INTO team_history VALUES(?,?,?,?,?,?,?)').run(
        team,
        info.revision,
        actor.username,
        r.op,
        Date.now(),
        previous.length,
        JSON.stringify(previous)
      )
    }
    if (r.op === 'restore' || r.op === 'replace') {
      if (r.op === 'restore') {
        check(owner)
        check(sql('SELECT 1 FROM team_history WHERE team=? AND version=?').get(team, r.version), '版本已过期。', 404)
        sql('DELETE FROM team_items WHERE team=?').run(team)
      }
      for (const row of r.op === 'restore' ? r.items : [r.row]) {
        const prior = sql('SELECT pub FROM team_copies WHERE team=? AND item=? AND secret IS NOT NULL').all(
          team,
          row.id
        )
        if (r.op === 'replace') {
          check(
            sql('SELECT kind FROM team_items WHERE team=? AND id=?').get(team, row.id)?.kind === row.kind,
            '条目已移除。',
            409
          )
          check(owner || (info.role === 'editor' && !prior.length))
          check(
            prior.every((m) => !!row.secrets[String(m.pub)]),
            '轮换须保留已有授权。',
            409
          )
          sql('DELETE FROM team_items WHERE team=? AND id=?').run(team, row.id)
        }
        for (const recipient of Object.keys(row.secrets))
          check(owner && row.kind === 'host' && (recipient === ownerKey || prior.some((m) => m.pub === recipient)))
        sql('INSERT INTO team_items VALUES(?,?,?)').run(team, row.id, row.kind)
        for (const m of group) {
          const k = String(m.key)
          check(row.data[k], '缺少加密副本。', 400)
          sql('INSERT INTO team_copies VALUES(?,?,?,?,?,?)').run(
            team,
            row.id,
            k,
            me,
            row.data[k],
            row.secrets[k] ?? null
          )
        }
      }
    } else if (r.op === 'invite') {
      check(owner && !inside(r.key) && members().length < 32)
      check(sql('SELECT 1 FROM team_keys WHERE pub=?').get(r.key))
      sql('INSERT INTO team_members VALUES(?,?,?)').run(team, r.key, r.role)
      for (const item of sql('SELECT id FROM team_items WHERE team=?').all(team)) {
        const data = r.data[String(item.id)]
        check(data, '邀请缺少条目。', 400)
        sql('INSERT INTO team_copies VALUES(?,?,?,?,?,NULL)').run(team, item.id, r.key, me, data)
      }
    } else if (r.op === 'member') {
      check(owner && r.key !== me && inside(r.key))
      if (r.role) sql('UPDATE team_members SET role=? WHERE team=? AND pub=?').run(r.role, team, r.key)
      else sql('DELETE FROM team_members WHERE team=? AND pub=?').run(team, r.key)
      for (const [id, room] of this.rooms)
        if (room.info.team === team && (room.info.owner === r.key || room.info.guests.includes(r.key)))
          this.rooms.delete(id)
    } else if (r.op === 'put') {
      check(info.role !== 'viewer' && (!r.secret || (owner && r.kind === 'host')))
      check(Number(sql('SELECT count(*) n FROM team_items WHERE team=?').get(team)?.n) < 500, '团队条目已满。', 400)
      check(!sql('SELECT 1 FROM team_items WHERE team=? AND id=?').get(team, r.id), '条目已存在。', 409)
      sql('INSERT INTO team_items VALUES(?,?,?)').run(team, r.id, r.kind)
      for (const member of members()) {
        const pub = String(member.key)
        check(r.data[pub], '缺少成员的加密副本。', 400)
        sql('INSERT INTO team_copies VALUES(?,?,?,?,?,?)').run(
          team,
          r.id,
          pub,
          me,
          r.data[pub],
          pub === me ? (r.secret ?? null) : null
        )
      }
    } else if (r.op === 'grant') {
      check(owner && r.key !== me && inside(r.key))
      check(sql('SELECT secret FROM team_copies WHERE team=? AND item=? AND pub=?').get(team, r.id, me)?.secret)
      sql('UPDATE team_copies SET secret=? WHERE team=? AND item=? AND pub=?').run(r.secret, team, r.id, r.key)
    } else if (r.op === 'remove') {
      check(
        owner ||
          (info.role === 'editor' &&
            !sql('SELECT 1 FROM team_copies WHERE team=? AND item=? AND secret IS NOT NULL').get(team, r.id))
      )
      sql('DELETE FROM team_items WHERE team=? AND id=?').run(team, r.id)
    }
    check(
      !sql(
        'SELECT 1 FROM team_copies WHERE team=? GROUP BY pub HAVING sum(length(data)+coalesce(length(secret),0))>6000000'
      ).get(team),
      '团队库超过容量限制。',
      413
    )
    sql(
      'DELETE FROM team_history WHERE team=? AND version NOT IN (SELECT version FROM team_history WHERE team=? ORDER BY version DESC LIMIT 30)'
    ).run(team, team)
    sql('UPDATE teams SET revision=revision+1 WHERE id=?').run(team)
    return {}
  }
}
