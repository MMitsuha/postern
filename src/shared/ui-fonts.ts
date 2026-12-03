import type { Settings } from './schema'

export const uiFonts: Record<Settings['uiFontFamily'], { label: string; stack: string }> = {
  system: { label: '系统无衬线', stack: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif' },
  serif: { label: '衬线 · Lora / 宋体', stack: 'Lora, "Songti SC", "Noto Serif CJK SC", SimSun, serif' },
  mono: { label: '等宽 · IBM Plex Mono', stack: '"IBM Plex Mono", ui-monospace, "Noto Sans Mono CJK SC", monospace' }
}
