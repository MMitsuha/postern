// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ForwardsPage } from '../src/renderer/pages/Forwards'
import { api } from '../src/renderer/api'
import type { Forward } from '../src/shared/api'
import type { Session } from '../src/renderer/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const session: Session = {
  id: 'session-a', status: 'connected',
  host: { id: 'host-a', name: 'Host A', address: '127.0.0.1', port: 22, username: 'tester', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
}
const initial: Forward[] = [
  { id: 'forward-a', kind: 'local', sessionId: session.id, localPort: 10001, remoteHost: '127.0.0.1', remotePort: 8001 },
  { id: 'forward-b', kind: 'local', sessionId: session.id, localPort: 10002, remoteHost: '127.0.0.1', remotePort: 8002 }
]
function Harness() {
  const [forwards, setForwards] = useState(initial)
  return <ForwardsPage session={session} sessions={[session]} forwards={forwards} setForwards={setForwards} notify={vi.fn()} />
}

describe('forwarding UI state', () => {
  it('keeps both concurrent stops removed regardless of response order', async () => {
    const completions = new Map<string, () => void>()
    vi.spyOn(api, 'stopForward').mockImplementation(id => new Promise<void>(resolve => completions.set(id, resolve)))
    render(<Harness />)
    const stops = screen.getAllByRole('button', { name: '停止' })
    fireEvent.click(stops[0])
    fireEvent.click(stops[1])
    await waitFor(() => expect(completions.size).toBe(2))

    await act(async () => {
      completions.get('forward-b')!()
      await Promise.resolve()
      completions.get('forward-a')!()
      await Promise.resolve()
    })

    expect(screen.queryByText(/127\.0\.0\.1:10001/)).toBeNull()
    expect(screen.queryByText(/127\.0\.0\.1:10002/)).toBeNull()
    expect(screen.getByText('暂无端口转发')).toBeTruthy()
  })
})
