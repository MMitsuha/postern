import { useState } from 'react'
import type { Group, Workspace } from '../../shared/schema'
import { RoutingFields } from './SessionFields'
import { groupPaths } from '../../shared/groups'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'

export function GroupEditor({ workspace, initial, update, close }: {
  workspace: Workspace; initial: string; update: (next: Workspace) => void; close: () => void
}) {
  const [snapshot] = useState(workspace)
  const find = (id: string) => snapshot.groups?.find(g => g.id === id)
  const [group, set] = useState<Group>(() => find(initial) ?? { id: initial })
  const [apply, setApply] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const members = workspace.hosts.filter(h => h.group === group.id || h.group.startsWith(group.id + '/'))
  async function save(remove = false) {
    setBusy(true)
    try {
      const clean = Object.fromEntries(Object.entries(group).filter(([, value]) => value !== undefined)) as Group
      update(await api.editGroup(clean, find(group.id), remove, apply))
      close()
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Modal title="分组设置" onClose={close}>
    <form className="form-body" onSubmit={e => { e.preventDefault(); void save() }}>
      <Field label="分组路径" hint="用 / 建立子分组，如 公司/生产。留空的设置沿用上级分组。">
        <input required autoFocus maxLength={60} list="group-paths" value={group.id} onChange={e => {
          const id = e.target.value
          set(find(id) ?? { id }); setApply(false)
        }} />
        <datalist id="group-paths">{groupPaths(snapshot).map(path => <option key={path} value={path} />)}</datalist>
      </Field>
      <div className="form-grid">
        <Field label="默认用户名"><input value={group.username ?? ''} onChange={e => set({ ...group, username: e.target.value || undefined })} /></Field>
        <Field label="默认端口"><input type="number" min={1} max={65535} value={group.port ?? ''} onChange={e => set({ ...group, port: e.target.value ? Number(e.target.value) : undefined })} /></Field>
      </div>
      <Field label="默认身份"><select value={group.identityId ?? ''} onChange={e => set({ ...group, identityId: e.target.value || undefined })}>
        <option value="">沿用上级</option>
        {workspace.identities.filter(i => i.syncMode !== 'local').map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select></Field>
      <Field label="默认跳板机"><select value={group.proxyJumpId ?? ''} onChange={e => set({ ...group, proxyJumpId: e.target.value || undefined })}>
        <option value="">沿用上级</option>
        {workspace.hosts.map(h => <option key={h.id} value={h.id}>{h.name} · {h.address}</option>)}
      </select></Field>
      <RoutingFields value={group} group patch={patch=>set({...group,...patch})}/>
      <label className="check-label"><input type="checkbox" checked={apply} onChange={e => setApply(e.target.checked)} />让本组及子组的 {members.length} 台主机继承上述已填字段，覆盖对应的单机设置</label>
      <p className="field-hint">已有继承关系会随设置更新。清除设置后优先使用上级默认值，没有上级默认值时保留当前连接参数。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {find(group.id) && <Button type="button" variant="danger" disabled={busy} onClick={() => void save(true)}>移除分组设置</Button>}
        <Button type="button" onClick={close}>取消</Button><Button variant="primary" type="submit" busy={busy}>保存分组</Button>
      </div>
    </form>
  </Modal>
}
