import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, ChevronUp, Pause, Radio, Search } from 'lucide-react'
import { previewChunkBytes, type PreviewChunk } from '../../shared/remote-preview'
import { searchLimits, searchPreview, type PreviewProgress } from '../../shared/remote-search'
import { api, errorMessage } from '../api'
import { Button, IconButton, Modal, formatBytes } from '../components/ui'
import { usePresent } from '../motion'
import './remote-preview.css'

type Props = { sessionId: string; path: string; initialOffset?: number; onClose: () => void }
type Read = { offset: number | 'tail'; follow: boolean }
type View = { request?: Read; chunk?: PreviewChunk; error?: string; notice?: string }

function usePreview(sessionId: string, path: string, request?: Read) {
  const present = usePresent()
  const [view, setView] = useState<View>({})
  useEffect(() => {
    if (!present || !request) return
    let active = true, timer: number | undefined, failures = 0
    let previous: PreviewChunk | undefined
    const read = async () => {
      try {
        // Reopen the path and replace the bounded tail on each poll. This also picks
        // up rotations with identical lengths and timestamps, without splicing logs.
        const chunk = await api.readRemoteChunk(sessionId, path, request.offset)
        if (!active) return
        if (!previous || previous.size !== chunk.size || previous.text !== chunk.text || failures) {
          let notice = ''
          if (previous && chunk.size < previous.size) notice = '文件已截短，已重新读取末尾。'
          else if (previous && chunk.size === previous.size && chunk.text !== previous.text) notice = '文件内容已替换，已重新读取末尾。'
          else if (previous && chunk.start > previous.end) notice = '新增内容超过一块，当前显示最新一块。'
          setView({ request, chunk, notice })
        }
        previous = chunk
        failures = 0
      } catch (error) {
        if (!active) return
        // A rotating log can briefly disappear between rename and creation.
        if (!request.follow || ++failures >= 3) {
          setView(old => ({ request, chunk: old.chunk, error: errorMessage(error) }))
          return
        }
        setView(old => ({ request, chunk: old.chunk, notice: '暂时无法读取，正在重试…' }))
      }
      if (request.follow) timer = window.setTimeout(read, 2000)
    }
    void read()
    return () => { active = false; window.clearTimeout(timer) }
  }, [sessionId, path, request, present])
  if (!request || request !== view.request) return { chunk: view.chunk, pending: !!request }
  return { ...view, pending: false }
}

// Track byte positions separately from the UTF-16 indices used to highlight matches.
function findMatches(chunk: PreviewChunk | undefined, query: string) {
  const items: { index: number; offset: number }[] = []
  if (!chunk || !query) return { items, more: false }
  const encoder = new TextEncoder()
  let last = 0, offset = chunk.start
  for (let index = chunk.text.indexOf(query); index >= 0; index = chunk.text.indexOf(query, index + query.length)) {
    if (items.length === 100) return { items, more: true }
    offset += encoder.encode(chunk.text.slice(last, index)).length
    items.push({ index, offset })
    last = index
  }
  return { items, more: false }
}

export function RemotePreview(props: Props) {
  return <PreviewDialog key={JSON.stringify([props.sessionId, props.path, props.initialOffset])} {...props} />
}

function PreviewDialog({ sessionId, path, onClose, initialOffset = 0 }: Props) {
  const [request, setRequest] = useState<Read | undefined>({ offset: initialOffset, follow: false })
  const { chunk, pending, error, notice } = usePreview(sessionId, path, request)
  const following = !!request?.follow && !error
  const [jump, setJump] = useState(''), [invalid, setInvalid] = useState(false)
  const [query, setQuery] = useState(''), [selected, setSelected] = useState(0)
  const [whole, setWhole] = useState<Awaited<ReturnType<typeof searchPreview>>>()
  const [progress, setProgress] = useState<PreviewProgress>(), [failure, setFailure] = useState('')
  const search = useRef<AbortController | undefined>(undefined), present = usePresent()
  const { items, more } = useMemo(() => whole
    ? { items: whole.offsets.map(offset => ({ offset, index: 0 })), more: whole.matches > whole.offsets.length }
    : findMatches(chunk, query), [chunk, query, whole])
  const stale = !!(whole && items[selected] && !pending && !error &&
    (chunk?.start !== items[selected].offset || !chunk.text.startsWith(query)))
  const match = stale || progress || (whole && (pending || error)) ? undefined : items[selected]
  const output = useRef<HTMLPreElement>(null), mark = useRef<HTMLElement>(null)
  useEffect(() => () => search.current?.abort(), [present])
  useEffect(() => api.onLock(state => {
    if (state.locked) { resetSearch(); setQuery(''); setRequest(undefined) }
  }), [])
  useLayoutEffect(() => {
    const pre = output.current
    if (!pre || pending || (!match && (error || !request))) return
    if (!match && request?.offset !== 'tail') {
      pre.scrollTop = 0
      return
    }
    const reveal = () => {
      if (match) mark.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
      else pre.scrollTop = pre.scrollHeight
    }
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [chunk, match, request, pending, error])

  function resetSearch() {
    search.current?.abort()
    search.current = undefined
    setProgress(undefined)
    setFailure('')
    setWhole(undefined)
    setSelected(0)
  }
  async function searchAll() {
    if (!chunk || !query || pending || search.current) return
    resetSearch()
    setInvalid(false)
    setJump('')
    setRequest(undefined)
    const controller = new AbortController()
    search.current = controller
    setProgress({ bytes: 0, size: chunk.size, matches: 0 })
    try {
      const result = await searchPreview(query, offset => api.readRemoteChunk(sessionId, path, offset), setProgress, controller.signal)
      if (controller.signal.aborted) return
      setWhole(result)
      if (result.offsets.length) setRequest({ offset: result.offsets[0], follow: false })
    } catch (e) {
      if (!controller.signal.aborted) setFailure(errorMessage(e))
    } finally {
      if (!controller.signal.aborted) { search.current = undefined; setProgress(undefined) }
    }
  }
  function load(offset: Read['offset'], follow = false) {
    resetSearch()
    setInvalid(false)
    setJump('')
    if (follow) setQuery('')
    setRequest({ offset, follow })
  }
  function seek(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const offset = Number(jump)
    if (!chunk || !/^\d+$/.test(jump) || !Number.isSafeInteger(offset) || offset >= chunk.size) {
      setInvalid(true)
      return
    }
    load(offset)
  }
  function choose(index: number) {
    if (progress || pending || !items[index]) return
    setSelected(index)
    if (whole) setRequest({ offset: items[index].offset, follow: false })
  }
  function move(step: number) {
    if (items.length) choose((selected + step + items.length) % items.length)
  }

  return <Modal title="只读预览" subtitle={path} wide onClose={() => { resetSearch(); setRequest(undefined); onClose() }}>
    <div className="remote-preview">
      <div className="remote-preview-toolbar">
        <div role="group" aria-label="分块导航">
          <Button onClick={() => load(0)} disabled={pending}>开头</Button>
          <Button onClick={() => chunk && load(Math.max(0, chunk.start - previewChunkBytes))} disabled={pending || !chunk?.start}>上一块</Button>
          <Button onClick={() => chunk && load(chunk.end)} disabled={pending || !chunk || chunk.incomplete || chunk.end >= chunk.size}>下一块</Button>
          <Button onClick={() => load('tail')} disabled={pending}>末尾</Button>
          <Button aria-pressed={following} disabled={pending && !following}
            onClick={() => following ? setRequest(undefined) : load('tail', true)}>
            {following ? <Pause size={14} /> : <Radio size={14} />}{following ? '暂停跟随' : '跟随末尾'}
          </Button>
        </div>
        <form onSubmit={seek}>
          <label>字节偏移<input inputMode="numeric" maxLength={16} placeholder={String(chunk?.start ?? 0)} value={jump}
            disabled={pending || !chunk?.size} aria-invalid={invalid}
            onChange={event => { setJump(event.target.value); setInvalid(false) }} /></label>
          <Button type="submit" disabled={pending || !chunk?.size || !jump}>跳转</Button>
        </form>
      </div>
      {invalid && chunk && chunk.size > 0 && <p className="form-error" role="alert">请输入 0 到 {chunk.size - 1} 之间的整数字节偏移量。</p>}
      {error && <div className="form-error" role="alert">
        <span>{error}{chunk && ' 仍显示上次读取的内容。'}</span>
        <Button onClick={() => load(request?.offset ?? 0, request?.follow)}>重试</Button>
      </div>}
      {pending && !chunk && <p className="field-hint" role="status">正在读取文件…</p>}
      {notice && <p className="field-hint" role="status">{notice}</p>}
      {chunk && <>
        <pre ref={output} aria-label="文件预览内容" tabIndex={0} aria-busy={pending}>
          {match ? <>{chunk.text.slice(0, match.index)}<mark ref={mark}>{query}</mark>{chunk.text.slice(match.index + query.length)}</>
            : chunk.text || <span className="field-hint">{chunk.size ? '文件末尾的 UTF-8 字符尚未写完。' : '空文件'}</span>}
        </pre>
        <div className="remote-preview-footer">
          <div role="search">
            <label className="remote-preview-query">
              <Search size={14} />
              <input type="search" aria-label="搜索当前块" placeholder="搜索当前块" maxLength={searchLimits.query} value={query} disabled={pending}
                title={'区分大小写。当前块列出前 100 处，整个文件列出前 ' + searchLimits.matches + ' 处。'} onChange={event => {
                  if (following) setRequest(undefined)
                  resetSearch()
                  setQuery(event.target.value)
                }} onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) move(event.shiftKey ? -1 : 1)
                }} />
            </label>
            {progress ? <Button onClick={resetSearch}>取消搜索</Button> : whole ?
              <Button onClick={resetSearch}>仅当前块</Button> :
              <Button disabled={!query || pending || !chunk.size} onClick={() => void searchAll()}>搜索整个文件</Button>}
            {query && !progress && (items.length ? <>
              <select aria-label="跳转到匹配位置" value={selected} disabled={pending} onChange={event => choose(Number(event.target.value))}>
                {items.map(({ offset }, index) => <option key={offset} value={index}>
                  {index + 1} / {items.length}{more && '+'} · 字节 {offset}
                </option>)}
              </select>
              <IconButton label="上一个结果" disabled={pending} onClick={() => move(-1)}><ChevronUp size={15} /></IconButton>
              <IconButton label="下一个结果" disabled={pending} onClick={() => move(1)}><ChevronDown size={15} /></IconButton>
            </> : <span role="status">{whole ? '整个文件无匹配' : '当前块无匹配'}</span>)}
          </div>
          {pending ? <span role="status">正在读取文件…</span> : <span className="remote-preview-range">
            {chunk.end > chunk.start && <>字节 {chunk.start}–{chunk.end - 1} · </>}共 {chunk.size} 字节
          </span>}
        </div>
        {progress && <div className="remote-preview-progress" role="status">
          <progress aria-label="整文件搜索进度" value={progress.bytes} max={Math.max(1, progress.size)} />
          {formatBytes(progress.bytes)} / {formatBytes(progress.size)} · 已找到 {progress.matches} 处
        </div>}
        {failure && <p className="form-error" role="alert">{failure}</p>}
        {stale && <p className="form-error" role="alert">该位置的内容已变化，请重新搜索。</p>}
        {whole && (!!whole.matches || whole.grew || whole.incomplete) && <p className="field-hint" role="status">
          {!!whole.matches && '整个文件共 ' + whole.matches + ' 处匹配' + (more ? '，仅列出前 ' + searchLimits.matches + ' 处。' : '。')}
          {whole.grew && '按搜索开始时的文件长度统计，已忽略后续追加内容。'}
          {whole.incomplete && '已忽略末尾未写完的字符。'}
        </p>}
        {chunk.incomplete && chunk.text && <p className="field-hint">文件末尾的 UTF-8 字符尚未写完。</p>}
      </>}
    </div>
  </Modal>
}
