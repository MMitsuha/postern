import { inheritHost } from './groups'
import type { Host, Identity, Snippet, Workspace } from './schema'

export function sameIdentity(current: Identity | undefined, original: Identity): boolean {
  return !!current && current.revision === original.revision && (Object.keys(original) as (keyof Identity)[]).every(key => current[key] === original[key])
}

const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
// Only apply fields changed since the editor opened.
function applyEdit<T extends Host | Snippet>(
  items: T[], draft: T, original: T | undefined, label: string, validate?: (merged: T) => void
) {
  const index = items.findIndex(item => item.id === draft.id)
  const current = items[index]
  const merged = { ...draft }
  if (original === undefined) {
    if (current) throw new Error(`此${label}已存在，请重新打开后编辑。`)
  } else {
    if (draft.id !== original.id) throw new Error(`${label}标识与编辑前不一致。`)
    if (!current) throw new Error(`此${label}已删除，无法保存修改。`)
    for (const key of new Set([...Object.keys(current), ...Object.keys(draft)]) as Set<keyof T>) {
      if (equal(draft[key], original[key])) merged[key] = current[key]
      else if (!equal(current[key], original[key]) && !equal(current[key], draft[key])) {
        throw new Error(`此${label}的修改与最新版本冲突，请重新打开后编辑。`)
      }
    }
  }
  validate?.(merged)
  if (index < 0) items.push(merged)
  else items[index] = merged
}

export function applyHostEdit(workspace: Workspace, host: Host, original?: Host): void {
  if (original && !original.routeReview && workspace.hosts.find(item => item.id === host.id)?.routeReview) {
    throw new Error('连接路径发生变化，请重新打开主机并核对跳板设置。')
  }
  applyEdit(workspace.hosts, host, original, '主机', merged => {
    const effective = inheritHost(merged, workspace.groups)
    if (effective.inherit?.some(key => !equal(effective[key],merged[key]))) throw new Error('分组设置已变更，请重新核对连接配置。')
    if (merged.identityId && !workspace.identities.some(identity => identity.id === merged.identityId)) throw new Error('所选身份已不存在。')
    if (!merged.proxyJumpId) return
    if (merged.proxyJumpId === merged.id) throw new Error('主机不能以自身作为跳板机。')
    const byId = new Map(workspace.hosts.map(item => [item.id, item]))
    const seen = new Set([merged.id])
    let id = merged.proxyJumpId
    while (id) {
      if (seen.has(id)) throw new Error('跳板机链路存在循环，请重新选择。')
      const jump = byId.get(id)
      if (!jump) throw new Error('所选跳板机已不存在。')
      seen.add(id)
      id = jump.proxyJumpId
    }
  })
}

export function applySnippetEdit(workspace: Workspace, snippet: Snippet, original?: Snippet): void {
  applyEdit(workspace.snippets, snippet, original, '命令片段')
}
