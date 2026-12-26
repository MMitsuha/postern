import { memo, useState, type FormEvent } from 'react'
import { Plus, Copy, ListChecks, TerminalSquare, Pencil, Trash2, ScrollText, ArrowUpRight, Search, Braces, FolderClosed } from 'lucide-react'
import type { Snippet, Workspace } from '../../shared/schema'
import { useListMotion } from '../motion'
import type { Notify, Session } from '../types'
import { OperationsDialog } from '../components/OperationsDialog'
import { api, errorMessage } from '../api'
import { extractSnippetVariables } from '../snippet'
import { Badge, Button, Presence, Empty, Field, IconButton, Modal, PageHeader } from '../components/ui'

const ALL = '\u0000all'

function lineCount(command: string) {
  return command.replace(/[\r\n]+$/, '').split(/\r\n|\r|\n/).length
}

export const SnippetsPage = memo(function SnippetsPage({ workspace, update, notify, onInsert, hasSession, sessions }: { sessions: Session[]; workspace: Workspace; update: (w: Workspace) => void; notify: Notify; onInsert: (command: string) => void; hasSession: boolean }) {
  const [batch, setBatch] = useState<Snippet | null>(null)
  const [editing, setEditing] = useState<Snippet | 'new' | null>(null), [search, setSearch] = useState(''), [deleting, setDeleting] = useState<Snippet | null>(null)
  const [groupFilter, setGroupFilter] = useState(ALL)
  const groups = [...new Set(workspace.snippets.map(s => s.group.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const hasUngrouped = groups.length > 0 && workspace.snippets.some(s => !s.group.trim())
  const activeGroup = groupFilter === ALL || groups.includes(groupFilter) || (groupFilter === '' && hasUngrouped) ? groupFilter : ALL
  const needle = search.toLowerCase()
  const snippets = workspace.snippets.filter(s =>
    (activeGroup === ALL || s.group.trim() === activeGroup) &&
    `${s.name} ${s.command} ${s.group}`.toLowerCase().includes(needle))
  const listRef = useListMotion<HTMLDivElement>(snippets.map(snippet => snippet.id).join('|'))
  const filtered = !!search || activeGroup !== ALL
  const pills: Array<{ value: string; label: string; count: number }> = groups.length ? [
    { value: ALL, label: '全部', count: workspace.snippets.length },
    ...groups.map(group => ({ value: group, label: group, count: workspace.snippets.filter(s => s.group.trim() === group).length })),
    ...(hasUngrouped ? [{ value: '', label: '未分组', count: workspace.snippets.filter(s => !s.group.trim()).length }] : [])
  ] : []
  return <div className="page snippets-page">
    <PageHeader title="命令片段" subtitle="保存常用命令，插入当前终端或在多个会话中批量执行。"
      action={<Button variant="primary" onClick={() => setEditing('new')}><Plus size={15} />新建片段</Button>} />
    <div className="snippet-tools">
      <label className="vault-search">
        <Search size={14} />
        <input type="search" aria-label="搜索命令片段" placeholder="搜索命令或名称…" value={search} onChange={e => setSearch(e.target.value)} />
      </label>
      <span className="result-count">{snippets.length} 条命令</span>
    </div>
    {pills.length > 0 && <div className="filter-pills" role="group" aria-label="按分组筛选">
      {pills.map(pill => <button type="button" key={pill.value} aria-pressed={activeGroup === pill.value}
        className={`filter-pill ${activeGroup === pill.value ? 'active' : ''}`} onClick={() => setGroupFilter(pill.value)}>
        {pill.value !== ALL && <FolderClosed size={12} />}<span>{pill.label}</span><span className="filter-pill-count">{pill.count}</span>
      </button>)}
    </div>}
    <div className="snippet-list" ref={listRef}>{snippets.map(s => {
      const parameters = extractSnippetVariables(s.command)
      const lines = lineCount(s.command)
      return <article className="snippet-row" key={s.id} data-motion-key={s.id}>
        <div className="snippet-head">
          <span className="snippet-icon" aria-hidden="true"><ScrollText size={16} /></span>
          <div className="snippet-title">
            <h3>{s.name}</h3>
            <div className="snippet-badges">
              <span className={`tag ${s.group ? 'group-badge' : ''}`}>{s.group || '未分组'}</span>
              {lines > 1 && <Badge variant="warning">{lines} 行</Badge>}
              {parameters.map(parameter => <span className="param-badge" key={parameter.name} title={parameter.defaultValue ? `模板参数（默认：${parameter.defaultValue}）` : '模板参数'}><Braces size={11} />{parameter.name}</span>)}
            </div>
          </div>
          <div className="snippet-quick">
            <IconButton label={`复制 ${s.name}`} onClick={() => { void navigator.clipboard.writeText(s.command).then(() => notify('命令已复制')).catch(e => notify(errorMessage(e), 'error')) }}><Copy size={15} /></IconButton>
            <IconButton label={`编辑 ${s.name}`} onClick={() => setEditing({ ...s })}><Pencil size={14} /></IconButton>
            <IconButton label={`删除 ${s.name}`} className="danger-hover" onClick={() => setDeleting(s)}><Trash2 size={14} /></IconButton>
          </div>
        </div>
        <pre className="snippet-code"><code>{s.command}</code></pre>
        <div className="snippet-actions">
          <Button variant="ghost" disabled={!hasSession} title={hasSession ? undefined : '连接主机后可插入终端'} onClick={() => onInsert(s.command)}><TerminalSquare size={15} />插入终端</Button>
          <Button onClick={() => setBatch(s)}><ListChecks size={15} />批量执行</Button>
        </div>
      </article>
    })}</div>
    {batch && <OperationsDialog sessions={sessions} snippet={batch} onClose={() => setBatch(null)} />}
    {!snippets.length && <Empty icon={<ScrollText size={30} />} title={filtered ? '没有找到命令' : '暂无命令片段'}
      description={filtered ? '试试其他关键词或分组。' : '将常用命令保存为片段，连接主机后可插入终端。'}
      action={filtered ? undefined : <Button variant="primary" onClick={() => setEditing('new')}><Plus size={15} />新建片段</Button>} />}
    <Presence>{editing && <SnippetForm key={editing === 'new' ? 'new' : `edit:${editing.id}`} snippet={editing === 'new' ? undefined : editing} groups={groups} onClose={() => setEditing(null)} onSave={w => { update(w); notify('命令片段已保存') }} />}</Presence>
    <Presence>{deleting && <Modal title="删除命令片段？" subtitle={`将删除“${deleting.name}”。`} onClose={() => setDeleting(null)}><div className="modal-actions"><Button onClick={() => setDeleting(null)}>取消</Button><Button variant="danger" onClick={async () => { try { update(await api.deleteSnippet(deleting.id)); setDeleting(null); notify('命令片段已删除') } catch (e) { notify(errorMessage(e), 'error') } }}>删除片段</Button></div></Modal>}</Presence>
  </div>
})
export function SnippetForm({ snippet, initialCommand = '', groups, onSave, onClose }: {
  snippet?: Snippet; initialCommand?: string; groups: string[]; onSave: (w: Workspace) => void; onClose: () => void
}) {
  const [form, setForm] = useState<Snippet>(() => snippet ?? { id: crypto.randomUUID(), name: '', command: initialCommand, group: '' }), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); try { onSave(await api.saveSnippet(form, snippet)); onClose() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) } }
  const lines = form.command ? lineCount(form.command) : 0
  return <Modal title={snippet ? '编辑命令片段' : '新建命令片段'} onClose={onClose}>
    <form className="form-body" onSubmit={submit}>
      <div className="form-grid">
        <Field label="名称"><input autoFocus required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="分组"><input list="snippet-groups" value={form.group} onChange={e => setForm({ ...form, group: e.target.value })} /></Field>
      </div>
      <datalist id="snippet-groups">{groups.map(group => <option key={group} value={group} />)}</datalist>
      <Field label="命令" hint={lines > 1 ? `共 ${lines} 行；插入终端前会请你确认。` : undefined}><textarea required className="mono snippet-editor" rows={6} spellCheck={false} value={form.command} onChange={e => setForm({ ...form, command: e.target.value })} /></Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><Button type="button" onClick={onClose}>取消</Button><Button variant="primary" busy={busy}>保存片段<ArrowUpRight size={14} /></Button></div>
    </form>
  </Modal>
}
