import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { TextDiff } from './TextDiff'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from '../components/ui'
import { sessionEndpoint, sessionLabel, type Session } from '../types'
import { validRemotePath } from '../terminal-files'
export { TextEditor, useFileEditorCache, useFileEditors, type FileEditorCache } from './FileEditors'
import './file-editors.css'

type FileDialogProps = { sessionId: string; path: string; close: () => void; saved: () => void }

function fileHost(session: Session) {
  const { host } = session
  return session.status === 'connected' && !host.local && !host.transport && !host.peripheral && host.team?.kind !== 'room'
}

export function CompareFilesDialog({ session, path, targets, close }: {
  session: Session; path: string; targets: Session[]; close: () => void
}) {
  const available = targets.filter(item => item.id !== session.id && fileHost(item))
  const [id, setId] = useState(available[0]?.id ?? '')
  const [otherPath, setOtherPath] = useState(path)
  const [result, setResult] = useState<{ before: string; after: string }>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const request = useRef(0)
  const peer = available.find(item => item.id === id)
  const valid = fileHost(session) && peer && validRemotePath(otherPath)
  useLayoutEffect(() => {
    setResult(undefined)
    setBusy(false)
    setError('')
    return () => { request.current++ }
  }, [session.id, session.host.id, session.attempt, session.status, path, peer?.id, peer?.host.id, peer?.attempt, otherPath])
  useEffect(() => api.onLock(state => {
    if (!state.locked) return
    request.current++
    setResult(undefined)
    close()
  }), [close])

  async function compare() {
    if (!peer || !valid || busy) return
    const current = ++request.current
    setBusy(true)
    setError('')
    setResult(undefined)
    async function read(source: Session, file: string) {
      try { return await api.readRemoteText(source.id, file) }
      catch (e) { throw new Error([sessionLabel(source), file, errorMessage(e)].join(' · ')) }
    }
    try {
      const [before, after] = await Promise.all([read(session, path), read(peer, otherPath)])
      if (current === request.current) setResult({ before: before.text, after: after.text })
    } catch (e) {
      if (current === request.current) setError(errorMessage(e))
    } finally { if (current === request.current) setBusy(false) }
  }
  return <Modal title="跨主机对比" subtitle={sessionLabel(session) + ' · ' + sessionEndpoint(session) + ' · ' + path} wide onClose={close}>
    <form className="form-body host-file-compare" onSubmit={event => { event.preventDefault(); void compare() }}>
      <Field label="对比主机">
        <select value={id} onChange={event => setId(event.target.value)}>
          {!peer && <option value={id} disabled>原连接已断开，请重新选择</option>}
          {available.map(item => <option key={item.id} value={item.id}>{sessionLabel(item)} · {sessionEndpoint(item)}</option>)}
        </select>
      </Field>
      <Field label="对比文件路径" hint="请输入以 / 开头的路径。只读对比两端的 UTF-8 文本，每个文件不超过 1 MB。">
        <input value={otherPath} onChange={event => setOtherPath(event.target.value)} maxLength={4096} required />
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      {peer && result && <TextDiff {...result} sideBySide beforeLabel={sessionLabel(session) + ' · ' + path} afterLabel={sessionLabel(peer) + ' · ' + otherPath} />}
      <div className="modal-actions"><Button type="button" onClick={close}>关闭</Button>
        <Button variant="primary" busy={busy} disabled={!valid}>开始对比</Button>
      </div>
    </form>
  </Modal>
}

export function PermissionsDialog({ sessionId, path, mode, close, saved }: FileDialogProps & { mode: number }) {
  const [value, setValue] = useState((mode & 0o777).toString(8).padStart(3, '0'))
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const valid = /^[0-7]{3}$/.test(value)
  const bits = valid ? parseInt(value, 8) : 0
  async function apply() {
    if (!valid || busy) return
    setBusy(true)
    try { await api.chmod(sessionId, path, bits); saved() }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  return <Modal title="修改权限" subtitle={path} onClose={() => { if (!busy) close() }}>
    <form className="form-body" onSubmit={event => { event.preventDefault(); void apply() }}>
      <Field label="八进制权限"><input autoFocus value={value} onChange={event => setValue(event.target.value)} inputMode="numeric" maxLength={3} pattern="[0-7]{3}" required /></Field>
      <div className="file-permissions">
        {['所有者', '所属组', '其他用户'].map((group, i) => <div key={group}>
          <strong>{group}</strong>
          {['读', '写', '执行'].map((label, j) => {
            const bit = 1 << (8 - i * 3 - j)
            return <label key={label}>
              <input aria-label={group + label} type="checkbox" checked={!!(bits & bit)} disabled={!valid || busy}
                onChange={() => setValue((bits ^ bit).toString(8).padStart(3, '0'))} />{label}
            </label>
          })}
        </div>)}
      </div>
      {!!(mode & 0o7000) && <p className="form-error">应用后将清除特殊权限位。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" onClick={close} disabled={busy}>取消</Button><Button variant="primary" busy={busy} disabled={!valid}>应用</Button></div>
    </form>
  </Modal>
}

export function CopyDialog({ targets, count, close, copy }: {
  targets: Session[]
  count: number
  close: () => void
  copy: (target: string, path: string) => void
}) {
  const [target, setTarget] = useState(targets[0]?.id ?? ''), [path, setPath] = useState('')
  useEffect(() => {
    let active = true
    if (target) void api.homeDirectory(target).catch(() => '/').then(home => {
      if (active) setPath(current => current || home)
    })
    return () => { active = false }
  }, [target])
  return <Modal title="复制到其他主机" subtitle={'已选择 ' + count + ' 个项目'} onClose={close}>
    <form className="form-body" onSubmit={event => { event.preventDefault(); copy(target, path) }}>
      <Field label="目标主机"><select value={target} onChange={event => { setPath(''); setTarget(event.target.value) }}>
        {targets.map(session => <option value={session.id} key={session.id}>{session.host.name} · {sessionEndpoint(session)}</option>)}
      </select></Field>
      <Field label="目标目录"><input value={path} onChange={event => setPath(event.target.value)} pattern="/.*" required /></Field>
      <div className="modal-actions"><Button type="button" onClick={close}>取消</Button>
        <Button variant="primary" disabled={!targets.some(item => item.id === target) || !path.startsWith('/')}>复制</Button>
      </div>
    </form>
  </Modal>
}
