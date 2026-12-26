import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { diffLines } from 'diff'
import { ArrowLeft, Bell, ChevronRight, CircleAlert, Copy, GitCompare, ListCollapse, MessageSquare, TextCursorInput, Zap } from 'lucide-react'
import { maxCommandBlocks, type CommandBlock } from '../command-blocks'
import { onOutputLock } from '../output-watch'
import type { ShellTracker } from '../shell-tracker'
import type { Notify } from '../types'
import { Badge, Button, Empty, Field, IconButton, Modal } from './ui'
import './command-blocks.css'

type Source = { id: string; label: string; tracker: ShellTracker }

type Props = {
  ref?: Ref<{ open(): void }>
  tracker: ShellTracker
  sessionId?: string
  peers?: () => Source[]
  onWatch?: (selection: string) => void
  onInsert: (text: string) => void
  onAI: (text: string) => void
  onSnippet: (command: string) => void
  notify: Notify
  disabled?: boolean
}

export function CommandBlocks({ ref, disabled, ...props }: Props) {
  const [shown, show] = useState(false)
  function open() {
    if (!disabled) show(true)
  }
  useImperativeHandle(ref, () => ({ open }))
  useLayoutEffect(() => { show(false) }, [props.tracker, disabled])
  useLayoutEffect(() => shown ? onOutputLock(() => show(false)) : undefined, [shown])
  return <>
    <IconButton label="命令块" disabled={disabled} aria-haspopup="dialog" aria-expanded={shown} onClick={open}>
      <ListCollapse size={15} />
    </IconButton>
    {shown && !disabled && <Timeline {...props} close={() => show(false)} />}
  </>
}

// The AI dialog lets the user edit up to 4096 characters before submitting them.
function previewText({ command, exit, output = '', truncated }: CommandBlock) {
  const header = command + (exit === undefined ? '' : '\n退出码 ' + exit) + '\n'
  if (!truncated && header.length + output.length <= 4096) return header + output
  const prefix = header + '…（仅保留末尾输出）\n'
  return prefix + output.slice(prefix.length - 4096).replace(/^[\uDC00-\uDFFF]/, '')
}

function Timeline({ tracker, sessionId = '', peers, onWatch, onInsert, onAI, onSnippet, notify, close }: Props & { close: () => void }) {
  const { blocks } = tracker
  const history = useSyncExternalStore(blocks.subscribe, () => blocks.history)
  const [expanded, expand] = useState<number>()
  const [comparison, compare] = useState<{ before?: number; after: number }>()
  const outputRef = useRef<HTMLPreElement>(null)
  const listId = useId()
  const failed = history.filter(item => item.exit !== undefined && item.exit !== 0)
  const current = history.find(item => item.id === expanded) ?? history[0]
  const previous = current && history.find(item => item.id < current.id && item.command === current.command)

  function jump() {
    const next = failed.find(item => expanded === undefined || item.id < expanded) ?? failed[0]
    if (!next) return
    flushSync(() => expand(next.id))
    const row = document.getElementById(listId + next.id)
    row?.focus()
    row?.parentElement?.scrollIntoView?.({ block: 'nearest' })
  }

  async function copy(item: CommandBlock) {
    if (!item.output || !blocks.history.includes(item)) return
    try {
      await navigator.clipboard.writeText(item.output)
      notify('已复制命令输出')
    } catch {
      notify('无法复制命令输出。', 'error')
    }
  }

  function handoff(item: CommandBlock, action: (text: string) => void, text = item.command) {
    if (!blocks.history.includes(item)) return
    // Release modal focus before the terminal or editor tries to take it.
    flushSync(close)
    action(text)
  }

  function watchText(output: string) {
    const selection = window.getSelection()
    const pre = outputRef.current
    if (selection && !selection.isCollapsed && pre?.contains(selection.anchorNode) && pre.contains(selection.focusNode)) {
      return selection.toString()
    }
    return output.trimEnd().split('\n').at(-1) ?? ''
  }

  if (comparison) {
    const sources = peers?.() ?? []
    const sessions = sources.some(s => s.id === sessionId) ? sources : [{ id: sessionId, label: '当前会话', tracker }, ...sources]
    return <Modal wide title="对比输出" onClose={close}>
      <div className="block-navigation">
        <Button variant="ghost" autoFocus onClick={() => {
          flushSync(() => compare(undefined))
          document.getElementById(listId + current?.id)?.focus()
        }}><ArrowLeft size={14} />返回命令块</Button>
        <span>− 基准　＋ 目标</span>
      </div>
      <Comparison sessions={sessions} sessionId={sessionId} {...comparison} />
    </Modal>
  }

  return <Modal wide title="命令块" subtitle={`仅保留本次会话的最近 ${maxCommandBlocks} 条命令。清屏或断开连接后清除。`} onClose={close}>
    {!history.length ? <Empty title="还没有命令块"
      description="在「更多终端操作」中启用 Shell 集成，再运行单行命令。" /> : <>
      <div className="block-navigation">
        <span>{history.length} 条命令 · {failed.length} 条失败</span>
        <div>
          <Button variant="ghost" onClick={() => compare({
            before: previous?.id ?? history.find(item => item !== current)?.id, after: current.id
          })}><GitCompare size={14} />对比输出</Button>
          <Button variant="ghost" disabled={!failed.length} onClick={jump} title="依次查看失败的命令">
            <CircleAlert size={14} />定位失败命令
          </Button>
        </div>
      </div>
      <ol className="command-blocks">
        {history.map(item => {
          const { id, command, elapsed, exit, output, truncated } = item
          const active = expanded === id
          const detailId = listId + id + '-details'
          return <li key={id}>
            <button type="button" className="block-heading" id={listId + id} aria-expanded={active}
              aria-controls={active ? detailId : undefined} onClick={() => expand(active ? undefined : id)}>
              <ChevronRight size={14} />
              <code title={command}>{command}</code>
              <span>{elapsed < 1000 ? elapsed + ' ms' : (elapsed / 1000).toFixed(2) + ' s'}</span>
              <Badge variant={exit === undefined ? 'neutral' : exit === 0 ? 'success' : 'danger'}>
                {exit === undefined ? '已完成' : '退出码 ' + exit}
              </Badge>
            </button>
            {active && <div className="block-detail" id={detailId}>
              {item.inferred && <span>Shell 未标注输出起点，已从命令回显的下一行开始截取。</span>}
              {truncated && <span className="block-truncated">输出已截断，仅显示末尾内容。</span>}
              {output ? <pre ref={outputRef} tabIndex={0} aria-label="命令输出">{output}</pre>
                : <span>{output === undefined ? 'Shell 未提供完整的输出边界。' : '无输出'}</span>}
              <div className="block-actions">
                <Button variant="ghost" disabled={!output} onClick={() => void copy(item)}><Copy size={14} />复制输出</Button>
                {previous && <Button variant="ghost" onClick={() => compare({ before: previous.id, after: id })}>
                  <GitCompare size={14} />与上次对比
                </Button>}
                {onWatch && output && <Button variant="ghost" title="用选区或最后一行输出设置提醒"
                  onMouseDown={e => e.preventDefault()} onClick={() => handoff(item, onWatch, watchText(output))}>
                  <Bell size={14} />输出提醒
                </Button>}
                <Button variant="ghost" onClick={() => handoff(item, onAI, previewText(item))}><MessageSquare size={14} />AI 预览</Button>
                <Button variant="ghost" onClick={() => handoff(item, onSnippet)}><Zap size={14} />保存为片段</Button>
                <Button title="只填入命令，不自动执行" onClick={() => handoff(item, onInsert)}><TextCursorInput size={14} />重新填入</Button>
              </div>
            </div>}
          </li>
        })}
      </ol>
    </>}
  </Modal>
}

// Keep only ids in the dialog. A clear, eviction or disconnect must remove the
// output from the comparison immediately, even when it belongs to another tab.
function useBlockChoice(sessions: Source[], sessionId: string, id?: number) {
  const [choice, choose] = useState({ sessionId, id })
  const source = sessions.find(s => s.id === choice.sessionId)
  const store = source?.tracker.blocks
  const history = useSyncExternalStore(store?.subscribe ?? sessions[0].tracker.blocks.subscribe, () => store?.history)
  const item = history?.find(block => block.id === choice.id)
  return { source, history, item, choose }
}

function BlockPicker({ label, sessions, choice }: {
  label: string; sessions: Source[]; choice: ReturnType<typeof useBlockChoice>
}) {
  const { source, history, item, choose } = choice
  return <div className="block-picker">
    <Field label={label + '会话'}>
      <select value={source?.id ?? ''} onChange={e => {
        const next = sessions.find(s => s.id === e.target.value)
        if (next) choose({ sessionId: next.id, id: next.tracker.blocks.history[0]?.id })
      }}>
        {!source && <option disabled value="">会话已关闭</option>}
        {sessions.map((s, index) => <option key={s.id} value={s.id}>{index + 1} · {s.label}</option>)}
      </select>
    </Field>
    <Field label={label + '命令'}>
      <select value={item?.id ?? ''} disabled={!history?.length} title={item?.command}
        onChange={e => source && choose({ sessionId: source.id, id: Number(e.target.value) })}>
        {!item && <option value="" disabled>{history?.length ? '选择命令块' : '暂无命令块'}</option>}
        {history?.map(block => <option key={block.id} value={block.id}>#{block.id}　{block.command}</option>)}
      </select>
    </Field>
    {item && <div className="block-meta">
      <span>{item.exit === undefined ? '已完成' : '退出码 ' + item.exit} · {item.elapsed} ms</span>
      {item.truncated && <span className="block-truncated">已截断，仅比较末尾</span>}
      {item.inferred && <span>从回显下一行截取</span>}
      {item.output === undefined && <span>Shell 未提供完整的输出边界。</span>}
    </div>}
  </div>
}

function Comparison({ sessions, sessionId, before, after }: {
  sessions: Source[]; sessionId: string; before?: number; after: number
}) {
  const left = useBlockChoice(sessions, sessionId, before)
  const right = useBlockChoice(sessions, sessionId, after)
  const a = left.item, b = right.item
  return <div className="block-detail block-comparison">
    <div className="form-grid">
      <BlockPicker sessions={sessions} label="基准" choice={left} />
      <BlockPicker sessions={sessions} label="目标" choice={right} />
    </div>
    {!a || !b || a === b ? <span>请选择两个不同的命令块。</span>
      : a.output === undefined || b.output === undefined ? <span>缺少命令输出，无法对比。</span>
      : <OutputDiff before={a.output} after={b.output} partial={a.truncated || b.truncated} />}
  </div>
}

function OutputDiff({ before, after, partial }: { before: string; after: string; partial: boolean }) {
  const changes = useMemo(() => diffLines(before, after, { timeout: 70, maxEditLength: 1024 }), [before, after])
  if (before === after) return <span>{partial ? '保留的输出相同。' : before ? '输出相同。' : '两次命令均无输出。'}</span>
  if (!changes) return <span>差异过多，无法在限定时间内完成对比。</span>
  return <pre tabIndex={0} aria-label="输出差异">{changes.map((part, index) => {
    const prefix = part.added ? '+ ' : part.removed ? '− ' : '  '
    const content = part.value.replace(/\n$/, '').split('\n').map(line => prefix + line).join('\n')
    return <span key={index} className={part.added ? 'block-add' : part.removed ? 'block-remove' : undefined}>
      {content + '\n'}{!part.value.endsWith('\n') && '  末尾无换行符\n'}
    </span>
  })}</pre>
}
