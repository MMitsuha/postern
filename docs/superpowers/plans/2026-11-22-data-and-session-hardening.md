# Postern Data and Session Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Eliminate confirmed data-loss, command-execution and stale-session races without changing Postern's established product scope or visual design.

**Architecture:** Move destination-file writes to a small atomic transfer module, make SSH cleanup conditional on captured session identity, and guard renderer async updates by both functional state updates and current session context. Add component-level tests at the existing preload API boundary, while preserving real loopback SSH and packed Electron tests.

**Tech Stack:** Electron, Node.js streams/filesystem, ssh2, React 19, TypeScript, Zod, Vitest, Testing Library, jsdom, Playwright.

**Spec:** `DESIGN.md`, `README.md`, and the verified review findings for `electron/main.ts`, `electron/ssh.ts`, `src/shared/migrations.ts`, `src/renderer/App.tsx`, `src/renderer/api.ts`, `src/renderer/components/HostForm.tsx`, `src/renderer/pages/Files.tsx`, and `src/renderer/pages/Forwards.tsx`.

## Global Constraints

- Preserve all existing uncommitted work and the editorial UI; no redesign or feature-scope expansion.
- Do not commit or push unless the user explicitly asks.
- Never delete a host merely because persisted data contains `demo: true`; data preservation takes priority over cosmetic example cleanup.
- No plaintext credential fallback, simulated SSH connection, automatic command execution or background network upload.
- A failed download or backup export must leave an existing destination byte-for-byte unchanged.
- Any snippet payload containing CR or LF after trailing-newline normalization must display confirmation before terminal input.

## Review Focus

- Existing destinations plus remote read/disk rename failures: preserve original bytes and remove temporary files — Task 1 tests injected read, write and rename failures.
- Reused session IDs and a dead forwarding transport: late events must not close the replacement and synchronous `forwardOut()`/`connect()` throws must clean up — Task 2 tests both races and both synchronous failures.
- Edited legacy hosts with `demo: true`: remove only the legacy flag, never the host — Task 3 tests workspace and backup parsing idempotently.
- Trailing whitespace-only snippet lines and shell metacharacters: confirm every remaining newline and safely quote copied commands — Task 4 tests exact payloads and copied strings, then exercises the Electron dialog.
- Slow uploads crossing sessions and concurrent tunnel stops: stale completions cannot replace current state — Tasks 5 and 6 drive the real components with deferred API promises.
- Invalid browser-preview snippets: reject persistence and retain previously valid workspace data across module reload — Task 6 reloads the real browser storage adapter.

---

### Task 1: Atomic Backup and Transfer Destinations

**Files:**
- Create: `electron/file-transfer.ts`
- Modify: `electron/main.ts:4-6,65-75,95-108`
- Test: `tests/file-transfer.test.ts`, `tests/atomic-write.test.ts`

**Interfaces:**
- Produces: `atomicWriteFile(path: string, data: string | Uint8Array): Promise<void>` using a unique same-directory temporary file and rename.
- Produces: `uploadFile(sftp: SFTPWrapper, source: string, target: string): Promise<void>` retaining exclusive `wx` creation and removing a partial remote file after failure.
- Produces: `downloadFile(sftp: SFTPWrapper, source: string, target: string): Promise<void>` writing a temporary local file and replacing the destination only after successful stream completion.

- [x] **Step 1: Write failing destination-preservation tests**

Create tests proving: an existing download remains unchanged when the remote stream emits data then an error; a failed upload requests remote unlink; an injected `writeFile` or `rename` failure during `atomicWriteFile` preserves existing bytes and removes temporary artifacts; successful calls produce exact expected bytes.

- [x] **Step 2: Run the tests and confirm RED**

Run: `npx vitest run tests/file-transfer.test.ts tests/atomic-write.test.ts`
Expected: FAIL because `electron/file-transfer.ts` does not exist and current direct destinations are unsafe.

- [x] **Step 3: Implement and wire the transfer module**

Use `pipeline`, exclusive temporary creation (`wx`, mode `0o600`), `rename`, and best-effort temporary/remote cleanup. Replace main-process direct backup `writeFile` and SFTP stream pipelines with these three functions without changing dialog behavior or return types.

- [x] **Step 4: Verify GREEN and the full suite**

Run: `npx vitest run tests/file-transfer.test.ts tests/atomic-write.test.ts && npm test`
Expected: all tests pass; no destination is truncated on injected failures.

### Task 2: SSH Lifecycle and Forwarding Race Safety

**Files:**
- Modify: `electron/ssh.ts:16-85,103-128`
- Test: `tests/ssh.test.ts`

**Interfaces:**
- Produces: identity-guarded internal cleanup where a `Session` is removed only when `sessions.get(id)` is still that captured object.
- Preserves: `connect(input): Promise<void>`, `disconnect(id): void`, `startForward(input): Promise<Forward>` public behavior.

- [x] **Step 1: Add failing race and synchronous-failure tests**

Test that a captured old client's delayed `close` event after same-ID reconnection leaves the replacement connected; malformed stored private-key material rejects with `activeCount === 0` and permits retry; a synchronous `forwardOut()` throw destroys the local socket without an uncaught exception.

- [x] **Step 2: Run only the new cases and confirm RED**

Run: `npx vitest run tests/ssh.test.ts`
Expected: delayed close disconnects the replacement, malformed keys leave a phantom session, and forwarding throw is reported as an uncaught error or socket-close timeout.

- [x] **Step 3: Guard cleanup by captured identity**

Make old client/stream events reject their own pending promise when necessary but emit and disconnect only when the captured session is still current. Catch synchronous `client.connect()` failures and remove that captured session. Wrap `forwardOut()` so synchronous transport failures destroy the accepted socket.

- [x] **Step 4: Verify GREEN and real SSH behavior**

Run: `npx vitest run tests/ssh.test.ts && npm test`
Expected: all existing fingerprint, PTY, UTF-8, SFTP, forwarding and new race tests pass.

### Task 3: Data-Preserving Legacy Migration

**Files:**
- Modify: `src/shared/migrations.ts:12-26`
- Modify: `README.md:42`
- Test: `tests/migrations.test.ts`

**Interfaces:**
- Preserves: `removeLegacyExamples(input: unknown): unknown` and exact-tuple removal of retired snippets.
- Changes: all hosts survive migration; only the unrecognized legacy `demo` property is stripped.

- [x] **Step 1: Change the reproduction to require host preservation**

Add an edited `{ ...host, demo: true, address: 'production.example.com', note: 'User owned' }` and an untouched legacy-flagged host; assert both survive with only `demo` removed during workspace and backup parsing, including a second idempotent parse.

- [x] **Step 2: Confirm the current implementation fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL because both flagged hosts are filtered out.

- [x] **Step 3: Stop deleting hosts and update the migration contract**

Retain every host while stripping `demo`; keep exact retired-snippet matching. Update README to state that legacy hosts are always preserved and only exact untouched example snippets are removed.

- [x] **Step 4: Verify migration and backup suites**

Run: `npx vitest run tests/migrations.test.ts tests/crypto.test.ts && npm test`
Expected: all tests pass with no loss of host data.

### Task 4: Exact Snippet Confirmation and Safe Command Copy

**Files:**
- Create: `src/shared/ssh-command.ts`
- Create: `src/renderer/snippet.ts`
- Modify: `src/shared/schema.ts:5-10`
- Modify: `src/renderer/App.tsx:68-74,102-108,137`
- Modify: `src/renderer/components/Collection.tsx:1-21`
- Modify: `scripts/smoke.mjs:327-345`
- Test: `tests/commands.test.ts`

**Interfaces:**
- Produces: `formatSshCommand(host: Pick<Host, 'port' | 'username' | 'address'>): string`, leaving simple targets unchanged and POSIX-single-quoting unsafe targets.
- Produces: `normalizeSnippet(command: string): string` removing only trailing CR/LF characters and `requiresMultilineConfirmation(command: string): boolean` testing the exact normalized payload.
- Produces: username validation rejecting Unicode control characters while allowing legitimate non-control names to be quoted.

- [x] **Step 1: Write failing command-safety tests**

Cover `echo UNCONFIRMED\n \n` and leading newlines requiring confirmation, a single line with one trailing newline not requiring it, semicolons/substitutions/quotes in copied usernames producing literal POSIX arguments, and control-character usernames being rejected. Change the Electron smoke snippet to `echo smoke\n \n` and require the confirmation dialog with exact payload `echo smoke\n `.

- [x] **Step 2: Confirm the unit tests are RED**

Run: `npx vitest run tests/commands.test.ts`
Expected: FAIL because the new helpers do not exist.

- [x] **Step 3: Implement pure helpers, then reproduce the Electron defect**

Implement the two snippet helpers, SSH formatter and control-character username validation without wiring them into App. Run `npx vitest run tests/commands.test.ts` (PASS), then `npm run test:e2e` and confirm the changed smoke case still bypasses the dialog under the old App guard.

- [x] **Step 4: Wire one normalization path and shared command formatting**

Use the helpers in both App copy actions and snippet insertion; do not trim spaces or other command content. Preserve the existing single-line paste behavior.

- [x] **Step 5: Verify command tests and Electron behavior**

Run: `npx vitest run tests/commands.test.ts && npm run test:e2e`
Expected: all command tests and full Electron smoke/motion pass; cancelling the whitespace-only multiline snippet sends no terminal input.

### Task 5: Component Test Harness, Identity Defaults and Tunnel Updates

**Files:**
- Modify: `package.json`, `package-lock.json`, `vitest.config.ts`
- Create: `tests/setup.ts`
- Modify: `src/renderer/components/HostForm.tsx:7-20`
- Modify: `src/renderer/pages/Forwards.tsx:1-16`
- Test: `tests/host-form.test.tsx`, `tests/forwards.test.tsx`

**Interfaces:**
- Produces: jsdom browser API stubs for matchMedia and native dialog lifecycle, plus Testing Library component tests.
- Changes: `ForwardsPage.setForwards` accepts `Dispatch<SetStateAction<Forward[]>>`; creation and removal use functional updates.
- Produces: new-host identity selection applies the identity username only until the user edits the username; editing an existing host never overwrites its username.

- [x] **Step 1: Add the test environment and failing component tests**

Install `jsdom` and `@testing-library/react` as development dependencies. Configure the setup file and write tests proving an untouched new-host username changes to `deploy`, an explicit username remains unchanged, and two concurrently stopped forwards both stay removed regardless of response order.

- [x] **Step 2: Confirm component tests fail for the stated behavior**

Run: `npx vitest run tests/host-form.test.tsx tests/forwards.test.tsx`
Expected: identity selection leaves `root`; concurrent stop responses leave one stale forward row.

- [x] **Step 3: Implement minimal state fixes**

Track whether the new-host username has been edited. Use React functional state updates for both forward creation and removal; retain existing modal and notification APIs.

- [x] **Step 4: Verify component and full suites**

Run: `npx vitest run tests/host-form.test.tsx tests/forwards.test.tsx && npm test`
Expected: all component and existing tests pass.

### Task 6: Browser Persistence and SFTP Context Guards

**Files:**
- Modify: `src/renderer/api.ts:1-32`
- Modify: `src/renderer/pages/Files.tsx:9-24`
- Test: `tests/browser-api.test.ts`, `tests/files.test.tsx`

**Interfaces:**
- Produces: browser `saveSnippet` validates with `snippetSchema` before mutating or serializing preview state.
- Produces: upload completion refreshes only when its originating session ID and path are still current; directory responses also verify current session identity.

- [x] **Step 1: Write failing persistence and stale-upload tests**

Persist a valid preview host, attempt an over-limit snippet, reload the real browser adapter and verify the host survives subsequent valid saves. Render session A, defer upload completion, rerender with session B and a B-specific listing, then resolve A and assert B's files/path remain visible.

- [x] **Step 2: Confirm RED**

Run: `npx vitest run tests/browser-api.test.ts tests/files.test.tsx`
Expected: invalid preview persistence empties the reloaded workspace and A's completion replaces B's listing.

- [x] **Step 3: Validate storage and bind transfers to their origin**

Parse snippets before preview mutation. Track latest session/path context in FilesPage, increment request sequencing on context changes, and never refresh an upload's old path after the user switches context.

- [x] **Step 4: Verify GREEN and all tests**

Run: `npx vitest run tests/browser-api.test.ts tests/files.test.tsx && npm test`
Expected: all persistence, component and backend tests pass.

### Task 7: Integrated Verification and Documentation

**Files:**
- Modify: `README.md`
- Modify: `DESIGN.md` only if a user-facing migration guarantee needs clarification

- [x] **Step 1: Document the verified safety behavior**

Update SFTP/backup, migration, identity-default, multiline-command and concurrent-session notes without adding implementation jargon to visible product UI.

- [x] **Step 2: Run every release gate**

Run: `npm run typecheck && npm test && npm audit && npm run test:e2e && npm run pack && npm run test:packaged -- release/win-unpacked/Postern.exe && npm run dist:win`
Expected: all commands exit 0, no uncaught main/renderer errors occur, and the installer is regenerated with all fixes.

- [x] **Step 3: Obtain one independent whole-diff review**

Review both the fixes and their tests against this plan; fix every confirmed Critical or Important issue through a new RED→GREEN cycle before finalizing.
