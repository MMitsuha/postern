import type { Forward } from '../shared/api'

// A preview can join an in-flight manual start. Both callers receive the same
// listener, but only one of them may have the saved rule associated with it.
export function addForward(list: Forward[], next: Forward): Forward[] {
  const existing = list.find(item => item.id === next.id)
  if (!existing) return [...list, next]
  if (existing.ruleId || !next.ruleId) return list
  return list.map(item => item === existing ? next : item)
}
