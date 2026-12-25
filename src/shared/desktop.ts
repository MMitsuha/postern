import { z } from 'zod'

export const bindings = {
  'new-host': ['新建主机', 'Cmd+N', 'Ctrl+Shift+N'],
  'quick-connect': ['快速连接', 'Cmd+T', 'Ctrl+Shift+T'],
  'local-terminal': ['本地终端', 'Cmd+Alt+T', 'Ctrl+Alt+T'],
  'command-palette': ['命令面板', 'Cmd+Shift+P', 'Ctrl+Shift+P'],
  'find-host': ['查找主机', 'Cmd+K', 'Ctrl+Shift+K'],
  'toggle-split': ['拆分窗格', 'Cmd+Shift+D', 'Ctrl+Shift+D'],
  'search-terminal': ['查找终端内容', 'Cmd+F', 'Ctrl+Shift+F'],
  'close-session': ['关闭会话', 'Cmd+W', 'Ctrl+Shift+W'],
  'reconnect-session': ['重新连接', 'Cmd+Shift+R', 'Ctrl+Shift+R'],
  'next-session': ['下一个会话', 'Ctrl+Tab', 'Ctrl+Tab'],
  'previous-session': ['上一个会话', 'Ctrl+Shift+Tab', 'Ctrl+Shift+Tab']
}
export const desktopSchema = z.strictObject({
  autoLog: z.boolean(),
  logDays: z.number().int().min(1).max(3650).optional(),
  logMiB: z.number().int().min(8).max(8192).optional(),
  shortcuts: z.record(z.string().max(32), z.string().regex(/^(Cmd|Ctrl)\+(Alt\+)?(Shift\+)?([A-Z0-9]|Tab)$/))
})
export type DesktopOptions = z.infer<typeof desktopSchema>
export const initialDesktop: DesktopOptions = { autoLog: false, shortcuts: {} }
export function shortcutMap(options: DesktopOptions, mac: boolean) {
  const result: Record<string, string> = {}
  for (const key of Object.keys(options.shortcuts))
    if (!Object.hasOwn(bindings, key)) throw new Error('无效的快捷键操作。')
  for (const [key, [label, a, b]] of Object.entries(bindings)) {
    const chord = options.shortcuts[key] ?? (mac ? a : b)
    if (Object.values(result).includes(chord)) throw new Error(label + ' 的快捷键重复。')
    if (
      (!mac && chord.startsWith('Cmd+')) ||
      /^(Ctrl\+[A-Z0-9]|Cmd\+[AXCVZHQM]|(Cmd|Ctrl)\+Shift\+[CVL]|Cmd\+Shift\+W)$/.test(chord)
    )
      throw new Error(chord + ' 与系统或终端快捷键冲突。')
    result[key] = chord
  }
  return result
}

export function keyChord(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'code'>) {
  if (event.ctrlKey === event.metaKey || !/^(Key[A-Z]|Digit[0-9]|Tab)$/.test(event.code)) return ''
  return (
    (event.metaKey ? 'Cmd+' : 'Ctrl+') +
    (event.altKey ? 'Alt+' : '') +
    (event.shiftKey ? 'Shift+' : '') +
    event.code.replace(/^(Key|Digit)/, '')
  )
}

export type LogMatch = { name: string; line: number; text: string }
