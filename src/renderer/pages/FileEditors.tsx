import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, Files, History, Minus, Save, Send, X } from 'lucide-react'
import type { RemoteText } from '../../shared/api'
import { api, errorMessage } from '../api'
import { Button, IconButton, Modal, Presence } from '../components/ui'
import type { FileTarget } from '../terminal-files'
import type { Session } from '../types'
import { FileMerge, FileVersions } from './FileVersions'
import type { MergeChoices } from './file-merge'
import { TextDiff } from './TextDiff'

type Cursor = { start: number; end: number; direction: 'forward' | 'backward' | 'none'; top: number; left: number }
type Recheck = 'reconnect' | 'replace' | 'target'
type Snapshot = { loaded: RemoteText; draft: string; comparison?: RemoteText; choices?: MergeChoices; recheck?: Recheck }
type Tab = {
  target: FileTarget
  position: { current?: Cursor }
  loaded?: RemoteText
  draft: string
  comparison?: RemoteText
  choices?: MergeChoices
  undo?: Snapshot & { action: '恢复' | '合并' }
  recheck?: Recheck
  // The cache owns this handle even if the external editor is still launching
  // when the files page unmounts. A watcher preview is never authoritative.
  external?: Promise<string>
  incoming?: string
}
type Editors = { tabs: Tab[]; selected: string; visible: boolean }
type Options = {
  sessionId: string
  session?: Session
  cache?: FileEditorCache
  saved: (path: string) => void
  onSend?: (path: string, line: number) => void
}

function dirty(tab: Tab) {
  return !!tab.external || (!!tab.loaded && tab.draft !== tab.loaded.text)
}

function release(copy: Promise<string>) {
  void copy.then(id => api.closeExternal(id)).catch(() => {})
}

function invalidate(tab: Tab, recheck: Recheck): Tab {
  return dirty(tab) ? { ...tab, recheck, comparison: undefined, choices: undefined, undo: undefined }
    : { target: { ...tab.target }, position: tab.position, draft: '' }
}

function identity(session: Session) {
  return JSON.stringify([...(session.route ?? []), session.host].map(
    h => [h.id, h.address, h.port, h.username, h.identityId, h.proxyJumpId, h.proxy]
  ))
}

// Keep drafts in this window only. Closing a session evicts its entries. A
// new connection attempt must compare against the server before saving.
export class FileEditorCache {
  private reported = false
  private reportDirty() {
    const dirty = this.isDirty()
    if (dirty !== this.reported) {
      this.reported = dirty
      api.editorDirty(dirty)
    }
  }
  private entries = new Map<string, { owner: string; attempt?: number; state: Editors; offline?: boolean }>()

  private releaseRemoved(id: string, next?: Editors) {
    const previous = this.entries.get(id)?.state
    if (!previous || previous === next) return
    const retained = new Set(next?.tabs.map(tab => tab.external))
    for (const { external } of previous.tabs) if (external && !retained.has(external)) release(external)
  }

  isDirty(id?: string) {
    if (id !== undefined) return this.entries.get(id)?.state.tabs.some(dirty) ?? false
    return [...this.entries.values()].some(entry => entry.state.tabs.some(dirty))
  }

  put(session: Session, state: Editors) {
    this.releaseRemoved(session.id, state)
    if (!state.tabs.length) this.entries.delete(session.id)
    else this.entries.set(session.id, { owner: identity(session), attempt: session.attempt, state })
    this.reportDirty()
  }

  take(session: Session): Editors | undefined {
    const entry = this.entries.get(session.id)
    if (!entry || entry.owner !== identity(session)) return
    const reconnect = entry.offline || entry.attempt !== session.attempt
    const tabs = entry.state.tabs.map(tab => reconnect ? invalidate(tab, 'reconnect') : tab)
    return { ...entry.state, tabs, visible: false }
  }

  retain(sessions: Session[]) {
    for (const [id, entry] of this.entries) {
      const session = sessions.find(item => item.id === id)
      if (!session || entry.owner !== identity(session)) {
        this.releaseRemoved(id)
        this.entries.delete(id)
      }
      else if (session.status !== 'connected') entry.offline = true
    }
    this.reportDirty()
  }
}

export function useFileEditorCache(sessions: Session[]) {
  const [cache] = useState(() => new FileEditorCache())
  useLayoutEffect(() => cache.retain(sessions), [cache, sessions])
  useEffect(() => () => cache.retain([]), [cache])
  return cache
}

export function useFileEditors({ sessionId, session, cache, saved, onSend }: Options) {
  const [state, setState] = useState<Editors>(() =>
    (session && cache?.take(session)) ?? { tabs: [], selected: '', visible: false })
  useLayoutEffect(() => { if (session) cache?.put(session, state) }, [cache, session, state])

  function open(targets: FileTarget[]) {
    if (!targets.length) return
    setState(previous => {
      const tabs = [...previous.tabs]
      for (const target of targets) {
        const i = tabs.findIndex(item => item.target.path === target.path)
        if (i < 0) tabs.push({ target, position: {}, draft: '' })
        else if (target.line !== undefined) tabs[i] = { ...invalidate(tabs[i], 'target'), target, position: {} }
      }
      return { tabs, selected: targets[0].path, visible: true }
    })
  }
  function patch(path: string, change: Partial<Tab>) {
    setState(previous => ({ ...previous, tabs: previous.tabs.map(item => item.target.path === path ? { ...item, ...change } : item) }))
  }
  function changed(paths: string[]) {
    const affected = new Set(paths)
    setState(previous => ({ ...previous, tabs: previous.tabs.map(item =>
      affected.has(item.target.path) ? invalidate(item, 'replace') : item) }))
  }
  function close(path: string) {
    setState(previous => {
      const i = previous.tabs.findIndex(item => item.target.path === path)
      if (i < 0) return previous
      const tabs = previous.tabs.filter(item => item.target.path !== path)
      const selected = previous.selected === path ? (tabs[i] ?? tabs[i - 1])?.target.path ?? '' : previous.selected
      return { tabs, selected, visible: !!tabs.length && previous.visible }
    })
  }
  const tab = state.tabs.find(item => item.target.path === state.selected)
  const unsaved = state.tabs.some(dirty)
  const visible = (value: boolean) => setState(previous => ({ ...previous, visible: value }))
  return {
    open, changed, dirty: unsaved,
    resume: tab && !state.visible && <Button aria-label="返回编辑器" title={unsaved ? '有未保存的草稿' : '返回编辑器'}
      onClick={() => visible(true)}><Files size={14} />{unsaved ? '草稿' : '编辑器'} · {state.tabs.length}</Button>,
    dialog: <Presence>{state.visible && tab && <EditorTab key={tab.target.path}
      sessionId={sessionId} tab={tab} tabs={state.tabs} history={!session?.host.temporary} cached={!!session && !!cache}
      update={change => patch(tab.target.path, change)} select={path => open([{ path }])}
      minimize={() => visible(false)} close={() => close(tab.target.path)}
      saved={() => { close(tab.target.path); saved(tab.target.path) }} onSend={onSend} />}</Presence>
  }
}

function filename(path: string) { return path.slice(path.lastIndexOf('/') + 1) || path }

function tabName(tab: Tab, tabs: Tab[]) {
  const name = filename(tab.target.path)
  return tabs.some(item => item !== tab && filename(item.target.path) === name) ? tab.target.path : name
}

type EditorProps = {
  sessionId: string; tab: Tab; tabs: Tab[]
  history?: boolean
  cached?: boolean
  update: (change: Partial<Tab>) => void; select: (path: string) => void
  minimize?: () => void; close: () => void; saved: () => void; onSend?: Options['onSend']
}

export function TextEditor({ path, target, ...props }: Pick<EditorProps, 'sessionId' | 'saved' | 'close' | 'onSend'> & {
  path: string; target?: FileTarget
}) {
  const [tab, setTab] = useState<Tab>(() => ({ target: target ?? { path }, position: {}, draft: '' }))
  return <EditorTab {...props} tab={tab} tabs={[tab]} update={change => setTab(previous => ({ ...previous, ...change }))}
    select={() => {}} />
}

function EditorTab({ sessionId, tab, tabs, update, select, minimize, close, saved, onSend, history = true, cached }: EditorProps) {
  const { loaded, draft, comparison, external, incoming, target, position, undo } = tab
  const { path } = target
  const outside = !!external
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [discarding, setDiscarding] = useState<'tab' | 'external'>()
  const discard = !!discarding
  const [panel, setPanel] = useState<'history' | 'compare' | undefined>(comparison || outside ? 'compare' : undefined)
  const mounted = useRef(true)
  const editor = useRef<HTMLTextAreaElement>(null), gutter = useRef<HTMLPreElement>(null)
  const modified = dirty(tab), changed = incoming !== undefined && incoming !== draft
  const stale = !!comparison && comparison.revision !== loaded?.revision
  const lines = useMemo(() => draft.split(/\r\n|\r|\n/).length, [draft])
  const numbers = useMemo(() => Array.from({ length: lines }, (_, index) => index + 1).join('\n'), [lines])
  const characters = useMemo(() => Array.from(draft).length, [draft])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!cached && external) return () => release(external)
  }, [cached, external])
  useEffect(() => {
    if (loaded) return
    let active = true
    void api.readRemoteText(sessionId, path).then(result => {
      if (active) update({ loaded: result, draft: result.text })
    }).catch(e => { if (active) setError(errorMessage(e)) })
    return () => { active = false }
  }, [sessionId, target, !!loaded])

  function revealTarget() {
    const field = editor.current
    if (!field) return
    // Selection uses LF-normalized textarea offsets, including for CRLF files.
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
  useLayoutEffect(() => {
    const field = editor.current
    if (!field) return
    const cursor = position.current
    if (!cursor) revealTarget()
    else {
      field.focus({ preventScroll: true })
      field.setSelectionRange(cursor.start, cursor.end, cursor.direction)
      field.scrollTop = cursor.top
      field.scrollLeft = cursor.left
      if (gutter.current) gutter.current.scrollTop = cursor.top
    }
    return () => {
      position.current = { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection,
        top: field.scrollTop, left: field.scrollLeft }
    }
  }, [target, position, !!loaded])

  async function edit() {
    setBusy(true)
    setError('')
    try {
      if (!external) {
        const copy = api.editExternally(sessionId, draft)
        update({ external: copy, incoming: undefined })
        await copy
      } else {
        const text = await api.readExternal(sessionId, await external)
        if (!mounted.current) return
        update({ draft: text, external: undefined, incoming: undefined, comparison: comparison ?? loaded, choices: undefined })
      }
      setPanel('compare')
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  useEffect(() => {
    if (!external) return
    let active = true
    let request = 0
    const refresh = async (changedId?: string) => {
      let id: string
      try { id = await external }
      catch (e) {
        if (active) { update({ external: undefined, incoming: undefined }); setError(errorMessage(e)) }
        return
      }
      if (!active || (changedId && id !== changedId) || document.body.classList.contains('device-locked')) return
      const n = ++request
      try {
        const value = await api.readExternal(sessionId, id)
        if (active && n === request) update({ incoming: value })
      } catch (e) { if (active && n === request) setError(errorMessage(e)) }
    }
    const off = api.onExternalChange(id => void refresh(id))
    const focus = () => void refresh()
    const offLock = api.onLock(state => {
      if (state.locked) request++
      else focus()
    })
    window.addEventListener('focus', focus)
    focus()
    return () => { active = false; off(); offLock(); window.removeEventListener('focus', focus) }
  }, [external, sessionId])

  async function latest(message = '') {
    setBusy(true)
    setError(message)
    try {
      const remote = await api.readRemoteText(sessionId, path)
      if (!mounted.current) return
      update({ comparison: remote, choices: undefined, recheck: undefined })
      setPanel('compare')
    } catch (e) { setError([message, errorMessage(e)].filter(Boolean).join(' ')) }
    finally { setBusy(false) }
  }
  function requestClose() {
    if (busy) return
    if (modified) setDiscarding('tab')
    else close()
  }
  async function save() {
    if (!loaded || busy || outside || stale || tab.recheck || !modified) return
    setBusy(true)
    try {
      await api.saveRemoteText(sessionId, path, { text: draft, revision: loaded.revision })
      if (mounted.current) saved()
    } catch (e) {
      const message = errorMessage(e)
      if (mounted.current && message.includes('远程文件已被修改')) await latest(message)
      else setError(message)
    } finally { setBusy(false) }
  }
  function apply(text: string, action: '恢复' | '合并') {
    if (!loaded || busy || outside) return
    const previous = { loaded, draft, comparison, choices: tab.choices, recheck: tab.recheck, action }
    update({ draft: text, undo: previous, choices: undefined,
      ...(action === '合并' ? { loaded: comparison, comparison: undefined, recheck: undefined } : {}) })
    setError('')
    setPanel(undefined)
  }

  return <Modal title="编辑文本" subtitle={path} wide onClose={requestClose}>
    <div className="form-body file-editors">
      <div className="file-editor-toolbar">
        {tabs.length > 1 ? <div className="file-editor-tabs" role="group" aria-label="打开的文件">
          {tabs.map(item => <button key={item.target.path} type="button" title={item.target.path}
            aria-label={'切换到 ' + item.target.path} aria-pressed={item === tab}
            disabled={busy || discard || outside} onClick={() => select(item.target.path)}>
            <span>{tabName(item, tabs)}</span>{dirty(item) && <i aria-label="未保存" />}
          </button>)}
        </div> : <span className="code-editor-file"><FileCode2 size={14} /><span title={path}>{filename(path)}</span></span>}
        <div className="file-tab-actions">
          {onSend && <IconButton label="发送文件位置" disabled={!loaded || busy || discard} onClick={() => {
            const field = editor.current
            if (field) onSend(path, field.value.slice(0, field.selectionStart).split('\n').length)
          }}><Send size={15} /></IconButton>}
          {minimize && <Button variant="ghost" aria-label="收起编辑器" disabled={busy || discard || outside}
            title="保留草稿，返回文件列表" onClick={minimize}><Minus size={15} />继续选文件</Button>}
          {tabs.length > 1 && <IconButton label="关闭当前标签" disabled={busy || discard} onClick={requestClose}><X size={15} /></IconButton>}
        </div>
      </div>
      {loaded ? <div className={'code-editor' + (modified ? ' is-dirty' : '')}>
        <div className="code-editor-body">
          <pre className="code-editor-gutter" ref={gutter} aria-hidden="true">{numbers}</pre>
          <textarea ref={editor} className="file-editor" autoFocus aria-label="远程文件内容" spellCheck={false} wrap="off" readOnly={busy || discard || outside}
            value={draft} onChange={event => update({ draft: event.target.value, choices: undefined, undo: undefined })}
            onScroll={event => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop }} />
        </div>
        <div className="code-editor-foot">
          {target.line !== undefined && <button type="button" className="code-editor-target" onClick={revealTarget}
            aria-label={'定位到第 ' + target.line + ' 行第 ' + (target.column ?? 1) + ' 列'}>第 {target.line} 行 · 第 {target.column ?? 1} 列</button>}
          <span>UTF-8</span><span>{lines} 行</span><span>{characters} 个字符</span>
          {(busy || discard || outside) && <span>只读</span>}
          <span className={'code-editor-state' + (modified ? ' dirty' : '')}>
            {outside ? (changed ? '外部编辑器已保存' : '正在外部编辑') : modified ? '有未保存的更改' : '无更改'}
          </span>
        </div>
      </div> : !error && <p className="file-loading" role="status">正在读取文件…</p>}
      {undo && !outside && <div className="file-version-actions">
        <span className="field-hint">已{undo.action}到草稿。请核对内容后保存。</span>
        <Button variant="ghost" disabled={busy || discard} onClick={() => {
          const { action, ...snapshot } = undo
          update({ ...snapshot, undo: undefined })
          setPanel(snapshot.comparison ? 'compare' : undefined)
        }}>撤销{undo.action}</Button>
      </div>}
      {tab.recheck && <p className="field-hint">{tab.recheck === 'replace' ? '批量替换已更新此文件。'
        : tab.recheck === 'target' ? '正在定位未保存的草稿。' : '连接已恢复。'}请先比较远端，确认草稿仍适用于此文件。</p>}
      {stale && panel !== 'compare' && <p className="field-hint">远端已变化，请先比较远端并合并。</p>}
      {outside && changed && <p className="field-hint" role="status">已检测到外部编辑器保存。读回后可核对修改并上传。</p>}
      {outside && <div className="file-version-actions">
        <span className="field-hint">请先在外部编辑器中保存，再读回并核对修改。锁定后请先读回锁定前已保存的内容，再重新打开外部编辑器。</span>
        <Button disabled={discard || busy} onClick={() => setDiscarding('external')}>仅保留原草稿</Button>
      </div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!discard && loaded && panel === 'compare' && (outside ? changed && <TextDiff before={draft} after={incoming!} beforeLabel="当前草稿" afterLabel="外部修改" /> : comparison && <>
        <TextDiff before={comparison.text} after={draft} />
        {stale && !busy && <FileMerge base={loaded.text} draft={draft} remote={comparison.text} choices={tab.choices ?? {}}
          choose={choices => update({ choices })} apply={text => apply(text, '合并')} />}
      </>)}
      {history && !discard && panel === 'history' && !busy && <FileVersions sessionId={sessionId} path={path} draft={draft} dirty={modified}
        restore={text => apply(text, '恢复')} />}
      {discard ? <div className="modal-actions">
        <span className="small">{discarding === 'external' ? '放弃外部修改并保留原草稿？' : '放弃当前文件的未保存内容？'}</span>
        <Button onClick={() => setDiscarding(undefined)}>继续编辑</Button><Button variant="danger" onClick={() => {
          if (discarding === 'tab') { close(); return }
          update({ external: undefined, incoming: undefined })
          setDiscarding(undefined)
          setPanel(undefined)
          setError('')
        }}>放弃更改</Button>
      </div> : <div className="modal-actions">
        {history && <Button variant="ghost" aria-pressed={panel === 'history'} disabled={!loaded || busy || outside}
          onClick={() => setPanel(panel === 'history' ? undefined : 'history')}><History size={15} />本机历史</Button>}
        <Button disabled={!loaded || busy || outside} onClick={() => void latest()}>比较远端</Button>
        {panel === 'compare' && !outside && <Button onClick={() => setPanel(undefined)}>收起差异</Button>}
        <Button disabled={!loaded || busy} onClick={() => void edit()}>{outside ? '读回修改' : '外部编辑'}</Button>
        <Button disabled={busy} onClick={requestClose}>取消</Button>
        <Button variant="primary" disabled={!modified || outside || stale || !!tab.recheck} busy={busy} onClick={() => void save()}><Save size={15} />保存</Button>
      </div>}
    </div>
  </Modal>
}
