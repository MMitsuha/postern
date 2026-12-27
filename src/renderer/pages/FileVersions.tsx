import { useEffect, useMemo, useState } from 'react'
import { maxHistoryMiB, maxVersionsPerFile, type FileHistoryState } from '../../shared/file-history'
import { api, errorMessage } from '../api'
import { Button, formatBytes } from '../components/ui'
import { mergeText, resolveMerge, type MergeChoices } from './file-merge'
import { TextDiff } from './TextDiff'

export function FileVersions({ sessionId, path, draft, dirty, restore }: {
  sessionId: string; path: string; draft: string; dirty: boolean; restore: (text: string) => void
}) {
  const [state, setState] = useState<FileHistoryState>()
  const [version, setVersion] = useState<{ id: string; text: string }>()
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState(false)
  useEffect(() => {
    let active = true
    void api.fileHistory(sessionId, path).then(history => { if (active) setState(history) })
      .catch(e => { if (active) setError(errorMessage(e)) })
    return () => { active = false }
  }, [sessionId, path])

  async function perform(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() } catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  return <section aria-label="本机文件历史" className="file-versions">
    {error && <p className="form-error" role="alert">{error}</p>}
    {state ? <>
      <div className="file-version-actions">
        <label className="check-label">
          <input type="checkbox" checked={state.enabled} disabled={busy}
            onChange={() => void perform(async () => setState(await api.setFileHistory(sessionId, path, !state.enabled)))} />
          为此文件保留本机历史
        </label>
        {state.versions.length > 0 && (clearing ? <>
          <Button disabled={busy} onClick={() => setClearing(false)}>保留历史</Button>
          <Button variant="danger" disabled={busy} onClick={() => void perform(async () => {
            setState(await api.clearFileHistory(sessionId, path))
            setVersion(undefined)
            setClearing(false)
          })}>确认清除此文件的历史</Button>
        </> : <Button variant="ghost" disabled={busy} onClick={() => setClearing(true)}>清除历史</Button>)}
      </div>
      <p className="field-hint">每次保存前在本机加密保留远端原文，可能包含敏感信息。每个文件最多 {maxVersionsPerFile} 个版本，全部文件合计最多 {maxHistoryMiB} MB，超限时移除最早的版本。关闭后保留已有记录。</p>
      {state.versions.length ? <div className="file-version-list" aria-label="已保存的版本">
        {state.versions.map((item, i) => <Button variant="ghost" key={item.id} aria-label={'查看版本 ' + (i + 1)}
          aria-pressed={version?.id === item.id} disabled={busy} onClick={() => void perform(async () => {
            setVersion(undefined)
            setVersion({ id: item.id, text: await api.readFileVersion(sessionId, path, item.id) })
          })}>
          <span>{new Date(item.savedAt).toLocaleString('zh-CN', { hour12: false })}</span><span>{formatBytes(item.bytes)}</span>
        </Button>)}
      </div> : <p className="field-hint">此文件暂无历史版本。</p>}
      {version && <>
        <TextDiff before={draft} after={version.text} beforeLabel="当前草稿" afterLabel="历史版本" />
        <div className="file-version-actions">
          <span className="field-hint">{dirty ? '将替换未保存的草稿，可撤销。' : ''}恢复后需手动保存至服务器。</span>
          <Button disabled={busy || draft === version.text} onClick={() => restore(version.text)}>恢复到草稿</Button>
        </div>
      </>}
    </> : !error && <p role="status">正在读取本机历史…</p>}
  </section>
}

export function FileMerge({ base, draft, remote, choices, choose, apply }: {
  base: string; draft: string; remote: string
  choices: MergeChoices; choose: (next: MergeChoices) => void; apply: (text: string) => void
}) {
  const plan = useMemo(() => mergeText(base, draft, remote), [base, draft, remote])
  const result = resolveMerge(plan, choices)
  const [offset, setOffset] = useState(0)
  const pageSize = 8
  useEffect(() => setOffset(0), [plan])
  return <section className="file-versions" aria-label="三方合并">
    <div className="file-version-actions">
      <strong>远端已变化</strong>
      <span role="status">{plan.limited ? '变更过多，请按整份文件选择。' : plan.conflicts.length
        ? '已选 ' + Object.keys(choices).length + ' / ' + plan.conflicts.length + ' 处冲突' : '改动没有冲突，可自动合并。'}</span>
    </div>
    {plan.conflicts.slice(offset, offset + pageSize).map((part, i) => {
      const index = offset + i
      return <div key={index} className="file-conflict-row">
        <strong>冲突 {index + 1} · 原文第 {part.line} 行</strong>
        <div className="file-conflict-columns">
          {(['base', 'draft', 'remote'] as const).map(side => <div key={side}>
            <span>{{ base: '打开时', draft: '当前草稿', remote: '远端最新' }[side]}</span>
            <pre>{part[side] || <em>（空）</em>}</pre>
            {side !== 'base' && <Button aria-pressed={choices[index] === side} aria-label={'冲突 ' + (index + 1) + ' 采用' + (side === 'draft' ? '草稿' : '远端')}
              onClick={() => choose({ ...choices, [index]: side })}>{side === 'draft' ? '采用草稿' : '采用远端'}</Button>}
          </div>)}
        </div>
      </div>
    })}
    {plan.conflicts.length > pageSize && <div className="file-version-actions">
      <Button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>上一组</Button>
      <span>冲突 {offset + 1} – {Math.min(offset + pageSize, plan.conflicts.length)}</span>
      <Button disabled={offset + pageSize >= plan.conflicts.length} onClick={() => setOffset(offset + pageSize)}>下一组</Button>
    </div>}
    <div className="file-version-actions">
      <span className="field-hint">合并只更新草稿，请核对后再保存。</span>
      <Button disabled={result === undefined} onClick={() => { if (result !== undefined) apply(result) }}>应用合并到草稿</Button>
    </div>
  </section>
}
