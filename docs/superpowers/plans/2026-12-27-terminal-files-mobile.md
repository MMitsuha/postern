# Terminal, file and mobile implementation plan

> **For agentic workers** Use superpowers:subagent-driven-development or superpowers:executing-plans for the independent tasks below.

**Goal** Deliver the twelve selected workflows in the [approved design](../specs/2026-12-27-terminal-files-mobile-design.md).

**Architecture** Keep terminal interaction in the renderer, file access in the owning Electron process and preview transport in each client's SSH connection. Only an encrypted, expiring invitation moves through the synchronization service.

**Tech stack** Electron, TypeScript, React, xterm, ssh2, Node, Flutter and Dart.

## Global constraints

Preserve existing actions and shortcuts. Keep user confirmation for remote effects. Do not persist interactive terminal text, expose host credentials, grant file access from a template, or delete files during comparison.

### Task 1 Terminal navigation

- [x] Exercise wrapped rows, focus, marker eviction and copying with real xterm buffers.
- [x] Connect a per-pane `TerminalNavigator` to the window's `TerminalActions` map in `App.tsx`. Add selection and command palette entry points in `TerminalPane.tsx`.

### Task 2 Output monitoring and comparison

- [x] Test split input, silence, resumption, cancellation and regex resource bounds. Cover cross-session comparisons with missing and truncated output.
- [x] Feed `OutputWatcher` from session events, notify through the owner-checked desktop bridge, and give `CommandBlocks` access to active peer trackers.

### Task 3 Directory operations

- [x] Test root grants, changed files, missing paths, exclusions, skip and overwrite decisions in both directions.
- [x] Register `DirectoryAPI` in preload and SFTP handlers. Add directory pairing to `FilesPage` and opt-in named template serialization in `session-layout.ts`. Check ordinary layout snapshots omit the pairing.

### Task 4 Remote reader

- [x] Exercise bounded UTF-8 reads at byte offsets, file shrink and append. Wire `sftp:read-chunk` to `RemotePreview` and keep the existing text editor limit.

### Task 5 Mobile session controls

- [x] Verify keyboard profile changes, storage isolation, route gestures and cancellation of repeating keys. Integrate with `console.dart` and `main.dart`.

### Task 6 Mobile snippets and preview

- [x] Exercise variable rendering, confirmation and cancellation. Integrate the preview inbox into `session_tools.dart` with expiry and app-lock cleanup.

### Task 7 Integration

- [x] Test authenticated same-account delivery, expiry and interoperability with the actual Dart client. Add the temporary invitation route to `server/service.ts` and connect `PreviewPorts` to it through the main process.
- [x] Run `npm test`, `npm run test:e2e`, `npm run sync:build`, Flutter analysis and tests, and simulator builds. Verify the new UI in isolated app data. Update both user guides.

## Verification on 2026-12-27

- macOS passed TypeScript checks and both builds. Vitest passed 640 tests across 74 files. The Windows-only PowerShell case was skipped.
- The Electron suite and the terminal, workspace and sync smoke scripts passed. They exercised the regex worker, two command runs, search across panes, a mark jump, SFTP preview and directory review, window restoration and sending an invitation without changing the workspace revision.
- Flutter analysis was clean and 51 tests passed, including the TypeScript-to-Dart invitation fixture, SSH preview cleanup and iOS and Android widget layouts.
- An isolated iPhone 17 simulator build opened a webpage through the SSH fixture. It also inserted a parameterized snippet without pressing Return and switched the live keyboard to tmux. Android SDK and emulator were unavailable.
