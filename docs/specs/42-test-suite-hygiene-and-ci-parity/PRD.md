# PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `REVIEWED`
- **Reviewed-At-Commit:** `ca83d16aa95029a5e2a9889abda7f516489c88c1`

## Intent
Keep YumeShelf's automated test suite maintainable, reliable, low-churn during future feature and refactor work, and trustworthy as a behavioral contract net without losing existing unique observable behavioral verification coverage.

## Hard Constraints
- Zero unrequested changes to observable production behavior or runtime code.
- Preserve 100% of unique observable behavioral assertions across all test suites (removals allowed only for verified dead/tautological scripts, cross-test-file double-execution shims, verified redundant duplicates, or explicitly authorized `INTENTIONALLY_CHANGED` deltas below).
- Keep standalone package isolation intact: do NOT place test helpers in `src/main/`, `src/shared/`, or `packages/*/src/` (avoiding `dist/` leakage, `scripts/verify-packaged-dependencies.js` failures, SonarCloud production metric pollution, and `packages/yume-addons/AGENTS.md` zero-runtime-dep validator constraints).
- Do NOT cross-import helper files between root `src/` and `packages/*/tests/` (breaks `rootDir` / `TS6059`, ESM vs CJS, and Node `--experimental-strip-types` extension rules).
- Keep all repository CI checks and workspace package test runners green.
- Keep `packages/yume-{addons,engine,i18n,playtime,translator}/tests/*.test.ts` flat (do NOT nest into subdirectories) to stay compatible with unquoted `tests/**/*.test.ts` globs.

## Problem Framing
Initial intuition pointed toward extracting 8 repeated test helper names (`createMemoryStorage`, `createMockElectronAPI`, `makeGame`, `makeErrno`, `makeManifest`, `createMemoryFs`, `createVirtualFs`, etc.), splitting the 5 largest test files, auditing 4 "spy-heavy" files, and migrating/deleting `tests/*.test.js`. Parallel disk inspection falsified most of that broad framing and surfaced higher-leverage root defects:

1. **Broken CI/local runner parity and silent dead tests:**
   - 4 `tests/*.test.js` files (`421` lines) import zero production code (`inspect-save.test.js` and `save-editor-prototype.test.js` lack `node:test` and assertions and exit 0 on hardcoded local paths; `quick-folder.test.js` and `shuffle-deck.test.js` test inline copy-pasted functions).
   - 3 `@yumeshelf/engine` files (`engine-rules-doujin.test.ts`, `engine-rules-if-web.test.ts`, `engine-rules-vn.test.ts`) are cross-test-file alias shims that execute their canonical suites twice.
   - `.github/workflows/test.yml` runs `@yumeshelf/library` Vitest and smoke tests twice per OS matrix entry (once explicitly at lines 104–108, again via `pnpm run test:unit` calling `test:library` which also re-runs `build` and `test:smoke`).
   - `.github/workflows/test.yml` skips `typecheck` for `@yumeshelf/translator` and `@yumeshelf/addons` even though both define `"typecheck"` checking `tsconfig.test.json`.
   - `package.json` `test:unit` omits `engine`, `translator`, `addons`, `playtime`, and `i18n`.
   - `packages/yume-engine/tests/tsconfig.json` is an unreferenced duplicate config leaving a stale `tsconfig.tsbuildinfo`, `packages/yume-engine/tests/exports-smoke.test.ts` covers `.` only (omitting `./types` and `./save-patch`), and `vitest.config.ts` excludes `src/main.{test,spec}.{ts,tsx}` and `src/preload.{test,spec}.{ts,tsx}` from `renderer` without including them in `main`.
2. **Real contract drift masked by unchecked `ElectronAPI` mock casts:**
   - `src/renderer/entrypoint-cutover.test.tsx` defines 4 phantom methods absent from `src/shared/types/ipc.d.ts` (`getLibraryConfig`, `onGameStarted`, `onPlaytimeUpdated`, `onLibraryUpdated`), and 7 renderer test files return stale or incomplete `getLanguageState` payloads masked by `as unknown as ElectronAPI` (or untyped window casts): `entrypoint-cutover.test.tsx`, `UpdatesReviewModal.test.tsx`, `useLibraryActions.test.ts`, `path-dnd.test.tsx`, `save-editor-integration.test.tsx` (which passes a non-existent `strings` property on `LanguagePackMeta` instead of `locales`), `WelcomeScreen.test.tsx`, and `SearchBar.test.tsx`.
   - `clearSaveEs3Password` has a single non-test renderer caller (`src/renderer/save-editor/components/SaveEditorContent.tsx:621-622`), yet was copy-pasted into 12 unrelated renderer test files.
   - `tests/game-annotations.test.js` is the sole `tests/*.test.js` importing a `.ts` file directly without `--experimental-strip-types`, overlapping `src/renderer/game-annotations.test.ts` while holding 6 uncovered edge cases.
3. **Disjoint god-test accretion and machine-local silent skips:**
   - 3 large files genuinely mix unrelated contracts or isolated harnesses (`json-schema-dialects.test.ts`, `headless-save-codecs.test.ts`, `save-editor.controller.test.ts`), while `manifest-parser.test.ts` and `addon-host-service.test.ts` are single-contract/single-harness suites where splitting adds helper churn without lowering edit cost.
   - `headless-save-codecs.test.ts` contains 4 tests pointing at hardcoded local Windows paths (`C:\Users\sayus\...`, `D:\Games\H Games\Sukidara...`, `D:\Games\H Games\ElectricSheep...`) that silently pass by returning early on CI.
   - Only `createVirtualFs` inside `packages/yume-library/tests/` (`actions-manual-game.test.ts`, `loader.test.ts`) is a genuine same-package heavy fake worth extracting into the existing `packages/yume-library/tests/helpers/` directory; the remaining repeated names (`makeErrno`, `makeGame`, `createMemoryStorage`, `createMockElectronAPI`) are either tiny DAMP local stubs, incompatible shapes, or name collisions across distinct DTOs.
4. **Why `tests/*.test.js` must NOT be wholesale deleted:**
   - 25 of 30 files hold unique coverage: 5 `scripts/*.js`/packaging tests, 14 compiled CJS `dist/main/**` artifact tests, and 6 `@yumeshelf/*` CJS `dist/*.cjs` contract tests (`vitest.config.ts` aliases straight to `packages/*/src/*.ts`, bypassing `dist/`).

## Solution
Execute a narrow, subtraction-first test-suite hygiene epic (`!NC`, zero production edits) split into 4 dependency-ordered tickets:
1. **Ticket `01` — Dead-Test Subtraction, CI Parity & Config Hygiene:** Delete the 4 dead `tests/*.test.js` files, 3 `@yumeshelf/engine` double-run alias shims, and orphaned `packages/yume-engine/tests/tsconfig.json` (+ stale `.tsbuildinfo`); eliminate duplicate `@yumeshelf/library` CI execution and missing `translator`/`addons` CI typechecks; fix `package.json` `test:unit` / CI split so local post-build runs cover all packages and `@yumeshelf/library` `test:smoke` without redundant rebuilds; route `src/main.{test,spec}` and `src/preload.{test,spec}` into `vitest.config.ts` `main`; expand `packages/yume-engine/tests/exports-smoke.test.ts` to cover `./types` and `./save-patch`.
2. **Ticket `02` — Port `game-annotations.test.js` Parity & Fix Drifted `ElectronAPI` Mocks:** Port the 6 uncovered `annotateGamesForDisplay` cases into `src/renderer/game-annotations.test.ts` and delete `tests/game-annotations.test.js`; fix phantom methods in `entrypoint-cutover.test.tsx` and update all 7 stale/incomplete `LanguageState` mocks (`entrypoint-cutover.test.tsx`, `UpdatesReviewModal.test.tsx`, `useLibraryActions.test.ts`, `path-dnd.test.tsx`, `save-editor-integration.test.tsx`, `WelcomeScreen.test.tsx`, `SearchBar.test.tsx`) to satisfy canonical `LanguageState` / `LanguagePackMeta` imported from `src/shared/types/ipc`; remove unused copy-pasted `clearSaveEs3Password` stubs from the 12 unrelated renderer test files while keeping per-file minimal stubs (no Hub mock).
3. **Ticket `03` — Decompose Disjoint `@yumeshelf/engine` Test Suites & Clean Machine-Local Save Tests:** Split Fungus suites out of `json-schema-dialects.test.ts` (moving ESM/CJS export smoke assertions into `exports-smoke.test.ts`), split `StalenessTracker`, `renpy-pickle`, and `tinc-double-aes-json` out of `headless-save-codecs.test.ts` into flat `tests/*.test.ts` siblings, and remove hardcoded local-Windows silent-skip tests while adding a mandatory deterministic synthetic multi-frame `renpy-pickle` mutation round-trip test (and confirming synthetic coverage for `tinc-double-aes-json` and `renpy-pickle` early-exit/large log paths).
4. **Ticket `04` — Extract ES3 Auto-Key Suite & Deduplicate `yume-library` `createVirtualFs`:** Peel the isolated Unity ES3 auto-key / `createMemoryFsPromises` block out of `src/main/ipc/controllers/save-editor.controller.test.ts` into a sibling controller test file (preserving `vi.mock('electron', ...)` hoisting and copying `unwrapForSaveEditorLegacy` / `createIpcHarness` locally with zero non-`.test.ts` helper files under `src/main/`), and extract `createVirtualFs` into `packages/yume-library/tests/helpers/virtual-fs.ts` for `actions-manual-game.test.ts` and `loader.test.ts`.

## User Stories
1. As a maintainer adding features or refactors, I want CI and local `test:unit` to run every package test suite and test typecheck exactly once without redundant rebuilds or ghost-green scripts, so that test output stays trustworthy and fast.
2. As a maintainer editing renderer components or IPC contracts, I want renderer test mocks to match real `ElectronAPI` and `LanguageState` shapes without copy-pasted unrelated methods, so that mock drift surfaces instead of hiding silently behind casts.
3. As a maintainer editing save codecs, JSON schema dialects, or ES3 auto-key resolution, I want disjoint test suites and shared `yume-library` virtual-FS harnesses cleanly separated, so that changing one contract touches only its scoped test file.

## Implementation Decisions
- **Test-only scope:** Zero modifications to `src/main/**/*.ts`, `src/renderer/**/*.tsx`, `src/shared/**/*`, or `packages/*/src/**/*` (excluding test files).
- **CI vs local script decomposition (Ticket `01`):** Split root verification cleanly so `.github/workflows/test.yml` invokes each package `build` + `typecheck` (or `typecheck:tests`) + `test:run` (+ `library` `test:smoke`) exactly once, followed by `pnpm run typecheck`, `pnpm run compile:main`, `pnpm run test:vitest`, and `pnpm run test:node`. Designate `pnpm run test:unit` / `npm run test:unit` explicitly as a **post-build** test runner requiring `packages/*/dist/` and `dist/main/` to be up to date (with `npm run test` remaining the full `npm run build:main && npm run test:unit` entrypoint); `test:unit` executes root Vitest (`test:vitest`), all 6 packages' `test:run`, `pnpm --filter @yumeshelf/library run test:smoke` (preserving packaged-artifact smoke parity since `packages/yume-library/vitest.config.ts` excludes `tests/exports-smoke.test.ts` from `test:run`), and `test:node` without redundantly calling `pnpm --filter @yumeshelf/library test` (which rebuilds).
- **No cross-boundary test helper package:** `packages/yume-library/tests/helpers/virtual-fs.ts` uses `.js` relative imports matching `packages/yume-library/tests/helpers/recording-logger.ts` (`../../src/vfs.js`), explicitly imports `vi` from `'vitest'` (`packages/yume-library/vitest.config.ts` has `globals: false`), and preserves the Vitest mock intersection type on `fs`. Leave `src/main/library-state/host-manual-game.test.ts` local.
- **Keep flat `packages/*/tests/*.test.ts` layout:** All new split test files in `packages/yume-engine/tests/` stay flat under `tests/`.
- **Preserve `vi.mock` hoisting & zero `src/main/` test helpers:** Any sibling file split from `save-editor.controller.test.ts` retains its own top-level `vi.mock('electron', ...)` and copies `unwrapForSaveEditorLegacy` and `createIpcHarness` locally inside the `.test.ts` file (never creating non-`.test.ts` helpers under `src/main/`, which `tsconfig.main.json` would compile into `dist/main/`).
- **Keep `tests/*.test.js` compiled CJS contract net intact:** Retain all 5 `scripts/*.js` tests, 14 `dist/main/**` tests, and 6 `@yumeshelf/*` CJS contract tests untouched in `tests/`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, production contracts, and `initial intended UXUI` remain **PRESERVE**; only test-level deltas explicitly listed below apply.
- **`INTENTIONALLY_CHANGED`:** Delete 4 dead/tautological files in `tests/` (`inspect-save.test.js`, `save-editor-prototype.test.js`, `quick-folder.test.js`, `shuffle-deck.test.js`) containing zero production imports or assertions.
- **`INTENTIONALLY_CHANGED`:** Delete 3 double-execution alias shims in `packages/yume-engine/tests/` (`engine-rules-doujin.test.ts`, `engine-rules-if-web.test.ts`, `engine-rules-vn.test.ts`); canonical suites remain intact.
- **`INTENTIONALLY_CHANGED`:** Remove 4 machine-local hardcoded-path silent-skip tests in `packages/yume-engine/tests/headless-save-codecs.test.ts` (`C:\Users\sayus\AppData\LocalLow\314g-on\Chrono Ecstasy\...`, `D:\Games\H Games\Sukidara-v1.70-pc\...`, `D:\Games\H Games\ElectricSheep-0.8.10-pc\...`) that return early on CI and any machine lacking those games; keep synthetic round-trip coverage for `tinc-double-aes-json` and `renpy-pickle` intact and add a mandatory deterministic synthetic multi-frame `renpy-pickle` mutation round-trip test.
- **`INTENTIONALLY_CHANGED`:** Fix phantom `ElectronAPI` mock definitions in `src/renderer/entrypoint-cutover.test.tsx` and stale/incomplete `LanguageState` payloads across all 7 affected renderer test files (`entrypoint-cutover.test.tsx`, `UpdatesReviewModal.test.tsx`, `useLibraryActions.test.ts`, `path-dnd.test.tsx`, `save-editor-integration.test.tsx`, `WelcomeScreen.test.tsx`, `SearchBar.test.tsx`) to match `src/shared/types/ipc.d.ts`, and remove unused `clearSaveEs3Password` stubs from the 12 renderer test files that never invoke it.

## Testing Decisions
- Every ticket verifies green execution of its affected runner(s) plus before/after test-count reconciliation explaining every exact delta (deleted shims, deleted dead/local-skip tests, ported cases, added synthetic tests).
- Pure test-file splits in Tickets `03` and `04` must preserve exact assertion counts and passing test counts across each split file pair (minus only the 4 explicitly removed machine-local silent-skip tests in Ticket `03`, plus the mandatory synthetic multi-frame `renpy-pickle` mutation round-trip test).
- Ticket `01` must keep `packages/yume-engine/tests/exports-smoke.test.ts` verifying compiled `dist/` ESM and CJS outputs directly (not source aliases).
- Full CI-parity checks in Ticket `01` run `npm run build:main` first so `packages/*/dist/` and `dist/main/` are fresh, then execute `typecheck` for `@yumeshelf/translator` and `@yumeshelf/addons`, `typecheck:tests` for `@yumeshelf/engine`, root `typecheck`, and `test:unit`, while verifying `.github/workflows/test.yml` executes zero duplicate `@yumeshelf/library` runs.

## Out of Scope
- Splitting `packages/yume-addons/tests/manifest-parser.test.ts` or `src/main/addons/addon-host-service.test.ts` (single-contract/single-harness suites; revisit only via `$S -> B$` on future feature additions).
- Rewriting `src/main/core/http-download.test.ts`, `src/renderer/components/modals/SettingsModal.test.tsx`, `src/main/window/app-lifecycle.test.ts`, or `src/main/window/main-window.test.ts` (flagged spy-heavy count came from `vi.fn()` DI adapters, not excessive `vi.spyOn`).
- Extracting tiny 2-15 line local DAMP helpers (`makeErrno`, `makeGame`, `createMemoryStorage`/`createMockStorage`, `buildZipBuffer`, cross-DTO `makeManifest`) or creating a monolithic 137-member shared `createMockElectronAPI`.
- Upstream architectural reset (separate horizon work if ever prioritized): folding `@yumeshelf/library` into root `vitest.config.ts` `projects` with a shared alias source, decoupling package unit tests from `../dist/`, splitting `manifest-parser.ts` / `save-codecs/index.ts` / `schema/index.ts`, narrowing the 108-method `ElectronAPI` interface to domain ports, relocating `packages/yume-engine/src/process/mock-process-runner.ts` (semver check), expanding `sonar-project.properties` to `packages/`, or porting the 14 `dist/main` + 6 `@yumeshelf/*` `tests/*.test.js` files to Vitest.
- Unifying the 21 bespoke `IFileSystem` / `fs.promises` interfaces across packages and `src/main/`.

## Tickets
Critical path: `01 -> 03`; parallel independent tickets: `02`, `04`.

- `01` — Dead-Test Subtraction, CI Parity & Config Hygiene (`tickets/01-dead-tests-ci-parity-and-config-hygiene.md`)
- `02` — Port `game-annotations.test.js` Parity & Fix Drifted `ElectronAPI` Mocks (`tickets/02-port-game-annotations-and-fix-electron-api-mocks.md`)
- `03` — Decompose Disjoint `@yumeshelf/engine` Test Suites & Clean Machine-Local Save Tests (`tickets/03-decompose-engine-suites-and-clean-local-skips.md`)
- `04` — Extract ES3 Auto-Key Suite & Deduplicate `yume-library` `createVirtualFs` (`tickets/04-extract-es3-tests-and-library-virtual-fs.md`)
