# Postern desktop interface

## 1. Color Tokens (`src/renderer/styles.css`)

Appearance follows `system` (`prefers-color-scheme`), with explicit user override via `:root[data-theme="light"]` and `:root[data-theme="dark"]` backed by `settings.appearance`.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg-canvas` | `#f8f9fb` | `#0e1117` | Main viewport canvas |
| `--bg-rail` | `#f0f2f6` | `#111622` | Titlebar, sidebar and status bar |
| `--bg-surface` | `#ffffff` | `#161b26` | Cards, modals, active tabs, menus |
| `--bg-elevated` | `#f6f8fc` | `#1c2333` | Inputs, code blocks, segmented tracks, tags |
| `--bg-hover` | `#e5ebf4` | `#232c40` | Interactive row and button hover fill |
| `--bg-active` | `rgba(15, 118, 110, 0.075)` | `rgba(20, 184, 166, 0.14)` | Selected list/row highlight |
| `--border-default` | `#d4dce8` | `#273145` | Primary hairline borders |
| `--border-subtle` | `#e5eaf2` | `#1e2638` | Inner dividers and row separators |
| `--border-strong` | `#b4c1d4` | `#3a4763` | Hover borders, scrollbars, unchecked switches |
| `--text-primary` | `#111827` | `#f0f4fc` | Headings, host names, primary values |
| `--text-secondary` | `#334155` | `#c2cbe0` | Body copy, labels, menu items |
| `--text-muted` | `#59697e` | `#909eb8` | Descriptions, metadata, placeholders, shortcut hints |
| `--text-faint` | `#738297` | `#63708b` | Decorative cues and disabled icons only |
| `--accent` | `#0f766e` | `#14b8a6` | Focus rings, active markers, switches |
| `--accent-hover` | `#0d9488` | `#2dd4bf` | Accent hover state |
| `--accent-text` | `#115e59` | `#2dd4bf` | Legible accent foreground text and icons |
| `--accent-soft` | `rgba(15, 118, 110, 0.10)` | `rgba(20, 184, 166, 0.14)` | Accent-tinted chips, notes, focus halos |
| `--accent-border` | `rgba(15, 118, 110, 0.35)` | `rgba(45, 212, 191, 0.36)` | Accent-tinted borders |
| `--primary-bg` | `#0f766e` | `#14b8a6` | Primary CTA fill |
| `--primary-hover` | `#115e59` | `#2dd4bf` | Primary CTA hover |
| `--primary-fg` | `#ffffff` | `#041f1e` | High-contrast primary CTA label |
| `--success` / `--success-soft` | `#166534` / `rgba(21, 128, 61, 0.11)` | `#22c55e` / `rgba(34, 197, 94, 0.14)` | Connected indicators and success confirmations |
| `--warning` / `--warning-soft` | `#92400e` / `rgba(180, 83, 9, 0.11)` | `#f59e0b` / `rgba(245, 158, 11, 0.14)` | Favorites, caution notes |
| `--danger` / `--danger-soft` / `--danger-border` | `#b91c1c` / `#fef2f2` / `rgba(220, 38, 38, 0.40)` | `#f87171` / `rgba(248, 113, 113, 0.14)` / `rgba(248, 113, 113, 0.45)` | Errors, disconnects, destructive actions |
| `--shadow-sm` / `--shadow-md` / `--shadow-lg` | Light shadows | Dark shadows | Controls, popovers, dialogs |
| `--backdrop` | `rgba(15, 23, 42, 0.42)` | `rgba(6, 9, 15, 0.68)` | Modal and drawer scrim |

## 2. Typography, Radii & Layout Tokens

- **UI Font**: `--ui-font` (`"Inter Variable", "Noto Sans SC Variable", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`), aliased as `--font-ui`. User-selectable in Preferences.
- **Monospace Font**: `--font-mono` (`"JetBrains Mono Variable", "IBM Plex Mono", ui-monospace, monospace`) for host endpoints, ports, fingerprints, snippets, and terminals.
- **Scale**: Clean readable range `11px`–`24px` (no sub-11px UI microcopy). Tabular numerals for counts, ports, and session tab indices.
- **Radii**: `--radius-xs` (`4px`), `--radius-sm` (`5px`), `--radius-md` (`6px`), `--radius-lg` (`9px`), `--radius-xl` (`10px`), `--radius-pill` (`999px`).
- **Chrome Dimensions**: `--sidebar-width` (`248px`), `--titlebar-height` (`44px`), `--statusbar-height` (`28px`). macOS `hiddenInset` traffic lights reserve `--window-inset: 78px`.

```
[44px Titlebar] Brand · Sidebar · Back/Fwd | Workspace · Sessions · Templates | Tools · Command Palette
[248px Rail   ] Navigation (Hosts, Keys, Snippets, SFTP, Tunnels, Backup, Settings)
                Host search and grouped host tree
[Main Canvas  ] Host table or cards, split terminals, dual-pane SFTP, or tool page
[28px Status  ] Active Sessions · Batch Reconnect · Split Controls
```

## 3. Terminal Presets (`src/shared/terminal-theme.ts`)

The terminal toolbar uses each pane’s light or dark colors. Split panes share a single row of controls per pane, with secondary actions in the overflow menu.

- **Dark**: `obsidian` (黑曜石, `#0e1117`), `termius` (深海暗绿, `#141729`), `dracula` (`#1e1f29`), `nord` (`#2e3440`), `tokyo-night` (`#1a1b26`), `ink` (墨色, `#242321`).
- **Light**: `paper` (纸面, `#f3f2f2`), `solarized-light` (Solarized 浅色, `#fdf6e3`).
- `terminalPresetMeta` provides ordered `{ id, label, tone }` metadata for the settings gallery.
- `isLightTerminalTheme(settings)` enables `minimumContrastRatio: 4.5` on light terminals (`paper`, `solarized-light`, or light custom backgrounds).

## 4. Core Primitives & Motion Contract

- **Components (`src/renderer/components/`)**: `Button`, `IconButton`, `Badge`, `Modal`, `Field`, `Empty`, `PageHeader` (with optional `subtitle` and `action`), `Toast`, `CommandPalette`, `ContextMenu`, `PagePanel`.
- **Motion (`src/renderer/motion.css`)**: Short, reversible transitions (`100ms`–`220ms`) with explicit enter/exit animations (`dialog-enter`/`dialog-exit`, `menu-enter`/`menu-exit`, `toast-enter`/`toast-exit`, `search-enter`/`search-exit`), collapsible `.sidebar-slot` width transition, `.host-group-content` grid-row collapse, and pill `.setting-toggle` switches. Full `prefers-reduced-motion: reduce` disables all animations and transitions immediately.

## 5. Product & Copy Principles

- Every terminal session uses real SSH2 or local PTY; there are no simulated connections or sample hosts.
- Use host names, endpoints, connection state and action outcomes. Show one primary action per empty page. Omit filters until the collection contains items. Keep security notices (passphrases, host-key verification, destructive actions, session logging, multiline execution) directly at the relevant action step.
- Keep a visible 2px keyboard focus outline in both themes. Use `--accent` for regular actions and `--danger` for destructive menu items. Selected rows keep a distinct 1px outline and a tinted background.
- Check normal text and placeholders at 4.5∶1 or better against the rendered background, including the tint on selected rows. Verify keyboard navigation in the command palette, context menus, dialogs and split dividers.
