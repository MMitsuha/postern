// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ShellTracker } from '../src/renderer/shell-tracker'
import { CommandBlocks } from '../src/renderer/components/CommandBlocks'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function panel(disabled = false) {
  const tracker = new ShellTracker(() => {}, () => 0)
  const ref = createRef<{ open(): void }>()
  const onInsert = vi.fn(), onAI = vi.fn(), onSnippet = vi.fn(), notify = vi.fn()
  const props = { tracker, ref, onInsert, onAI, onSnippet, notify }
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
