import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, FileText, RefreshCw, Send, SquareTerminal, TextCursorInput } from 'lucide-react'
import { deviceItemSchema, matchesHostRef, type DeviceItem, type DeviceNote } from '../../shared/continuity'
import { api, errorMessage } from '../api'
import { navigationLocked } from '../terminal-navigation'
import { sessionEndpoint, sessionLabel, type Notify, type Session } from '../types'
import { Button, Field, IconButton, Modal } from './ui'
import './continuity.css'

type Props = {
  session: Session
  initial?: DeviceItem
  onReceive?: (item: DeviceItem) => void
  notify: Notify
  onClose: () => void
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString()
function describe(item: DeviceItem) {
  if (item.kind === 'tmux') return 'tmux · ' + item.name
  if (item.kind === 'file') return item.path + ' · 第 ' + item.line + ' 行'
  return '命令草稿'
}
function toItem(note: DeviceNote): DeviceItem {
  switch (note.kind) {
    case 'file': return { kind: note.kind, path: note.path, line: note.line }
    case 'tmux': return { kind: note.kind, name: note.name }
    case 'command': return { kind: note.kind, text: note.text }
  }
}

export function DeviceHandoff({ session, initial, onReceive, notify, onClose }: Props) {
  const [draft, setDraft] = useState(initial)
  const [chosen, choose] = useState<DeviceNote>()
  const [items, setItems] = useState<DeviceNote[]>()
  const [account, setAccount] = useState<{ id: string; username: string }>()
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const live = useRef(true)
  const sender = !!draft && !chosen
  const closing = useRef(onClose)
  closing.current = onClose
  useLayoutEffect(() => {
    live.current = true
    const reset = () => { live.current = false; closing.current() }
    const off = api.onLock(status => { if (status.locked) reset() })
    const unbind = api.onAccountReset(reset)
    void api.syncStatus().then(status => {
      if (!live.current) return
      if (!status.loggedIn || !status.workspaceId) throw new Error('请先在偏好设置登录加密同步账号。')
      setAccount({ id: status.workspaceId, username: status.username })
    }).catch(e => { if (live.current) setError(errorMessage(e)) })
    return () => { off(); unbind(); live.current = false }
  }, [])
  useEffect(() => {
    if (initial || !account) return
    let active = true
    setItems(undefined)
    setError('')
    void api.deviceNotes(session.id, account.id).then(rows => {
      if (active) setItems(rows.filter(row => row.expiresAt > Date.now() && matchesHostRef(session.host, row)))
    }).catch(e => { if (active) { setItems([]); setError(errorMessage(e)) } })
    return () => { active = false }
  }, [session.id, session.attempt, revision, !!initial, account])

  async function confirm() {
    if (!account || !draft || busy || !live.current || navigationLocked()) return
    const parsed = deviceItemSchema.safeParse(draft)
    if (!parsed.success) { setError('请检查内容。命令只能填一行，最多 4096 个字符，不能含控制字符。'); return }
    setBusy(true)
    setError('')
    try {
      if (chosen) {
        const current = (await api.deviceNotes(session.id, account.id)).find(row => row.id === chosen.id)
        if (!live.current || navigationLocked()) return
        if (!current || current.expiresAt <= Date.now() || !matchesHostRef(session.host, current) ||
          current.expiresAt !== chosen.expiresAt || JSON.stringify(toItem(current)) !== JSON.stringify(toItem(chosen))) {
          throw new Error('接力内容已失效，请重新接收。')
        }
        onReceive?.(parsed.data)
      } else {
        const expiry = await api.sendDeviceNote(session.id, parsed.data, account.id)
        if (!live.current || navigationLocked()) return
        notify('已发送到同一账号，' + clock(expiry) + ' 过期')
      }
      onClose()
    } catch (e) {
      if (live.current) { setBusy(false); setError(errorMessage(e)) }
    }
  }

  return <Modal title={sender ? '发送到其他设备' : '跨设备接力'}
    subtitle={sessionLabel(session) + ' · ' + sessionEndpoint(session) + (account ? ' · 同步账号 ' + account.username : '')} onClose={onClose}>
    <div className="form-body">
      {!draft ? <>
        <div className="continuity-actions">
          <Button disabled={!account} onClick={() => { setDraft({ kind: 'command', text: '' }); setError('') }}>
            <Send size={14} />发送命令草稿
          </Button>
          <IconButton label="刷新接力列表" disabled={!items} onClick={() => refresh(v => v + 1)}><RefreshCw size={15} /></IconButton>
        </div>
        {!error && !items?.length && <p className="field-hint">{items ? '当前主机没有待接收的内容。' : '正在读取接力内容…'}</p>}
        {items?.map(note => <button type="button" key={note.id} className="continuity-note"
          aria-label={describe(note) + ' · ' + clock(note.expiresAt) + ' 过期'}
          onClick={() => { choose(note); setDraft(toItem(note)); setError('') }}>
          {note.kind === 'file' ? <FileText size={15} /> : note.kind === 'tmux' ? <SquareTerminal size={15} /> : <TextCursorInput size={15} />}
          <span>{describe(note)}</span><small>{clock(note.expiresAt)} 过期</small>
        </button>)}
      </> : <>
        {draft.kind === 'command' ? <Field label="命令内容">
          <textarea autoFocus rows={4} className="mono" maxLength={4096} spellCheck={false} autoComplete="off"
            disabled={busy} value={draft.text} onChange={e => setDraft({ kind: 'command', text: e.target.value })} />
        </Field> : <code className="continuity-target">{describe(draft)}</code>}
        <p className="field-hint">{sender
          ? '同一账号的设备连接这台主机后可接收，有效期 15 分钟。' +
            (draft.kind === 'command' ? '请先去掉密码和令牌。' : draft.kind === 'file' ? '只发送路径和行号，不包含文件内容或未保存的修改。' : '只发送会话名，接收端需独立登录。')
          : draft.kind === 'command' ? '可先修改命令。确认后只插入当前终端，不追加回车。' : '接收后通过当前 SSH 连接打开。'}</p>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {draft && <div className="modal-actions">
        {!initial && <Button disabled={busy} variant="ghost" onClick={() => {
          setDraft(undefined); choose(undefined); setError(''); refresh(v => v + 1)
        }}><ArrowLeft size={14} />返回</Button>}
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" busy={busy} disabled={!account || (draft.kind === 'command' && !draft.text.trim())}
          onClick={() => void confirm()}>{sender ? '确认发送' : draft.kind === 'command' ? '插入终端' : draft.kind === 'tmux' ? '核对会话' : '打开文件'}</Button>
      </div>}
    </div>
  </Modal>
}
