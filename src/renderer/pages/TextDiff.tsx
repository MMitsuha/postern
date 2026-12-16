import { useMemo } from 'react'
import { diffLines } from 'diff'

export function TextDiff({ before, after }: { before: string; after: string }) {
  const changes = useMemo(() => diffLines(before, after, { timeout: 90, maxEditLength: 4000 }), [before, after])
  if (!changes)
    return (
      <div className="form-grid">
        <textarea rows={12} readOnly aria-label="远端内容" value={before} />
        <textarea readOnly rows={12} aria-label="草稿内容" value={after} />
      </div>
    )
  if (before === after) return <p>没有内容差异</p>
  return (
    <div className="sftp-diff" aria-label="逐行差异">
      <header>− 远端内容　＋ 当前草稿</header>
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
