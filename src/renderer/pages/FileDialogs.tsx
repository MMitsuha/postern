import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, Save } from 'lucide-react'
import { TextDiff } from './TextDiff'
import type { RemoteText } from '../../shared/api'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from '../components/ui'
import { sessionEndpoint, type Session } from '../types'
import type { FileTarget } from '../terminal-files'

type FileDialogProps = { sessionId: string; path: string; close: () => void; saved: () => void }

export function TextEditor({ sessionId, path, target, close, saved }: FileDialogProps & { target?: FileTarget }) {
  const [loaded, setLoaded] = useState<RemoteText>()
  const [draft, setDraft] = useState(''), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [discard, setDiscard] = useState(false)
  const external = useRef(''), mounted=useRef(true)
  const [outside,setOutside]=useState(false)
  useEffect(()=>{mounted.current=true;return ()=>{
    mounted.current=false
    if(external.current) void api.closeExternal(external.current).catch(()=>{})
  }},[])
  async function edit() {
    setBusy(true);setError('')
    try {
      if (!external.current) {
        const id=await api.editExternally(sessionId,draft)
        if(!mounted.current){await api.closeExternal(id);return}
        external.current=id;setOutside(true);mark(false);preview(undefined)
      } else {
        const text=await api.readExternal(sessionId,external.current)
        setDraft(text);compare(loaded);preview(undefined);mark(false)
        await api.closeExternal(external.current)
        external.current='';setOutside(false)
      }
    } catch(e){setError(errorMessage(e))} finally{setBusy(false)}
  }
  const [comparison,compare]=useState<RemoteText>()
  const [changed,mark]=useState(false)
  const [incoming,preview]=useState<string>()
  useEffect(()=>{
    if(!outside)return
    let request=0
    const refresh=async(id:string)=>{
      if(!id||id!==external.current)return
      const n=++request
      try{
        const value=await api.readExternal(sessionId,id)
        if(n!==request||id!==external.current||!mounted.current)return
        mark(value!==draft);preview(value);compare(loaded)
      }catch(e){if(n===request&&mounted.current)setError(errorMessage(e))}
    }
    const off=api.onExternalChange(id=>void refresh(id))
    const focus=()=>void refresh(external.current)
    window.addEventListener('focus',focus)
    void refresh(external.current)
    return ()=>{request++;off();window.removeEventListener('focus',focus)}
  },[outside,sessionId,loaded,draft])
  async function latest(){
    setBusy(true)
    try{compare(await api.readRemoteText(sessionId,path));setError('')}
    catch(e){setError(errorMessage(e))}finally{setBusy(false)}
  }
  const dirty = loaded && loaded.text !== draft
  const editor = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLPreElement>(null)
  const lines = useMemo(() => draft.split(/\r\n|\r|\n/).length, [draft])
  const numbers = useMemo(() => Array.from({ length: lines }, (_, index) => index + 1).join('\n'), [lines])
  const characters = useMemo(() => Array.from(draft).length, [draft])
  const name = path.slice(path.lastIndexOf('/') + 1) || path
  useEffect(() => {
    let active = true
    void api.readRemoteText(sessionId, path).then(result => {
      if (active) { setLoaded(result); setDraft(result.text) }
    }).catch(e => { if (active) setError(errorMessage(e)) })
    return () => { active = false }
  }, [sessionId, path])
  function revealTarget() {
    const field = editor.current
    if (!field || !target) return
    // Use the textarea's normalized line endings for DOM selection offsets.
    const text = field.value
    let line = 1, start = 0, end = text.indexOf('\n')
    while (line < (target.line ?? 1) && end !== -1) {
      line++
      start = end + 1
      end = text.indexOf('\n', start)
    }
    const offset = Math.min(end < 0 ? text.length : end, start + Math.max(0, (target.column ?? 1) - 1))
    field.focus({ preventScroll: true })
    field.setSelectionRange(offset, offset)
    const height = parseFloat(getComputedStyle(field).lineHeight)
    if (height) field.scrollTop = Math.max(0, (line - 0.5) * height - field.clientHeight / 2)
    if (gutter.current) gutter.current.scrollTop = field.scrollTop
  }
  useLayoutEffect(revealTarget, [target, !!loaded])
  function requestClose() {
    if (busy) return
    if (dirty || outside) setDiscard(true)
    else close()
  }
  async function save() {
    if (!loaded || busy) return
    setBusy(true)
    try {
      await api.saveRemoteText(sessionId, path, { ...loaded, text: draft })
      saved()
    } catch (e) { setError(errorMessage(e)); setBusy(false) }
  }

  return <Modal title="编辑文本" subtitle={path} wide onClose={requestClose}>
    <div className="form-body">
      {loaded ? <div className={`code-editor ${dirty ? 'is-dirty' : ''}`}>
        <div className="code-editor-head">
          <span className="code-editor-file"><FileCode2 size={14} /><span title={path}>{name}</span></span>
          <span className={`code-editor-state ${outside || dirty ? 'dirty' : ''}`}>
            {outside ? (changed ? '外部编辑器已保存' : '正在外部编辑') : dirty ? '有未保存的更改' : '无更改'}
          </span>
        </div>
        <div className="code-editor-body">
          <pre className="code-editor-gutter" ref={gutter} aria-hidden="true">{numbers}</pre>
          <textarea ref={editor} className="file-editor" autoFocus aria-label="远程文件内容" spellCheck={false} wrap="off" readOnly={busy || discard || outside}
            value={draft} onChange={event => setDraft(event.target.value)}
            onScroll={event => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop }} />
        </div>
        <div className="code-editor-foot">
          {target?.line !== undefined && <button type="button" className="code-editor-target" onClick={revealTarget}
            aria-label={`定位到第 ${target.line} 行第 ${target.column ?? 1} 列`}>第 {target.line} 行 · 第 {target.column ?? 1} 列</button>}
          <span>UTF-8</span><span>{lines} 行</span><span>{characters} 个字符</span>
          {(busy || discard || outside) && <span>只读</span>}
        </div>
      </div> : !error && <p className="file-loading" role="status">正在读取文件…</p>}
      {outside && changed && <p className="field-hint" role="status">已检测到外部编辑器保存。读回后可核对修改并上传。</p>}
      {comparison && (!outside || changed) && <>
        <TextDiff before={comparison.text} after={incoming ?? draft} />
        {comparison.revision !== loaded?.revision && !outside && <div className="tool-section">
          <strong>远端已变化，请先合并所需内容。草稿仍保留。</strong>
          <Button onClick={() => { setLoaded(comparison); setError('') }}>以此远端版本为基准，保留草稿</Button>
        </div>}
      </>}
      {outside && <p className="field-hint">已用系统默认文本编辑器打开临时副本。保存后点击“读回修改”，核对内容后再保存至服务器。关闭将删除临时副本。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {discard ? <div className="modal-actions">
        <Button onClick={() => setDiscard(false)}>继续编辑</Button><Button variant="danger" onClick={close}>放弃更改</Button>
      </div> : <div className="modal-actions">
        <Button disabled={!loaded || busy} onClick={() => void latest()}>比较远端</Button>
        {comparison && <Button onClick={() => compare(undefined)}>收起差异</Button>}
        <Button disabled={!loaded || busy} onClick={() => void edit()}>{outside ? '读回修改' : '外部编辑'}</Button>
        <Button disabled={busy} onClick={requestClose}>取消</Button>
        <Button variant="primary" disabled={!dirty || outside || (!!comparison&&comparison.revision!==loaded?.revision)} busy={busy} onClick={() => void save()}><Save size={15} />保存</Button>
      </div>}
    </div>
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
