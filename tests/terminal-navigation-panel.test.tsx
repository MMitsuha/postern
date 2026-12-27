// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { TerminalNavigation } from '../src/renderer/components/TerminalNavigation'
import { TerminalNavigator, type NavigationRequest } from '../src/renderer/terminal-navigation'
import { localHost, type Session } from '../src/renderer/types'

afterEach(() => {
  cleanup()
  document.body.classList.remove('device-locked')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function panel(mode: NavigationRequest['mode'], query?: string) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const { Terminal } = await import('@xterm/xterm')
  const sessions: Session[] = ['构建', '发布'].map((tabName, i) => ({
    id: String(i), tabName, status: 'connected', host: localHost({ id: 'bash', label: 'bash' })
  }))
  const terminals = sessions.map(() => new Terminal({ cols: 24, rows: 4, scrollback: 8 }))
  const nav = terminals.map(term => new TerminalNavigator(term))
  const selections = terminals.map(term => vi.spyOn(term, 'select').mockImplementation(() => {}))
  const write = (id: number, text: string) => new Promise<void>(done => terminals[id].write(text, done))
  await write(0, 'compile ERROR 12\r\nend')
  await write(1, 'server error: timeout')
  onTestFinished(() => {
    nav.forEach(n => n.dispose())
    terminals.forEach(term => term.dispose())
  })
  const props = {
    sessions, request: { mode, sessionId: '0', query },
    getNavigator: (id: string) => nav[Number(id)], focusSession: vi.fn(), notify: vi.fn(), onClose: vi.fn()
  }
  const view = render(<TerminalNavigation {...props} />)
  props.onClose.mockImplementation(view.unmount)
  return { ...view, props, write, nav, selections, terminals }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

it('announces a single search status before, during and after an unmatched query', async () => {
  await panel('search')
  expect(screen.getByRole('status').textContent).toContain('搜索内容不会保存')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'missing' } })
  expect(screen.getByRole('status').textContent).toBe('正在搜索…')
  await screen.findByText('没有匹配的内容')
  expect(screen.getByRole('status').textContent).toBe('没有匹配的内容')
})

it('groups prefilled matches by real tab, preserves context and navigates to the highlighted result after closing', async () => {
  const { props, selections } = await panel('search', 'error')
  const input = screen.getByRole('textbox')
  expect(input).toHaveProperty('value', 'error')
  expect(document.activeElement).toBe(input)
  const items = await screen.findAllByRole('option')
  expect(items).toHaveLength(2)
  expect(screen.getByRole('group', { name: /构建/ }).contains(items[0])).toBe(true)
  expect(screen.getByRole('group', { name: /发布/ }).contains(items[1])).toBe(true)
  expect(items[1].textContent).toContain('server error: timeout')
  expect(items[0].querySelector('mark')?.textContent).toBe('ERROR')
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(items[1].getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(props.onClose).not.toHaveBeenCalled()
  props.focusSession.mockImplementation(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(props.focusSession).toHaveBeenCalledWith('1')
  await waitFor(() => expect(selections[1]).toHaveBeenCalledWith(7, 0, 5))
  expect(selections[0]).not.toHaveBeenCalled()
})

it('discards stale queries and results when a pane closes or clears and refreshes on demand', async () => {
  const { props, write, nav, rerender } = await panel('search', 'compile')
  const input = screen.getByRole('textbox')
  await screen.findByRole('option')
  fireEvent.change(input, { target: { value: 'server' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(props.focusSession).not.toHaveBeenCalled()
  await screen.findByRole('option', { name: /server/ })
  rerender(<TerminalNavigation {...props} sessions={props.sessions.slice(0, 1)} />)
  expect(screen.queryByRole('option')).toBeNull()
  await write(0, '\r\nserver new')
  fireEvent.click(button('刷新搜索结果'))
  await screen.findByRole('option', { name: /new/ })
  await act(() => write(0, '\x1b[2J'))
  expect(screen.queryByRole('option')).toBeNull()
  act(() => nav[0].dispose())
  expect(screen.queryByRole('option')).toBeNull()
})

it('recalculates the hit position when focusing a hidden tab changes its width', async () => {
  const { props, terminals, selections, write } = await panel('search', 'target')
  await write(1, '\r\n' + 'x'.repeat(27) + 'target\r\nnext')
  props.focusSession.mockImplementation(() => terminals[1].resize(16, 7))
  fireEvent.click(await screen.findByRole('option'))
  await waitFor(() => expect(selections[1]).toHaveBeenCalledWith(11, 3, 6))
})

it('drops trimmed matches immediately while keeping live results from the other terminal navigable', async () => {
  const { write, selections } = await panel('search', 'error')
  expect(await screen.findAllByRole('option')).toHaveLength(2)
  const input = screen.getByRole('textbox')
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  await act(() => write(0, 'new\r\n'.repeat(20)))
  expect(screen.getAllByRole('option')).toHaveLength(1)
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(selections[1]).toHaveBeenCalledWith(7, 0, 5))
})

it('cancels a deferred jump if the target reconnects while the tab becomes visible', async () => {
  const { nav, props, selections } = await panel('search', 'timeout')
  props.focusSession.mockImplementation(() => nav[1].clear())
  fireEvent.click(await screen.findByRole('option'))
  await new Promise(requestAnimationFrame)
  expect(props.focusSession).toHaveBeenCalledWith('1')
  expect(selections[1]).not.toHaveBeenCalled()
})

it('does not activate a result overwritten in place or include its content in stale-result notices', async () => {
  const { write, props } = await panel('search', 'timeout')
  const result = await screen.findByRole('option')
  await write(1, '\r' + 'x'.repeat(23))
  fireEvent.click(result)
  expect(props.focusSession).not.toHaveBeenCalled()
  expect(props.notify).toHaveBeenCalledWith(expect.not.stringContaining('timeout'), 'error')
  expect(screen.queryByRole('option')).toBeNull()
})

it('creates and renames a mark, copies only on demand, deletes it and jumps to another live mark', async () => {
  const { selections, nav } = await panel('marks')
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  fireEvent.change(screen.getByLabelText('标记名称'), { target: { value: '结果' } })
  fireEvent.click(button('添加标记'))
  fireEvent.click(button(/重命名.*结果/))
  fireEvent.change(screen.getByLabelText('标记名称'), { target: { value: '编译结束' } })
  fireEvent.click(button('保存名称'))
  expect(button(/跳转.*编译结束/)).toBeTruthy()
  expect(writeText).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(button(/复制到末尾/)) })
  expect(writeText).toHaveBeenCalledWith('end')
  fireEvent.click(button(/删除.*编译结束/))
  expect(nav[0].marks).toHaveLength(0)
  act(() => nav[0].addMark('开头', 0))
  fireEvent.click(button(/跳转.*开头/))
  await waitFor(() => expect(selections[0]).toHaveBeenCalledWith(0, 0, 24))
})

it('selects a mark name for editing and allows cancelling with Escape or the cancel button', async () => {
  const { nav } = await panel('marks')
  act(() => nav[0].addMark('start'))
  const name = screen.getByLabelText<HTMLInputElement>('标记名称')
  for (const cancel of [() => fireEvent.keyDown(name, { key: 'Escape' }), () => fireEvent.click(button('取消'))]) {
    fireEvent.click(button(/重命名.*start/))
    expect(document.activeElement).toBe(name)
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, 5])
    fireEvent.change(name, { target: { value: 'other' } })
    cancel()
    expect(name.value).toBe('')
    expect(nav[0].marks[0].name).toBe('start')
  }
})

it('closes on lock and blocks reads, copy and jump while locked', async () => {
  const { nav, props } = await panel('marks')
  act(() => nav[0].addMark('敏感', 0))
  const [mark] = nav[0].marks
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const copy = button(/复制到末尾/)
  document.body.classList.add('device-locked')
  fireEvent.click(copy)
  expect(nav[0].jump(mark)).toBe(false)
  expect(nav[0].copyFrom(mark)).toBeUndefined()
  expect(writeText).not.toHaveBeenCalled()
  expect(props.notify).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
