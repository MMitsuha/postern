// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App } from '../src/renderer/App'
import { api } from '../src/renderer/api'
import { SplitSurface } from '../src/renderer/components/SplitSurface'
import { createWorkspace } from '../src/shared/defaults'
import { localHost, type Session } from '../src/renderer/types'

// No terminal is opened here. The native terminal renderer probes for a canvas on import.
vi.mock('@xterm/xterm', () => ({}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reuses unchanged host rows across navigation and sidebar toggles, but displays workspace updates', async () => {
  const workspace = createWorkspace()
  // Both the sidebar and the table read each name to render the row. Count that
  // work instead of setting a timing threshold that depends on the CI machine.
  let reads = 0
  workspace.hosts.push({
    id: 'one', get name() { reads++; return 'Lab' }, address: 'lab.local', username: 'test', port: 22,
    group: '', favorite: false, identityId: '', proxyJumpId: '', note: '', startupCommand: '', agentForward: false
  })
  vi.spyOn(api, 'initialize').mockResolvedValue({ ...await api.initialize(), workspace })
  let receive!: Parameters<typeof api.onWorkspace>[0]
  vi.spyOn(api, 'onWorkspace').mockImplementation(listener => { receive = listener; return () => {} })
  render(<App />)
  const search = await screen.findByLabelText('搜索工作区主机')
  fireEvent.change(search, { target: { value: 'lab' } })
  expect(screen.getAllByText('Lab')).toHaveLength(2)
  reads = 0
  fireEvent.click(screen.getByRole('link', { name: '命令片段' }))
  fireEvent.click(screen.getByRole('link', { name: '身份管理' }))
  fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
  fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
  expect(screen.getByRole('heading', { name: '身份管理' })).toBeTruthy()
  expect(reads).toBe(0)

  act(() => receive({ workspace: { ...workspace, hosts: [{ ...workspace.hosts[0], name: 'Lab 2' }] }, reset: false }))
  fireEvent.click(screen.getByRole('link', { name: '主机' }))
  expect(screen.getByLabelText('搜索工作区主机')).toHaveProperty('value', 'lab')
  expect(screen.getAllByText('Lab 2')).toHaveLength(2)
})

it('only reflows terminal panes for viewport changes while a split is active', () => {
  const resizes = new Set<() => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private resize: () => void) {}
    observe() { resizes.add(this.resize) }
    disconnect() { resizes.delete(this.resize) }
  })
  const sessions: Session[] = ['left', 'right'].map(id => ({
    id, status: 'connected', host: localHost({ id: 'bash', label: 'Bash' })
  }))
  let renders = 0
  function surface(split: boolean) {
    return <SplitSurface active="left" sessions={sessions} theme="paper" onChange={() => {}}
      layout={split ? { direction: 'columns', ratio: 0.5, first: 'left', second: 'right' } : null}>
      {session => { renders++; return session.id }}
    </SplitSurface>
  }
  const { container, rerender } = render(surface(false))
  const viewport = container.querySelector<HTMLElement>('.terminals')!
  let width = 1000
  Object.defineProperty(viewport, 'clientWidth', { get: () => width })
  const left = screen.getByText('left')
  left.scrollIntoView = () => {}
  const resize = () => act(() => { width += 200; resizes.forEach(callback => callback()) })
  const initial = renders
  resize()
  expect(renders).toBe(initial)
  rerender(surface(true))
  expect(left.style.width).toBe('597px')
  resize()
  expect(left.style.width).toBe('697px')
  rerender(surface(false))
  const unsplit = renders
  resize()
  expect(renders).toBe(unsplit)
})
