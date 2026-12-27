import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { hostRef, matchesHostRef, projectsSchema, type ProjectList, type SyncedProject } from '../../shared/continuity'
import { allowsMobilePreview } from '../../shared/preview-invite'
import type { Workspace } from '../../shared/schema'
import type { Forward } from '../../shared/api'
import { api, errorMessage } from '../api'
import { navigationLocked } from '../terminal-navigation'
import { forgetProjectLayout, matchEntries, newProject, projectLayout, rememberProjectLayout } from '../project-layout'
import type { Session } from '../types'
import type { SplitLayout } from '../split-layout'
import { ProjectPortEditor } from './ProjectPortEditor'
import { Button, Field, IconButton, Modal } from './ui'
import './continuity.css'

type Props = {
  workspace: Workspace; sessions: Session[]; active: string; split: SplitLayout | null; forwards: Forward[]
  back?: () => void; close: () => void
  apply: (layout: Awaited<ReturnType<typeof projectLayout>>) => void
}

export function SyncedProjects({ workspace, sessions, active, split, forwards, back, close, apply }: Props) {
  const [list, setList] = useState<ProjectList>()
  const [reload, refresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, edit] = useState<SyncedProject>()
  const [remove, confirmRemove] = useState<SyncedProject>()
  const [remember, setRemember] = useState(false)
  const live = useRef(false)
  const latest = useRef({ workspace, sessions, close })
  latest.current = { workspace, sessions, close }
  useLayoutEffect(() => {
    live.current = true
    const reset = () => { live.current = false; latest.current.close() }
    const off = api.onLock(status => { if (status.locked) reset() })
    const unbind = api.onAccountReset(reset)
    return () => { live.current = false; off(); unbind() }
  }, [])
  useEffect(() => {
    let current = true
    setBusy(true)
    setError('')
    setNotice('')
    setList(undefined)
    void api.loadProjects().then(result => {
      if (current) setList(result)
    }).catch(e => { if (current) setError(errorMessage(e)) })
      .finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [reload])

  function start(project?: SyncedProject) {
    setError('')
    setNotice('')
    setRemember(!project)
    edit(project ?? newProject(sessions, workspace))
  }
  async function run(action: (before: ProjectList) => Promise<void>) {
    if (!list || busy) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const account = await api.syncStatus()
      if (!live.current || navigationLocked()) return
      if (!account.loggedIn || account.workspaceId !== list.workspaceId) throw new Error('同步账号已改变，请重新加载。')
      await action(list)
    } catch (e) { if (live.current) setError(errorMessage(e)) }
    finally { if (live.current) setBusy(false) }
  }
  function save(project: SyncedProject, deleting = false) {
    void run(async before => {
      const items = before.items.filter(p => p.id !== project.id)
      if (!deleting) {
        if (items.some(p => p.name === project.name)) throw new Error('请使用其他项目名称。')
        if (!project.entries.length) throw new Error('请至少添加一台主机。')
        if (project.entries.some(ref => !latest.current.workspace.hosts.some(h => matchesHostRef(h, ref)))) {
          throw new Error('请移除已失效的主机，或重新选择。')
        }
        if (project.snippetIds.some(id => !latest.current.workspace.snippets.some(s => s.id === id))) {
          throw new Error('请移除失效的命令片段。')
        }
        items.unshift(project)
        if (!projectsSchema.safeParse(items).success) throw new Error('请检查工作目录、端口和片段。每个项目最多 20 个标签、每个标签 16 个端口，最多引用 100 个片段。')
      }
      const revision = await api.saveProjects({ ...before, items })
      if (!live.current) return
      setList({ ...before, revision, items })
      confirmRemove(undefined)
      edit(undefined)
      setNotice(deleting ? '已移除项目' : '项目已同步')
      try {
        if (deleting) forgetProjectLayout(before.workspaceId, project.id)
        else if (remember && matchEntries(project, sessions)) {
          await rememberProjectLayout(before.workspaceId, project, sessions, workspace, active, split)
        }
      } catch { setNotice('项目已同步，本机布局未能更新。') }
    })
  }
  function open(project: SyncedProject) {
    void run(async before => {
      const snapshot = latest.current.workspace
      const layout = await projectLayout(before.workspaceId, project, snapshot)
      if (!live.current || navigationLocked()) return
      if (latest.current.workspace !== snapshot) throw new Error('主机库已变化，请重试。')
      if (latest.current.sessions.length + layout.sessions.length > 20) throw new Error('打开后将超过 20 个会话。')
      apply(layout)
      close()
    })
  }

  const portable = workspace.hosts.filter(allowsMobilePreview)
  const bound = draft && matchEntries(draft, sessions)
  return <Modal title="同步项目" wide={!!draft} onClose={close}
    subtitle="按账号加密同步主机引用、远程目录、端口和片段。打开项目后再确认连接。">
    <div className="form-body template-form">
      {!draft && !remove ? <>
        <div className="continuity-actions">
          {back && <Button variant="ghost" onClick={back}><ArrowLeft size={14} />本机模板</Button>}
          <IconButton label="刷新项目" disabled={busy} onClick={() => refresh(v => v + 1)}><RefreshCw size={15} /></IconButton>
          <Button variant="primary" disabled={!list || busy || list.items.length >= 40} onClick={() => start()}><Plus size={14} />新建项目</Button>
        </div>
        {busy && !list && <p className="field-hint">正在读取项目…</p>}
        {list && !list.items.length && <p className="field-hint">暂无同步项目。新建时会带入已打开的个人直连 SSH 终端。</p>}
        {list?.items.map(project => <section className="sync-project-row" key={project.id}>
          <div><strong>{project.name}</strong>
            <p className="field-hint">{project.entries.length} 个标签 · {project.entries.reduce((n,e) => n + e.ports.length, 0)} 个端口 · {project.snippetIds.length} 个片段</p>
          </div>
          <IconButton label="编辑项目" disabled={busy} onClick={() => start(project)}><Pencil size={15} /></IconButton>
          <IconButton label="移除项目" disabled={busy} onClick={() => { setError(''); confirmRemove(project) }}><Trash2 size={15} /></IconButton>
          <Button disabled={busy} onClick={() => open(project)}>打开项目</Button>
        </section>)}
      </> : remove ? <>
        <p>从此账号的所有设备移除「{remove.name}」？主机、片段和正在运行的会话会保留。</p>
        <div className="modal-actions">
          <Button disabled={busy} onClick={() => confirmRemove(undefined)}>取消</Button>
          <Button busy={busy} variant="danger" onClick={() => save(remove, true)}>确认移除</Button>
        </div>
      </> : draft && <fieldset className="project-draft" disabled={busy}>
        <Field label="项目名称"><input autoFocus maxLength={64} value={draft.name} onChange={e => edit({...draft, name:e.target.value})} /></Field>
        {draft.entries.map((entry, index) => {
          const host = portable.find(h => matchesHostRef(h, entry))
          const patch = (change: Partial<typeof entry>) => edit({ ...draft, entries: draft.entries.map((e,i) => i === index ? { ...e, ...change } : e) })
          return <div key={index} className="sync-project-entry">
            <div className="continuity-actions">
              <strong>{index + 1} · {host?.name ?? '主机已失效'} · {entry.username}@{entry.address}</strong>
              <IconButton label="移除标签" onClick={() => edit({...draft,entries:draft.entries.filter((_,i) => i !== index)})}><X size={15} /></IconButton>
            </div>
            <Field label="远程工作目录"><input className="mono" value={entry.cwd} maxLength={4096} placeholder="可选，使用绝对路径"
              onChange={e => patch({cwd:e.target.value})} /></Field>
            {host && <details><summary>项目端口 · {entry.ports.length}</summary>
              <ProjectPortEditor session={bound?.[index] ?? {id:'',host,status:'restored'}} tab={index + 1} ports={entry.ports}
                onChange={ports => patch({ports})} forwards={forwards} tunnels={workspace.tunnels ?? []} />
            </details>}
          </div>
        })}
        <select aria-label="添加主机" value="" disabled={draft.entries.length >= 20} onChange={e => {
          const host = portable.find(h => h.id === e.target.value)
          if (host) edit({...draft, entries:[...draft.entries, {...hostRef(host), cwd:'', ports:[]}]})
        }}>
          <option value="" disabled>{portable.length ? '添加已保存的直连主机…' : '请先保存个人直连主机'}</option>
          {portable.map(h => <option key={h.id} value={h.id}>{h.name} · {h.username}@{h.address}</option>)}
        </select>
        {(!!workspace.snippets.length || !!draft.snippetIds.length) && <details><summary>命令片段 · {draft.snippetIds.length}</summary>
          <div className="sync-project-snippets">
            {[...workspace.snippets, ...draft.snippetIds.filter(id => !workspace.snippets.some(s => s.id === id))
              .map(id => ({id, name: '失效的片段 · ' + id}))].map(snippet => <label key={snippet.id} className="check-label">
                <input type="checkbox" checked={draft.snippetIds.includes(snippet.id)} onChange={e => edit({...draft,
                  snippetIds: e.target.checked ? [...draft.snippetIds, snippet.id] : draft.snippetIds.filter(id => id !== snippet.id)})} />
                {snippet.name}
              </label>)}
          </div>
        </details>}
        {bound && !!bound.length && <label className="check-label"><input type="checkbox" checked={remember}
          onChange={e => setRemember(e.target.checked)} />在本机记住当前分屏和焦点</label>}
        <div className="modal-actions">
          <Button disabled={busy} onClick={() => { edit(undefined); setError('') }}>取消</Button>
          <Button busy={busy} disabled={!draft.name.trim() || !draft.entries.length} variant="primary"
            onClick={() => save({...draft, name:draft.name.trim()})}>保存并同步</Button>
        </div>
      </fieldset>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {!error && notice && <p role="status" className="field-hint">{notice}</p>}
    </div>
  </Modal>
}
