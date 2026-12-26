import { useId, useImperativeHandle, useLayoutEffect, useState, useSyncExternalStore, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, CircleAlert, Copy, ListCollapse, Sparkles, TextCursorInput, Zap } from 'lucide-react'
import { maxCommandBlocks, type CommandBlock } from '../command-blocks'
import type { ShellTracker } from '../shell-tracker'
import type { Notify } from '../types'
import { Badge, Button, Empty, IconButton, Modal } from './ui'
import './command-blocks.css'

type Props = {
  ref?: Ref<{ open(): void }>
  tracker: ShellTracker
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

function Timeline({ tracker, onInsert, onAI, onSnippet, notify, close }: Props & { close: () => void }) {
  const { blocks } = tracker
  const history = useSyncExternalStore(blocks.subscribe, () => blocks.history)
  const [expanded, expand] = useState<number>()
  const listId = useId()
  const failed = history.filter(item => item.exit !== undefined && item.exit !== 0)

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

  return <Modal wide title="命令块" subtitle={`仅保留本次会话的最近 ${maxCommandBlocks} 条命令。清屏或断开连接后清除。`} onClose={close}>
    {!history.length ? <Empty icon={<ListCollapse />} title="还没有命令块"
      description="请先在终端工具栏启用「Shell 集成」，再输入命令。这里只显示能安全识别的命令。" /> : <>
      <div className="block-navigation">
        <span>{history.length} 条命令 · {failed.length} 条失败</span>
        <Button variant="ghost" disabled={!failed.length} onClick={jump} title="依次查看失败的命令">
          <CircleAlert size={14} />定位失败命令
        </Button>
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
              {output ? <pre tabIndex={0} aria-label="命令输出">{output}</pre>
                : <span>{output === undefined ? 'Shell 未提供完整的输出边界。' : '无输出'}</span>}
              <div className="block-actions">
                <Button variant="ghost" disabled={!output} onClick={() => void copy(item)}><Copy size={14} />复制输出</Button>
                <Button variant="ghost" onClick={() => handoff(item, onAI, previewText(item))}><Sparkles size={14} />AI 预览</Button>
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
