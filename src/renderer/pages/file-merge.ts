import { diffArrays } from 'diff'

type Side = 'draft' | 'remote'
type Edit = { side: Side; start: number; end: number; text: string }
type Conflict = { line: number; base: string; draft: string; remote: string }
type Merge = { parts: (string | number)[]; conflicts: Conflict[]; limited?: boolean }
export type MergeChoices = Partial<Record<number, Side>>

// Keep line endings in their tokens so an empty file, a blank line and a
// missing final newline are distinct even when a range is removed entirely.
function lines(text: string) {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
}

function edits(base: string[], next: string, side: Side) {
  const delta = diffArrays(base, lines(next), { timeout: 90, maxEditLength: 4000 })
  if (!delta) return
  const result: Edit[] = []
  let offset = 0, edit: Edit | undefined
  for (const part of delta) {
    if (!part.added && !part.removed) {
      edit = undefined
      offset += part.count
      continue
    }
    if (!edit) {
      edit = { side, start: offset, end: offset, text: '' }
      result.push(edit)
    }
    if (part.added) edit.text += part.value.join('')
    else { offset += part.count; edit.end = offset }
  }
  // Consecutive one-for-one replacements are one diff hunk, but assigning
  // each line its own base interval keeps unaffected neighbors automatic.
  return result.flatMap(change => {
    const size = change.end - change.start
    if (size < 2) return [change]
    const replacement = lines(change.text)
    if (replacement.length !== size) return [change]
    return replacement.map((text, index) => ({ side, start: change.start + index, end: change.start + index + 1, text }))
  })
}

export function mergeText(base: string, draft: string, remote: string): Merge {
  // A textarea returns LF after the first edit of a CRLF document. Avoid
  // treating that normalization as an edit to every line.
  if (base.includes('\r\n') && !base.replaceAll('\r\n', '').includes('\n')) {
    draft = draft.replace(/\r?\n/g, '\r\n')
    remote = remote.replace(/\r?\n/g, '\r\n')
  }
  if (draft === remote || base === remote) return { parts: [draft], conflicts: [] }
  if (base === draft) return { parts: [remote], conflicts: [] }
  const source = lines(base), left = edits(source, draft, 'draft'), right = edits(source, remote, 'remote')
  if (!left || !right) return { parts: [0], conflicts: [{ line: 1, base, draft, remote }], limited: true }

  // Work entirely in half-open base coordinates. An insertion at the edge of
  // another edit can be kept unless it would run into an unterminated line.
  const all = [...left, ...right].sort((a, b) => a.start - b.start || a.end - b.end)
  const parts: Merge['parts'] = [], conflicts: Conflict[] = []
  let cursor = 0
  for (let i = 0; i < all.length;) {
    const first = all[i++], { start } = first
    let end = first.end
    const group = [first]
    while (i < all.length) {
      const next = all[i]
      const insertion = next.start === end && next.end === end
      // Removing the final newline and appending more lines both edit the
      // same boundary. Concatenating those changes would silently join lines.
      const sharedEdge = insertion && (start === end ||
        group.some(edit => edit.end === end && edit.text && !/[\r\n]$/.test(edit.text)))
      if (next.start >= end && !sharedEdge) break
      const edit = all[i++]
      end = Math.max(end, edit.end)
      group.push(edit)
    }
    parts.push(source.slice(cursor, start).join(''))
    function render(side: Side) {
      let at = start, text = ''
      for (const edit of group) {
        if (edit.side !== side) continue
        text += source.slice(at, edit.start).join('') + edit.text
        at = edit.end
      }
      return text + source.slice(at, end).join('')
    }
    const original = source.slice(start, end).join(''), ours = render('draft'), theirs = render('remote')
    if (ours === theirs || theirs === original) parts.push(ours)
    else if (ours === original) parts.push(theirs)
    else {
      parts.push(conflicts.length)
      conflicts.push({ line: start + 1, base: original, draft: ours, remote: theirs })
    }
    cursor = end
  }
  parts.push(source.slice(cursor).join(''))
  return { parts, conflicts }
}

export function resolveMerge(plan: Merge, choices: MergeChoices) {
  const result: string[] = []
  for (const part of plan.parts) {
    if (typeof part === 'string') result.push(part)
    else {
      const choice = choices[part]
      if (!choice) return
      result.push(plan.conflicts[part][choice])
    }
  }
  return result.join('')
}
