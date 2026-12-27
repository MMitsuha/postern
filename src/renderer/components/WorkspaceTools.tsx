import { useEffect, useMemo, useState } from 'react'
import { Keyboard } from 'lucide-react'
import { z } from 'zod'
import {
  bindings,
  initialDesktop,
  keyChord,
  shortcutMap,
  type DesktopOptions,
  type LogMatch
} from '../../shared/desktop'
import type { Workspace } from '../../shared/schema'
import type { Forward } from '../../shared/api'
import type { LocalProfile } from '../../shared/local-terminal'
import { sessionLabel, type Session } from '../types'
import type { SplitLayout } from '../split-layout'
import { api, errorMessage } from '../api'
import {
  captureLayout, maxLayoutLength, projectPortCount, restoreLayout, supportsProjectPorts, supportsDirectoryPair,
  type LaunchConfig, type ProjectPort
} from '../session-layout'
import { ProjectPortEditor } from './ProjectPortEditor'
import { SyncedProjects } from './SyncedProjects'
import { Button, Field, Modal } from './ui'

const storageKey = 'postern.templates.v1'
const templateSchema = z.array(z.object({ name: z.string().min(1).max(64), layout: z.string().max(maxLayoutLength) })).max(40)
function readTemplates() {
  try {
    return templateSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? '[]'))
  } catch {
    return []
  }
}

export function Templates({
  workspace,
  showProjects = false,
  sessions,
  forwards = [],
  profiles,
  active,
  split,
  close,
  apply
}: {
  workspace: Workspace
  showProjects?: boolean
  sessions: Session[]
  forwards?: Forward[]
  profiles: LocalProfile[]
  active: string
  split: SplitLayout | null
  close: () => void
  apply: (layout: Awaited<ReturnType<typeof restoreLayout>>) => void
}) {
  const savable = sessions.filter(({ host }) => host.local || !host.temporary)
  const eligible = savable.filter(s => !s.tool && !s.host.transport && !s.host.startupCommand)
  const [launch,setLaunch]=useState<Record<string,LaunchConfig>>(()=>Object.fromEntries(eligible.map(s=>[s.id,{
    cwd:s.shell?.cwd??s.launch?.cwd??'',command:s.launch?.command??'',shell:s.launch?.shell??(s.host.local?.id==='pwsh'||s.host.local?.id==='powershell'||/^[A-Za-z]:/.test(s.shell?.cwd??'')?'PowerShell':s.host.local?.id==='fish'?'Fish':'Bash')
  }])))
  const [list, setList] = useState(readTemplates),
    [name, setName] = useState(''),
    [error, setError] = useState('')
  const portTabs = savable.filter(supportsProjectPorts)
  const [projects, setProjects] = useState(showProjects)
  const paired = savable.filter(s => s.directoryPair && supportsDirectoryPair(s))
  const [included, setIncluded] = useState<string[]>([])
  const [ports, setPorts] = useState<Record<string, ProjectPort[]>>(() =>
    Object.fromEntries(portTabs.map(s => [s.id, s.projectPorts ?? []]))
  )
  const portCount = portTabs.reduce((sum, s) => sum + (ports[s.id]?.length ?? 0), 0)
  const savedCounts = useMemo(() => list.map(item => projectPortCount(item.layout)), [list])
  function persist(next: typeof list) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(templateSchema.parse(next)))
      setList(next)
      setName('')
      setError('')
    } catch {
      setError('保存失败，请检查本机存储空间或删除多余模板。')
    }
  }
  async function save() {
    const pairs = Object.fromEntries(paired.filter(s => included.includes(s.id)).map(s => [s.id, s.directoryPair!]))
    const layout = await captureLayout(sessions, workspace.hosts, active, split, launch, ports, pairs)
    if (!layout) {
      setError('请先打开已保存的主机或本地终端。')
      return
    }
    if (list.some((item) => item.name === name.trim())) {
      setError('模板名已存在。')
      return
    }
    persist([...list, { name: name.trim(), layout }])
  }
  async function open(item: (typeof list)[number]) {
    const layout = await restoreLayout(item.layout, workspace.hosts, profiles)
    if (!layout.sessions.length || layout.sessions.length !== JSON.parse(item.layout).tabs.length) {
      setError('主机、连接配置或本地终端已变化，请核对后重新保存模板。')
      return
    }
    if (sessions.length + layout.sessions.length > 20) {
      setError('打开后将超过 20 个会话。')
      return
    }
    apply(layout)
    close()
  }
  if (projects) return <SyncedProjects workspace={workspace} sessions={sessions} active={active} split={split}
    forwards={forwards} apply={apply} close={close} back={showProjects ? undefined : () => setProjects(false)} />
  return (
    <Modal
      title="工作区模板"
      subtitle={list.length ? '打开模板会保留当前会话，追加待连接标签并切换分屏布局。' : undefined}
      wide={portTabs.length > 0}
      onClose={close}
    >
      <form
        className="form-body template-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void save().catch((e) => setError(errorMessage(e)))
        }}
      >
        <div className="continuity-actions">
          <strong>本机模板</strong>
          <Button type="button" variant="ghost" onClick={() => setProjects(true)}>同步项目</Button>
        </div>
        {savable.length > 0 ? (
          <Field label="模板名称">
            <input value={name} maxLength={64} onChange={e => setName(e.target.value)} />
          </Field>
        ) : !list.length && <p className="field-hint">打开已保存的主机或本地终端后，可将布局保存为模板。</p>}
        {savable.length > 0 && savable.length < sessions.length && <p className="field-hint">临时连接不会保存。</p>}
        {eligible.length>0&&<details><summary>工作目录与启动命令 · {eligible.length} 个终端</summary>
          <p className="field-hint">请勿在启动命令中填写密码。连接后需在终端确认执行。</p>
          {eligible.map(s=>{
            const item=launch[s.id]
            if(!item)return null
            const patch=(values:Partial<LaunchConfig>)=>setLaunch(all=>({...all,[s.id]:{...item,...values}}))
            return <section className="tool-section" key={s.id}><strong>{sessionLabel(s)}</strong>
              <Field label="Shell"><select value={item.shell} onChange={e=>patch({shell:e.target.value as LaunchConfig['shell']})}>
                {['Bash','Zsh','Fish','PowerShell'].map(name=><option key={name}>{name}</option>)}
              </select></Field>
              <Field label="工作目录"><input value={item.cwd} onChange={e=>patch({cwd:e.target.value})} placeholder="/srv/app"/></Field>
              <Field label="启动命令"><input value={item.command} maxLength={2000} onChange={e=>patch({command:e.target.value})}/></Field>
            </section>
          })}
        </details>}
        {!!paired.length && <details>
          <summary>目录配对 · {included.length}/{paired.length}</summary>
          <p className="field-hint">打开模板后，需重新选择本地文件夹。</p>
          {paired.map(s => <label key={s.id} className="check-label" style={{ overflowWrap: 'anywhere' }}>
            <input type="checkbox" checked={included.includes(s.id)} onChange={e => {
              const checked = e.target.checked
              setIncluded(ids => checked ? [...ids, s.id] : ids.filter(id => id !== s.id))
            }} />
            标签 {sessions.indexOf(s) + 1} · {sessionLabel(s)} · {s.directoryPair!.local} ↔ {s.directoryPair!.remote}
          </label>)}
        </details>}
        {portTabs.length > 0 && (
          <details>
            <summary>项目端口<span> · {portCount ? `已添加 ${portCount} 个` : `${portTabs.length} 个 SSH 终端`}</span></summary>
            <p className="field-hint">端口按标签保存。连接后，在对应终端的「预览端口」中确认转发。</p>
            {portTabs.map(session => (
              <ProjectPortEditor key={session.id} session={session} tab={sessions.indexOf(session) + 1}
                ports={ports[session.id] ?? []} forwards={forwards} tunnels={workspace.tunnels ?? []}
                onChange={next => {
                  setPorts(all => ({ ...all, [session.id]: next }))
                  setError('')
                }}
              />
            ))}
          </details>
        )}
        {savable.length > 0 && <Button type="submit" variant="primary" disabled={!name.trim()}>
          保存当前布局
        </Button>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {list.map((item, index) => (
          <div key={item.name} className="settings-inline">
            <div>
              <strong>{item.name}</strong>
              {savedCounts[index] > 0 && <small>{savedCounts[index]} 个项目端口，需在「预览端口」确认转发。</small>}
            </div>
            <span className="settings-actions">
              <Button type="button" onClick={() => void open(item).catch((e) => setError(errorMessage(e)))}>
                打开
              </Button>
              <Button type="button" onClick={() => persist(list.filter((t) => t !== item))}>
                删除
              </Button>
            </span>
          </div>
        ))}
      </form>
    </Modal>
  )
}

export function DesktopTools({ mac }: { mac: boolean }) {
  const [options, set] = useState(initialDesktop),
    [record, listen] = useState(''),
    [error, fail] = useState('')
  const [content, read] = useState('')
  const [logs, show] = useState<LogMatch[] | null>(null),
    [query, change] = useState('')
  useEffect(() => {
    void api
      .desktopOptions()
      .then(set)
      .catch((e) => fail(errorMessage(e)))
  }, [])
  async function save(next: DesktopOptions) {
    listen('')
    try {
      shortcutMap(next, mac)
      set(await api.desktopOptions(next))
      fail('')
      window.dispatchEvent(new CustomEvent('postern:options', { detail: next }))
    } catch (e) {
      fail(errorMessage(e))
    }
  }
  async function search() {
    try {
      show(await api.searchArchive(query))
      fail('')
    } catch (e) {
      fail(errorMessage(e))
    }
  }
  return (
    <section className="settings-section">
      <div className="settings-label">
        <Keyboard size={19} />
        <h3>快捷键与日志</h3>
      </div>
      <div className="settings-content">
        <p className="field-hint">点击后按新组合键，按 Esc 取消。</p>
        <div className="shortcut-list">
          {Object.entries(bindings).map(([key, [label, a, b]]) => (
            <div key={key}>
              <span>{label}</span>
              <button
                type="button"
                data-recording={record === key}
                onBlur={() => listen('')}
                onClick={() => listen(key)}
                onKeyDown={(event) => {
                  if (record !== key) return
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.key === 'Escape') listen('')
                  const chord = keyChord(event)
                  if (chord) void save({ ...options, shortcuts: { ...options.shortcuts, [key]: chord } })
                }}
              >
                <kbd>{record === key ? '请按组合键' : (options.shortcuts[key] ?? (mac ? a : b))}</kbd>
              </button>
            </div>
          ))}
        </div>
        <Button onClick={() => void save({ ...options, shortcuts: {} })}>恢复默认快捷键</Button>
        <label className="check-label">
          <input
            type="checkbox"
            checked={options.autoLog}
            onChange={(e) => void save({ ...options, autoLog: e.target.checked })}
          />
          自动记录新终端的输出
        </label>
        <p className="field-hint">
          自动日志在本机加密。达到保留期或容量上限后，只清理已关闭的加密日志，保留旧明文日志和手动另存的文件。
        </p>
        <div className="form-grid">
          <Field label="自动日志保留期">
            <select
              value={options.logDays ?? 30}
              onChange={(e) => void save({ ...options, logDays: Number(e.target.value) })}
            >
              {[1, 7, 14, 30, 90, 180, 365].map((n) => (
                <option key={n} value={n}>
                  {n} 天
                </option>
              ))}
            </select>
          </Field>
          <Field label="自动日志容量">
            <select
              value={options.logMiB ?? 256}
              onChange={(e) => void save({ ...options, logMiB: Number(e.target.value) })}
            >
              {[16, 64, 128, 256, 512, 1024, 4096].map((n) => (
                <option key={n} value={n}>
                  {n} MiB
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Button onClick={() => void search()}>搜索会话日志</Button>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {logs && (
          <Modal
            wide
            title="会话日志"
            subtitle="最多显示 200 条结果。点击旧明文日志可在文件夹中定位。"
            onClose={() => {
              show(null)
              read('')
            }}
          >
            <form
              className="form-body"
              onSubmit={(e) => {
                e.preventDefault()
                void search()
              }}
            >
              <input
                autoFocus
                aria-label="搜索日志内容"
                maxLength={200}
                placeholder="主机名、命令或输出"
                value={query}
                onChange={(e) => change(e.target.value)}
              />
              <Button type="submit">搜索</Button>
              {content && (
                <>
                  <textarea readOnly rows={14} className="mono" value={content} />
                  <Button type="button" onClick={() => read('')}>
                    返回结果
                  </Button>
                </>
              )}
              {!logs.length && <p>暂无结果</p>}
              {!content &&
                logs.map((row, i) => (
                  <button
                    type="button"
                    className="archive-match"
                    key={i}
                    onClick={() => {
                      if (row.name.endsWith('.plog'))
                        void api
                          .readArchive(row.name)
                          .then(read)
                          .catch((e) => read(errorMessage(e)))
                      else void api.revealArchive(row.name)
                    }}
                  >
                    <small>
                      {row.name.slice(0, 19)} UTC · 第 {row.line} 行
                    </small>
                    <div>{row.text}</div>
                  </button>
                ))}
            </form>
          </Modal>
        )}
      </div>
    </section>
  )
}
