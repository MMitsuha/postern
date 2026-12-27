import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { z } from 'zod'
import type { SyncStatus } from '../../shared/api'
import { Button, Field, IconButton, Modal } from './ui'
import './saved-host-filters.css'

const schema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  filter: z.enum(['all', 'favorites', 'recent', 'frequent']),
  group: z.string().max(60),
  query: z.string().max(512),
  sortByName: z.boolean()
})
type SavedFilter = z.infer<typeof schema>
type Criteria = Omit<SavedFilter, 'name'>
export type HostFilter = Criteria['filter']

export function hostFilterKey(account?: SyncStatus) {
  const scope = account ? JSON.stringify([account.endpoint, account.username, account.workspaceId]) : 'preview'
  return 'postern.hosts.filters.v1.' + scope
}

function describe({ filter, group, query, sortByName }: Criteria) {
  const labels = { all: '全部主机', favorites: '收藏', recent: '最近连接', frequent: '常用主机' }
  return [labels[filter], group, query && `“${query}”`, sortByName && '名称升序'].filter(Boolean).join(' · ')
}

function read(key: string) {
  try { return z.array(schema).max(100).parse(JSON.parse(localStorage.getItem(key) ?? '[]')) }
  catch { return null }
}

export function SavedHostFilters({ storageKey, current, apply, close }: {
  storageKey: string; current: Criteria; apply: (criteria: Criteria) => void; close: () => void
}) {
  const [items, setItems] = useState(() => read(storageKey))
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const active = current.filter !== 'all' || current.group || current.query || current.sortByName

  function change(remove?: SavedFilter) {
    // Another window may have saved a filter since the dialog opened.
    const latest = read(storageKey)
    if (!latest) return setError('无法读取本机筛选。')
    let next: SavedFilter[]
    if (remove) {
      next = latest.filter(item => JSON.stringify(item) !== JSON.stringify(remove))
    } else {
      if (latest.some(item => item.name === name.trim())) return setError('已有同名筛选，请使用其他名称。')
      if (latest.length >= 100) return setError('最多保存 100 个筛选，请先移除不再使用的筛选。')
      const parsed = schema.safeParse({ ...current, name })
      if (!parsed.success) return setError('筛选名称最多 60 个字符，搜索词最多 512 个字符。')
      next = [parsed.data, ...latest]
    }
    try {
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next))
      else localStorage.removeItem(storageKey)
    } catch { return setError('无法保存更改，请检查本机存储空间。') }
    setError('')
    setItems(next)
    if (!remove) close()
  }

  return <Modal title="已保存的筛选" subtitle="筛选条件仅保存在本机。删除筛选会保留所有主机。" onClose={close}>
    <form className="form-body saved-host-filters" onSubmit={event => { event.preventDefault(); change() }}>
      {!!items?.length && <ul aria-label="主机筛选">
        {items.map(item => <li key={item.name}>
          <button type="button" className="saved-filter-apply" aria-label={`应用筛选 ${item.name}`} onClick={() => apply(item)}>
            <strong>{item.name}</strong>
            <span className="field-hint">{describe(item)}</span>
          </button>
          <IconButton label={`删除筛选 ${item.name}`} onClick={() => change(item)}><Trash2 size={15} /></IconButton>
        </li>)}
      </ul>}
      {active ? <Field label="筛选名称" hint={describe(current)}>
        <input autoFocus required maxLength={60} value={name} onChange={event => { setName(event.target.value); setError('') }} />
      </Field> : <p className="field-hint">在主机列表选择分组、切换分类或输入搜索词后，即可保存筛选。</p>}
      {(!items || error) && <p className="form-error" role="alert">{error || '无法读取本机筛选。'}</p>}
      <div className="modal-actions">
        <Button type="button" onClick={close}>关闭</Button>
        {active && <Button type="submit" variant="primary" disabled={!items || !name.trim()}>保存当前筛选</Button>}
      </div>
    </form>
  </Modal>
}
