// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { createWorkspace } from '../src/shared/defaults'
import { settingsSchema } from '../src/shared/schema'
import { SettingsPage } from '../src/renderer/pages/Settings'
import { api } from '../src/renderer/api'

it('retains legacy terminal choices and supplies interface defaults for older workspaces', () => {
  const legacy = settingsSchema.parse({ terminalTheme: 'ink', fontFamily: 'menlo' })
  expect(legacy).toMatchObject({ terminalTheme: 'ink', fontFamily: 'menlo', uiFontFamily: 'system', terminalColors: null })
  expect(createWorkspace().settings).toEqual(settingsSchema.parse({}))
})

it('rejects malformed colors when importing a custom terminal palette', () => {
  const terminalColors = { background: '#123456', foreground: 'white', cursor: '#ffff00' }
  expect(settingsSchema.safeParse({ terminalTheme: 'custom', terminalColors }).success).toBe(false)
  expect(settingsSchema.safeParse({ terminalTheme: 'custom', terminalColors: { ...terminalColors, foreground: '#ffffff' } }).success).toBe(true)
})

it('previews a custom palette, keeps it when switching presets, and saves both fonts independently', async () => {
  const workspace = createWorkspace()
  const update = vi.fn()
  render(<SettingsPage workspace={workspace} update={update} notify={vi.fn()} secureStorage version="1" platform="browser" active />)
  fireEvent.change(screen.getByLabelText('界面字体'), { target: { value: 'noto-sans-sc' } })
  fireEvent.change(screen.getByLabelText('终端字体'), { target: { value: 'fira-code' } })
  expect(screen.getByLabelText('界面字体').style.fontFamily).toContain('Noto Sans SC Variable')
  expect(screen.getByLabelText('终端预览').style.fontFamily).toContain('Fira Code Variable')
  fireEvent.click(screen.getByRole('button', { name: '墨色' }))
  fireEvent.click(screen.getByRole('button', { name: '自定义' }))
  const background = screen.getByLabelText<HTMLInputElement>('背景色')
  expect(background.value).toBe('#242321')
  fireEvent.change(background, { target: { value: '#112233' } })
  fireEvent.change(screen.getByLabelText('前景色'), { target: { value: '#f0f0f0' } })
  fireEvent.change(screen.getByLabelText('光标颜色'), { target: { value: '#ff8800' } })
  expect(screen.getByLabelText('终端预览').style.backgroundColor).toBe('rgb(17, 34, 51)')
  fireEvent.click(screen.getByRole('button', { name: '纸面' }))
  expect(screen.getByLabelText('终端预览').style.backgroundColor).toBe('rgb(243, 242, 242)')
  fireEvent.click(screen.getByRole('button', { name: '自定义' }))
  expect(screen.getByLabelText<HTMLInputElement>('背景色').value).toBe('#112233')
  fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
  await waitFor(() => expect(update).toHaveBeenCalled())
  expect((await api.initialize()).workspace.settings).toMatchObject({
    uiFontFamily: 'noto-sans-sc', fontFamily: 'fira-code', terminalTheme: 'custom',
    terminalColors: { background: '#112233', foreground: '#f0f0f0', cursor: '#ff8800' }
  })
})
