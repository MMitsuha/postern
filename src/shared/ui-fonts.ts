import type { Settings } from './schema'

export const uiFonts: Record<Settings['uiFontFamily'], { label: string; stack: string }> = {
  system: { label: '系统无衬线', stack: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif' },
  'noto-sans-sc': { label: 'Noto Sans SC（内置）', stack: '"Noto Sans SC Variable", sans-serif' },
  inter: { label: 'Inter（内置）', stack: '"Inter Variable", "Noto Sans SC Variable", sans-serif' },
  serif: { label: '衬线 · Lora（内置）/ 宋体', stack: 'Lora, "Songti SC", "Noto Serif CJK SC", SimSun, serif' },
  mono: { label: '等宽 · IBM Plex Mono（内置）', stack: '"IBM Plex Mono", ui-monospace, "Noto Sans Mono CJK SC", monospace' }
}
