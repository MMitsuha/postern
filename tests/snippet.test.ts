// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { extractSnippetVariables, hasSnippetVariables, normalizeSnippet, renderSnippetTemplate, requiresMultilineConfirmation } from '../src/renderer/snippet'
import { TerminalSnippetsDrawer, isSnippetShortcut } from '../src/renderer/components/TerminalSnippetsDrawer'
import type { Snippet } from '../src/shared/schema'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const sampleSnippets: Snippet[] = [
  { id: 'disk', name: 'Disk usage', group: 'System', command: 'df -h\n' },
  { id: 'logs', name: 'Tail service logs', group: 'Ops', command: 'journalctl -u {{service:nginx}} -n {{lines:50}} --no-pager' },
  { id: 'deploy', name: 'Deploy release', group: 'Ops', command: 'deploy {{env}} --tag {{tag:latest}} && echo {{env}}' }
]

it('keeps trailing-newline normalization and multiline detection', () => {
  expect(normalizeSnippet('echo hi\r\n\n')).toBe('echo hi')
  expect(requiresMultilineConfirmation('echo hi\n')).toBe(false)
  expect(requiresMultilineConfirmation('echo a\necho b')).toBe(true)
})

it('extracts deduplicated variables in order of first appearance with defaults', () => {
  const command = 'ssh {{ user }}@{{host:example.com}} -p {{port:22}} && echo {{user:ignored}} {{ dir.path }}'
  expect(extractSnippetVariables(command)).toEqual([
    { name: 'user', defaultValue: '' },
    { name: 'host', defaultValue: 'example.com' },
    { name: 'port', defaultValue: '22' },
    { name: 'dir.path', defaultValue: '' }
  ])
  expect(hasSnippetVariables(command)).toBe(true)
  expect(hasSnippetVariables('echo ${HOME} {not} {{ bad name }}')).toBe(false)
  expect(extractSnippetVariables('pwd')).toEqual([])
})

it('renders placeholders with provided values, falling back to defaults', () => {
  const command = 'tail -n {{lines:100}} {{file}} | grep {{file}}'
  expect(renderSnippetTemplate(command, { file: '/var/log/syslog' })).toBe('tail -n 100 /var/log/syslog | grep /var/log/syslog')
  expect(renderSnippetTemplate(command, { lines: '5', file: 'a.log' })).toBe('tail -n 5 a.log | grep a.log')
  expect(renderSnippetTemplate(command, {})).toBe('tail -n 100  | grep ')
  expect(renderSnippetTemplate('echo $1 {{x:$&}}', {})).toBe('echo $1 $&')
})

it('matches Cmd+Shift+S on macOS and Ctrl+Shift+S on other platforms', () => {
  expect(isSnippetShortcut({ key: 'S', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, 'darwin')).toBe(true)
  expect(isSnippetShortcut({ key: 's', metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, 'darwin')).toBe(false)
  expect(isSnippetShortcut({ key: 's', metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, 'linux')).toBe(true)
  expect(isSnippetShortcut({ key: 'S', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, 'win32')).toBe(false)
})

it('shows the empty state in TerminalSnippetsDrawer when no snippets exist', () => {
  const onClose = vi.fn()
  render(createElement(TerminalSnippetsDrawer, {
    snippets: [], platform: 'darwin', canInsert: true, onInsert: vi.fn(), onClose
  }))
  expect(screen.getByText('暂无命令片段，可在“命令片段”页面创建')).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
  const close = screen.getByRole('button', { name: '关闭快捷命令' })
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('filters snippets and inserts plain snippets immediately when connected', () => {
  const onInsert = vi.fn()
  render(createElement(TerminalSnippetsDrawer, {
    snippets: sampleSnippets, platform: 'darwin', canInsert: true, onInsert, onClose: vi.fn()
  }))
  const search = screen.getByLabelText('搜索命令片段')
  fireEvent.change(search, { target: { value: 'disk' } })
  expect(screen.queryByText('Tail service logs')).toBeNull()
  fireEvent.click(screen.getByText('Disk usage'))
  expect(onInsert).toHaveBeenCalledWith('df -h')
})

it('opens inline parameter form with live preview and Escape navigation for parameterized snippets', () => {
  const onInsert = vi.fn(), onClose = vi.fn()
  render(createElement(TerminalSnippetsDrawer, {
    snippets: sampleSnippets, platform: 'linux', canInsert: true, onInsert, onClose
  }))
  fireEvent.click(screen.getByText('Deploy release'))
  expect(onInsert).not.toHaveBeenCalled()
  expect(screen.getByLabelText('命令预览').textContent).toBe('deploy  --tag latest && echo ')
  fireEvent.change(screen.getByLabelText('参数 env'), { target: { value: 'prod' } })
  expect(screen.getByLabelText('命令预览').textContent).toBe('deploy prod --tag latest && echo prod')
  fireEvent.click(screen.getByRole('button', { name: '插入终端' }))
  expect(onInsert).toHaveBeenCalledWith('deploy prod --tag latest && echo prod')

  // Escape leaves parameter form first, then closes the drawer.
  fireEvent.keyDown(screen.getByLabelText('参数 env'), { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByLabelText('搜索命令片段')).toBeTruthy()
  fireEvent.keyDown(screen.getByLabelText('搜索命令片段'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('blocks insertion while disconnected but still allows viewing and parameter preview', () => {
  const onInsert = vi.fn()
  render(createElement(TerminalSnippetsDrawer, {
    snippets: sampleSnippets, platform: 'darwin', canInsert: false, onInsert, onClose: vi.fn()
  }))
  fireEvent.click(screen.getByText('Disk usage'))
  expect(onInsert).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Tail service logs'))
  expect(screen.getByLabelText('命令预览').textContent).toBe('journalctl -u nginx -n 50 --no-pager')
  expect(screen.getByRole('button', { name: '插入终端' })).toHaveProperty('disabled', true)
})
