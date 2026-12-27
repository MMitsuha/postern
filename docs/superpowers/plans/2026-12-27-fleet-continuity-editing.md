# Fleet, continuity and editing implementation plan

> **For agentic workers** Use superpowers:subagent-driven-development for the independent tasks below.

**Goal** Deliver the 18 approved operations, handoff and file workflows.

**Architecture** Keep SSH and SFTP in the owning process. Keep drafts and terminal output local except when the user sends a specific item. Use account-scoped encrypted messages for handoff and a separate versioned encrypted project document for durable sync.

**Tech stack** React, Electron, TypeScript, ssh2, Node SQLite, Flutter, Dart.

**Spec** [Fleet, continuity and editing](../specs/2026-12-27-fleet-continuity-editing-design.md)

## Global constraints

Keep existing actions and shortcuts. Do not auto-execute a received draft, move credentials between connections or grant a local directory from a project. Confirm remote writes. Tests use temporary files and local fixtures.

### 1. Operations

- [x] Test complete and truncated results, split lines, lock cleanup and saved filter updates. Extend `OperationsDialog.tsx`, `Collection.tsx` and a separate log viewer consuming `api.onSession`.

### 2. Search and replacement

- [x] Exercise split UTF-8, cancellation, traversal limits and changed files with Vitest. Use `electron/sftp-remote.ts` for versioned saves and range reads for global search. Connect the results to `RemotePreview.tsx` and `Files.tsx`.

### 3. Editing

- [x] Test three-way edits, cross-host read-only comparisons and encrypted history. Keep tab state in the current file session and integrate `FileDialogs.tsx` with `Files.tsx`.

### 4. Recovery and connection progress

- [x] Exercise non-overwriting SFTP rename and restore on isolated directories. Derive connection diagnostic events from existing `electron/ssh.ts` lifecycle callbacks. Register handlers with the owning window.

### 5. Persistent terminals

- [x] Test explicit list, create, attach and detach on an authenticated SSH connection. Confirm reattachment after reconnect. Keep tmux channel handling separate from the existing shell.

### 6. Mobile

- [x] Implement tmux control, handoff and project access in `mobile/lib`. Confirm current host and account again after async gaps. Test input cancellation, file line position, stale sessions and projects.

### 7. Shared account transport and integration

- [x] Implement `/v2/handoffs` and `/v2/projects` in `server/service.ts`. Test expiry, revocation, account isolation and stale revisions against a real loopback server.
- [x] Implement encrypted clients with TypeScript and Dart fixture round trips. Connect desktop UI in `App.tsx`, `TerminalPane.tsx`, `Files.tsx` and `WorkspaceTools.tsx`. Keep the existing workspace format compatible.
- [x] Run `npm test`, `npm run sync:build`, `npm run test:e2e`, `flutter analyze --no-pub` and `flutter test --no-pub`. Inspect the final diff and update user guides.

## Verification on 2026-12-27

- The desktop build, sync server build and TypeScript check passed. Vitest passed 809 tests across 92 files. The Windows-only PowerShell case was skipped on macOS.
- The desktop, motion, feature, terminal, workspace, sync and integrations smoke scripts completed. They exercised authenticated SSH, search and replacement, a remote trash round trip, a two-session file comparison, connection diagnostics, merged terminal output and two isolated desktop profiles.
- Flutter analysis was clean and 73 tests passed. The interoperability fixture read encrypted TypeScript messages and projects in Dart, then verified a Dart draft and a changed project in TypeScript.
- An iPhone 17 simulator received a named session from the desktop client through a temporary sync service. On an isolated tmux 3.8a server, the client count was one before attach, two while attached and one after mobile detach. The base SSH channel stayed open. Android SDK and emulator were unavailable.
- Confirmed that competing saves serialize, an interrupted replacement invalidates already changed tabs, a stale account cannot send a draft, and an empty interrupted trash batch does not prevent removal of its parent. Other SFTP clients can still change a file between the last remote check and rename.
