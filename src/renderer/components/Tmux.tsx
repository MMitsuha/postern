import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Pencil, Plus, RefreshCw, Send, TerminalSquare } from 'lucide-react'
import type { Settings } from '../../shared/schema'
import { tmuxNameHint, validTmuxName, type TmuxSession } from '../../shared/tmux'
import { api, errorMessage } from '../api'
import { navigationLocked } from '../terminal-navigation'
import { sessionEndpoint, sessionLabel, type Notify, type Session } from '../types'
import { Button, Field, IconButton, Modal } from './ui'
import { TmuxTerminal } from './TmuxTerminal'
import './tmux.css'

export type TmuxHandle = { open(): void }
type Props = {
  ref: Ref<TmuxHandle>
  session: Session
  settings: Settings
  active: boolean
  disabled: boolean
  notify: Notify
  onSend?: (name: string) => void
  onReturn?: () => void
  pendingName?: string
  onConsumed?: () => void
}

type Review = { kind: 'resume' | 'handoff'; name: string }
type Page = Review | { kind: 'manage' } | { kind: 'terminal'; name: string; attempt?: number }

export function Tmux(props: Props) {
  const { id, host, tool, route } = props.session
  if (tool || host.local || host.transport || host.peripheral || host.team || host.sharedCredential) return null
  const scope = JSON.stringify([id, ...[...(route ?? []), host].map(h =>
    [h.id, h.address, h.port, h.username, h.identityId, h.proxyJumpId, h.proxy])])
  return <ScopedTmux key={scope} {...props} />
}

function ScopedTmux({ ref, session, settings, active, disabled, notify, onSend, pendingName, onConsumed, onReturn }: Props) {
  const [page, setPage] = useState<Page>()
  const consumed = useRef<string | undefined>(undefined)
  const connected = session.status === 'connected'
  const ready = active && connected && !disabled
  const returning = useRef(false)
  const close = () => { returning.current = true; setPage(undefined) }

  useImperativeHandle(ref, () => ({ open() {
    if (ready && !page && !navigationLocked()) setPage({ kind: 'manage' })
  } }))
  useEffect(() => {
    if (page || pendingName) return api.onLock(status => { if (status.locked) setPage(undefined) })
  }, [!!page, pendingName])
  useEffect(() => {
    if (!returning.current || page) return
    returning.current = false
    if (ready && !navigationLocked() && !document.querySelector('dialog[open]')) onReturn?.()
  }, [ready, page, onReturn])
  useLayoutEffect(() => {
    if (page?.kind === 'terminal' && (!connected || page.attempt !== session.attempt)) {
      // Keep only the name in this pane, across retries to the same login and route.
      setPage({ kind: 'resume', name: page.name })
    } else if (!ready && (page?.kind === 'manage' || page?.kind === 'terminal')) setPage(undefined)
  }, [ready, connected, session.attempt, page])
  useEffect(() => {
    if (!pendingName) { consumed.current = undefined; return }
    if (!ready || page || consumed.current === pendingName || navigationLocked()) return
    consumed.current = pendingName
    if (validTmuxName(pendingName)) setPage({ kind: 'handoff', name: pendingName })
    else notify(tmuxNameHint, 'error')
    onConsumed?.()
  }, [ready, page, pendingName, onConsumed, notify])

  if (!ready || !page || navigationLocked()) return null
  if (page.kind === 'terminal') {
    if (page.attempt !== session.attempt) return null
    return <TmuxTerminal session={session} settings={settings} name={page.name} onSend={onSend}
      onClose={error => {
        close()
        if (error && !navigationLocked()) notify(error, 'error')
      }} />
  }
  return <Sessions key={session.attempt} session={session} review={page.kind === 'manage' ? undefined : page}
    onEnter={name => setPage({ kind: 'terminal', name, attempt: session.attempt })} onSend={onSend} onClose={close} />
}

function Sessions({ session, review, onEnter, onSend, onClose }: {
  session: Session
  review?: Review
  onEnter: (name: string) => void
  onSend?: (name: string) => void
  onClose: () => void
}) {
  const [rows, setRows] = useState<TmuxSession[]>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [editing, setEditing] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const sessionId = session.id
  const title = !review ? 'tmux 会话' : review.kind === 'resume' ? '恢复 tmux 会话？' : '进入接力的 tmux 会话？'
  const target = review && rows?.find(item => item.name === review.name)
  const loading = !rows && !error
  const duplicate = name !== editing && rows?.some(row => row.name === name)
  const valid = !!rows && validTmuxName(name) && name !== editing && !duplicate

  useEffect(() => {
    let live = true
    void api.tmux({ action: 'list', sessionId }).then(list => {
      if (live && !navigationLocked() && list) setRows(list)
    }).catch(e => { if (live && !navigationLocked()) setError(errorMessage(e)) })
    return () => { live = false }
  }, [sessionId, revision])

  function refresh() {
    setRows(undefined)
    setError('')
    setRevision(value => value + 1)
  }
  function edit(value: string) {
    setEditing(value)
    setName(value)
    setError('')
    field.current?.focus()
    field.current?.select()
  }
  async function save() {
    if (!valid || saving || navigationLocked()) return
    setSaving(true)
    try {
      await api.tmux(editing ? { action: 'rename', sessionId, name: editing, newName: name }
        : { action: 'create', sessionId, name })
      setName('')
      setEditing('')
      refresh()
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }

  return <Modal title={title} subtitle={sessionLabel(session) + ' · ' + sessionEndpoint(session)} onClose={onClose} wide={!review}>
    <div className="form-body tmux-manager">
      {review ? <div className="tmux-review">
        <code>{review.name}</code>
        {target && <p className="field-hint">{counts(target)}。进入后，各设备的输入和输出会同步显示。</p>}
        {rows && !target && <p role="alert" className="form-error">指定的 tmux 会话已不存在，请确认会话名或刷新列表。</p>}
      </div> : <>
        <form onSubmit={event => { event.preventDefault(); void save() }} className="tmux-create">
          <Field label={editing ? '重命名 ' + editing : '新会话名称'} hint={tmuxNameHint}>
            <input ref={field} autoFocus disabled={saving || !rows} value={name} maxLength={64} spellCheck={false}
              placeholder="例如 build" aria-invalid={!!name && (!validTmuxName(name) || duplicate)}
              onChange={event => { setName(event.target.value); setError('') }} />
          </Field>
          <div className="tmux-actions">
            {editing && <Button type="button" onClick={() => edit('')} disabled={saving}>取消</Button>}
            <Button type="submit" variant="primary" disabled={!valid} busy={saving}>
              {!editing && <Plus size={14} />}{editing ? '确认重命名' : '创建'}
            </Button>
          </div>
        </form>
        {duplicate && <p role="alert" className="form-error">此名称的 tmux 会话已存在。</p>}
        {rows && (rows.length ? <ul className="tmux-list" aria-label="远端 tmux 会话">
          {rows.map(row => <li key={row.name}>
            <div className="tmux-summary">
              <code dir="auto">{row.name}</code>
              <span className="field-hint">{counts(row)}</span>
            </div>
            {validTmuxName(row.name) ? <div className="tmux-actions">
              <IconButton label={'重命名 ' + row.name} disabled={saving} onClick={() => edit(row.name)}><Pencil size={15} /></IconButton>
              {onSend && <IconButton label={'发送 ' + row.name + ' 到设备'} disabled={saving}
                onClick={() => { onClose(); onSend(row.name) }}><Send size={15} /></IconButton>}
              <Button aria-label={'进入 ' + row.name} disabled={saving} onClick={() => onEnter(row.name)}>
                <TerminalSquare size={14} />进入
              </Button>
            </div> : <span className="field-hint">名称不受支持，仅供查看</span>}
          </li>)}
        </ul> : <p className="field-hint">此账号还没有 tmux 会话。创建后可从这里进入。</p>)}
      </>}
      {loading && <p role="status" className="field-hint">正在读取远端会话…</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="modal-actions">
        <Button variant="ghost" onClick={refresh} disabled={saving || loading}><RefreshCw size={14} />刷新</Button>
        <Button onClick={onClose}>返回终端</Button>
        {review && target && <Button variant="primary" onClick={() => onEnter(target.name)}>
          {review.kind === 'resume' ? '恢复会话' : '进入会话'}
        </Button>}
      </div>
    </div>
  </Modal>
}

function counts(row: TmuxSession) {
  return row.windows + ' 个窗口 · ' + row.clients + ' 个客户端已连接'
}
