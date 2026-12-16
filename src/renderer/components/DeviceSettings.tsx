import { useState, useEffect, useRef, useLayoutEffect, type ReactNode } from 'react'
import { LockKeyhole } from 'lucide-react'
import type { LockStatus } from '../../shared/api'
import { api, errorMessage, isDesktop } from '../api'
import { Button, Field } from './ui'

export function LockGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LockStatus>()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!isDesktop) return
    const receive = (next: LockStatus) => {
      setStatus(next)
      if (!next.locked) setReady(true)
    }
    const off = api.onLock(receive)
    void api.lockStatus().then(receive)
    return off
  }, [])
  useEffect(() => {
    if (!status?.enabled || status.locked) return
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyL') {
        e.preventDefault(); e.stopImmediatePropagation(); void api.lockNow()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [status])
  return <>{(ready || !isDesktop) && children}{status?.locked && <Locked status={status} />}</>
}

function Locked({ status }: { status: LockStatus }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [pin, setPin] = useState(''), [error, setError] = useState('')
  useLayoutEffect(() => {
    const el = dialog.current!
    document.body.classList.add('device-locked')
    el.showModal()
    const refocus = new MutationObserver(() => {
      if (document.querySelector('dialog[open]:not(.lock-screen):modal') && !el.contains(document.activeElement)) {
        el.close(); el.showModal()
      }
    })
    refocus.observe(document.body, { subtree: true, attributeFilter: ['open'] })
    return () => { refocus.disconnect(); el.close(); document.body.classList.remove('device-locked') }
  }, [])
  async function unlock(value: string | null) {
    try { await api.unlock(value) } catch (e) { setError(errorMessage(e)); setPin('') }
  }
  return <dialog className="lock-screen" ref={dialog} onCancel={e => e.preventDefault()} onKeyDown={e => e.stopPropagation()}>
    <form className="form-body" onSubmit={e => { e.preventDefault(); void unlock(pin) }}>
      <LockKeyhole size={28} /><h2>Postern 已锁定</h2>
      <input autoFocus type="password" aria-label="解锁密码" placeholder="本机解锁密码" value={pin} onChange={e => setPin(e.target.value)} />
      {error && <p role="alert" className="form-error">{error}</p>}
      <Button type="submit" variant="primary">解锁</Button>
      {status.available && status.biometric && <Button type="button" onClick={() => void unlock(null)}>使用 Touch ID</Button>}
    </form>
  </dialog>
}

export function DeviceSettings() {
  const [state, setState] = useState<LockStatus>()
  const [current, currentPin] = useState(''), [pin, newPin] = useState(''), [repeat, repeatPin] = useState('')
  const [history, setHistory] = useState(false), [note, setNote] = useState('')
  useEffect(() => {
    void api.lockStatus().then(setState)
    void api.history({ host: '' }).then(r => setHistory(r.enabled)).catch(e => setNote(errorMessage(e)))
    return api.onLock(s => { if (s.locked) { currentPin(''); newPin(''); repeatPin('') } })
  }, [])
  if (!state) return null
  async function save(disable: boolean) {
    if (!disable && pin !== repeat) { setNote('两次密码不一致。'); return }
    try {
      setState(await api.configureLock({ current, pin, disable, minutes: state!.minutes, biometric: state!.biometric }))
      currentPin(''); newPin(''); repeatPin(''); setNote(disable ? '应用锁已关闭' : '应用锁已保存')
    } catch (e) { setNote(errorMessage(e)) }
  }
  async function changeHistory(enabled: boolean, clear = false) {
    try {
      const result = await api.history({ host: '', enabled, clear })
      setHistory(result.enabled); setNote(clear || !enabled ? '本机命令历史已清除' : '命令历史已开启')
      window.dispatchEvent(new Event('postern:history'))
    } catch (e) { setNote(errorMessage(e)) }
  }
  return <section className="settings-section">
    <div className="settings-label"><LockKeyhole size={19} /><h3>本机隐私</h3></div>
    <div className="settings-content">
      <label className="check-label"><input type="checkbox" checked={history} onChange={e => void changeHistory(e.target.checked)} />加密保存命令历史</label>
      <p className="field-hint">仅记录常见 Shell 提示符回显的单行命令，最多 500 条。敏感信息过滤可能遗漏，关闭即清除。</p>
      <Button disabled={!history} onClick={() => void changeHistory(true, true)}>清除命令历史</Button>
      <p className="field-hint">应用锁在启动、系统锁屏、睡眠或空闲后生效。按 Ctrl / ⌘ + Shift + L 立即锁定。密码仅用于本机解锁，请妥善保管。</p>
      {state.enabled && <Field label="当前解锁密码"><input type="password" value={current} onChange={e => currentPin(e.target.value)} /></Field>}
      <div className="form-grid">
        <Field label="新解锁密码（至少 6 位）"><input type="password" value={pin} onChange={e => newPin(e.target.value)} /></Field>
        <Field label="确认解锁密码"><input type="password" value={repeat} onChange={e => repeatPin(e.target.value)} /></Field>
      </div>
      <Field label="系统空闲后锁定"><select value={state.minutes} onChange={e => setState({ ...state, minutes: Number(e.target.value) })}>
        {[1, 5, 10, 15, 30, 60].map(n => <option key={n} value={n}>{n} 分钟</option>)}
      </select></Field>
      {state.available && <label className="check-label"><input type="checkbox" checked={state.biometric} onChange={e => setState({ ...state, biometric: e.target.checked })} />允许 Touch ID 解锁</label>}
      <div className="settings-actions">
        <Button onClick={() => void save(false)}>{state.enabled ? '更新应用锁' : '启用应用锁'}</Button>
        {state.enabled && <><Button onClick={() => void api.lockNow()}>立即锁定</Button><Button onClick={() => void save(true)}>关闭应用锁</Button></>}
      </div>
      {note && <p role="status">{note}</p>}
    </div>
  </section>
}
