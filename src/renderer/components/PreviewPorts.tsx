import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type Ref, type SetStateAction } from 'react'
import { Copy, ExternalLink, Globe2, Pencil, Play, Plus, Smartphone, Square, Star } from 'lucide-react'
import { allowsMobilePreview, type PreviewInviteRequest } from '../../shared/preview-invite'
import type { Forward } from '../../shared/api'
import { matchesRoute } from '../../shared/connection-route'
import type { Tunnel, Workspace } from '../../shared/schema'
import { sameRoute } from '../../shared/tunnels'
import { api, errorMessage } from '../api'
import { addForward } from '../forwards'
import {
  endpoint, localPreviewUrl, matchesPreview, parsePreviewLink, previewRows,
  type PreviewListener, type PreviewService, type PreviewTarget
} from '../preview'
import type { ProjectPort } from '../session-layout'
import type { Notify, Session } from '../types'
import { Badge, Button, Field, IconButton, Modal, Presence } from './ui'
import './preview-ports.css'

export type PreviewPortsHandle = {
  open(): void
  activate(url: string): void
  observe(urls: string[]): void
  reset(): void
}

type Props = {
  ref: Ref<PreviewPortsHandle>
  session: Session
  workspace: Workspace
  update: (workspace: Workspace) => void
  forwards: Forward[]
  setForwards: Dispatch<SetStateAction<Forward[]>>
  notify: Notify
}

type Choice = 'direct' | 'forward'
type Current = () => boolean
const discoveryLimit = 32

function PortForm({ add, busy }: { add: (service: ProjectPort) => void; busy: boolean }) {
  const [host, setHost] = useState<ProjectPort['host']>('127.0.0.1')
  const [protocol, setProtocol] = useState<ProjectPort['protocol']>('http')
  const [name, setName] = useState('')
  const [port, setPort] = useState('')
  return <form className="preview-add" onSubmit={e => {
    e.preventDefault()
    if (busy || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return
    add({ name: name.trim(), port: Number(port), host, protocol })
    setName('')
    setPort('')
  }}>
    <Field label="端口名称"><input value={name} maxLength={100} placeholder="可选" onChange={e => setName(e.target.value)} /></Field>
    <Field label="远端地址"><select value={host} onChange={e => setHost(e.target.value === '::1' ? '::1' : '127.0.0.1')}>
      <option>127.0.0.1</option><option>::1</option>
    </select></Field>
    <Field label="远端端口"><input type="number" required min={1} max={65535} value={port} placeholder="5173" onChange={e => setPort(e.target.value)} /></Field>
    <Field label="协议"><select value={protocol} onChange={e => setProtocol(e.target.value === 'https' ? 'https' : 'http')}>
      <option value="http">HTTP</option><option value="https">HTTPS</option>
    </select></Field>
    <Button type="submit" disabled={busy} variant="primary"><Plus size={14} />添加并启动</Button>
  </form>
}

function Rename({ name, cancel, save }: { name: string; cancel: () => void; save: (value: string) => void }) {
  const [value, setValue] = useState(name)
  return <form className="preview-name" onSubmit={e => { e.preventDefault(); if (value.trim()) save(value.trim()) }}>
    <input autoFocus required aria-label="新名称" value={value} maxLength={100} onChange={e => setValue(e.target.value)} />
    <Button type="submit" disabled={!value.trim()}>确定</Button>
    <Button type="button" variant="ghost" onClick={cancel}>取消</Button>
  </form>
}

export function PreviewPorts({ ref, session, workspace, update, forwards, setForwards, notify }: Props) {
  const connected = session.status === 'connected'
  const [services, setServices] = useState<PreviewService[]>([])
  const [dialog, setDialog] = useState<'ports' | { target: PreviewTarget; origin: string } | null>(null)
  const [choice, setChoice] = useState<Choice>()
  const [remember, setRemember] = useState(false)
  const [inFlight, setInFlight] = useState(0)
  const busy = inFlight > 0
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [editing, setEditing] = useState('')
  const [sharing, setSharing] = useState('')
  const [minutes, setMinutes] = useState<PreviewInviteRequest['minutes']>(15)
  const generation = useRef(0)
  const pendingUrl = useRef('')
  const observed = useRef(new Set<string>())
  const rows = useMemo(() => previewRows(services, forwards, session.id), [services, forwards, session.id])
  const pending = rows.filter(row => row.service.source === '项目模板' && !row.live)

  function close() {
    pendingUrl.current = ''
    setDialog(null)
    setRemember(false)
    setEditing('')
    setSharing('')
    setError('')
    setFeedback('')
  }

  function reset() {
    generation.current++
    observed.current.clear()
    setServices((session.projectPorts ?? []).map(port => ({ ...port, source: '项目模板' })))
    setChoice(undefined)
    setInFlight(0)
    close()
  }

  useLayoutEffect(() => {
    reset()
    return () => { generation.current++; pendingUrl.current = '' }
  }, [session.id, session.host.id, session.attempt, connected])

  // Do not enqueue a render per chunk of terminal output or retain the raw URLs.
  function discover(targets: PreviewTarget[], clicked = false) {
    const additions: PreviewService[] = []
    let evicted: string | undefined
    for (const target of targets) {
      if (!clicked && observed.current.size >= discoveryLimit) break
      const key = endpoint(target)
      if (observed.current.has(key)) {
        if (clicked) setServices(list => list.map(s => endpoint(s) === key ? { ...s, protocol: target.protocol } : s))
        continue
      }
      if (services.some(service => endpoint(service) === key)) continue
      if (observed.current.size >= discoveryLimit) {
        evicted = observed.current.keys().next().value
        if (evicted) observed.current.delete(evicted)
      }
      observed.current.add(key)
      additions.push({ ...target, name: '', source: '终端发现' })
    }
    if (additions.length) setServices(list => [...list.filter(service => endpoint(service) !== evicted), ...additions])
  }

  function observe(urls: string[]) {
    if (!connected || observed.current.size >= discoveryLimit) return
    const targets: PreviewTarget[] = []
    for (const value of urls.slice(0, 128)) {
      const target = parsePreviewLink(value)
      if (typeof target === 'object') targets.push(target)
    }
    discover(targets)
  }

  async function perform(action: (current: Current) => Promise<void>) {
    if (!connected) return
    const token = generation.current
    const current = () => token === generation.current
    // Remembered link clicks may overlap. Disable panel controls until each visit settles.
    setInFlight(count => count + 1)
    setError('')
    setFeedback('')
    try { await action(current) }
    catch (e) {
      if (!current()) return
      const message = errorMessage(e)
      setError(message)
      notify(message, 'error')
    } finally { if (current()) setInFlight(count => count - 1) }
  }

  async function start(target: PreviewTarget, current: Current) {
    const live = await api.startPreview(session.id, target.host, target.port)
    if (!current()) return
    if (!matchesPreview(live, session.id, target)) throw new Error('转发目标已更改，请重试。')
    const rule = savedRoute(live)
    const item = rule && !live.ruleId ? { ...live, ruleId: rule.id } : live
    setForwards(list => addForward(list, item))
    return live
  }

  function openPage(value: string) {
    if (document.body.classList.contains('device-locked')) return
    const token = generation.current
    void api.openExternal(value).catch(() => {
      if (token === generation.current) notify('无法在浏览器中打开链接。', 'error')
    })
  }

  function visit(target: PreviewTarget, value: string, method: Choice) {
    if (method === 'direct') { openPage(value); return }
    void perform(async current => {
      const live = await start(target, current)
      if (live && current()) openPage(localPreviewUrl(target, live.localPort, value))
    })
  }

  function activate(value: string) {
    const target = parsePreviewLink(value)
    if (!target) { notify('无法打开无效或含凭据的链接。', 'error'); return }
    if (target === 'unsupported') { notify('预览仅支持 localhost、127.0.0.1 和 ::1 回环地址。', 'error'); return }
    if (target === 'external') { openPage(value); return }
    if (!connected) { notify('请先建立 SSH 连接。', 'error'); return }
    discover([target], true)
    if (choice) { visit(target, value, choice); return }
    pendingUrl.current = value
    setDialog({ target, origin: new URL(value).origin })
  }

  function confirm(method: Choice) {
    if (!dialog || dialog === 'ports' || !pendingUrl.current) return
    if (remember) setChoice(method)
    visit(dialog.target, pendingUrl.current, method)
    close()
  }

  function open() {
    if (!connected) return
    close()
    setDialog('ports')
  }

  useImperativeHandle(ref, () => ({ open, activate, observe, reset }))

  function savedRoute(live: PreviewListener) {
    return workspace.tunnels?.find(rule => rule.hostId === session.host.id && sameRoute(rule.route, live))
  }

  function favorite(live: PreviewListener, name: string, saved?: Tunnel) {
    const { localPort, remoteHost, remotePort } = live
    const draft: Tunnel = saved ? { ...saved, favorite: !saved.favorite } : {
      id: crypto.randomUUID(), hostId: session.host.id, name, favorite: true,
      route: { kind: 'local', localPort, remoteHost, remotePort }
    }
    void perform(async current => {
      const next = await api.saveTunnel(draft, saved)
      if (!current()) return
      update(next)
      // Pair the running preview with its saved row without restarting its local listener.
      if (!live.ruleId) setForwards(list => list.map(f => f.id === live.id ? { ...f, ruleId: draft.id } : f))
    })
  }

  function add(port: ProjectPort) {
    if (services.some(s => endpoint(s) === endpoint(port))) {
      setError('此端口已在列表中，请直接启动或重命名。')
      return
    }
    setServices(list => [{ ...port, source: '手动添加' }, ...list])
    void perform(async current => { await start(port, current) })
  }

  const canSave = dialog === 'ports' && !session.host.temporary && matchesRoute(session.host, session.route, workspace.hosts)
  const canShare = canSave && allowsMobilePreview(session.host)
  const hint = `${rows.length} 个端口，${pending.length} 个模板端口待启动`
  return <>
    <IconButton label="预览端口" disabled={!connected} onClick={open} aria-haspopup="dialog" aria-expanded={dialog === 'ports'} aria-description={hint}
      className={rows.length ? 'preview-toggle active' : 'preview-toggle'}>
      <Globe2 size={15} />
      {!!rows.length && <span title={hint}>{rows.length}</span>}
    </IconButton>
    <Presence>{dialog && dialog !== 'ports' && <Modal title="打开服务链接" onClose={close}
      subtitle={`可通过 SSH 访问「${session.host.name}」上的服务，或直接访问本机的同一地址。`}>
      <div className="form-body preview-confirm">
        <code>{dialog.origin}</code>
        <label className="check-label"><input type="checkbox" checked={remember}
          onChange={e => setRemember(e.target.checked)} />仅在本次连接记住选择</label>
        <div className="modal-actions">
          <Button variant="ghost" onClick={close}>取消</Button>
          <Button onClick={() => confirm('direct')}>直接在本机打开</Button>
          <Button variant="primary" disabled={busy} onClick={() => confirm('forward')}>转发并打开</Button>
        </div>
      </div>
    </Modal>}</Presence>
    <Presence>{dialog === 'ports' && <Modal title="预览端口" onClose={close} wide
      subtitle={`${session.host.name} · 仅监听本机 127.0.0.1，断开连接时停止转发。`}>
      <div className="form-body preview-panel">
        <PortForm add={add} busy={busy} />
        {error && <p className="form-error" role="alert">{error}</p>}
        {!!pending.length && <div className="preview-batch">
          <span>{pending.length} 个模板端口待启动</span>
          <Button disabled={busy} onClick={() => void perform(async current => {
            const failures: string[] = []
            for (const { service } of pending) {
              if (!current()) return
              try { await start(service, current) } catch (e) { failures.push(`${service.name} · ${errorMessage(e)}`) }
            }
            if (failures.length) throw new Error(failures.join('，'))
          })}><Play size={13} />启动模板端口</Button>
        </div>}
        {rows.length ? <div className="preview-list">{rows.map(({ service, live }) => {
          const key = endpoint(service)
          const saved = live && savedRoute(live)
          const name = service.name || saved?.name || `${service.protocol.toUpperCase()} · ${service.port}`
          const address = live && localPreviewUrl(service, live.localPort)
          return <div key={key} className="preview-row" role="group" aria-label={name}>
            <div className="preview-info">
              {editing === key ? <Rename name={name} cancel={() => setEditing('')} save={value => {
                observed.current.delete(key)
                setServices(list => service.source === '已有转发'
                  ? [{ ...service, source: '手动添加', name: value }, ...list]
                  : list.map(s => endpoint(s) === key ? { ...s, name: value } : s))
                setEditing('')
              }} /> : <div className="preview-name">
                <strong>{name}</strong>
                <IconButton label="重命名" onClick={() => setEditing(key)}><Pencil size={13} /></IconButton>
                <Badge>{service.source}</Badge>
              </div>}
              <div>远端 <code>{service.protocol}://{key}</code></div>
              {address && <div>本机 <code className="preview-address">{address}</code></div>}
            </div>
            {canShare && sharing === key ? <div className="preview-actions preview-invite">
              <span>手机需用同一账号连接这台主机，在「端口转发」中接收预览。</span>
              <select aria-label="邀请有效期" value={minutes} disabled={busy}
                onChange={e => setMinutes(Number(e.target.value) as PreviewInviteRequest['minutes'])}>
                {[5, 15, 30].map(n => <option value={n} key={n}>{n} 分钟</option>)}
              </select>
              <Button disabled={busy} onClick={() => setSharing('')}>取消</Button>
              <Button disabled={busy} variant="primary" onClick={() => void perform(async current => {
                const { host, port, protocol } = service
                const expires = await api.sendPreview({ sessionId: session.id, host, port, protocol, minutes })
                if (!current()) return
                setSharing('')
                setFeedback(`端口 ${port} 的邀请已发送，${new Date(expires).toLocaleTimeString()} 过期`)
              })}>发送邀请</Button>
            </div> : <div className="preview-actions">
              {canShare && <IconButton label="发送到手机" disabled={busy}
                onClick={() => { setSharing(key); setFeedback(''); setError('') }}><Smartphone size={16} /></IconButton>}
              {live && address ? <>
                {canSave && <IconButton label={saved?.favorite ? '取消收藏' : '加入收藏'} aria-pressed={!!saved?.favorite}
                  disabled={busy} onClick={() => favorite(live, name, saved)}>
                  <Star size={16} className={saved?.favorite ? 'star-filled' : ''} />
                </IconButton>}
                <IconButton label="复制地址" disabled={busy} onClick={() => void perform(async current => {
                  await navigator.clipboard.writeText(address)
                  if (current()) setFeedback('已复制本机地址')
                })}><Copy size={15} /></IconButton>
                <Button disabled={busy} onClick={() => void perform(async current => {
                  await api.stopForward(live.id)
                  if (current()) setForwards(list => list.filter(f => f.id !== live.id))
                })}><Square size={12} />停止</Button>
                <Button disabled={busy} variant="primary" onClick={() => openPage(address)}><ExternalLink size={13} />打开</Button>
              </> : <Button disabled={busy} onClick={() => void perform(async current => { await start(service, current) })}>
                <Play size={13} />启动
              </Button>}
            </div>}
          </div>
        })}</div> : <p className="field-hint">终端输出的本机回环链接会显示在这里。也可以手动添加服务端口。</p>}
        <div className="modal-actions">
          <span className="small" role="status">{feedback}</span>
          {choice && <Button variant="ghost" onClick={() => setChoice(undefined)}>
            {choice === 'forward' ? '已记住转发' : '已记住直接打开'} · 清除选择
          </Button>}
          <Button onClick={close}>完成</Button>
        </div>
      </div>
    </Modal>}</Presence>
  </>
}
