import { useEffect, useState } from 'react'
import { api, errorMessage } from '../api'
import type { Asset, TeamAction, TeamView } from '../../shared/team'
import { Button, Field } from './ui'
import { Feedback, terminalHost, type ToolProps } from './Integrations'

export function TeamPanel(props: ToolProps) {
  const [list, setList] = useState<{ id: string; name: string }[]>([]),
    [team, show] = useState<TeamView>()
  const [name, setName] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  async function run(action: TeamAction) {
    wait(true)
    fail('')
    try {
      const result = await api.team(action)
      if (result.list) setList(result.list)
      if (action.op === 'delete') show(undefined)
      else if (result.view) show(result.view)
      else if (result.list?.length) {
        const id = result.list.find((t) => t.id === team?.id)?.id ?? result.list[0].id
        show((await api.team({ op: 'view', team: id })).view)
      } else show(undefined)
      if (action.op === 'create') setName('')
    } catch (e) {
      fail(errorMessage(e))
      if (action.op === 'list' || action.op === 'view') show(undefined)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void run({ op: 'list' })
  }, [])
  return (
    <>
      <p className="field-hint">成员需使用同一自托管服务的加密同步账号。首次打开会登记团队公钥，个人内容不会自动共享。</p>
      <div className="tool-row">
        <select
          aria-label="选择团队"
          disabled={busy}
          value={team?.id ?? ''}
          onChange={(e) => void run({ op: 'view', team: e.target.value })}
        >
          {!team && <option value="">选择工作区</option>}
          {list.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <Button disabled={busy} onClick={() => void run({ op: 'list' })}>
          刷新
        </Button>
        <input
          placeholder="新工作区名称"
          aria-label="新工作区名称"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button variant="primary" disabled={!name.trim() || busy} onClick={() => void run({ op: 'create', name })}>
          创建
        </Button>
      </div>
      <Feedback>{error}</Feedback>
      {team && (
        <fieldset className="team-panel" disabled={busy}>
          <TeamDetails key={team.id} {...props} data={team} run={run} />
        </fieldset>
      )}
    </>
  )
}

const roles = { owner: '所有者', viewer: '只读', editor: '编辑者' }
const sections = { items: '共享内容', members: '成员与权限', rooms: '实时协作', history: '版本历史' }
const historyLabels: Record<string, string> = { put: '发布前', replace: '更新前', remove: '删除前', restore: '恢复前' }

function TeamDetails({
  data,
  run,
  workspace,
  active,
  open,
  insert
}: ToolProps & { data: TeamView; run: (a: TeamAction) => void }) {
  const [tab, setTab] = useState('items'),
    [username, user] = useState(''),
    [edit, canEdit] = useState(false)
  const [source, choose] = useState(''),
    [kind, change] = useState<'host' | 'snippet'>('host'),
    [credential, include] = useState(false)
  const [guests, select] = useState<string[]>([])
  const [confirm, ask] = useState<{ message: string; action: TeamAction }>()
  const [preview, view] = useState('')
  const me = data.members.find((m) => m.key === data.me)!,
    owner = me.role === 'owner',
    write = me.role !== 'viewer'
  const other = data.members.filter((m) => m.key !== data.me)
  const team = data.id,
    revision = data.revision
  const hosts = workspace.hosts.filter((h) => !h.transport && !h.proxy && !h.proxyJumpId && !h.routeReview)
  const [editing, setEditing] = useState<{ id: string; asset: Asset; identity?: string }>()
  useEffect(() => {
    setEditing(undefined)
    ask(undefined)
  }, [revision])
  const selected = hosts.find((h) => h.id === source)
  const identity = workspace.identities.find((i) => i.id === selected?.identityId)
  const allowSecret =
    owner &&
    kind === 'host' &&
    identity &&
    identity.kind !== 'agent' &&
    (!identity.syncMode || identity.syncMode === 'full')
  const current =
    active && !active.host.local && !active.host.peripheral && !active.host.transport && !active.host.team
      ? active
      : undefined
  return (
    <>
      <div className="segmented" role="group" aria-label="团队工作区">
        {Object.entries(sections).map(([key, label]) => (key !== 'history' || owner) && (
          <button
            key={key}
            className={tab === key ? 'active' : ''}
            aria-pressed={tab === key}
            onClick={() => {
              setTab(key)
              ask(undefined)
              view('')
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'history' && owner && (
        <>
          <p className="field-hint">
            保留最近 30 次内容修改前的版本。恢复将生成新版本，保留成员，凭据仅所有者可用，其他成员需重新授权。
          </p>
          {!data.history?.length && <p>暂无可恢复的版本</p>}
          {data.history?.map((change) => (
            <div key={change.version} className="tool-row">
              <div className="tool-title">
                <strong>
                  版本 {change.version} · {change.count} 项
                </strong>
                <small>
                  {new Date(change.time).toLocaleString()} · {change.actor} · {historyLabels[change.action] ?? change.action}
                </small>
              </div>
              <Button onClick={() => run({ op: 'restore', team, revision, version: change.version })}>
                恢复此版本
              </Button>
            </div>
          ))}
        </>
      )}
      {confirm && (
        <div className="tool-section">
          <p>{confirm.message}</p>
          <div className="modal-actions">
            <Button onClick={() => ask(undefined)}>取消</Button>
            <Button
              variant="danger"
              onClick={() => {
                run(confirm.action)
                ask(undefined)
              }}
            >
              确认
            </Button>
          </div>
        </div>
      )}
      {tab === 'items' && (
        <>
          {write && (
            <div className="tool-section">
              <div className="tool-row">
                <select
                  aria-label="条目类型"
                  value={kind}
                  onChange={(e) => {
                    change(e.target.value as typeof kind)
                    choose('')
                    include(false)
                  }}
                >
                  <option value="host">直连主机</option>
                  <option value="snippet">命令片段</option>
                </select>
                <select
                  aria-label={kind === 'host' ? '个人主机' : '个人命令片段'}
                  value={source}
                  onChange={(e) => {
                    choose(e.target.value)
                    include(false)
                  }}
                >
                  <option value="">{kind === 'host' ? '选择主机' : '选择命令片段'}</option>
                  {(kind === 'host' ? hosts : workspace.snippets).map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                      {'address' in row ? ' · ' + row.address : ''}
                    </option>
                  ))}
                </select>
                <Button
                  disabled={!source}
                  onClick={() =>
                    ask({
                      message: kind === 'host' ? '发布主机副本？全体成员都能查看主机信息。' : '发布命令片段副本？全体成员都能查看片段原文。',
                      action: { op: 'publish', team, revision, source, kind, credential: !!allowSecret && credential }
                    })
                  }
                >
                  发布到团队
                </Button>
              </div>
              {allowSecret && (
                <label className="check-label">
                  <input type="checkbox" checked={credential} onChange={(e) => include(e.target.checked)} />
                  附带身份「{identity.name}」的加密凭据，初始仅自己可用
                </label>
              )}
              <p className="field-hint">共享副本可单独编辑，个人修改不会自动同步。{kind === 'snippet' && '请勿在片段里写入密码。'}</p>
            </div>
          )}
          {!data.items.length && <p className="field-hint">暂无共享条目。</p>}
          {data.items.map(({ asset, id, available, granted }) => (
            <div className="tool-section" key={id}>
              <div className="tool-row">
                <div className="tool-title">
                  <strong>{asset.name}</strong>
                  <small>
                    {asset.kind === 'host'
                      ? asset.username +
                        '@' +
                        asset.address +
                        ':' +
                        asset.port +
                        (available ? ' · 凭据已授权' : ' · 自备密码')
                      : asset.group ? '命令片段 · ' + asset.group : '命令片段'}
                  </small>
                </div>
                {asset.kind === 'host' ? (
                  <Button
                    onClick={() =>
                      open({
                        ...terminalHost(asset.name, asset.address, asset.port),
                        username: asset.username,
                        team: { kind: 'shared', team, id, asset },
                        sharedCredential: available
                      })
                    }
                  >
                    连接
                  </Button>
                ) : (
                  <Button aria-expanded={preview === id} onClick={() => view(preview === id ? '' : id)}>
                    {preview === id ? '收起命令' : '查看命令'}
                  </Button>
                )}
                {write && <Button onClick={() => setEditing({ id, asset })}>编辑</Button>}
                {write && (
                  <Button
                    onClick={() =>
                      ask({
                        message: '从团队移除「' + asset.name + '」及其授权？',
                        action: { op: 'remove', team, revision, id }
                      })
                    }
                  >
                    移除
                  </Button>
                )}
              </div>
              {editing?.id === id && (
                <div className="team-panel">
                  <Field label="共享名称">
                    <input
                      required
                      value={editing.asset.name}
                      onChange={(e) => setEditing({ ...editing, asset: { ...editing.asset, name: e.target.value } })}
                    />
                  </Field>
                  <Field label="分组">
                    <input
                      value={editing.asset.group}
                      onChange={(e) => setEditing({ ...editing, asset: { ...editing.asset, group: e.target.value } })}
                    />
                  </Field>
                  {editing.asset.kind === 'host' ? (
                    <>
                      {(['address', 'port', 'username'] as const).map((field, i) => (
                        <Field key={field} label={['地址', '端口', '用户名'][i]}>
                          <input
                            type={field === 'port' ? 'number' : 'text'}
                            value={String((editing.asset as Extract<Asset, { kind: 'host' }>)[field])}
                            onChange={(e) =>
                              setEditing({
                                ...editing,
                                asset: {
                                  ...editing.asset,
                                  [field]: field === 'port' ? Number(e.target.value) : e.target.value
                                }
                              })
                            }
                          />
                        </Field>
                      ))}
                      {owner && (
                        <Field label="轮换团队凭据" hint="更新团队副本并保留成员授权。请先更新服务器上的密码或公钥。">
                          <select
                            value={editing.identity ?? ''}
                            onChange={(e) => setEditing({ ...editing, identity: e.target.value || undefined })}
                          >
                            <option value="">保留当前凭据</option>
                            {workspace.identities
                              .filter((i) => i.kind !== 'agent' && (!i.syncMode || i.syncMode === 'full'))
                              .map((i) => (
                                <option key={i.id} value={i.id}>
                                  {i.name}
                                </option>
                              ))}
                          </select>
                        </Field>
                      )}
                    </>
                  ) : (
                    <Field label="命令" hint="请勿在片段里写入密码。">
                      <textarea
                        rows={5}
                        value={editing.asset.command}
                        onChange={(e) => {
                          if (editing.asset.kind === 'snippet')
                            setEditing({ ...editing, asset: { ...editing.asset, command: e.target.value } })
                        }}
                      />
                    </Field>
                  )}
                  <div className="tool-row">
                    <Button onClick={() => setEditing(undefined)}>取消</Button>
                    <Button variant="primary" onClick={() => run({ op: 'edit', team, revision, ...editing })}>
                      保存更新
                    </Button>
                  </div>
                </div>
              )}
              {asset.kind === 'snippet' && preview === id && (
                <>
                  <pre className="code-block">{asset.command}</pre>
                  <Button
                    disabled={!active || /[\x00-\x1f\x7f]/.test(asset.command.trimEnd())}
                    onClick={() => insert(asset.command.trimEnd())}
                  >
                    插入当前终端（仅单行）
                  </Button>
                </>
              )}
              {owner && available && (
                <details>
                  <summary>逐人管理此主机的凭据</summary>
                  {other.map((m) => (
                    <label key={m.key} className="check-label">
                      <input
                        type="checkbox"
                        checked={granted.includes(m.key)}
                        onChange={(e) =>
                          run({ op: 'allow', team, revision, id, key: m.key, enabled: e.target.checked })
                        }
                      />
                      {m.username} · {m.key.slice(0, 12)}
                    </label>
                  ))}
                  <p className="field-hint">撤销会阻止后续获取，无法收回已获得的副本或断开已建立的连接。</p>
                </details>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'members' && (
        <>
          <p className="field-hint">
            只读成员可查看和连接。编辑者可发布、移除普通条目及发起协作。只有所有者能管理成员及凭据。添加前请对方先打开团队页面。
          </p>
          {owner && (
            <div className="tool-row">
              <input
                aria-label="成员账号"
                value={username}
                onChange={(e) => user(e.target.value)}
                placeholder="同步账号名"
              />
              <label className="check-label">
                <input type="checkbox" checked={edit} onChange={(e) => canEdit(e.target.checked)} />
                编辑者
              </label>
              <Button
                disabled={!username.trim()}
                onClick={() =>
                  ask({
                    message: '允许 ' + username + ' 查看团队全部共享条目？',
                    action: { op: 'add', team, revision, username, role: edit ? 'editor' : 'viewer' }
                  })
                }
              >
                添加成员
              </Button>
            </div>
          )}
          {data.members.map((m) => (
            <div className="tool-row" key={m.key}>
              <div className="tool-title">
                <strong>
                  {m.username} · {roles[m.role]}
                </strong>
                <small title={m.key}>{m.key}</small>
              </div>
              {owner && m.key !== data.me && (
                <>
                  <Button
                    onClick={() =>
                      run({ op: 'member', team, revision, key: m.key, role: m.role === 'editor' ? 'viewer' : 'editor' })
                    }
                  >
                    {m.role === 'editor' ? '改为只读' : '授予编辑权'}
                  </Button>
                  <Button
                    onClick={() =>
                      ask({
                        message: '移除 ' + m.username + ' 并结束其参与的共享会话？',
                        action: { op: 'member', team, revision, key: m.key, role: null }
                      })
                    }
                  >
                    移除
                  </Button>
                </>
              )}
            </div>
          ))}
          {owner && (
            <Button
              variant="danger"
              onClick={() =>
                ask({
                  message: '永久删除团队「' + data.name + '」的全部共享内容？',
                  action: { op: 'delete', team, revision }
                })
              }
            >
              删除团队工作区
            </Button>
          )}
        </>
      )}
      {tab === 'rooms' && (
        <>
          {write && current ? (
            <div className="tool-section">
              <strong>共享 {current.host.name} 的后续终端输出</strong>
              <p className="field-hint">
                请确认终端不会显示敏感内容。加入者默认只读，授予输入权后可在你的登录身份下执行命令。
              </p>
              {other.map((m) => (
                <label key={m.key} className="check-label">
                  <input
                    type="checkbox"
                    checked={guests.includes(m.key)}
                    onChange={(e) => select(e.target.checked ? [...guests, m.key] : guests.filter((k) => k !== m.key))}
                  />
                  {m.username}
                </label>
              ))}
              <Button
                disabled={!guests.length}
                onClick={() => run({ op: 'share', team, revision, guests, sessionId: current.id, cols: 100, rows: 32 })}
              >
                开始共享
              </Button>
            </div>
          ) : (
            <p className="field-hint">编辑者和所有者可从已连接的个人 SSH 终端发起共享。点击刷新查看邀请。</p>
          )}
          {data.rooms.map((room) => (
            <div key={room.id} className="tool-section">
              <strong>
                {room.name} · {data.members.find((m) => m.key === room.owner)?.username}
              </strong>
              {room.owner === data.me ? (
                <div className="tool-row">
                  <select
                    aria-label="输入权"
                    value={room.control ?? ''}
                    onChange={(e) => run({ op: 'control', team, id: room.id, key: e.target.value || null })}
                  >
                    <option value="">我来输入</option>
                    {other
                      .filter((m) => room.guests.includes(m.key))
                      .map((m) => (
                        <option key={m.key} value={m.key}>
                          交给 {m.username}
                        </option>
                      ))}
                  </select>
                  <Button onClick={() => run({ op: 'stop', team, id: room.id })}>停止共享</Button>
                </div>
              ) : (
                <Button
                  onClick={() =>
                    open({ ...terminalHost(room.name, 'collaboration', 0), team: { kind: 'room', team, id: room.id } })
                  }
                >
                  加入协作
                </Button>
              )}
            </div>
          ))}
        </>
      )}
    </>
  )
}
