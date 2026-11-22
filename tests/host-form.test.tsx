// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HostForm } from '../src/renderer/components/HostForm'
import { createWorkspace } from '../src/shared/defaults'

afterEach(cleanup)
const workspace = createWorkspace()
workspace.identities = [{ id: 'deploy-identity', name: 'Deploy', kind: 'password', username: 'deploy', fingerprint: '', publicKey: '', createdAt: '' }]

describe('host identity defaults', () => {
  it('applies an identity default username to an untouched new host', () => {
    render(<HostForm workspace={workspace} onSave={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('身份凭据', { exact: true }), { target: { value: 'deploy-identity' } })
    expect(screen.getByLabelText('用户名', { exact: true })).toHaveProperty('value', 'deploy')
  })

  it('preserves an explicit per-host username when selecting an identity', () => {
    render(<HostForm workspace={workspace} onSave={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('用户名', { exact: true }), { target: { value: 'custom-user' } })
    fireEvent.change(screen.getByLabelText('身份凭据', { exact: true }), { target: { value: 'deploy-identity' } })
    expect(screen.getByLabelText('用户名', { exact: true })).toHaveProperty('value', 'custom-user')
  })

  it('never overwrites an existing host username when changing identity', () => {
    const host = { id: 'existing', name: 'Existing', address: 'example.com', port: 22, username: 'operations', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }
    render(<HostForm host={host} workspace={workspace} onSave={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('身份凭据', { exact: true }), { target: { value: 'deploy-identity' } })
    expect(screen.getByLabelText('用户名', { exact: true })).toHaveProperty('value', 'operations')
  })
})
