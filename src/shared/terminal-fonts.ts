import type { Settings } from './schema'

export const terminalFonts: Record<Settings['fontFamily'], { label: string; stack: string }> = {
  plex: { label: 'IBM Plex Mono（内置）', stack: '"IBM Plex Mono", "Noto Sans Mono CJK SC", "Microsoft YaHei", monospace' },
  jetbrains: { label: 'JetBrains Mono（内置）', stack: '"JetBrains Mono Variable", "Noto Sans SC Variable", monospace' },
  'fira-code': { label: 'Fira Code（内置）', stack: '"Fira Code Variable", "Noto Sans SC Variable", monospace' },
  'source-code-pro': { label: 'Source Code Pro（内置）', stack: '"Source Code Pro Variable", "Noto Sans SC Variable", monospace' },
  menlo: { label: 'SF Mono / Menlo', stack: '"SF Mono", Menlo, Monaco, "PingFang SC", monospace' },
  consolas: { label: 'Consolas', stack: 'Consolas, "Courier New", "Microsoft YaHei", monospace' },
  system: { label: '系统等宽字体', stack: 'ui-monospace, SFMono-Regular, "Cascadia Mono", "Noto Sans Mono CJK SC", monospace' }
}
