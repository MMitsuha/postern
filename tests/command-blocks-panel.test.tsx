// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ShellTracker } from '../src/renderer/shell-tracker'
import { CommandBlocks } from '../src/renderer/components/CommandBlocks'

afterEach(() => {
  cleanup()
  document.body.classList.remove('device-locked')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function panel(disabled = false, peer?: ShellTracker) {
  const tracker = new ShellTracker(() => {}, () => 0)
  const ref = createRef<{ open(): void }>()
  const onInsert = vi.fn(), onAI = vi.fn(), onSnippet = vi.fn(), notify = vi.fn()
  const onWatch = vi.fn()
  const peers = () => [{ id: 'a', label: '本机', tracker }, ...(peer ? [{ id: 'b', label: '远端', tracker: peer }] : [])]
  const props = { tracker, ref, onInsert, onAI, onSnippet, notify, onWatch, sessionId: 'a', peers }
  const { rerender } = render(<CommandBlocks {...props} disabled={disabled} />)
  function complete(command: string, exit: number) {
    act(() => {
      tracker.marker(133, 'B', 0, 0)
      tracker.entered(command)
      tracker.marker(133, 'D;' + exit, 1, 0)
    })
  }
  return { ...props, complete, disable: (value: boolean) => rerender(<CommandBlocks {...props} disabled={value} />) }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

async function recordOutput(tracker: ShellTracker) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const { Terminal } = await import('@xterm/xterm')
  const term = new Terminal()
  const handlers = tracker.attach(term)
  onTestFinished(() => { handlers.forEach(h => h.dispose()); term.dispose() })
  const write = (text: string) => new Promise<void>(done => term.write(text, done))
  return async (command: string, output: string, exit = 0) => {
    await write('\r\n$ \x1b]133;B\x07' + command)
    tracker.entered(command)
    await write('\r\n\x1b]133;C\x07' + output + '\x1b]133;D;' + exit + '\x07')
  }
}

it('compares with the nearest earlier run of the exact command in the current session', async () => {
  const p = panel()
  const record = await recordOutput(p.tracker)
  await record('make', 'first')
  await record('make', 'common\r\nold', 1)
  await record('make all', 'unrelated')
  await record('make', 'common\r\nnew')
  fireEvent.click(button('命令块'))
  fireEvent.click(screen.getAllByRole('button', { name: /make/ })[0])
  fireEvent.click(button('与上次对比'))
  const diff = screen.getByLabelText('输出差异')
  expect(diff.textContent).toContain('common')
  expect(diff.textContent).toContain('− old')
  expect(diff.textContent).toContain('+ new')
  expect(diff.textContent).not.toMatch(/first|unrelated/)
  fireEvent.click(button('返回命令块'))
  expect(screen.getByLabelText('命令输出').textContent).toBe('common\nnew')
  expect(p.onInsert).not.toHaveBeenCalled()
  expect(p.onAI).not.toHaveBeenCalled()
})

it('compares arbitrary blocks across sessions with overlapping ids and forgets a cleared peer', async () => {
  const peer = new ShellTracker(() => {})
  const p = panel(false, peer)
  const remote = await recordOutput(peer)
  const local = await recordOutput(p.tracker)
  await remote('hostname', '<b>server</b>')
  await local('pwd', '/local')
  await local('ls', 'other')
  fireEvent.click(button('命令块'))
  fireEvent.click(button('对比输出'))
  fireEvent.change(screen.getByLabelText('基准会话'), { target: { value: 'b' } })
  fireEvent.change(screen.getByLabelText('目标命令'), { target: { value: '1' } })
  const diff = screen.getByLabelText('输出差异')
  expect(diff.textContent).toContain('− <b>server</b>')
  expect(diff.textContent).toContain('+ /local')
  expect(diff.querySelector('b')).toBeNull()
  act(() => peer.reset())
  expect(screen.queryByLabelText('输出差异')).toBeNull()
  expect(screen.queryByText(/server/)).toBeNull()
  expect(p.onInsert).not.toHaveBeenCalled()
})

it('distinguishes identical retained tails from identical complete output, including empty output', async () => {
  const p = panel()
  const record = await recordOutput(p.tracker)
  await record('log', 'A' + 'x'.repeat(17000))
  await record('log', 'B' + 'x'.repeat(17000))
  await record('true', '')
  await record('true', '')
  fireEvent.click(button('命令块'))
  fireEvent.click(screen.getAllByRole('button', { name: /log/ })[0])
  fireEvent.click(button('与上次对比'))
  expect(screen.getAllByText(/已截断/)).toHaveLength(2)
  expect(screen.getByText(/保留的输出相同/)).toBeTruthy()
  fireEvent.click(button('返回命令块'))
  fireEvent.click(screen.getAllByRole('button', { name: /true/ })[0])
  fireEvent.click(button('与上次对比'))
  expect(screen.getByText(/均无输出/)).toBeTruthy()
})

it('marks missing capture boundaries as unavailable and closes the comparison on lock', async () => {
  const p = panel()
  p.complete('make', 0)
  p.complete('make', 1)
  fireEvent.click(button('命令块'))
  fireEvent.click(button('对比输出'))
  expect(screen.getByText(/无法对比/)).toBeTruthy()
  expect(screen.queryByLabelText('输出差异')).toBeNull()
  await act(async () => { document.body.classList.add('device-locked') })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('offers a literal watch draft only for the selected output or its last nonempty line', async () => {
  const p = panel()
  const record = await recordOutput(p.tracker)
  await record('build', 'file.*\r\nfinished\r\n')
  fireEvent.click(button('命令块'))
  fireEvent.click(button(/build/))
  expect(p.onWatch).not.toHaveBeenCalled()
  const node = screen.getByLabelText('命令输出').firstChild!
  const range = document.createRange()
  range.setStart(node, 0)
  range.setEnd(node, 6)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.click(button('输出提醒'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(p.onWatch).toHaveBeenCalledWith('file.*')
  fireEvent.click(button('命令块'))
  fireEvent.click(button(/build/))
  fireEvent.click(button('输出提醒'))
  expect(p.onWatch).toHaveBeenLastCalledWith('finished')
  expect(p.onInsert).not.toHaveBeenCalled()
})

it('opens through the palette only when enabled, reacts to new blocks, and removes stale output on reset', () => {
  const p = panel(true)
  act(() => p.ref.current?.open())
  expect(screen.queryByRole('dialog')).toBeNull()
  p.disable(false)
  act(() => p.ref.current?.open())
  expect(screen.getByRole('dialog', { name: '命令块' })).toBeTruthy()
  expect(screen.getByText(/Shell 集成/)).toBeTruthy()
  p.complete('pwd', 0)
  fireEvent.click(button(/pwd/))
  expect(button('复制输出')).toHaveProperty('disabled', true)
  act(() => p.tracker.reset())
  expect(screen.queryByText('pwd')).toBeNull()
  p.disable(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  p.disable(false)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('cycles through failed commands, expanding only the located output and moving keyboard focus', () => {
  const p = panel()
  p.complete('make old', 2)
  p.complete('make new', 3)
  p.complete('pwd', 0)
  fireEvent.click(button('命令块'))
  expect(button(/make new/).getAttribute('aria-expanded')).toBe('false')
  for (const target of [/make new/, /make old/, /make new/]) {
    fireEvent.click(button('定位失败命令'))
    expect(document.activeElement).toBe(button(target))
    expect(button(target).getAttribute('aria-expanded')).toBe('true')
  }
  fireEvent.click(button(/make new/))
  expect(screen.queryByRole('button', { name: '重新填入' })).toBeNull()
  expect(p.onAI).not.toHaveBeenCalled()
  expect(p.onInsert).not.toHaveBeenCalled()
  expect(p.onSnippet).not.toHaveBeenCalled()
})

it('hands off only the selected command, without Enter, after closing the dialog', () => {
  const p = panel()
  p.complete('npm test', 1)
  p.onInsert.mockImplementation(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  fireEvent.click(button('命令块'))
  fireEvent.click(button(/npm test/))
  fireEvent.click(button('重新填入'))
  expect(p.onInsert).toHaveBeenCalledWith('npm test')
  expect(p.onSnippet).not.toHaveBeenCalled()
  fireEvent.click(button('命令块'))
  fireEvent.click(button(/npm test/))
  fireEvent.click(button('保存为片段'))
  expect(p.onSnippet).toHaveBeenCalledWith('npm test')
  expect(p.onInsert).toHaveBeenCalledTimes(1)
  expect(p.onAI).not.toHaveBeenCalled()
})

it('copies plain output on request and passes the command and error tail to the existing AI preview separately', async () => {
  // xterm checks canvas availability on import. This test uses the parser without mounting a canvas.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const { Terminal } = await import('@xterm/xterm')
  const term = new Terminal()
  const p = panel()
  const handlers = p.tracker.attach(term)
  onTestFinished(() => { handlers.forEach(h => h.dispose()); term.dispose() })
  const write = (text: string) => new Promise<void>(done => term.write(text, done))
  const output = '<b>text</b>' + 'x'.repeat(4500) + 'final error'
  await write('\x1b]133;B\x07make')
  p.tracker.entered('make')
  await write('\r\n\x1b]133;C\x07' + output + '\x1b]133;D;5\x07')
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  fireEvent.click(button('命令块'))
  fireEvent.click(button(/make/))
  expect(screen.getByText(output).tagName).toBe('PRE')
  expect(writeText).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(button('复制输出')) })
  expect(writeText).toHaveBeenCalledWith(output)
  expect(p.onAI).not.toHaveBeenCalled()
  fireEvent.click(button('AI 预览'))
  const preview = p.onAI.mock.calls[0][0]
  expect(preview.length).toBeLessThanOrEqual(4096)
  expect(preview).toContain('make')
  expect(preview).toContain('退出码 5')
  expect(preview).toMatch(/final error$/)
  expect(p.onInsert).not.toHaveBeenCalled()
  expect(p.onSnippet).not.toHaveBeenCalled()
})
