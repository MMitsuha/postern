# Postern Release Packaging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Produce a smaller, auditable, license-complete desktop package whose packed executable passes the same real SSH workflows as the development build.

**Architecture:** Keep runtime SSH and validation dependencies in production packaging, while bundling renderer-only React, xterm, icon and font assets into `out/renderer`. Generate third-party notices from the exact installed packages during every production build, include them as Electron resources, and verify the packed Windows application with Playwright.

**Tech Stack:** Electron 45, electron-builder 26, electron-vite 6, React 19, Node.js 24, npm overrides, Playwright, GitHub Actions.

**Spec:** `DESIGN.md`, `README.md`, `package.json`, `.github/workflows/build.yml`

## Global Constraints

- Preserve every existing uncommitted renderer, documentation and smoke-test change.
- Do not add accounts, cloud upload UI, automatic updates, simulated SSH behavior or remote network calls to application runtime.
- Do not commit or push unless the user explicitly asks.
- Windows verification is authoritative on this machine; macOS/Linux signing and installation remain explicitly unverified.
- The packaged application must still pass `scripts/smoke.mjs` and `scripts/motion.mjs`.

## Review Focus

- A renderer-only package accidentally left in production dependencies inflates installers; test that packed `app.asar` is below 10 MB and the packed executable still passes real SSH/SFTP/backup checks.
- A renderer-only package removed without retaining its license creates a redistribution compliance defect; test that notices exist in packaged resources and name every bundled package.
- An npm override applied to all `minimatch` versions can break older consumers; constrain overrides to affected modern dependency branches and run all three platform build configurations in CI.
- Build-only tests can miss packaging failures; run smoke and motion scripts with `POSTERN_EXECUTABLE` pointing to the packed executable.
- Generated notices can silently become stale; generate them on every `build`, `pack` and `dist` invocation rather than relying on manually refreshed files.

---

### Task 1: Remove Affected Build-Chain Vulnerabilities

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Produces: npm overrides affecting only vulnerable `minimatch@>=7 <11.0.1` branches used by `app-builder-lib` and `@electron/universal`.

- [x] **Step 1: Record the failing dependency gate**

Run: `npm audit --json`
Expected: exit code 1 with 6 moderate findings, all rooted in affected `minimatch` branches; runtime-only audit remains 0.

- [x] **Step 2: Add narrowly scoped npm overrides**

Override `app-builder-lib` → `minimatch` and `@electron/universal` → `minimatch` to `11.0.1`; do not force legacy `minimatch` 3.x/5.x consumers onto a new major version. Refresh the lockfile with `npm install`.

- [x] **Step 3: Verify the dependency fix**

Run: `npm audit --json` and `npm ls minimatch`.
Expected: exit code 0, zero findings; affected branches resolve to 11.0.1 while unrelated legacy ranges retain compatible versions.

### Task 2: Shrink the Package and Generate Complete Notices

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `scripts/sync-licenses.mjs`
- Create: `LICENSE`

**Interfaces:**
- Produces: `npm run build` writes `.cache/postern-licenses/THIRD_PARTY_NOTICES.txt` plus individual license texts.
- Produces: electron-builder copies `.cache/postern-licenses` to `resources/licenses`.
- Consumes: renderer-only packages moved to `devDependencies`; `ssh2` and `zod` remain runtime dependencies.

- [x] **Step 1: Add a failing package-size and notice check**

Run the existing `npm run pack`, then inspect `release/win-unpacked/resources/app.asar` and `release/win-unpacked/resources/licenses`.
Expected before implementation: `app.asar` is approximately 53 MB and the generated licenses directory is absent.

- [x] **Step 2: Reclassify only bundled renderer dependencies**

Move `@fontsource/cormorant-garamond`, `@fontsource/ibm-plex-mono`, `@fontsource/lora`, all three `@xterm/*` packages, `lucide-react`, `react`, and `react-dom` to `devDependencies`. Keep `ssh2` and `zod` in `dependencies` because the main process loads them at runtime.

- [x] **Step 3: Generate notices during each build**

Implement `scripts/sync-licenses.mjs` to read package versions and license texts from the exact installed renderer dependency graph: the three font packages, three xterm packages, Lucide, React, React DOM and Scheduler. Include Postern's MIT `LICENSE`; fail loudly if any required notice is missing. Invoke it at the end of `npm run build` and configure it as an electron-builder `extraResources` entry.

- [x] **Step 4: Verify size, notices and behavior**

Run: `npm install && npm run pack`.
Expected: packed `app.asar` is below 10 MB; `resources/licenses/THIRD_PARTY_NOTICES.txt` contains all ten bundled third-party package names and versions; the build exits 0.

Run: `POSTERN_EXECUTABLE=release/win-unpacked/Postern.exe node scripts/smoke.mjs` and the same environment with `scripts/motion.mjs`.
Expected: all real SSH, identity, SFTP, backup, restart, navigation and motion checks pass.

### Task 3: Make Release Verification Reproducible

**Files:**
- Modify: `package.json`
- Modify: `.github/workflows/build.yml`
- Modify: `README.md`
- Create: `scripts/test-packaged.mjs`

**Interfaces:**
- Produces: `node scripts/test-packaged.mjs <path-to-Postern-executable>` runs both desktop regression scripts without changing the user's workspace or clipboard.
- Consumes: existing `POSTERN_EXECUTABLE` support in smoke and motion scripts.

- [x] **Step 1: Add the cross-platform packaged-test runner**

Use `spawn` with inherited stdio and a copied environment, set `POSTERN_EXECUTABLE` to the resolved argument, and run `scripts/smoke.mjs` followed by `scripts/motion.mjs`. Reject a missing argument or executable before launching either script. Add `npm run test:packaged -- <executable>`.

- [x] **Step 2: Exercise the actual desktop app in CI**

Keep unit tests and three-platform packaging. On Windows, run the full Electron end-to-end suite and a dependency audit; on every platform, verify notices are generated before electron-builder runs. Pin no signing behavior and keep `CSC_IDENTITY_AUTO_DISCOVERY=false`.

- [x] **Step 3: Document the verified release procedure and limits**

Update README with packed-executable testing, notice generation, reduced package contents, zero audit findings and the existing explicit limits: no production signing certificates or automatic updates, and macOS/Linux require native verification.

- [x] **Step 4: Run final release gates**

Run: `npm run typecheck`, `npm test`, `npm audit`, `npm run test:e2e`, `npm run pack`, packaged smoke/motion tests, and `npm run dist:win`.
Expected: every command exits 0; the Windows NSIS installer is produced under `release/`, notices are present, and no renderer exceptions are reported.
