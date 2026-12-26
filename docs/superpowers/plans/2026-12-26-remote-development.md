# Remote Development Implementation Plan

> **For agentic workers** Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** Connect developer services, files and command output to their originating desktop terminal.

**Architecture** Keep the SSH manager responsible for listeners. Pass session-scoped callbacks through the existing desktop terminal, keep transient data in memory, and extend only explicitly saved template layouts.

**Tech Stack** Electron, TypeScript, React, xterm, ssh2, Vitest and the existing Electron smoke runner.

**Spec** [Remote development](../specs/2026-12-26-remote-development-design.md)

## Global constraints

Keep existing navigation changes. No new dependencies. No automatic remote execution, network discovery or automatic upload of output. Use the existing window/session ownership checks. Keep Chinese UI labels.

### Task 1 Preview listeners

- [x] In `tests/preview-forward.test.ts` exercise simultaneous requests, occupied preferred port, saved route reuse, close and reconnect with a loopback fixture. Check `expect(second.id).toBe(first.id)` and `expect(first.localPort).not.toBe(occupied)`.
- [x] Add `startPreview(sessionId: string, remoteHost: '127.0.0.1' | '::1', remotePort: number): Promise<Forward>` in `src/shared/api.ts`, `electron/preload.ts`, `src/renderer/api.ts`, `electron/main.ts` and `electron/ssh.ts`. Use `server.listen(0, '127.0.0.1')` on conflict and read the bound address before returning.
- [x] Run `npm test -- tests/preview-forward.test.ts`. Verify the same session reuses live routes and that disconnect closes the listener.

### Task 2 Service controls

- [x] Test `http://localhost:5173/a?q=1#view` through a different local port, reject credentials, preserve HTTPS, keep the query out of templates and favorites.
- [x] Create `src/renderer/preview.ts` and `src/renderer/components/PreviewPorts.tsx` with session-level discovery, confirmation, named manual ports and explicit template setup. Connect to `api.startPreview`, `api.stopForward`, `api.saveTunnel` and the shared `Forward[]` state. Test dialog actions in `tests/preview-ports.test.tsx`.
- [x] Run `npm test -- tests/preview-ports.test.tsx`.

### Task 3 Project layouts

- [x] Test new and legacy layouts in `tests/project-ports.test.ts`. Assert `expect(restored.sessions[0].projectPorts?.[0].port).toBe(5173)` for a named template only.
- [x] Extend `src/renderer/session-layout.ts`, `src/renderer/types.ts` and `src/renderer/components/WorkspaceTools.tsx` with `ProjectPort = { name: string; port: number; protocol: 'http' | 'https'; host: '127.0.0.1' | '::1' }`. Validate by tab. Keep automatic `captureLayout` free of port settings.
- [x] Run `npm test -- tests/project-ports.test.ts`.

### Task 4 File navigation

- [x] Test `src/index.ts:18:3`, absolute directories, escaping and out-of-bounds positions in `tests/terminal-files.test.tsx`.
- [x] In `src/renderer/pages/Files.tsx`, `FilePane.tsx`, `FileDialogs.tsx` and `src/renderer/terminal-files.ts`, pass `{ path: string; line?: number; column?: number }` into the existing session listing and text editor. Return remote paths only to the sending terminal. Use an in-memory drag token and an explicit split action.
- [x] Run `npm test -- tests/terminal-files.test.tsx`.

### Task 5 Command blocks

- [x] Feed `B`, `C`, `D;1` and `A` markers to `tests/command-blocks.test.ts`. Verify one completed block, bounded output, and clearing on reset.
- [x] In `src/renderer/shell-tracker.ts`, `src/renderer/command-blocks.ts` and `src/renderer/components/CommandBlocks.tsx`, expose a session-local timeline with failure navigation, read-only output, copy, AI preview, insert and snippet callbacks.
- [x] Run `npm test -- tests/command-blocks.test.ts`.

### Task 6 Terminal integration and acceptance

- [x] Test buffer wrap and wide characters in `tests/terminal-links.test.ts`. Ensure path matches exclude URL ranges. Implement `src/renderer/terminal-links.ts` using xterm cell coordinates.
- [x] Wire `src/renderer/App.tsx`, `src/renderer/components/TerminalPane.tsx` and `src/renderer/pages/Snippets.tsx`. Validate the originating session and attempt on asynchronous actions. Use the existing snippet editor and AI confirmation.
- [x] Exercise a real terminal, isolated SSH fixture, file navigation, ports and shell markers in `scripts/remote-development-smoke.mjs`. Update `README.md` and `CHANGELOG.md`.
- [x] Run `npm run build`, `npm test`, `npm run test:e2e` (which includes the remote development fixture), `node scripts/terminal-smoke.mjs` and `node scripts/workspace-smoke.mjs`. Inspect the final diff and separate existing changes from feature work.
