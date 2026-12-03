import type { Settings } from './schema'

export const terminalPresets = {
  paper: {
    background: '#f3f2f2', foreground: '#444141', cursor: '#b68235', cursorAccent: '#f3f2f2', selectionBackground: '#b6823535',
    black: '#444141', red: '#a64d45', green: '#55704e', yellow: '#986d2e',
    blue: '#56788e', magenta: '#856881', cyan: '#50857d', white: '#d7d3d3',
    brightBlack: '#7d7979', brightRed: '#b45e55', brightGreen: '#68875b', brightYellow: '#b68235',
    brightBlue: '#6b8fa6', brightMagenta: '#a2829d', brightCyan: '#699d94', brightWhite: '#f8f4f4'
  },
  ink: {
    background: '#242321', foreground: '#d7d3ce', cursor: '#c59b5d', selectionBackground: '#c59b5d44',
    black: '#242321', red: '#dc8980', green: '#a7b992', yellow: '#d8b575',
    blue: '#97b8c8', magenta: '#c6a6bd', cyan: '#8fbeb3', white: '#e0dcd5', brightBlack: '#8d8982'
  }
}

export function resolveTerminalTheme(settings: Settings) {
  if (settings.terminalTheme !== 'custom') return terminalPresets[settings.terminalTheme]
  const colors = settings.terminalColors
  if (!colors) return terminalPresets.paper

  // Choose readable ANSI colors for the user's background.
  const rgb = parseInt(colors.background.slice(1), 16)
  const brightness = 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255)
  const palette = brightness >= 128 ? terminalPresets.paper : terminalPresets.ink
  return { ...palette, ...colors, cursorAccent: colors.background, selectionBackground: colors.foreground + '44' }
}
