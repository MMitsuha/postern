import type { Settings } from './schema'

export const terminalFonts: Record<Settings['fontFamily'], { label: string; stack: string }> = {
  plex: { label: 'IBM Plex Mono', stack: '"IBM Plex Mono", "Noto Sans Mono CJK SC", "Microsoft YaHei", monospace' },
  menlo: { label: 'SF Mono / Menlo', stack: '"SF Mono", Menlo, Monaco, "PingFang SC", monospace' },
  consolas: { label: 'Consolas', stack: 'Consolas, "Courier New", "Microsoft YaHei", monospace' },
  jetbrains: { label: 'JetBrains Mono', stack: '"JetBrains Mono", "Cascadia Code", "PingFang SC", monospace' },
  system: { label: '系统等宽字体', stack: 'ui-monospace, SFMono-Regular, "Cascadia Mono", "Noto Sans Mono CJK SC", monospace' }
}
