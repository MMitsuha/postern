import { useMemo } from 'react'
import { diffLines } from 'diff'

type Change = { value: string; added?: boolean; removed?: boolean }
function pairedChanges(changes: Change[]) {
  const rows = []
  let left = 1, right = 1
  for (let index = 0; index < changes.length; index++) {
    const part = changes[index]
    if (!part.added && !part.removed) {
      // Keep runs of identical text together even for very large files.
      rows.push({ left, right, before: part.value, after: part.value, changed: false })
      const count = (part.value.match(/\n/g) ?? []).length
      left += count
      right += count
      continue
    }
    const removed = part.removed ? part.value : ''
    const added = part.added ? part.value : changes[index + 1]?.added ? changes[++index].value : ''
    const from = removed.match(/[^\n]*\n|[^\n]+$/g) ?? []
    const to = added.match(/[^\n]*\n|[^\n]+$/g) ?? []
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
      rows.push({ left: from[i] ? left++ : null, right: to[i] ? right++ : null,
        before: from[i], after: to[i], changed: true })
    }
  }
  return rows
}

export function TextDiff({ before, after, beforeLabel = '远端内容', afterLabel = '当前草稿', sideBySide = false }: {
  before: string; after: string; beforeLabel?: string; afterLabel?: string; sideBySide?: boolean
}) {
  const changes = useMemo(() => diffLines(before, after, { timeout: 90, maxEditLength: 4000 }), [before, after])
  if (!changes)
    return (
      <div className="form-grid">
        <label>{beforeLabel}<textarea rows={12} readOnly aria-label={beforeLabel} value={before} /></label>
        <label>{afterLabel}<textarea readOnly rows={12} aria-label={afterLabel} value={after} /></label>
      </div>
    )
  if (before === after) return <p>没有内容差异</p>
  if (sideBySide) return <div className="sftp-diff paired-diff" aria-label="并排逐行差异" role="region" tabIndex={0}>
    <header><span>{beforeLabel}</span><span>{afterLabel}</span></header>
    {pairedChanges(changes).map((row, i) => <div key={i}>
      <code className={row.changed && row.before ? 'removal' : ''}><small>{row.left}</small>
        <span>{row.changed && row.before && '− '}{row.before}</span></code>
      <code className={row.changed && row.after ? 'addition' : ''}><small>{row.right}</small>
        <span>{row.changed && row.after && '+ '}{row.after}</span></code>
    </div>)}
  </div>
  return (
    <div className="sftp-diff" aria-label="逐行差异">
      <header>− {beforeLabel}　＋ {afterLabel}</header>
      <pre>
        {changes.map((part, index) => (
          <span key={index} className={part.added ? 'addition' : part.removed ? 'removal' : ''}>
            {part.value.replace(/^(.+)/gm, (line: string) => (part.added ? '+ ' : part.removed ? '− ' : '  ') + line)}
          </span>
        ))}
      </pre>
    </div>
  )
}
