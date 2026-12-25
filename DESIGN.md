# Postern Vault Design System

Postern is a Termius-aligned SSH workspace spanning Desktop (Electron), Sync Web Console, and Mobile (Flutter). Every surface shares one token architecture: **Obsidian Slate** in dark mode and **Precision Daylight** in light mode, anchored by a high-contrast teal accent and crisp developer typography.

## 1. Color Tokens (`src/renderer/styles.css`)

Appearance follows `system` (`prefers-color-scheme`), with explicit user override via `:root[data-theme="light"]` and `:root[data-theme="dark"]` backed by `settings.appearance`.

| Token | Light (Precision Daylight) | Dark (Obsidian Slate) | Role |
| --- | --- | --- | --- |
| `--bg-canvas` | `#f3f5f9` | `#0e1117` | Main viewport canvas |
| `--bg-rail` | `#eaeff6` | `#111622` | Titlebar, sidebar rail, toolbars, statusbar |
| `--bg-surface` | `#ffffff` | `#161b26` | Cards, modals, active tabs, menus |
| `--bg-elevated` | `#f6f8fc` | `#1c2333` | Inputs, code blocks, segmented tracks, tags |
| `--bg-hover` | `#e5ebf4` | `#232c40` | Interactive row and button hover fill |
| `--bg-active` | `rgba(15, 118, 110, 0.10)` | `rgba(20, 184, 166, 0.14)` | Selected list/row highlight |
| `--border-default` | `#d4dce8` | `#273145` | Primary hairline borders |
| `--border-subtle` | `#e5eaf2` | `#1e2638` | Inner dividers and row separators |
| `--border-strong` | `#b4c1d4` | `#3a4763` | Hover borders, scrollbars, unchecked switches |
| `--text-primary` | `#111827` | `#f0f4fc` | Headings, host names, primary values |
| `--text-secondary` | `#334155` | `#c2cbe0` | Body copy, labels, menu items |
| `--text-muted` | `#64748b` | `#8592ad` | Descriptions, metadata, icons |
| `--text-faint` | `#94a3b8` | `#63708b` | Placeholders, disabled icons, subtle cues |
| `--accent` | `#0f766e` | `#14b8a6` | Focus rings, active markers, switches |
| `--accent-hover` | `#0d9488` | `#2dd4bf` | Accent hover state |
| `--accent-text` | `#0f766e` | `#2dd4bf` | Legible accent foreground text and icons |
| `--accent-soft` | `rgba(15, 118, 110, 0.10)` | `rgba(20, 184, 166, 0.14)` | Accent-tinted chips, notes, focus halos |
| `--accent-border` | `rgba(15, 118, 110, 0.35)` | `rgba(45, 212, 191, 0.36)` | Accent-tinted borders |
| `--primary-bg` | `#0f766e` | `#14b8a6` | Primary CTA fill |
| `--primary-hover` | `#115e59` | `#2dd4bf` | Primary CTA hover |
| `--primary-fg` | `#ffffff` | `#041f1e` | High-contrast primary CTA label |
| `--success` / `--success-soft` | `#15803d` / `rgba(21, 128, 61, 0.11)` | `#22c55e` / `rgba(34, 197, 94, 0.14)` | Connected indicators and success confirmations |
| `--warning` / `--warning-soft` | `#b45309` / `rgba(180, 83, 9, 0.11)` | `#f59e0b` / `rgba(245, 158, 11, 0.14)` | Favorites, caution notes |
| `--danger` / `--danger-soft` / `--danger-border` | `#dc2626` / `#fef2f2` / `rgba(220, 38, 38, 0.40)` | `#f87171` / `rgba(248, 113, 113, 0.14)` / `rgba(248, 113, 113, 0.45)` | Errors, disconnects, destructive actions |
| `--shadow-sm` / `--shadow-md` / `--shadow-lg` | Slate elevation shadows | Deep obsidian elevation shadows | Controls, popovers, dialogs |
| `--backdrop` | `rgba(15, 23, 42, 0.42)` | `rgba(6, 9, 15, 0.68)` | Modal and drawer scrim |

## 2. Typography, Radii & Layout Tokens

- **UI Font**: `--ui-font` (`"Inter Variable", "Noto Sans SC Variable", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`), aliased as `--font-ui`. User-selectable in Preferences.
- **Monospace Font**: `--font-mono` (`"JetBrains Mono Variable", "IBM Plex Mono", ui-monospace, monospace`) for host endpoints, ports, fingerprints, snippets, and terminals.
- **Scale**: Clean readable range `11px`–`24px` (no sub-11px UI microcopy). Tabular numerals for counts, ports, and session tab indices.
- **Radii**: `--radius-xs` (`4px`), `--radius-sm` (`6px`), `--radius-md` (`8px`), `--radius-lg` (`12px`), `--radius-xl` (`14px`), `--radius-pill` (`999px`).
- **Chrome Dimensions**: `--sidebar-width` (`248px`), `--titlebar-height` (`44px`), `--statusbar-height` (`28px`). macOS `hiddenInset` traffic lights reserve `--window-inset: 78px`.

```
[44px Titlebar] Brand · Sidebar · Back/Fwd | Workspace | 01 Prod · 02 Stage · + | Command Palette
[248px Rail   ] Navigation (Hosts, Keys, Snippets, SFTP, Tunnels, Backup, Settings)
                Host Search + Grouped Host Tree + Quick Add
[Main Canvas  ] Vault Table / Cards, Split SSH Terminal Surface, Dual-Pane SFTP, or Tool Page
[28px Status  ] Active Sessions · Batch Reconnect · Split Controls
```

## 3. Terminal Presets (`src/shared/terminal-theme.ts`)

Curated full 16-color ANSI presets plus `custom` (`foreground`, `background`, `cursor`):

- **Dark**: `obsidian` (黑曜石, `#0e1117`), `termius` (深海暗绿, `#141729`), `dracula` (`#1e1f29`), `nord` (`#2e3440`), `tokyo-night` (`#1a1b26`), `ink` (墨色, `#242321`).
- **Light**: `paper` (纸面, `#f3f2f2`), `solarized-light` (Solarized 浅色, `#fdf6e3`).
- `terminalPresetMeta` provides ordered `{ id, label, tone }` metadata for the settings gallery.
- `isLightTerminalTheme(settings)` enables `minimumContrastRatio: 4.5` on light terminals (`paper`, `solarized-light`, or light custom backgrounds).

## 4. Core Primitives & Motion Contract

- **Components (`src/renderer/components/`)**: `Button`, `IconButton`, `Badge`, `Modal`, `Field`, `Empty`, `PageHeader` (with optional `subtitle` and `badge`), `Toast`, `CommandPalette`, `ContextMenu`, `PagePanel`.
- **Motion (`src/renderer/motion.css`)**: Short, reversible transitions (`100ms`–`220ms`) with explicit enter/exit animations (`dialog-enter`/`dialog-exit`, `menu-enter`/`menu-exit`, `toast-enter`/`toast-exit`, `search-enter`/`search-exit`), collapsible `.sidebar-slot` width transition, `.host-group-content` grid-row collapse, and pill `.setting-toggle` switches. Full `prefers-reduced-motion: reduce` disables all animations and transitions immediately.

## 5. Product & Copy Principles

- Every terminal session uses real SSH2 or local PTY; there are no simulated connections or sample hosts.
- Interface copy stays functional and concise: host names, endpoints, connection state, and action outcomes. Keep security notices (passphrases, host-key verification, destructive actions, session logging, multiline execution) directly at the relevant action step.
- Focus visibility (`2px solid var(--accent)`), keyboard navigation (Command Palette, Context Menu, dialogs, split dividers), and AA contrast are non-negotiable across both themes.
