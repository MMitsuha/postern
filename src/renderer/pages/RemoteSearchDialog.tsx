import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { maxDirectoryEntries } from '../../shared/directory'
import { searchLimits, type RemoteSearchResult, type SearchFile, type SearchLine } from '../../shared/remote-search'
import { api, errorMessage } from '../api'
import { Button, Field, Modal, formatBytes } from '../components/ui'
import { usePresent } from '../motion'
import './remote-search.css'

type Props = {
  sessionId: string; path: string; onClose: () => void; onSaved?: (paths: string[]) => void
  onOpen: (path: string, line: number, size: number, offset?: number) => void
}
type Stage = 'search' | 'review' | 'confirm' | 'saving' | 'done'
type Outcome = { path: string; state: '已替换' | '已跳过' | '写入失败'; reason?: string }
const initial = { filename: '', extension: '', content: '' }
const bytes = (value: string) => new TextEncoder().encode(value).length

function Line({ row, word }: { row: SearchLine; word: string }) {
  return <code>{row.fragments.map((part, i) => <Fragment key={i}>
    {i > 0 && <mark>{word}</mark>}{part}
  </Fragment>)}</code>
}

function Summary({ result }: { result: RemoteSearchResult }) {
  return <div className="remote-search-summary">
    <p role="status">{result.files.length ? result.files.length + ' 个文件' : '未找到匹配文件'}
      {!!result.matches && ' · ' + result.matches + ' 处匹配'} · 已检查 {result.visited} 项 · 读取 {formatBytes(result.readBytes)}</p>
    {!!result.skipped && <details>
      <summary>跳过 {result.skipped} 项{result.skipped > result.examples.length && '（仅显示前 ' + result.examples.length + ' 项）'}</summary>
      <ul>{result.examples.map((item, i) => <li key={i}>{item.path} · {item.reason}</li>)}</ul>
    </details>}
    {result.truncated && <p className="remote-search-warning">{result.truncated}</p>}
  </div>
}

function replacementProblem(file: SearchFile, delta: number, limit: number) {
  if (file.partial || !file.revision) return '匹配结果不完整，已禁止替换'
  if (file.size + delta * file.matches > limit) return '替换后超过 ' + formatBytes(limit)
}

export function RemoteSearchDialog(props: Props) {
  return <SearchDialog key={JSON.stringify([props.sessionId, props.path])} {...props} />
}

function SearchDialog({ sessionId, path, onClose, onOpen, onSaved }: Props) {
  const [filters, setFilters] = useState(initial), [replacement, setReplacement] = useState('')
  const [result, setResult] = useState<RemoteSearchResult>(), [error, setError] = useState('')
  const [stage, setStage] = useState<Stage>('search'), [scanning, setScanning] = useState(false)
  const [selected, setSelected] = useState(new Set<string>()), [outcomes, setOutcomes] = useState<Outcome[]>([])
  const [stopping, setStopping] = useState(false)
  const scan = useRef<string | undefined>(undefined), batch = useRef<{ stopped: boolean } | undefined>(undefined)
  const review = useRef<string | undefined>(undefined)
  const present = usePresent()
  const { content } = filters
  const delta = bytes(replacement) - bytes(content)
  const files = result?.files ?? []
  const eligible = files.filter(file => !replacementProblem(file, delta, result!.maxFileBytes))
  const chosen = eligible.filter(file => selected.has(file.path))
  const relative = (name: string) => name.slice(path === '/' ? 1 : path.length + 1)

  function cancelScan() {
    const id = scan.current ?? review.current
    scan.current = undefined
    review.current = undefined
    if (id) void api.cancelRemoteSearch(sessionId, id).catch(() => {})
  }
  function stop() {
    cancelScan()
    batch.current = undefined
  }
  function close() { stop(); onClose() }
  useLayoutEffect(() => stop, [present])
  useEffect(() => api.onLock(state => {
    if (!state.locked) return
    stop()
    setFilters(initial)
    setReplacement('')
    setStage('search')
    setResult(undefined)
    setError('')
    setSelected(new Set())
    setOutcomes([])
    setScanning(false)
    onClose()
  }), [onClose])

  async function search() {
    if (scan.current || !Object.values(filters).some(Boolean)) return
    cancelScan()
    const searchId = crypto.randomUUID()
    scan.current = searchId
    setScanning(true)
    setResult(undefined)
    setError('')
    try {
      const found = await api.searchRemoteDirectory({ ...filters, sessionId, path, searchId })
      if (scan.current === searchId) {
        review.current = searchId
        setResult(found)
      }
    } catch (e) {
      if (scan.current === searchId) setError(errorMessage(e))
    } finally {
      if (scan.current === searchId) { scan.current = undefined; setScanning(false) }
    }
  }

  async function replace() {
    const searchId = review.current, directory = path
    if (!searchId || stage !== 'confirm' || batch.current || !chosen.length || !content || content === replacement) return
    const job = { stopped: false }
    batch.current = job
    setStage('saving')
    setStopping(false)
    const completed: Outcome[] = []
    for (const file of chosen) {
      if (batch.current !== job) return
      const { path, revision } = file
      let writing = false
      try {
        if (job.stopped || !revision) throw new Error('已停止')
        const current = await api.readRemoteSearchFile(sessionId, path, revision, searchId)
        if (batch.current !== job) return
        if (job.stopped) throw new Error('已停止')
        if (current.revision !== revision) throw new Error('文件已变化，请重新搜索。')
        const parts = current.text.split(content)
        if (parts.length !== file.matches + 1) throw new Error('匹配数量已变化，请重新搜索。')
        if (!api.saveRemoteSearchFile) throw new Error('当前版本不支持批量替换，请更新桌面应用。')
        writing = true
        await api.saveRemoteSearchFile({ sessionId, searchId, directory, path, revision, replacement })
        completed.push({ path, state: '已替换' })
        // The next read can be interrupted by a close, lock or disconnect.
        onSaved?.([path])
      } catch (e) {
        const reason = errorMessage(e)
        const skipped = !writing || /已被修改|已变化|符号链接|已失效|已取消|已锁定/.test(reason)
        completed.push({ path, state: skipped ? '已跳过' : '写入失败', reason })
      }
      if (batch.current !== job) return
      setOutcomes([...completed])
    }
    batch.current = undefined
    cancelScan()
    setStage('done')
  }

  const title = { search: '搜索远程目录', review: '预览批量替换', confirm: '确认批量替换', saving: '正在替换', done: '替换结果' }
  return <Modal title={title[stage]} subtitle={path} onClose={close} wide>
    <div className="form-body remote-search">
      {stage === 'search' && <>
        <form className="remote-search-fields" onSubmit={event => { event.preventDefault(); void search() }}>
          {([
            ['content', '文本内容', '区分大小写，按原文查找'],
            ['filename', '文件名包含', '例如 server'],
            ['extension', '扩展名', 'log, txt']
          ] as const).map(([key, label, placeholder]) => <Field key={key} label={label}>
            <input type="search" autoFocus={key === 'content'} value={filters[key]} disabled={scanning}
              maxLength={searchLimits.query} placeholder={placeholder} onChange={e => {
                cancelScan()
                setFilters({ ...filters, [key]: e.target.value })
                setResult(undefined)
                setError('')
              }} />
          </Field>)}
          <Button type="submit" variant="primary" busy={scanning} disabled={!Object.values(filters).some(Boolean)}>
            {!scanning && <Search size={14} />}{scanning ? '搜索中…' : '搜索目录'}
          </Button>
        </form>
        {!result && <p className="field-hint">递归搜索当前目录，不跟随链接。可只按文件名或扩展名查找，不区分大小写。
          内容搜索限单个 1 MB 以内的 UTF-8 文本，合计最多 {formatBytes(searchLimits.bytes)}。
          最多检查 {maxDirectoryEntries} 项，列出 {searchLimits.files} 个文件、{searchLimits.matches} 处匹配。</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </>}
      {result && (stage === 'search' || stage === 'review') && <>
        <Summary result={result} />
        {stage === 'review' && <div className="remote-search-tools">
          <strong>{replacement ? '核对替换前后的内容' : '将删除选中文件里的匹配文本'}</strong>
          <Button variant="ghost" disabled={!eligible.length} onClick={() => setSelected(new Set(eligible.map(f => f.path)))}>全选可替换文件</Button>
          <Button variant="ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>清空选择</Button>
        </div>}
        {!!files.length && <div className="remote-search-files" key={stage}>
          {files.map(file => {
            const name = relative(file.path), problem = replacementProblem(file, delta, result.maxFileBytes)
            return <section key={file.path}>
              {stage === 'review' ? <label className="remote-search-file">
                <input type="checkbox" aria-label={'选择 ' + name} checked={selected.has(file.path)} disabled={!!problem} onChange={e => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(file.path)
                  else next.delete(file.path)
                  setSelected(next)
                }} />
                <b>{name}</b><span>{file.matches} 处</span>
                {problem && <span className="remote-search-warning">{problem}</span>}
              </label> : file.lines.length ?
                <div className="remote-search-file"><b>{name}</b><span>{file.matches} 处{file.partial && '以上'}</span></div> :
                <button className="remote-search-file" aria-label={'打开 ' + name} onClick={() => onOpen(file.path, 1, file.size, 0)}>
                  <b>{name}</b><span>{formatBytes(file.size)}</span>
                </button>}
              {file.lines.map(row => stage === 'review' ?
                <div className="remote-search-diff" key={row.line}>
                  <div><span>{row.line} −</span><Line row={row} word={content} /></div>
                  <div><span>{row.line} +</span><Line row={row} word={replacement} /></div>
                </div> :
                <button className="remote-search-hit" key={row.line} aria-label={'打开 ' + name + ' 第 ' + row.line + ' 行'}
                  onClick={() => onOpen(file.path, row.line, file.size)}>
                  <span>{row.line}</span><Line row={row} word={content} />
                </button>)}
            </section>
          })}
        </div>}
      </>}
      {stage === 'search' && <div className="modal-actions">
        {!!result?.matches && <Field label="替换为" className="remote-search-replacement">
          <input value={replacement} maxLength={512} placeholder="留空删除匹配文本" onChange={e => setReplacement(e.target.value)} />
        </Field>}
        {scanning ? <Button onClick={() => { cancelScan(); setScanning(false) }}>取消搜索</Button> : <Button onClick={close}>关闭</Button>}
        {!!result?.matches && <Button disabled={content === replacement || /[\0\r\n]|\p{Cs}/u.test(replacement)}
          onClick={() => { setStage('review'); setSelected(new Set()) }}>预览替换</Button>}
      </div>}
      {stage === 'review' && <div className="modal-actions">
        <span className="small">已选 {chosen.length} 个文件</span>
        <Button onClick={() => setStage('search')}>调整搜索</Button>
        <Button disabled={!chosen.length} variant="primary" onClick={() => setStage('confirm')}>替换所选</Button>
      </div>}
      {stage === 'confirm' && <>
        <p className="remote-search-warning" role="alert">将{replacement ? '替换' : '删除'} {chosen.length} 个文件中的
          {' ' + chosen.reduce((n, file) => n + file.matches, 0)} 处匹配。逐个复核并写入，远端有变化会跳过。失败不会回滚已写入的文件。</p>
        <div className="remote-search-files">{chosen.map(file => <div className="remote-search-file" key={file.path}>
          <b>{relative(file.path)}</b><span>{file.matches} 处</span>
        </div>)}</div>
        <div className="modal-actions">
          <Button onClick={() => setStage('review')}>返回预览</Button>
          <Button variant="danger" onClick={() => void replace()}>确认替换</Button>
        </div>
      </>}
      {(stage === 'saving' || stage === 'done') && <>
        <p role="status">{stage === 'saving' ? '正在处理 ' + (outcomes.length + 1) + ' / ' + chosen.length + '，停止或关闭后，正在写入的文件仍可能完成。'
          : '共 ' + outcomes.length + ' 个文件，已替换 ' + outcomes.filter(item => item.state === '已替换').length + ' 个。'}</p>
        <div className="remote-search-files">{outcomes.map(item => <div className="remote-search-file" key={item.path}>
          <b>{relative(item.path)}</b><span className={item.reason ? 'remote-search-warning' : ''}>
            {item.state}{item.reason && ' · ' + item.reason}
          </span>
        </div>)}</div>
        <div className="modal-actions">
          {stage === 'saving' ? <Button disabled={stopping} onClick={() => {
            if (batch.current) batch.current.stopped = true
            cancelScan()
            setStopping(true)
          }}>{stopping ? '正在停止…' : '停止后续替换'}</Button> :
            <Button onClick={() => { setOutcomes([]); setStage('search'); void search() }}>重新搜索</Button>}
          <Button onClick={close}>关闭</Button>
        </div>
      </>}
    </div>
  </Modal>
}
