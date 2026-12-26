// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Templates } from '../src/renderer/components/WorkspaceTools'
import { localHost, type Session } from '../src/renderer/types'
import type { Forward } from '../src/shared/api'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema, type Tunnel } from '../src/shared/schema'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

const host = hostSchema.parse({
  id: 'ssh', name: '开发机', address: 'dev.example', port: 22, username: 'dev', identityId: '',
  group: '', note: '', favorite: false
})
const first: Session = { id: 'first', host, status: 'connected' }
const second: Session = { ...first, id: 'second' }
const local = { id: 'bash' as const, label: 'Bash' }
const live = {
  id: 'live', sessionId: first.id, kind: 'local', remoteHost: '127.0.0.1', remotePort: 5173, localPort: 43331
} as const

function editor(sessions: Session[], forwards: Forward[] = [], tunnels: Tunnel[] = []) {
  vi.stubGlobal('crypto', webcrypto)
  let opened: Session[] = []
  render(<Templates workspace={{ ...createWorkspace(), hosts: [host], tunnels }} sessions={sessions} profiles={[local]}
    active={first.id} split={null} close={() => {}} apply={layout => { opened = layout.sessions }} forwards={forwards} />)
  fireEvent.change(screen.getByLabelText('模板名称'), { target: { value: '开发环境' } })
  fireEvent.click(screen.getByText('项目端口'))
  return async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存当前布局' }))
    fireEvent.click(await screen.findByRole('button', { name: '打开' }))
    await waitFor(() => expect(opened).toHaveLength(sessions.length))
    return opened
  }
}

it('allows per-tab named ports while preserving existing launches and excluding local and tool tabs', async () => {
  const launch = { cwd: '/srv/api', shell: 'Zsh' as const, command: 'npm run dev' }
  const open = editor([first, { ...second, launch }, { ...first, id: 'local', host: localHost(local) },
    { ...first, id: 'tool', tool: 'files' }])
  const add = screen.getAllByRole('button', { name: '添加端口' })
  expect(add).toHaveLength(2)
  fireEvent.click(add[1])
  expect(document.activeElement).toBe(screen.getByLabelText('端口名称'))
  fireEvent.change(screen.getByLabelText('端口名称'), { target: { value: '接口' } })
  fireEvent.change(screen.getByLabelText('远程端口'), { target: { value: '8443' } })
  fireEvent.change(screen.getByLabelText('协议'), { target: { value: 'https' } })
  fireEvent.change(screen.getByLabelText('回环地址'), { target: { value: '::1' } })
  const sessions = await open()
  expect(sessions[0].projectPorts).toBeUndefined()
  expect(sessions[1]).toMatchObject({
    status: 'restored', launch, projectPorts: [{ name: '接口', port: 8443, protocol: 'https', host: '::1' }]
  })
  expect(screen.getByText(/1 个项目端口.*预览端口/)).toBeTruthy()
})

it('lets the user pick live loopback targets without copying local listeners or unrelated forwards', async () => {
  const open = editor([first, second], [
    live, { ...live, id: 'duplicate', localPort: 43332 },
    { ...live, id: 'other', sessionId: second.id, remotePort: 9999 },
    { ...live, id: 'other-host', remoteHost: 'internal.example' },
    { ...live, id: 'ipv6', remoteHost: '::1', remotePort: 443 },
    { id: 'socks', sessionId: first.id, kind: 'dynamic', localPort: 1080 }
  ])
  const picker = screen.getAllByLabelText('从当前转发添加')[0]
  expect(within(picker).getAllByRole('option').map(item => item.textContent)).toEqual([
    '从当前转发添加', '127.0.0.1:5173', '[::1]:443'
  ])
  fireEvent.change(picker, { target: { value: 'live' } })
  fireEvent.change(screen.getByLabelText('端口名称'), { target: { value: '前端' } })
  const sessions = await open()
  expect(sessions[0].projectPorts).toEqual([{ name: '前端', port: 5173, protocol: 'http', host: '127.0.0.1' }])
  expect(sessions[1].projectPorts).toBeUndefined()
  expect(localStorage.getItem('postern.templates.v1')).not.toMatch(/43331|live|9999|internal.example/)
})

it('keeps restored ports editable and lets users correct duplicate endpoints before saving', async () => {
  const port = { name: '前端', port: 5173, protocol: 'http', host: '127.0.0.1' } as const
  const open = editor([{ ...first, projectPorts: [port] }])
  expect(screen.getByDisplayValue('前端')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '添加端口' }))
  fireEvent.change(screen.getAllByLabelText('端口名称')[1], { target: { value: '重复项' } })
  fireEvent.change(screen.getAllByLabelText('远程端口')[1], { target: { value: '5173' } })
  fireEvent.click(screen.getByRole('button', { name: '保存当前布局' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/标签 1.*5173.*重复/)
  expect(localStorage.getItem('postern.templates.v1')).toBeNull()
  fireEvent.click(screen.getAllByRole('button', { name: /移除端口/ })[1])
  expect((await open())[0].projectPorts).toEqual([port])
})

it('keeps the matching saved tunnel name when importing a live preview', async () => {
  const target = { kind: 'local', remoteHost: 'LOCALHOST', remotePort: 443, localPort: 43562 } as const
  const open = editor([first], [{ ...live, ...target }], [
    { id: 'saved', name: '服务文档', hostId: host.id, favorite: true, route: target }
  ])
  fireEvent.change(screen.getByLabelText('从当前转发添加'), { target: { value: 'live' } })
  expect((await open())[0].projectPorts).toEqual([{ name: '服务文档', port: 443, protocol: 'https', host: '127.0.0.1' }])
})
