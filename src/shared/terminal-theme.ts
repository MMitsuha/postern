import type { Settings } from './schema'

export const terminalPresets = {
  obsidian: {
    background: '#0e1117', foreground: '#e6edf3', cursor: '#2dd4bf', cursorAccent: '#0e1117', selectionBackground: '#14b8a640',
    black: '#161b22', red: '#f87171', green: '#34d399', yellow: '#fbbf24',
    blue: '#60a5fa', magenta: '#c084fc', cyan: '#2dd4bf', white: '#d1d5db',
    brightBlack: '#6b7280', brightRed: '#fca5a5', brightGreen: '#6ee7b7', brightYellow: '#fde047',
    brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#5eead4', brightWhite: '#f9fafb'
  },
  termius: {
    background: '#141729', foreground: '#e2e8f0', cursor: '#00c9a7', cursorAccent: '#141729', selectionBackground: '#00c9a73d',
    black: '#1e2438', red: '#ff6b81', green: '#00c9a7', yellow: '#ffd166',
    blue: '#5c9ce6', magenta: '#b388ff', cyan: '#38d9a9', white: '#cbd5e1',
    brightBlack: '#64748b', brightRed: '#ff8fa3', brightGreen: '#2ee8c5', brightYellow: '#ffe08a',
    brightBlue: '#82b7f5', brightMagenta: '#cdb4ff', brightCyan: '#63e6be', brightWhite: '#f8fafc'
  },
  dracula: {
    background: '#1e1f29', foreground: '#f8f8f2', cursor: '#50fa7b', cursorAccent: '#1e1f29', selectionBackground: '#44475a99',
    black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
    blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5',
    brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff'
  },
  nord: {
    background: '#2e3440', foreground: '#eceff4', cursor: '#88c0d0', cursorAccent: '#2e3440', selectionBackground: '#4c566a88',
    black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b',
    blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
    brightBlack: '#4c566a', brightRed: '#d08770', brightGreen: '#b5d19c', brightYellow: '#f0d8a8',
    brightBlue: '#8fb3d4', brightMagenta: '#c49ec0', brightCyan: '#8fbcbb', brightWhite: '#eceff4'
  },
  'tokyo-night': {
    background: '#1a1b26', foreground: '#c0caf5', cursor: '#7aa2f7', cursorAccent: '#1a1b26', selectionBackground: '#33467c80',
    black: '#15161e', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68',
    blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', white: '#a9b1d6',
    brightBlack: '#414868', brightRed: '#ff899d', brightGreen: '#b9f27c', brightYellow: '#faba4a',
    brightBlue: '#8db6ff', brightMagenta: '#cba6f7', brightCyan: '#a4daff', brightWhite: '#c0caf5'
  },
  ink: {
    background: '#242321', foreground: '#d7d3ce', cursor: '#c59b5d', cursorAccent: '#242321', selectionBackground: '#c59b5d44',
    black: '#242321', red: '#dc8980', green: '#a7b992', yellow: '#d8b575',
    blue: '#97b8c8', magenta: '#c6a6bd', cyan: '#8fbeb3', white: '#e0dcd5',
    brightBlack: '#8d8982', brightRed: '#e69f97', brightGreen: '#bcd0a7', brightYellow: '#e6c88e',
    brightBlue: '#adcbe0', brightMagenta: '#d6b8ce', brightCyan: '#a7d2c8', brightWhite: '#f4f1ec'
  },
  paper: {
    background: '#f3f2f2', foreground: '#444141', cursor: '#b68235', cursorAccent: '#f3f2f2', selectionBackground: '#b6823535',
    black: '#444141', red: '#a64d45', green: '#55704e', yellow: '#986d2e',
    blue: '#56788e', magenta: '#856881', cyan: '#50857d', white: '#d7d3d3',
    brightBlack: '#7d7979', brightRed: '#b45e55', brightGreen: '#68875b', brightYellow: '#b68235',
    brightBlue: '#6b8fa6', brightMagenta: '#a2829d', brightCyan: '#699d94', brightWhite: '#f8f4f4'
  },
  'solarized-light': {
    background: '#fdf6e3', foreground: '#586e75', cursor: '#2aa198', cursorAccent: '#fdf6e3', selectionBackground: '#eee8d5cc',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
    blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
    brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3'
  }
} as const

export type TerminalPresetId = keyof typeof terminalPresets

export const terminalPresetMeta: ReadonlyArray<{ id: TerminalPresetId; label: string; tone: 'dark' | 'light' }> = [
  { id: 'obsidian', label: '黑曜石', tone: 'dark' },
  { id: 'termius', label: '深海暗绿', tone: 'dark' },
  { id: 'dracula', label: 'Dracula', tone: 'dark' },
  { id: 'nord', label: 'Nord', tone: 'dark' },
  { id: 'tokyo-night', label: 'Tokyo Night', tone: 'dark' },
  { id: 'ink', label: '墨色', tone: 'dark' },
  { id: 'paper', label: '纸面', tone: 'light' },
  { id: 'solarized-light', label: 'Solarized 浅色', tone: 'light' }
]

function colorBrightness(hex: string): number {
  const rgb = parseInt(hex.slice(1), 16)
  return 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255)
}

export function isLightTerminalTheme(settings: Pick<Settings, 'terminalTheme' | 'terminalColors'>): boolean {
  if (settings.terminalTheme === 'paper' || settings.terminalTheme === 'solarized-light') return true
  if (settings.terminalTheme === 'custom') {
    const colors = settings.terminalColors
    return colors ? colorBrightness(colors.background) >= 128 : false
  }
  return false
}

export function resolveTerminalTheme(settings: Pick<Settings, 'terminalTheme' | 'terminalColors'>) {
  if (settings.terminalTheme !== 'custom') return terminalPresets[settings.terminalTheme]
  const colors = settings.terminalColors
  if (!colors) return terminalPresets.obsidian

  // Choose readable ANSI colors for the user's background.
  const palette = colorBrightness(colors.background) >= 128 ? terminalPresets.paper : terminalPresets.obsidian
  return { ...palette, ...colors, cursorAccent: colors.background, selectionBackground: colors.foreground + '44' }
}
