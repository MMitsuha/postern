// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OutputWatcher } from '../src/renderer/output-watch'
import { OutputWatch } from '../src/renderer/components/OutputWatch'

afterEach(() => {
  cleanup()
  document.body.classList.remove('device-locked')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function panel(running = false, initialText?: string) {
  const alert = vi.fn(), onClose = vi.fn()
  const watcher = new OutputWatcher(alert)
  const props = { watcher, running, onClose, initialText }
  const view = render(<OutputWatch {...props} />)
  return { ...view, ...props, alert }
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })

it('prefills a bounded literal draft without automatically evaluating selected terminal text', () => {
  const p = panel(false, 'result.*\nprivate')
  expect(screen.getByLabelText('关键词')).toHaveProperty('value', 'result.*')
  expect(p.watcher.active).toBe(false)
  expect(screen.queryByRole('checkbox')).toBeNull()
  click('开启提醒')
  expect(p.onClose).toHaveBeenCalledTimes(1)
  p.unmount()
  p.watcher.feed('result 42')
  expect(p.alert).not.toHaveBeenCalled()
  p.watcher.feed('result.*')
  expect(p.alert.mock.calls).toEqual([['keyword']])
})

it('validates a configurable delay and limits the watch to the running command on request', () => {
  const p = panel(true)
  change('提醒条件', 'resume')
  change('静默时长（秒）', '0')
  click('开启提醒')
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(p.watcher.active).toBe(false)
  expect(p.onClose).not.toHaveBeenCalled()
  change('静默时长（秒）', '12')
  expect(screen.getByRole('checkbox', { name: '仅监视当前命令' })).toHaveProperty('checked', true)
  click('开启提醒')
  expect(p.watcher.snapshot.rule).toMatchObject({ kind: 'resume', seconds: 12, currentOnly: true })
  p.unmount()
  p.watcher.completed()
  expect(p.watcher.active).toBe(false)
})

it('keeps an active rule when editing is cancelled and stops it on explicit request', () => {
  const watcher = new OutputWatcher(vi.fn())
  watcher.start({ kind: 'keyword', pattern: 'existing' })
  const onClose = vi.fn()
  render(<OutputWatch watcher={watcher} onClose={onClose} running={false} initialText="new" />)
  click('取消')
  expect(watcher.snapshot.rule).toMatchObject({ pattern: 'existing' })
  click('停止提醒')
  expect(watcher.active).toBe(false)
})

it('keeps invalid regexes editable and cancels outstanding checks on close', () => {
  let reply: (response: string) => void
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: string }) => void
    postMessage() { reply = data => this.onmessage?.({ data }) }
    terminate() {}
  })
  const p = panel()
  change('提醒条件', 'regex')
  change('正则表达式', '[')
  click('开启提醒')
  act(() => reply('invalid'))
  expect(p.onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/正则表达式/)
  expect(p.watcher.active).toBe(false)
  change('正则表达式', 'error \\d+')
  expect(screen.queryByRole('alert')).toBeNull()
  click('开启提醒')
  click('取消')
  act(() => reply('ready'))
  expect(p.watcher.active).toBe(false)
  expect(p.onClose).toHaveBeenCalledTimes(1)
})

it('only closes after the worker accepts a new expression and keeps the watch active', () => {
  let ready: () => void
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: string }) => void
    postMessage() { ready = () => this.onmessage?.({ data: 'ready' }) }
    terminate() {}
  })
  const p = panel()
  change('提醒条件', 'regex')
  change('正则表达式', 'ready\\d+')
  click('开启提醒')
  expect(p.onClose).not.toHaveBeenCalled()
  act(() => ready())
  expect(p.onClose).toHaveBeenCalledTimes(1)
  expect(p.watcher.active).toBe(true)
  p.unmount()
  p.watcher.dispose()
})

it('suppresses matches and timers while the app is locked', () => {
  vi.useFakeTimers()
  const alert = vi.fn()
  const keyword = new OutputWatcher(alert), silence = new OutputWatcher(alert)
  keyword.start({ kind: 'keyword', pattern: 'secret' })
  silence.start({ kind: 'quiet', seconds: 1 })
  document.body.classList.add('device-locked')
  keyword.feed('secret')
  vi.advanceTimersByTime(1000)
  expect(alert).not.toHaveBeenCalled()
  expect(keyword.active || silence.active).toBe(false)
})

it('forgets the rule and closes its draft even if no output arrives during a brief lock', async () => {
  const p = panel(false, 'private')
  act(() => { p.watcher.start({ kind: 'resume', seconds: 60 }) })
  await act(async () => { document.body.classList.add('device-locked') })
  document.body.classList.remove('device-locked')
  expect(p.watcher.active).toBe(false)
  expect(p.onClose).toHaveBeenCalledTimes(1)
  expect(p.alert).not.toHaveBeenCalled()
})

it('expires a silent background watch on lock even when its dialog has closed', async () => {
  const p = panel(false, 'private')
  click('开启提醒')
  p.unmount()
  await act(async () => { document.body.classList.add('device-locked') })
  document.body.classList.remove('device-locked')
  p.watcher.feed('private')
  expect(p.alert).not.toHaveBeenCalled()
  expect(p.watcher.active).toBe(false)
})
