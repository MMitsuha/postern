// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OperationsDialog, PasteDialog } from '../src/renderer/components/OperationsDialog'
import { PasswordDialog } from '../src/renderer/components/PasswordDialog'
import { api } from '../src/renderer/api'
import { canBroadcast, distinctTargets, isUserInput } from '../src/renderer/broadcast'
import { localHost, type Session } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const sessions: Session[] = ['alpha', 'beta', 'gamma', 'files', 'stale'].map(id => ({
  id, status: id === 'stale' ? 'restored' : 'connected', tool: id === 'files' ? 'files' : undefined,
  host: { id, name: id, username: 'alice', address: id + '.example', port: 22, group: 'Test', note: '', favorite: false,
    proxyJumpId: '', startupCommand: '', identityId: '', agentForward: false }
}))
const snippet = { id: 'check', name: 'Check', group: '', command: 'pwd' }
const quick: Session = { ...sessions[0], id: 'quick', host: {
  ...sessions[0].host, id: 'temporary', name: 'Quick', temporary: true, address: 'ALPHA.example.'
} }
const alias: Session = { ...sessions[0], id: 'alias', host: {
  ...sessions[0].host, id: 'other-record', name: 'Alias', identityId: 'other-key'
} }
const local: Session = { id: 'local', status: 'connected', host: localHost({ id: 'bash', label: 'Bash' }) }

it('shows the login endpoint once and clears the one-time password on submission', () => {
  const onConnect = vi.fn()
  render(<PasswordDialog host={{ ...sessions[0].host, address: '2001:db8::1' }} onConnect={onConnect} onClose={vi.fn()} />)
  expect(screen.getByText('alice@[2001:db8::1]:22')).toBeTruthy()
  const password = screen.getByLabelText('本次连接密码')
  expect(document.getElementById(password.getAttribute('aria-describedby')!)?.textContent).toContain('不写入磁盘或备份')
  fireEvent.change(password, { target: { value: 'fixture' } })
  fireEvent.click(screen.getByRole('button', { name: '连接主机' }))
  expect(onConnect).toHaveBeenCalledWith('fixture')
  expect(password).toHaveProperty('value', '')
})

it('shows the full paste, line and Unicode counts, and every recipient before confirmation', () => {
  const text = 'x'.repeat(4000) + '\r\n中\u{20000}\rEND\n'
  const onConfirm = vi.fn()
  render(<PasteDialog text={text} source={quick} targets={[quick, alias]} onConfirm={onConfirm} onClose={vi.fn()} />)
  expect(screen.getByLabelText('粘贴内容').textContent).toBe(text)
  expect(screen.getByText('4 行 · 4009 个字符 · 4014 字节')).toBeTruthy()
  expect(screen.getByText('末尾含换行')).toBeTruthy()
  expect(screen.getByText('Quick')).toBeTruthy()
  expect(screen.getByText('alice@ALPHA.example.:22')).toBeTruthy()
  expect(screen.getByText('Alias')).toBeTruthy()
  expect(screen.getByText('alice@alpha.example:22')).toBeTruthy()
  expect(onConfirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '粘贴' }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it('identifies a single recipient and its ordered route even when broadcast is off', () => {
  const source = { ...sessions[0], route: [sessions[1].host, sessions[2].host] }
  const onConfirm = vi.fn(), onClose = vi.fn()
  render(<PasteDialog text={'a\nb'} source={source} onConfirm={onConfirm} onClose={onClose} />)
  expect(screen.getByText('2 行 · 3 个字符 · 3 字节')).toBeTruthy()
  expect(screen.queryByText('末尾含换行')).toBeNull()
  expect(screen.getByText('alice@alpha.example:22')).toBeTruthy()
  expect(screen.getByText('经由 alice@beta.example:22 → alice@gamma.example:22')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
})

it('groups targets by the full ordered endpoint chain, falling back to jump IDs without a snapshot', () => {
  const host = sessions[0].host
  const first = sessions[1].host, second = sessions[2].host
  const via = { ...alias, route: [first, second] }
  const sameRoute = { ...quick, route: [{ ...first, id: 'alias-hop' }, second] }
  const fallback = { ...alias, host: { ...host, proxyJumpId: 'jump1' } }
  const targets: Session[] = [
    sessions[0], via, { ...via, route: [second, first] }, { ...via, route: [second] },
    { ...via, route: [{ ...first, username: 'bob' }, second] },
    { ...quick, host: { ...host, username: 'Alice' } }, { ...quick, host: { ...host, port: 2222 } },
    fallback, { ...alias, host: { ...host, proxyJumpId: 'jump2' } }
  ]
  expect(distinctTargets([...targets, quick, alias, sameRoute, { ...fallback, id: 'duplicate' }])).toEqual(targets)
})

it('recognizes IPv6 aliases without merging addresses on different interfaces', () => {
  const session = (address: string) => ({ ...quick, id: address, host: { ...quick.host, address } })
  const ipv6 = session('fe80::1')
  const eth0 = session('fe80::1%eth0'), eth1 = session('fe80::1%eth1')
  expect(distinctTargets([ipv6, session('FE80:0:0:0:0:0:0:1'), eth0, eth1])).toEqual([ipv6, eth0, eth1])
})

it.each([false, true])('reviews and runs the exact batch for per-terminal mode %s', async perTerminal => {
  const run = vi.spyOn(api, 'runSnippet').mockResolvedValue({
    code: 0, output: '', cancelled: false, timedOut: false, truncated: false
  })
  render(<OperationsDialog sessions={[quick, sessions[0], alias, sessions[1]]} snippet={snippet} onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('全选'))
  expect(screen.getByText(/4 个终端.*2 个目标/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '每个目标执行一次' }).getAttribute('aria-pressed')).toBe('true')
  if (perTerminal) fireEvent.click(screen.getByRole('button', { name: '每个终端执行一次' }))
  fireEvent.click(screen.getByText('核对目标'))
  expect(run).not.toHaveBeenCalled()
  expect(!!screen.queryByText('Alias')).toBe(perTerminal)
  const ids = perTerminal ? ['quick', 'alpha', 'alias', 'beta'] : ['quick', 'beta']
  fireEvent.click(screen.getByText(`执行到 ${ids.length} 个终端`))
  await screen.findByText('完成')
  expect(run.mock.calls.map(([input]) => input.sessionId)).toEqual(ids)
})

it('warns about duplicate broadcast targets without dropping the source or any recipient', () => {
  const start = vi.fn()
  render(<OperationsDialog sessions={[quick, alias, local, sessions[3]]} sourceId={quick.id} onBroadcast={start} onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('全选'))
  expect(screen.getByText(/2 个终端.*1 个目标/)).toBeTruthy()
  expect(screen.getByText(/每个终端都会收到一次/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '开启广播' }))
  expect(start).toHaveBeenCalledWith(['quick', 'alias'])
})

it('requires review and runs exactly the checked terminals, retaining partial failures', async () => {
  const run = vi.spyOn(api, 'runSnippet').mockImplementation(async ({ sessionId }) => {
    if (sessionId === 'beta') throw new Error('fixture rejected')
    return { code: 0, output: 'fixture result', cancelled: false, timedOut: false, truncated: false }
  })
  render(<OperationsDialog sessions={sessions} snippet={snippet} onClose={vi.fn()} />)
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  fireEvent.click(screen.getByText('alpha'))
  fireEvent.click(screen.getByText('beta'))
  fireEvent.click(screen.getByText('核对目标'))
  expect(run).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('执行到 2 个终端'))
  await screen.findByText('fixture result')
  expect(screen.getByText('fixture rejected')).toBeTruthy()
  expect(run.mock.calls.map(([input]) => input.sessionId)).toEqual(['alpha', 'beta'])
})

it('groups only exact complete outputs with matching exit status and keeps individual results available', async () => {
  const ids = ['first', 'second', 'newline', 'failed', 'failed2', 'timeout', 'cancel', 'clipped', 'clipped2', 'unknown', 'error']
  const targets = ids.map(id => ({ ...sessions[0], id, host: { ...sessions[0].host, id, name: id, address: id + '.local' } }))
  vi.spyOn(api, 'runSnippet').mockImplementation(async ({ sessionId }) => {
    if (sessionId === 'error') throw new Error('ready')
    return {
      code: sessionId === 'unknown' ? null : sessionId.startsWith('failed') ? 1 : 0,
      output: sessionId === 'newline' ? 'ready\n' : 'ready',
      cancelled: sessionId === 'cancel', timedOut: sessionId === 'timeout', truncated: sessionId.startsWith('clipped')
    }
  })
  const view = render(<OperationsDialog sessions={targets} snippet={snippet} onClose={vi.fn()} />)
  for (const label of ['全选', '核对目标', '执行到 11 个终端']) fireEvent.click(screen.getByText(label))
  await screen.findByText('完成')
  const outputs = () => [...view.container.querySelectorAll('pre')].map(output => output.textContent)
  expect(outputs()).toEqual(['ready', 'ready\n', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready'])
  expect(screen.getByText(/first.+second/)).toBeTruthy()
  expect(screen.getByText(/failed.+failed2/)).toBeTruthy()
  expect(screen.getByText('退出码 1')).toBeTruthy()
  expect(screen.getByText('已超时')).toBeTruthy()
  expect(screen.getByText('已取消')).toBeTruthy()
  expect(screen.getAllByText(/成功.*已截断/)).toHaveLength(2)
  expect(screen.getAllByText(/仅显示前/)).toHaveLength(2)
  expect(screen.getByText('未返回退出码')).toBeTruthy()
  expect(screen.getByText('失败')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '逐台查看' }))
  expect(outputs()).toHaveLength(11)
  expect(screen.getAllByText('退出码 1')).toHaveLength(2)
  for (const id of ids) expect(screen.getByText('alice@' + id + '.local:22')).toBeTruthy()
})

it('keeps matching same-name terminals distinguishable by their original numbers after a tab disappears', async () => {
  vi.spyOn(api, 'runSnippet').mockResolvedValue({ code: 0, output: 'same', cancelled: false, timedOut: false, truncated: false })
  const targets = sessions.slice(0, 2).map(session => ({ ...session, host: { ...session.host, name: 'API' } }))
  const props = { snippet, onClose: vi.fn() }
  const view = render(<OperationsDialog sessions={targets} {...props} />)
  for (const label of ['全选', '核对目标', '执行到 2 个终端']) fireEvent.click(screen.getByText(label))
  await screen.findByText('完成')
  view.rerender(<OperationsDialog sessions={[targets[1]]} {...props} />)
  expect(screen.getByText(/01.*API.*02.*API/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '逐台查看' }))
  expect(screen.getByText('01')).toBeTruthy()
  expect(screen.getByText('02')).toBeTruthy()
})

it('groups successful empty output without hiding the absence of output', async () => {
  vi.spyOn(api, 'runSnippet').mockResolvedValue({ code: 0, output: '', cancelled: false, timedOut: false, truncated: false })
  render(<OperationsDialog sessions={sessions} snippet={snippet} onClose={vi.fn()} />)
  for (const label of ['全选', '核对目标', '执行到 3 个终端']) fireEvent.click(screen.getByText(label))
  await screen.findByText('完成')
  expect(screen.getByText('成功')).toBeTruthy()
  expect(screen.getByText('无输出')).toBeTruthy()
})

it('invalidates a reviewed target on reconnect rather than silently using its replacement', () => {
  const props = { snippet, onClose: vi.fn() }
  const view = render(<OperationsDialog sessions={sessions} {...props} />)
  fireEvent.click(screen.getByText('alpha'))
  fireEvent.click(screen.getByText('beta'))
  fireEvent.click(screen.getByText('核对目标'))
  view.rerender(<OperationsDialog sessions={sessions.map(s => s.id === 'beta' ? { ...s, attempt: 1 } : s)} {...props} />)
  expect(screen.getByRole('button', { name: /执行到/ })).toHaveProperty('disabled', true)
})

it('keeps the input source selected and requires an explicit recipient', () => {
  const start = vi.fn()
  render(<OperationsDialog sessions={sessions} sourceId="alpha" onBroadcast={start} onClose={vi.fn()} />)
  expect(screen.getByRole('button', { name: /开启广播/ })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByText('gamma'))
  fireEvent.click(screen.getByRole('button', { name: /开启广播/ }))
  expect(start).toHaveBeenCalledWith(['alpha', 'gamma'])
})

it('stops broadcasting on navigation, disconnection, reconnect and tool-only sessions', () => {
  const group = sessions.slice(0, 2)
  expect(canBroadcast(group, sessions, 'beta')).toBe(true)
  expect(canBroadcast(group, sessions, 'gamma')).toBe(false)
  expect(canBroadcast(group, sessions.slice(1), 'beta')).toBe(false)
  expect(canBroadcast(group, [{ ...group[0], attempt: 1 }, group[1]], 'beta')).toBe(false)
  expect(canBroadcast([group[0], sessions[3]], sessions, 'alpha')).toBe(false)
  expect(canBroadcast([group[0], local], [...sessions, local], 'alpha')).toBe(false)
})

it('only mirrors explicit key data and plain text, not automatic terminal reports', () => {
  expect(isUserInput('\r', '\r')).toBe(true)
  expect(isUserInput('\x1b[A', '\x1b[A')).toBe(true)
  expect(isUserInput('输入', undefined)).toBe(true)
  for (const report of ['\x1b[4;12R', '\x1b[I', '\x1b[?1;2c', '\x1b[<0;1;2M', '\r']) {
    expect(isUserInput(report, undefined)).toBe(false)
  }
})
