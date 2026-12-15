// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../src/renderer/api'
import { HostForm } from '../src/renderer/components/HostForm'
import { Identities } from '../src/renderer/pages/Identities'
import { SnippetsPage } from '../src/renderer/pages/Snippets'
import { createWorkspace } from '../src/shared/defaults'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const first = { id: 'first', name: 'First', kind: 'password' as const, username: 'deploy', fingerprint: '', publicKey: '', createdAt: '2026-01-01' }
const second = { ...first, id: 'second', name: 'Second' }
const workspace = { ...createWorkspace(), identities: [first, second] }
const host = { id: 'host', name: 'Example', address: 'example.com', port: 22, username: 'ops', group: '', identityId: '', note: '', favorite: false, proxyJumpId: '', startupCommand: '', agentForward: false }

describe('identity deletion during sync', () => {
  function confirmFirst() {
    const props = { update: vi.fn(), notify: vi.fn() }
    const remove = vi.spyOn(api, 'deleteIdentity').mockResolvedValue({ ...workspace, identities: [second] })
    const view = render(<Identities workspace={workspace} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '删除身份' }))
    const dialog = within(screen.getByRole('dialog'))
    const confirm = dialog.getByRole('button', { name: '删除身份' })
    function sync(next: typeof workspace) { view.rerender(<Identities workspace={next} {...props} />) }
    return { sync, remove, dialog, confirm, update: props.update }
  }

  it('keeps the original target and submits its snapshot when sync reorders the list', async () => {
    const { sync, remove, dialog, confirm, update } = confirmFirst()
    sync({ ...workspace, identities: [second, { ...first }] })
    expect(dialog.getByText(/First/)).toBeTruthy()
    fireEvent.click(confirm)
    await waitFor(() => expect(update).toHaveBeenCalledOnce())
    expect(remove).toHaveBeenCalledWith(first.id, first)
  })

  it('never switches the confirmation to the fallback identity after a deletion or replacement', () => {
    const { sync, remove, dialog, confirm } = confirmFirst()
    sync({ ...workspace, identities: [second] })
    expect(dialog.queryByText(/Second/)).toBeNull()
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.click(confirm)
    sync({ ...workspace, identities: [{ ...first, username: 'new-user' }, second] })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.click(confirm)
    expect(remove).not.toHaveBeenCalled()
  })

  it('checks live host references to the original target', () => {
    const { sync, remove, confirm } = confirmFirst()
    sync({ ...workspace, identities: [second, first], hosts: [{ ...host, identityId: first.id }] })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.click(confirm)
    expect(remove).not.toHaveBeenCalled()
  })

  it('keeps the original identity selected after cancelling a reordered confirmation', () => {
    const { sync, dialog } = confirmFirst()
    sync({ ...workspace, identities: [second, first] })
    fireEvent.click(dialog.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('button', { name: /First/ }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('edit baselines', () => {
  it('sends the host as it was when the editor opened and keeps the draft on conflict', async () => {
    const save = vi.spyOn(api, 'saveHost').mockRejectedValue(new Error('修改冲突'))
    const props = { onSave: vi.fn(), onClose: vi.fn() }
    const view = render(<HostForm host={host} workspace={{ ...workspace, hosts: [host] }} {...props} />)
    fireEvent.change(screen.getByLabelText('主机名称'), { target: { value: 'Local' } })
    const remote = { ...host, name: 'Remote' }
    view.rerender(<HostForm host={remote} workspace={{ ...workspace, hosts: [remote] }} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '保存主机' }))
    expect((await screen.findByRole('alert')).textContent).toContain('修改冲突')
    expect(save).toHaveBeenCalledWith({ ...host, name: 'Local' }, host)
    expect(screen.getByLabelText('主机名称')).toHaveProperty('value', 'Local')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('submits the original snippet even when sync has already removed it', async () => {
    const snippet = { id: 'snippet', name: 'Working directory', command: 'pwd', group: '' }
    const save = vi.spyOn(api, 'saveSnippet').mockRejectedValue(new Error('命令片段已删除'))
    const props = { update: vi.fn(), notify: vi.fn(), onInsert: vi.fn(), hasSession: false, sessions: [] }
    const view = render(<SnippetsPage {...props} workspace={{ ...workspace, snippets: [snippet] }} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑 Working directory' }))
    fireEvent.change(screen.getByLabelText('命令'), { target: { value: 'date' } })
    view.rerender(<SnippetsPage {...props} workspace={workspace} />)
    fireEvent.click(screen.getByRole('button', { name: '保存片段' }))
    expect((await screen.findByRole('alert')).textContent).toContain('已删除')
    expect(save).toHaveBeenCalledWith({ ...snippet, command: 'date' }, snippet)
    expect(screen.getByLabelText('命令')).toHaveProperty('value', 'date')
    expect(props.update).not.toHaveBeenCalled()
  })
})
