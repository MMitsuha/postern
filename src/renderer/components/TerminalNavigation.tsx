import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Copy, CornerDownLeft, Pencil, Plus, RotateCw, Search, Trash2 } from 'lucide-react'
import {
  maxTerminalMarks, maxTerminalQuery, navigationLocked,
  type NavigationRequest, type TerminalHit, type TerminalMark, type TerminalNavigator
} from '../terminal-navigation'
import { sessionEndpoint, sessionLabel, type Notify, type Session } from '../types'
import { Button, Empty, IconButton, Modal } from './ui'
import './terminal-navigation.css'

type Props = {
  request: NavigationRequest
  sessions: Session[]
  getNavigator: (id: string) => TerminalNavigator | undefined
  focusSession: (id: string) => void
  notify: Notify
  onClose: () => void
}

type Pane = { session: Session; nav: TerminalNavigator; number: number }
type Jump = (pane: Pane, target: TerminalMark | TerminalHit) => boolean

export function TerminalNavigation({ request, sessions, getNavigator, onClose, focusSession, notify }: Props) {
  useEffect(() => {
    if (navigationLocked()) { onClose(); return }
    const observer = new MutationObserver(() => { if (navigationLocked()) onClose() })
    observer.observe(document.body, { attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [onClose])
  if (navigationLocked()) return null
  const panes = sessions.flatMap((session, index) => {
    const nav = !session.tool && session.status !== 'restored' && getNavigator(session.id)
    return nav ? [{ session, nav, number: index + 1 }] : []
  })
  const jump: Jump = ({ session, nav }, target) => {
    if (navigationLocked()) return false
    if (getNavigator(session.id) !== nav || !nav.jump(target, () => {
      // Release the dialog's focus restoration before activating the source tab.
      flushSync(onClose)
      flushSync(() => focusSession(session.id))
    })) {
      notify('这行内容已变化或移出回滚缓冲区。', 'error')
      return false
    }
    return true
  }
  if (request.mode === 'search') return <SearchPanel panes={panes} query={request.query} jump={jump} onClose={onClose} />
  const pane = panes.find(pane => pane.session.id === request.sessionId)
  if (!pane) return <Modal title="终端标记" onClose={onClose}><Empty title="此终端已关闭" /></Modal>
  return <MarksPanel key={pane.session.id + '-' + pane.session.attempt} pane={pane} jump={jump} notify={notify} onClose={onClose} />
}

function SearchPanel({ panes, query = '', jump, onClose }: {
  panes: Pane[]; query?: string; jump: Jump; onClose: () => void
}) {
  const input = useRef<HTMLTextAreaElement>(null), listId = useId()
  const [value, setValue] = useState(() => query.length > maxTerminalQuery
    ? query.slice(0, maxTerminalQuery) + '…'
    : query.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, ''))
  const [revision, refresh] = useState(0), [active, setActive] = useState<number>()
  const [results, setResults] = useState<{ key: string; hits: Map<string, TerminalHit[]>; complete: boolean }>()
  const available = panes.filter(pane => pane.nav.available)
  const limit = Math.min(50, Math.max(1, Math.floor(250 / (available.length || 1))))
  const tooLong = value.length > maxTerminalQuery
  const needle = tooLong ? '' : value
  // Shell status and cursor updates can replace the sessions array. Only restart
  // on an actual query, buffer or connection change.
  const key = JSON.stringify([needle, revision, panes.map(({ session, nav }) => [session.id, session.attempt, session.status, nav.snapshot()])])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    const controller = new AbortController()
    const unsubscribe = panes.map(({ nav }) => nav.subscribe(() => refresh(n => n + 1)))
    setActive(undefined)
    setResults(undefined)
    async function find() {
      const hits = new Map<string, TerminalHit[]>()
      for (const { session, nav } of available) {
        const matches = await nav.search(needle, controller.signal, limit)
        if (controller.signal.aborted || navigationLocked()) return
        if (matches.length) {
          hits.set(session.id, matches)
          for (const hit of matches) hit.marker.onDispose(() => {
            if (!controller.signal.aborted) setResults(current => current && { ...current })
          })
          setResults({ key, hits: new Map(hits), complete: false })
        }
      }
      setResults({ key, hits, complete: true })
    }
    const timer = needle && available.length ? setTimeout(() => void find(), 120) : undefined
    return () => {
      clearTimeout(timer)
      controller.abort()
      unsubscribe.forEach(off => off())
    }
  }, [key])

  const groups = available.flatMap(pane => {
    const hits = results?.key === key && results.hits.get(pane.session.id)?.filter(hit => !hit.marker.isDisposed)
    return hits && hits.length ? [{ pane, hits }] : []
  })
  const choices = groups.flatMap(({ pane, hits }) => hits.map(hit => ({ pane, hit })))
  const index = Math.max(0, choices.findIndex(choice => choice.hit.marker.id === active))
  const selected = choices[index]
  const pending = !!needle && !!available.length && (results?.key !== key || !results.complete)
  const capped = groups.some(group => group.hits.length === limit)
  const activeId = selected ? listId + '-' + selected.hit.marker.id : undefined
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])
  function choose(pane: Pane, hit: TerminalHit) {
    if (!jump(pane, hit)) refresh(n => n + 1)
  }
  const skipped = panes.length - available.length
  const summary = '当前窗口 · ' + available.length + ' 个终端' + (skipped ? ' · 已跳过 ' + skipped + ' 个全屏程序' : '')
  return <Modal title="搜索所有终端" subtitle={summary} wide onClose={onClose}>
    <div className="terminal-navigation">
      <div className="tn-search">
        <Search size={16} />
        <textarea ref={input} rows={value.includes('\n') ? 3 : 1} maxLength={maxTerminalQuery + 1} spellCheck={false} autoComplete="off"
          aria-label="搜索所有终端" placeholder="查找滚动历史中的文本" value={value} aria-controls={listId}
          aria-activedescendant={activeId} aria-invalid={tooLong || undefined}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              if (choices.length) setActive(choices[(index + step + choices.length) % choices.length].hit.marker.id)
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              if (selected) choose(selected.pane, selected.hit)
            }
          }} />
        <IconButton label="刷新搜索结果" disabled={!needle || !available.length}
          onClick={() => { refresh(n => n + 1); input.current?.focus() }}><RotateCw size={15} /></IconButton>
      </div>
      <div className="tn-results" id={listId} role="listbox" aria-label="匹配结果" aria-busy={pending}>
        {groups.map(({ pane, hits }) => <section key={pane.session.id} role="group" aria-label={sessionLabel(pane.session)}>
          <div className="tn-heading">
            <span>{String(pane.number).padStart(2, '0')}</span>
            <strong>{pane.session.tabName ?? pane.session.host.name}</strong>
            <span>{sessionEndpoint(pane.session)}</span>
            <span>{hits.length} 处</span>
          </div>
          {hits.map(hit => <button key={hit.marker.id} type="button" tabIndex={-1} role="option"
            className="tn-result" aria-selected={selected?.hit === hit} id={listId + '-' + hit.marker.id}
            onClick={() => choose(pane, hit)}>
            <span className="tn-line">{hit.marker.line + 1}</span>
            <code>{hit.before}<mark>{hit.match}</mark>{hit.after}</code>
            {selected?.hit === hit && <CornerDownLeft aria-hidden="true" size={14} />}
          </button>)}
        </section>)}
        {!choices.length && <Empty title={!available.length ? '暂无可搜索的终端' : tooLong ? '搜索文本过长'
          : !needle ? '输入文本开始搜索' : pending ? '正在搜索…' : '没有匹配的内容'}
          description={tooLong ? '请将搜索文本缩短至 ' + maxTerminalQuery + ' 个字符以内。'
            : !needle && available.length ? '按原文查找，忽略大小写。搜索内容不会保存。' : undefined} />}
      </div>
      <div className="tn-footer">
        <span role="status">{pending ? '正在搜索…' : capped ? '每个终端最多显示最近 ' + limit + ' 处'
          : needle ? groups.length + ' 个终端 · ' + choices.length + ' 处匹配' : ''}</span>
        <span><kbd>↑</kbd> <kbd>↓</kbd> 选择　<kbd>Enter</kbd> 跳转</span>
      </div>
    </div>
  </Modal>
}

function MarksPanel({ pane, jump, notify, onClose }: {
  pane: Pane; jump: Jump; notify: Notify; onClose: () => void
}) {
  const { session, nav } = pane
  useSyncExternalStore(nav.subscribe, nav.snapshot)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(''), [editing, edit] = useState<TerminalMark>()
  const [notice, setNotice] = useState('')
  const marks = nav.marks
  const disabled = session.status !== 'connected' || !nav.available
  useEffect(() => {
    input.current?.focus()
    if (editing) input.current?.select()
  }, [disabled, editing])
  useEffect(() => {
    if (editing && !marks.includes(editing)) { edit(undefined); setName('') }
  }, [editing, marks])
  function start(mark?: TerminalMark) {
    setNotice('')
    setName(mark?.name ?? '')
    edit(mark)
    input.current?.focus()
  }
  async function copy(mark: TerminalMark) {
    if (navigationLocked()) return
    const text = nav.copyFrom(mark)
    if (!text) { setNotice(text === '' ? '标记后没有可复制的内容。' : '标记已失效。'); return }
    try {
      await navigator.clipboard.writeText(text)
      if (!navigationLocked()) setNotice('已从标记复制到末尾')
    } catch {
      if (!navigationLocked()) { setNotice('复制失败，请检查剪贴板权限。'); notify('无法复制终端内容。', 'error') }
    }
  }
  return <Modal title="终端标记" subtitle={sessionLabel(session) + ' · ' + sessionEndpoint(session)} wide onClose={onClose}>
    <div className="terminal-navigation">
      {disabled ? <Empty title={session.status !== 'connected' ? '连接后可添加标记' : '请先退出全屏程序'} /> : <>
        <form className="tn-create" onSubmit={event => {
          event.preventDefault()
          if (editing) nav.renameMark(editing, name)
          else nav.addMark(name)
          start()
        }}>
          <input ref={input} aria-label="标记名称" maxLength={64} spellCheck={false} autoComplete="off" value={name}
            onChange={event => setName(event.target.value)} placeholder="标记名称（可选）"
            onKeyDown={event => {
              if (event.key === 'Escape' && editing && !event.nativeEvent.isComposing) { event.preventDefault(); start() }
            }} />
          {editing && <Button type="button" onClick={() => start()}>取消</Button>}
          <Button variant="primary" type="submit" disabled={!!editing && !name.trim()}>
            {!editing && <Plus size={15} />}{editing ? '保存名称' : '添加标记'}
          </Button>
        </form>
        {!marks.length ? <Empty title="还没有标记" description="添加标记后，可跳回选区起始行或光标所在行，也可从这一行复制到末尾。" />
          : <ul className="tn-marks">
            {marks.map(mark => <li key={mark.marker.id}>
              <button type="button" className="tn-jump" aria-label={'跳转到 ' + mark.name} onClick={() => jump(pane, mark)}>
                <span className="tn-line">{mark.marker.line + 1}</span>
                <span><strong>{mark.name}</strong><code>{nav.preview(mark) || '空行'}</code></span>
              </button>
              <IconButton label={'重命名 ' + mark.name} onClick={() => start(mark)}><Pencil size={14} /></IconButton>
              <Button variant="ghost" aria-label={mark.name + '，复制到末尾'} onClick={() => void copy(mark)}>
                <Copy size={14} />复制到末尾
              </Button>
              <IconButton label={'删除 ' + mark.name} onClick={() => { nav.deleteMark(mark); setNotice('') }}>
                <Trash2 size={14} />
              </IconButton>
            </li>)}
          </ul>}
        <div className="tn-footer">
          <span role="status">{notice || '保留最近 ' + maxTerminalMarks + ' 个标记。清屏、断开连接或对应行移出回滚缓冲区后失效。'}</span>
          <span>{marks.length} 个标记</span>
        </div>
      </>}
    </div>
  </Modal>
}
