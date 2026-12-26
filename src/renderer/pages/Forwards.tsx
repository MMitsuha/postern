import { memo, useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { ArrowLeftRight, ArrowRight, Globe2, Pencil, Play, Plus, Radio, RotateCw, Search, Server, Square, Star, Trash2, Waypoints } from 'lucide-react'
import type { Forward } from '../../shared/api'
import { sameConnectionTarget, tunnelRouteSchema, type Host, type Tunnel, type Workspace } from '../../shared/schema'
import { sameRoute, sameTunnelTarget } from '../../shared/tunnels'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { api, errorMessage } from '../api'
import { addForward } from '../forwards'
import { Badge, Button, Presence, Empty, Field, IconButton, Modal, PageHeader } from '../components/ui'
import { PasswordDialog } from '../components/PasswordDialog'

const kinds = [
  { id: 'local' as const, label: '本地转发' },
  { id: 'remote' as const, label: '远程转发' },
  { id: 'dynamic' as const, label: '动态 SOCKS5' }
]
function endpoint(host: string, port: number) {
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}
function route(forward: Tunnel['route']): string {
  if (forward.kind === 'local') return `127.0.0.1:${forward.localPort} → ${endpoint(forward.remoteHost, forward.remotePort)}`
  if (forward.kind === 'remote') return `服务器 ${endpoint(forward.bindAddress, forward.bindPort)} → ${endpoint(forward.targetHost, forward.targetPort)}`
  return `127.0.0.1:${forward.localPort} → SOCKS5`
}
function defaultName(path: Tunnel['route']) {
  return path.kind === 'remote' ? '远程转发 · ' + path.bindPort : (path.kind === 'local' ? '本地转发 · ' : 'SOCKS5 · ') + path.localPort
}
type Props = {
  workspace: Workspace; update: (workspace: Workspace) => void
  onConnect: (host: Host, password?: string) => string | undefined
  session?: Session; sessions: Session[]; forwards: Forward[]
  setForwards: Dispatch<SetStateAction<Forward[]>>; notify: Notify
}
type Row = { id: string; rule?: Tunnel; live?: Forward; host?: Host; path: Tunnel['route'] }
type Pending = { sessionId: string; rule: Tunnel }
const filters = ['全部', '收藏', '运行中'] as const

export const ForwardsPage = memo(function ForwardsPage({ workspace, update, onConnect, session, sessions, forwards, setForwards, notify }: Props) {
  const [editor, setEditor] = useState<Tunnel | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Tunnel | null>(null)
  const [prompt, setPrompt] = useState<{ rule: Tunnel; host: Host } | null>(null)
  const [filter, setFilter] = useState<typeof filters[number]>('全部')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [stopErrors, setStopErrors] = useState<Record<string, string>>({})
  const waiting = useRef(new Map<string, Pending>())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const hosts = new Map(workspace.hosts.map(host => [host.id, host]))
  const rules = workspace.tunnels ?? []
  const running = new Map(forwards.map(item => [item.ruleId, item]))
  const rows: Row[] = rules.map(rule => ({
    id: rule.id, rule, live: running.get(rule.id), host: hosts.get(rule.hostId), path: rule.route
  }))
  // A synced deletion must not hide a live listener or prevent stopping it.
  const saved = new Set(rules.map(rule => rule.id))
  for (const live of forwards) {
    if (!live.ruleId || !saved.has(live.ruleId)) {
      rows.push({ id: live.id, live, host: sessions.find(s => s.id === live.sessionId)?.host, path: live })
    }
  }
  const needle = query.trim().toLowerCase()
  const visible = rows.filter(({ rule, live, host, path }) => {
    if ((filter === '收藏' && !rule?.favorite) || (filter === '运行中' && !live)) return false
    return [rule?.name, host?.name, host?.address, route(path), defaultName(path)].join(' ').toLowerCase().includes(needle)
  }).sort((a, b) => Number(!!b.rule?.favorite) - Number(!!a.rule?.favorite))
  const listRef = useListMotion<HTMLDivElement>(visible.map(row => row.id).join('|'))

  function mark(id: string, value: boolean) {
    setBusy(current => ({ ...current, [id]: value }))
  }
  async function perform(id: string, action: () => Promise<unknown>) {
    mark(id, true)
    setErrors(current => ({ ...current, [id]: '' }))
    try { await action() }
    catch (e) {
      if (!mounted.current) return
      const message = errorMessage(e)
      setErrors(current => ({ ...current, [id]: message }))
      notify(message, 'error')
    } finally { mark(id, false) }
  }
  async function stop(live: Forward) {
    try { await api.stopForward(live.id) }
    catch (error) {
      if (live.kind !== 'remote') throw error
      const message = errorMessage(error)
      setStopErrors(current => ({ ...current, [live.id]: message }))
      notify(message, 'error')
      return false
    }
    if (stopErrors[live.id]) setStopErrors(current => {
      const next = { ...current }
      delete next[live.id]
      return next
    })
    setForwards(current => current.filter(item => item.id !== live.id))
    return true
  }
  async function launch(rule: Tunnel, sessionId: string) {
    const next = await api.startTunnel(sessionId, rule)
    if (!mounted.current) { await api.stopForward(next.id); return }
    setForwards(current => addForward(current, next))
    notify('隧道已建立')
  }
  function connect(rule: Tunnel, host: Host, password?: string) {
    const sessionId = onConnect(host, password)
    if (!sessionId) return
    waiting.current.set(rule.id, { rule, sessionId })
    mark(rule.id, true)
    setErrors(current => ({ ...current, [rule.id]: '' }))
  }
  function start(rule: Tunnel, restart?: Forward) {
    const host = hosts.get(rule.hostId)
    if (!host || busy[rule.id]) return
    const owner = sessions.find(s => s.id === (restart?.sessionId ?? session?.id))
    const matches = (s: Session) => s.status === 'connected' && !s.host.temporary && s.host.id === host.id && sameConnectionTarget(s.host, host)
    const target = owner && matches(owner) ? owner : sessions.find(matches)
    if (restart && target?.id !== restart.sessionId) { notify('连接配置已更改，请先停止原隧道。', 'error'); return }
    if (target) {
      void perform(rule.id, async () => {
        if (restart && !await stop(restart)) return
        await launch(rule, target.id)
      })
    } else if (host.identityId) connect(rule, host)
    else setPrompt({ rule, host })
  }

  useEffect(() => {
    for (const [id, { rule, sessionId }] of waiting.current) {
      const owner = sessions.find(item => item.id === sessionId)
      if (owner?.status === 'connecting') continue
      waiting.current.delete(id)
      if (owner?.status === 'connected') void perform(id, () => launch(rule, sessionId))
      else {
        mark(id, false)
        setErrors(current => ({ ...current, [id]: owner?.error || '连接已关闭。' }))
      }
    }
  }, [sessions])

  const temporary = session?.host.temporary && session.status === 'connected' ? session : undefined
  const runningCount = rows.filter(row => row.live).length
  return <div className="page forwards-page">
    <PageHeader title="端口转发" subtitle="本地、远程与 SOCKS5 动态隧道；规则随工作区保存，可随时启动。"
      badge={runningCount > 0 ? <Badge variant="success"><span className="status-dot online" />{runningCount} 条运行中</Badge> : undefined}
      action={<Button variant="primary" onClick={() => setEditor('new')} disabled={!hosts.size && !temporary}><Plus size={15} />新建隧道</Button>} />
    {!!rows.length && <div className="tunnel-tools">
      <div className="segmented">{filters.map(value => <button key={value} type="button" aria-pressed={filter === value}
        className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{value}</button>)}</div>
      <label className="vault-search tunnel-search"><Search size={14} /><input type="search" aria-label="搜索隧道" placeholder="搜索名称、主机或端口" value={query} onChange={event => setQuery(event.target.value)} /></label>
    </div>}
    <div className="forward-list" ref={listRef}>{visible.map(({ id, rule, live, host, path }) => {
      const owner = live && sessions.find(item => item.id === live.sessionId)
      const changed = live && rule && (!sameRoute(path, live) || rule.hostId !== owner?.host.id)
      const Icon = path.kind === 'dynamic' ? Globe2 : path.kind === 'remote' ? Radio : ArrowLeftRight
      const disabled = !!busy[id]
      const stopError = live && stopErrors[live.id]
      const online = live && !stopError
      const state = disabled ? 'busy' : stopError ? 'warning' : live ? 'online' : 'stopped'
      return <div className={`forward-row kind-${path.kind} ${online ? 'is-live' : ''}`} key={id} data-motion-key={id}>
        <div className="forward-symbol" aria-hidden="true"><Icon size={20} /></div>
        <div className="tunnel-info">
          <div className="tunnel-title"><strong>{rule?.name ?? defaultName(path)}</strong>
            <span className={`tunnel-state ${state}`}><span className={`status-dot ${online ? 'online' : ''}`} />{disabled ? '处理中' : stopError ? '停止未确认' : live ? '运行中' : '已停止'}</span>
          </div>
          <div className="forward-route"><code>{route(live ?? path)}</code></div>
          <div className="tunnel-meta">
            <span className="tunnel-kind">{kinds.find(item => item.id === path.kind)?.label}</span>
            <span><Server size={12} />{owner?.host.name ?? host?.name}</span>
            {!rule && <span className="tag">临时</span>}
          </div>
          {changed && <p className="form-error">规则已更改，停止后可按新配置启动。</p>}
          {stopError && <p role="alert" className="form-error">{stopError}</p>}
          {errors[id] && <p role="alert" className="form-error">{errors[id]}</p>}
        </div>
        <div className="tunnel-actions">
          {rule && <IconButton label={rule.favorite ? '取消收藏' : '加入收藏'} aria-pressed={rule.favorite} disabled={disabled}
            onClick={() => void perform(id, async () => { update(await api.saveTunnel({ ...rule, favorite: !rule.favorite }, rule)) })}>
            <Star size={16} className={rule.favorite ? 'star-filled' : ''} />
          </IconButton>}
          {rule && !live && <>
            <IconButton label="编辑隧道" disabled={disabled} onClick={() => setEditor(rule)}><Pencil size={15} /></IconButton>
            <IconButton label="删除隧道" className="danger-hover" disabled={disabled} onClick={() => setDeleting(rule)}><Trash2 size={15} /></IconButton>
          </>}
          {rule && live && !changed && <IconButton label="重新启动" disabled={disabled || !!stopError} onClick={() => start(rule, live)}><RotateCw size={16} /></IconButton>}
          {live ? <Button variant={stopError ? 'danger' : 'secondary'} disabled={disabled} onClick={() => void perform(id, () => stop(live))}><Square size={12} />{stopError ? '重试停止' : '停止'}</Button>
            : rule && <Button variant="primary" disabled={disabled} onClick={() => start(rule)}><Play size={13} />启动</Button>}
        </div>
      </div>
    })}</div>
    {!visible.length && <Empty icon={<Waypoints size={30} strokeWidth={1.5} />} title={rows.length ? '没有匹配的隧道' : '暂无端口转发'}
      description={!hosts.size && !temporary ? '暂无可用主机。请先添加主机或建立临时连接。' : rows.length ? '试试其他筛选条件或关键词。' : '将远端服务映射到本机、把本机服务暴露给服务器，或建立 SOCKS5 代理。'} />}
    <Presence>{editor && <ForwardForm hosts={workspace.hosts} session={session} original={editor === 'new' ? undefined : editor}
      onClose={() => setEditor(null)} onSave={async (rule, run, temp) => {
        if (temp) {
          const live = await api.startForward({ ...rule.route, sessionId: temp.id })
          setForwards(list => addForward(list, live))
        } else {
          const next = await api.saveTunnel(rule, editor === 'new' ? undefined : editor)
          if (!mounted.current) return
          update(next)
          if (run) start(rule)
          else notify('隧道规则已保存')
        }
        setEditor(null); setFilter('全部'); setQuery('')
      }} />}</Presence>
    <Presence>{deleting && <Modal title="删除隧道规则？" subtitle={deleting.name} onClose={() => setDeleting(null)}>
      <div className="modal-actions"><Button onClick={() => setDeleting(null)}>取消</Button>
        <Button variant="danger" onClick={() => {
          const rule = deleting
          setDeleting(null)
          void perform(rule.id, async () => { update(await api.deleteTunnel(rule)) })
        }}>删除规则</Button>
      </div>
    </Modal>}</Presence>
    <Presence>{prompt && <PasswordDialog host={prompt.host} onClose={() => setPrompt(null)} onConnect={password => {
      const current = rules.find(item => item.id === prompt.rule.id)
      const host = hosts.get(prompt.host.id)
      if (host && current && sameTunnelTarget(current, prompt.rule) && sameConnectionTarget(host, prompt.host)) connect(current, host, password)
      else notify('主机或规则已更改，请重新核对。', 'error')
      setPrompt(null)
    }} />}</Presence>
  </div>
})

type FormProps = {
  session?: Session; hosts: Host[]; original?: Tunnel; onClose: () => void
  onSave: (rule: Tunnel, run: boolean, temporary?: Session) => Promise<void>
}

function ForwardForm({ session, hosts, original, onClose, onSave }: FormProps) {
  const path = original?.route
  const [hostId, setHostId] = useState(original?.hostId ?? session?.host.id ?? hosts[0]?.id ?? '')
  const [name, setName] = useState(original?.name ?? '')
  const [favorite, setFavorite] = useState(original?.favorite ?? false)
  const [kind, setKind] = useState<Tunnel['route']['kind']>(path?.kind ?? 'local')
  const [localPort, setLocalPort] = useState(path && path.kind !== 'remote' ? String(path.localPort) : '')
  const [remoteHost, setRemoteHost] = useState(path?.kind === 'local' ? path.remoteHost : '127.0.0.1')
  const [remotePort, setRemotePort] = useState(path?.kind === 'local' ? String(path.remotePort) : '')
  const [bindAddress, setBindAddress] = useState(path?.kind === 'remote' ? path.bindAddress : '127.0.0.1')
  const [bindPort, setBindPort] = useState(path?.kind === 'remote' ? String(path.bindPort) : '')
  const [targetHost, setTargetHost] = useState(path?.kind === 'remote' ? path.targetHost : '127.0.0.1')
  const [targetPort, setTargetPort] = useState(path?.kind === 'remote' ? String(path.targetPort) : '')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const temp = !original && session?.host.temporary && session.status === 'connected' ? session : undefined
  const temporary = temp?.host.id === hostId ? temp : undefined
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const run = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'start' || !!temporary
    const parsed = tunnelRouteSchema.safeParse(kind === 'local'
      ? { kind, localPort: Number(localPort), remoteHost, remotePort: Number(remotePort) }
      : kind === 'remote'
        ? { kind, bindAddress, bindPort: Number(bindPort), targetHost, targetPort: Number(targetPort) }
        : { kind, localPort: Number(localPort) })
    if (!parsed.success) { setError('请检查监听端口和目标地址。'); return }
    if (!temporary && !hosts.some(item => item.id === hostId)) { setError('所选主机已移除。'); return }
    setBusy(true); setError('')
    try {
      await onSave({ id: original?.id ?? crypto.randomUUID(), name: name.trim() || defaultName(parsed.data), favorite, hostId, route: parsed.data }, run, temporary)
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title={original ? '编辑隧道' : '新建隧道'} onClose={() => { if (!busy) onClose() }}>
    <form className="form-body" onSubmit={submit}>
      <Field label="SSH 主机">
        <select value={hostId} required onChange={event => setHostId(event.target.value)}>
          {temp && <option value={temp.host.id}>{temp.host.name} · 临时连接</option>}
          {hosts.map(host => <option key={host.id} value={host.id}>{host.name} · {host.username}@{endpoint(host.address, host.port)}</option>)}
        </select>
      </Field>
      {!temporary && <Field label="隧道名称"><input maxLength={100} placeholder="可选，默认使用转发类型和端口" value={name} onChange={event => setName(event.target.value)} /></Field>}
      <div className="segmented forward-kinds" role="group" aria-label="转发类型">{kinds.map(item => <button type="button" key={item.id} aria-pressed={kind === item.id} className={kind === item.id ? 'active' : ''} onClick={() => setKind(item.id)}>{item.label}</button>)}</div>
      {kind === 'local' && <>
        <Field label="本机监听端口" hint="1024–65535，仅监听 127.0.0.1。"><input autoFocus type="number" required min={1024} max={65535} value={localPort} onChange={e => setLocalPort(e.target.value)} /></Field>
        <div className="form-grid">
          <Field label="目标地址" hint="从服务器视角可访问的地址。"><input required value={remoteHost} onChange={e => setRemoteHost(e.target.value)} /></Field>
          <Field label="目标端口"><input type="number" required min={1} max={65535} value={remotePort} onChange={e => setRemotePort(e.target.value)} /></Field>
        </div>
      </>}
      {kind === 'remote' && <>
        <div className="form-grid">
          <Field label="远端监听地址" hint="服务器上监听的地址；0.0.0.0 会暴露给服务器可访问的网络。"><input required value={bindAddress} onChange={e => setBindAddress(e.target.value)} /></Field>
          <Field label="远端监听端口"><input autoFocus type="number" required min={1} max={65535} value={bindPort} onChange={e => setBindPort(e.target.value)} /></Field>
        </div>
        <div className="form-grid">
          <Field label="本机目标地址" hint="本机可访问的服务地址。"><input required value={targetHost} onChange={e => setTargetHost(e.target.value)} /></Field>
          <Field label="本机目标端口"><input type="number" required min={1} max={65535} value={targetPort} onChange={e => setTargetPort(e.target.value)} /></Field>
        </div>
      </>}
      {kind === 'dynamic' && <Field label="本机 SOCKS5 端口" hint="1024–65535，仅监听 127.0.0.1。应用连接此端口后，流量经 SSH 服务器转发。"><input autoFocus type="number" required min={1024} max={65535} value={localPort} onChange={e => setLocalPort(e.target.value)} /></Field>}
      {!temporary && <label className="check-label"><input type="checkbox" checked={favorite} onChange={event => setFavorite(event.target.checked)} />加入收藏</label>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" disabled={busy} onClick={onClose}>取消</Button>
        {!temporary && <Button type="submit" value="save" disabled={busy}>保存规则</Button>}
        <Button type="submit" value="start" variant="primary" busy={busy}>{original ? '保存并启动' : '建立隧道'}<ArrowRight size={14} /></Button>
      </div>
    </form>
  </Modal>
}
