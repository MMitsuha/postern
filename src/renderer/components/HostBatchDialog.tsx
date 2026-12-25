import { useMemo, useState, type FormEvent } from 'react'
import { Check, FolderInput, TerminalSquare, Trash2 } from 'lucide-react'
import type { HostBatchAction } from '../../shared/host-batch'
import { gatewayRoute } from '../../shared/connection-route'
import type { Host, Workspace } from '../../shared/schema'
import { errorMessage } from '../api'
import { Button, Field, Modal } from './ui'
import './collection.css'

const modes = {
  connect: { title: '批量连接', icon: TerminalSquare, summary: '核对每台主机的身份凭据与连接路径后再连接。' },
  edit: { title: '批量编辑', icon: Check, summary: '仅修改勾选的字段，其余设置保持不变。' },
  move: { title: '移动分组', icon: FolderInput, summary: '所选主机将移动到目标分组，连接配置不变。' },
  delete: { title: '批量删除', icon: Trash2, summary: '删除前请逐一核对下列主机。' }
}
export type HostBatchMode = keyof typeof modes
type HostBatchProps = {
  mode: HostBatchMode
  hosts: Host[]
  workspace: Workspace
  onBatch: (hosts: Host[], action: HostBatchAction) => Promise<void>
  onClose: () => void
  onDone: () => void
}

const fields = {
  username: '用户名', port: '端口', identityId: '身份凭据', favorite: '收藏状态', note: '备注'
}
type EditField = keyof typeof fields
type EnabledFields = Partial<Record<EditField, boolean>>

function editAction(form: FormData): HostBatchAction {
  const changes: Extract<HostBatchAction, { kind: 'edit' }>['changes'] = {}
  if (form.has('username')) changes.username = String(form.get('username')).trim()
  if (form.has('port')) changes.port = Number(form.get('port'))
  if (form.has('identityId')) changes.identityId = String(form.get('identityId'))
  if (form.has('favorite')) changes.favorite = form.get('favorite') === 'yes'
  if (form.has('note')) changes.note = String(form.get('note'))
  return { kind: 'edit', changes }
}

function endpoint(host: Host) {
  return `${host.username}@${host.address}:${host.port}`
}

function connectionReview(hosts: Host[], workspace: Workspace) {
  const identities = new Map(workspace.identities.map(item => [item.id, item.name]))
  return hosts.map(host => {
    try {
      const hops = gatewayRoute(host, workspace.hosts).map(hop => `${hop.name} (${endpoint(hop)})`)
      const path = hops.length ? `跳板机：${hops.join(' → ')}` : '直连'
      return { summary: `${identities.get(host.identityId) || '连接时输入密码'} · ${path}` }
    } catch (e) {
      return { error: errorMessage(e) }
    }
  })
}

export function HostBatchDialog({ mode, hosts, workspace, onBatch, onClose, onDone }: HostBatchProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [enabled, setEnabled] = useState<EnabledFields>({})
  const [destination, setDestination] = useState('')
  const [newGroup, setNewGroup] = useState('')
  const groups = useMemo(() => [...new Set(workspace.hosts.map(host => host.group).filter(Boolean))], [workspace.hosts])
  const group = destination === 'new' ? newGroup.trim() : destination === 'none' ? '' : destination.slice('group:'.length)
  const routes = useMemo(() => mode === 'connect' ? connectionReview(hosts, workspace) : null, [hosts, workspace, mode])
  const blocked = routes?.some(route => route.error)
  const disabled = blocked || (mode === 'edit' && !Object.values(enabled).some(Boolean))
    || (mode === 'move' && (!destination || (destination === 'new' && !group)))
  const { title, icon: Icon, summary } = modes[mode]
  const count = `${hosts.length} 台主机`
  const confirm = { connect: `连接 ${count}`, delete: `删除 ${count}`, move: '确认移动', edit: '保存更改' }[mode]

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || disabled) return
    const action: HostBatchAction = mode === 'edit' ? editAction(new FormData(event.currentTarget))
      : mode === 'move' ? { kind: 'edit', changes: { group } } : { kind: mode }
    setBusy(true)
    setError('')
    try {
      await onBatch(hosts, action)
      onDone()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  return <Modal title={title} subtitle={`已选 ${count}`} wide onClose={() => { if (!busy) onClose() }}>
    <form className="form-body host-batch-form" onSubmit={submit}>
      <div className={`batch-summary ${mode === 'delete' ? 'danger' : ''}`}>
        <span className="batch-summary-icon" aria-hidden="true"><Icon size={15} /></span>
        <span>{summary}</span>
      </div>
      <ul className="batch-review" aria-label="所选主机">
        {hosts.map((host, index) => <li key={host.id}>
          <div><strong>{host.name}</strong><span className="mono">{endpoint(host)}</span></div>
          {mode === 'move' && <span>{host.group || '未分组'}</span>}
          {routes && <>
            {routes[index].error ? <p className="batch-warning">{routes[index].error}</p> : <span>{routes[index].summary}</span>}
            {host.agentForward && <p className="batch-warning">启用 Agent 转发，远端可使用本机 SSH Agent。</p>}
            {host.startupCommand && <p className="batch-warning">登录后执行启动命令：<code>{host.startupCommand}</code></p>}
          </>}
        </li>)}
      </ul>
      {blocked && <p role="alert" className="form-error">请先单独编辑有问题的主机，确认连接路径后再连接。</p>}
      {mode === 'delete' && <p className="batch-warning">将从工作区删除这 {count}，此操作无法撤销。远程主机上的文件会保留。</p>}
      {mode === 'move' && <>
        <Field label="目标分组">
          <select required value={destination} disabled={busy} onChange={e => setDestination(e.target.value)}>
            <option value="" disabled>选择分组</option>
            <option value="none">未分组</option>
            {groups.map(name => <option value={`group:${name}`} key={name}>{name}</option>)}
            <option value="new">新建分组…</option>
          </select>
        </Field>
        {destination === 'new' && <Field label="新分组名称">
          <input required maxLength={60} disabled={busy} value={newGroup} onChange={e => setNewGroup(e.target.value)} />
        </Field>}
      </>}
      {mode === 'edit' && <div className="batch-fields">
        {(Object.keys(fields) as EditField[]).map(key => {
          const label = fields[key]
          const control = { name: key, 'aria-label': label, disabled: busy || !enabled[key] }
          return <div key={key}>
            <label><input type="checkbox" aria-label={`修改${label}`} disabled={busy} checked={!!enabled[key]}
              onChange={e => setEnabled({ ...enabled, [key]: e.target.checked })} />{label}</label>
            {key === 'username' && <input {...control} required maxLength={100} pattern=".*\S.*" />}
            {key === 'port' && <input {...control} type="number" required min={1} max={65535} />}
            {key === 'identityId' && <select {...control}>
              <option value="">连接时输入密码（不保存）</option>
              {workspace.identities.map(identity => <option value={identity.id} key={identity.id}>{identity.name}</option>)}
            </select>}
            {key === 'favorite' && <select {...control}><option value="yes">加入收藏</option><option value="no">取消收藏</option></select>}
            {key === 'note' && <textarea {...control} rows={2} maxLength={2000} placeholder="留空将清除备注" />}
          </div>
        })}
      </div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" variant={mode === 'delete' ? 'danger' : 'primary'} busy={busy} disabled={disabled}>
          {!busy && <Icon size={15} />}{confirm}
        </Button>
      </div>
    </form>
  </Modal>
}
