// @vitest-environment jsdom
import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/api'
import { PreviewPorts, type PreviewPortsHandle } from '../src/renderer/components/PreviewPorts'
import { ForwardsPage } from '../src/renderer/pages/Forwards'
import { localPreviewUrl, parsePreviewLink } from '../src/renderer/preview'
import type { Session } from '../src/renderer/types'
import type { Forward } from '../src/shared/api'
import { createWorkspace } from '../src/shared/defaults'
import type { Tunnel, Workspace } from '../src/shared/schema'

describe('terminal preview links', () => {
  it('keeps only the endpoint for discovery and restores the clicked suffix on the bound port', () => {
    const value = 'http://localhost:5173/a?q=1#view'
    const target = { host: '127.0.0.1', port: 5173, protocol: 'http' } as const
    expect(parsePreviewLink(value)).toEqual(target)
    expect(localPreviewUrl(target, 49565, value)).toBe('http://127.0.0.1:49565/a?q=1#view')
    expect(localPreviewUrl(target, 49565)).toBe('http://127.0.0.1:49565/')
  })

  it('preserves HTTPS, IPv6 targets, escaped paths and implicit ports', () => {
    const value = 'https://[::1]/a%2Fb?q=%26#view'
    const target = { host: '::1', port: 443, protocol: 'https' } as const
    expect(parsePreviewLink(value)).toEqual(target)
    expect(localPreviewUrl(target, 53355, value)).toBe('https://127.0.0.1:53355/a%2Fb?q=%26#view')
    expect(parsePreviewLink('http://127.0.0.1/')).toEqual({ host: '127.0.0.1', port: 80, protocol: 'http' })
  })

  it('distinguishes ordinary web pages from invalid or credential-bearing links', () => {
    expect(parsePreviewLink('https://localhost.example.org/a')).toBe('external')
    expect(parsePreviewLink('https://127.docs.example.org/a')).toBe('external')
    for (const value of ['https://me:pass@localhost/', 'https://key@host.com/', 'file:///a', 'invalid',
      'http://localhost:0', 'http://127.0.0.1:65536', 'http://localhost:\n5173']) {
      expect(parsePreviewLink(value)).toBeUndefined()
    }
  })
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const session: Session = {
  id: 'a', status: 'connected',
  host: { id: 'host', name: 'Dev', address: 'dev.test', port: 22, username: 'tester', group: '',
    identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
}
const live: Forward = {
  id: 'live', kind: 'local', sessionId: 'a', localPort: 49565, remoteHost: '127.0.0.1', remotePort: 5173
}
const link = 'http://localhost:5173/a?token=private#view'

function mount(owner = session, initial: Forward[] = [], tunnels: Tunnel[] = [], showForwards = false) {
  const ref = createRef<PreviewPortsHandle>()
  const notify = vi.fn()
  const start = vi.spyOn(api, 'startPreview').mockResolvedValue(live)
  const open = vi.spyOn(api, 'openExternal').mockResolvedValue(undefined)
  const stop = vi.spyOn(api, 'stopForward').mockResolvedValue(undefined)
  const workspace: Workspace = { ...createWorkspace(), hosts: [session.host], tunnels }
  const save = vi.spyOn(api, 'saveTunnel').mockImplementation(async rule => ({ ...workspace, tunnels: [rule] }))
  function Harness({ current }: { current: Session }) {
    const [forwards, setForwards] = useState(initial)
    const [data, update] = useState(workspace)
    return <>
      <PreviewPorts ref={ref} session={current} workspace={data} update={update} notify={notify}
        forwards={forwards} setForwards={setForwards} />
      {showForwards && <section aria-label="转发页"><ForwardsPage workspace={data} update={update} notify={notify}
        session={current} sessions={[current]} forwards={forwards} setForwards={setForwards} onConnect={() => undefined} /></section>}
      <output data-testid="forwards">{forwards.map(item => item.id).join(',')}</output>
    </>
  }
  const { rerender } = render(<Harness current={owner} />)
  return {
    ref, start, open, stop, save, notify,
    activate: (href = link) => act(() => ref.current!.activate(href)),
    switchTo: (current: Session) => rerender(<Harness current={current} />)
  }
}

const button = (name: string) => screen.getByRole('button', { name })

describe('SSH preview controls', () => {
  it('only sends an explicitly confirmed endpoint and duration, without opening a local listener', async () => {
    const send = vi.spyOn(api, 'sendPreview').mockResolvedValue(Date.now() + 300_000)
    const { ref, start, open, switchTo } = mount()
    act(() => ref.current!.observe([link]))
    fireEvent.click(button('预览端口'))
    fireEvent.click(button('发送到手机'))
    expect(send).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('邀请有效期'), { target: { value: '5' } })
    fireEvent.click(button('发送邀请'))
    await screen.findByText(/邀请已发送/)
    expect(send).toHaveBeenCalledWith({ sessionId: 'a', host: '127.0.0.1', port: 5173, protocol: 'http', minutes: 5 })
    expect(start).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    switchTo({ ...session, host: { ...session.host, temporary: true } })
    expect(screen.queryByRole('button', { name: '发送到手机' })).toBeNull()
  })

  it('keeps discovery passive, bounded, deduplicated and free of credentials and URL suffixes', () => {
    const { ref, start, open } = mount()
    act(() => ref.current!.observe([link, 'http://127.0.0.1:5173/other', 'http://user@localhost:8111',
      'https://example.org/private', 'https://[::1]:5173']))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('预览端口').textContent).toContain('2')
    fireEvent.click(button('预览端口'))
    const panel = screen.getByRole('dialog')
    expect(panel.textContent).toContain('127.0.0.1:5173')
    expect(panel.textContent).toContain('[::1]:5173')
    expect(panel.innerHTML).not.toMatch(/8111|private|token|example\.org|#view/)
    act(() => ref.current!.observe(Array.from({ length: 500 }, (_, i) => 'http://localhost:' + (10000 + i))))
    expect(within(panel).getAllByRole('button', { name: '启动' }).length).toBeLessThan(100)
    expect(start).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('keeps even clicked candidates bounded and makes room for a newly clicked endpoint', () => {
    const { ref, start, open } = mount()
    act(() => {
      for (let i = 0; i < 100; i++) ref.current!.activate('http://localhost:' + (10000 + i))
      ref.current!.open()
    })
    expect(screen.getByText('http://127.0.0.1:10099')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '启动' }).length).toBeLessThan(100)
    expect(start).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('includes existing loopback listeners for the current session without requiring a discovery', () => {
    mount(session, [live, { ...live, id: 'v6', remoteHost: '::1', remotePort: 443, localPort: 8443 },
      { ...live, id: 'other', sessionId: 'b', remotePort: 2222, localPort: 2223 },
      { ...live, id: 'external', remoteHost: 'other.dev', localPort: 5511 },
      { id: 'dynamic', sessionId: 'a', kind: 'dynamic', localPort: 1080 }])
    fireEvent.click(button('预览端口'))
    expect(screen.getByText('http://127.0.0.1:49565/')).toBeTruthy()
    expect(screen.getByText('https://127.0.0.1:8443/')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '停止' })).toHaveLength(2)
  })

  it('keeps a newly favorited preview as one running row and reflects a stop from the forwarding page', async () => {
    const { ref, stop } = mount(session, [], [], true)
    const page = within(screen.getByRole('region', { name: '转发页' }))
    act(() => { ref.current!.observe([link]); ref.current!.open() })
    const panel = within(screen.getByRole('dialog', { name: '预览端口' }))
    fireEvent.click(panel.getByRole('button', { name: '启动' }))
    fireEvent.click(await panel.findByRole('button', { name: '加入收藏' }))
    await page.findByRole('button', { name: '取消收藏' })
    expect(page.queryByRole('button', { name: '启动' })).toBeNull()
    fireEvent.click(button('完成'))
    fireEvent.click(page.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(screen.getByTestId('forwards').textContent).toBe(''))
    expect(stop).toHaveBeenCalledExactlyOnceWith('live')
    expect(page.getByRole('button', { name: '启动' })).toBeTruthy()
    fireEvent.click(button('预览端口'))
    expect(screen.queryByText('http://127.0.0.1:49565/')).toBeNull()
  })

  it('asks before forwarding, opens the exact clicked URL and keeps the bound address in shared state', async () => {
    const another = { ...live, id: 'other', sessionId: 'b', localPort: 5173 }
    const { activate, start, open, save, stop } = mount(session, [another])
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    activate()
    expect(screen.getByText('http://localhost:5173')).toBeTruthy()
    expect(screen.getByRole('dialog').innerHTML).not.toContain('private')
    expect(start).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(button('转发并打开'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('http://127.0.0.1:49565/a?token=private#view'))
    expect(start).toHaveBeenCalledWith('a', '127.0.0.1', 5173)
    expect(screen.getByTestId('forwards').textContent).toBe('other,live')
    fireEvent.click(button('预览端口'))
    const root = 'http://127.0.0.1:49565/'
    expect(screen.getByText(root)).toBeTruthy()
    fireEvent.click(button('复制地址'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(root))
    expect(within(screen.getByRole('dialog', { name: '预览端口' })).getByRole('status').textContent).toContain('已复制')
    fireEvent.click(button('打开'))
    await waitFor(() => expect(open).toHaveBeenLastCalledWith(root))
    fireEvent.click(button('加入收藏'))
    await screen.findByRole('button', { name: '取消收藏' })
    expect(save.mock.calls[0][0]).toEqual({
      id: expect.any(String), hostId: 'host', name: expect.any(String), favorite: true,
      route: { kind: 'local', localPort: 49565, remoteHost: '127.0.0.1', remotePort: 5173 }
    })
    expect(JSON.stringify(save.mock.calls)).not.toMatch(/private|token|#view|\/a/)
    fireEvent.click(button('停止'))
    await waitFor(() => expect(screen.getByTestId('forwards').textContent).toBe('other'))
    expect(stop).toHaveBeenCalledWith('live')
    expect(screen.queryByText(root)).toBeNull()
  })

  it('opens ordinary pages, rejects credentials and remembers direct opening only for this connection', async () => {
    const { activate, start, open, ref, notify } = mount()
    activate('https://user:secret@localhost/')
    expect(open).not.toHaveBeenCalled()
    expect(JSON.stringify(notify.mock.calls)).not.toContain('secret')
    activate('https://example.org/?q=web')
    expect(open).toHaveBeenCalledWith('https://example.org/?q=web')
    activate()
    fireEvent.click(screen.getByRole('checkbox', { name: /本次连接/ }))
    fireEvent.click(button('直接在本机打开'))
    await waitFor(() => expect(open).toHaveBeenLastCalledWith(link))
    activate('https://[::1]:8443/index')
    await waitFor(() => expect(open).toHaveBeenLastCalledWith('https://[::1]:8443/index'))
    act(() => ref.current!.reset())
    activate()
    expect(button('转发并打开')).toBeTruthy()
    expect(open).toHaveBeenCalledTimes(3)
    expect(start).not.toHaveBeenCalled()
  })

  it('prompts for an absolute localhost name and routes it to the supported loopback address', async () => {
    const { activate, start, open } = mount()
    activate('http://localhost.:5173/')
    expect(open).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    fireEvent.click(button('转发并打开'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('http://127.0.0.1:49565/'))
    expect(start).toHaveBeenCalledExactlyOnceWith('a', '127.0.0.1', 5173)
  })

  it('declines unsupported local aliases without forwarding or silently opening them on this machine', () => {
    const { activate, start, open, notify } = mount()
    for (const host of ['127.0.0.2', '127.2', '127.18.5.7', '[::ffff:127.0.0.2]', 'dev.localhost.', '0.0.0.0', '[::]']) {
      activate(`http://${host}:5173/?token=private`)
    }
    expect(open).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('回环地址'), 'error')
    expect(JSON.stringify(notify.mock.calls)).not.toContain('private')
  })

  it('keeps distinct remembered clicks while a previous forwarding request is pending', async () => {
    const { activate, start, open } = mount()
    let first!: (value: Forward) => void
    start.mockImplementationOnce(() => new Promise(resolve => { first = resolve }))
      .mockResolvedValueOnce({ ...live, id: 'api', remotePort: 8443, localPort: 49000 })
    activate()
    fireEvent.click(screen.getByRole('checkbox', { name: /本次连接/ }))
    fireEvent.click(button('转发并打开'))
    await act(async () => { activate('https://localhost:8443/api?q=2#second') })
    await act(async () => first(live))
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledWith('https://127.0.0.1:49000/api?q=2#second')
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:49565/a?token=private#view')
  })

  it('drops every pending visit after disconnection even when the listener is reused', async () => {
    const { activate, start, open, switchTo } = mount()
    let finish!: (value: Forward) => void
    const pending = new Promise<Forward>(resolve => { finish = resolve })
    start.mockReturnValue(pending)
    activate()
    fireEvent.click(screen.getByRole('checkbox', { name: /本次连接/ }))
    fireEvent.click(button('转发并打开'))
    activate('http://localhost:5173/next?q=2')
    expect(start).toHaveBeenCalledTimes(2)
    switchTo({ ...session, status: 'closed' })
    await act(async () => finish(live))
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByTestId('forwards').textContent).toBe('')
  })

  it('uses a newly clicked HTTPS protocol for a previously discovered HTTP endpoint', async () => {
    const { ref, activate, open } = mount()
    act(() => ref.current!.observe([link]))
    activate('https://localhost:5173/docs?key=private')
    fireEvent.click(button('转发并打开'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://127.0.0.1:49565/docs?key=private'))
    fireEvent.click(button('预览端口'))
    expect(screen.getByText('https://127.0.0.1:49565/')).toBeTruthy()
  })

  it('waits for explicit template setup, skips running ports and does not start other discoveries', async () => {
    const owner: Session = { ...session, projectPorts: [
      { host: '127.0.0.1', port: 5173, name: 'Vite', protocol: 'http' },
      { host: '::1', port: 8443, name: 'API', protocol: 'https' }
    ] }
    const { ref, start, open, switchTo } = mount({ ...owner, status: 'connecting' }, [live])
    expect(button('预览端口').hasAttribute('disabled')).toBe(true)
    switchTo(owner)
    expect(button('预览端口').hasAttribute('disabled')).toBe(false)
    expect(button('预览端口').getAttribute('aria-description')).toContain('1 个模板端口待启动')
    start.mockResolvedValue({ ...live, id: 'api', localPort: 49821, remoteHost: '::1', remotePort: 8443 })
    act(() => ref.current!.observe([link, 'http://localhost:8000/']))
    expect(button('预览端口').textContent).toContain('3')
    act(() => ref.current!.open())
    expect(screen.getByText('Vite')).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
    fireEvent.click(button('启动模板端口'))
    expect(await screen.findByText('https://127.0.0.1:49821/')).toBeTruthy()
    expect(start).toHaveBeenCalledExactlyOnceWith('a', '::1', 8443)
    expect(open).not.toHaveBeenCalled()
  })

  it('reuses a saved localhost listener without duplicating it or replacing its name', async () => {
    const rule: Tunnel = { id: 'saved', hostId: 'host', name: 'Server', favorite: false,
      route: { kind: 'local', remoteHost: 'localhost', remotePort: 5173, localPort: 5174 } }
    const running = { ...rule.route, id: 'reused', sessionId: 'a', ruleId: rule.id }
    const { start, open, save, activate } = mount(session, [running], [rule])
    start.mockResolvedValue(running)
    activate()
    fireEvent.click(screen.getByRole('checkbox', { name: /本次连接/ }))
    fireEvent.click(button('转发并打开'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('http://127.0.0.1:5174/a?token=private#view'))
    activate('http://127.0.0.1:5173/next?q=2')
    await waitFor(() => expect(open).toHaveBeenLastCalledWith('http://127.0.0.1:5174/next?q=2'))
    expect(screen.getByTestId('forwards').textContent).toBe('reused')
    fireEvent.click(button('预览端口'))
    expect(screen.getByText('Server')).toBeTruthy()
    fireEvent.click(button('加入收藏'))
    await waitFor(() => expect(save).toHaveBeenCalledWith({ ...rule, favorite: true }, rule))
  })

  it('allows a discovered service to be named before saving a favorite', async () => {
    const { ref, save } = mount(session, [live])
    act(() => { ref.current!.observe([link]); ref.current!.open() })
    fireEvent.click(button('重命名'))
    fireEvent.change(screen.getByLabelText('新名称'), { target: { value: ' Docs ' } })
    fireEvent.click(button('确定'))
    fireEvent.click(button('加入收藏'))
    await waitFor(() => expect(save.mock.calls[0][0].name).toBe('Docs'))
  })

  it('uses the manual port name for a favorite and keeps failed stops visible for retry', async () => {
    const { start, save, stop } = mount()
    stop.mockRejectedValueOnce(new Error('停止失败'))
    fireEvent.click(button('预览端口'))
    fireEvent.change(screen.getByLabelText('端口名称'), { target: { value: 'Dashboard' } })
    fireEvent.change(screen.getByLabelText('远端端口'), { target: { value: '5173' } })
    fireEvent.click(button('添加并启动'))
    expect(await screen.findByText('Dashboard')).toBeTruthy()
    expect(start).toHaveBeenCalledWith('a', '127.0.0.1', 5173)
    fireEvent.click(await screen.findByRole('button', { name: '加入收藏' }))
    await waitFor(() => expect(save.mock.calls[0][0].name).toBe('Dashboard'))
    fireEvent.click(button('停止'))
    expect((await screen.findByRole('alert')).textContent).toContain('停止失败')
    expect(screen.getByTestId('forwards').textContent).toBe('live')
    fireEvent.click(button('停止'))
    await waitFor(() => expect(screen.getByTestId('forwards').textContent).toBe(''))
  })

  it('discards a late preview after reconnect and re-prompts before forwarding again', async () => {
    const { activate, start, open, switchTo } = mount()
    let finish!: (value: Forward) => void
    start.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    activate()
    fireEvent.click(screen.getByRole('checkbox', { name: /本次连接/ }))
    fireEvent.click(button('转发并打开'))
    switchTo({ ...session, attempt: 1 })
    await act(async () => finish(live))
    expect(screen.getByTestId('forwards').textContent).toBe('')
    expect(open).not.toHaveBeenCalled()
    activate()
    expect(button('转发并打开')).toBeTruthy()
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('does not open a browser when the device locks while awaiting the bound port', async () => {
    const { activate, start, open } = mount()
    let finish!: (value: Forward) => void
    start.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    activate()
    fireEvent.click(button('转发并打开'))
    document.body.classList.add('device-locked')
    try { await act(async () => finish(live)) } finally { document.body.classList.remove('device-locked') }
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByTestId('forwards').textContent).toBe('live')
  })
})
