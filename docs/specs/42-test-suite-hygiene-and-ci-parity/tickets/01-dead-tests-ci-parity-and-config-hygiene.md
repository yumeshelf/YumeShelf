# 01 — Dead-Test Subtraction, CI Parity & Config Hygiene

## Epic
PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

## Status
planned

## Blocked by
- `None — can start immediately`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Remove verified dead tests, double-execution shims, and stale configs while fixing CI/local runner parity and expanding `@yumeshelf/engine` export smoke checks.

- [ ] 1. **Delete 4 dead / tautological `tests/*.test.js` files**:
  - **Files:**
    - **[DELETE]** [inspect-save.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/inspect-save.test.js)
    - **[DELETE]** [save-editor-prototype.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/save-editor-prototype.test.js)
    - **[DELETE]** [quick-folder.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/quick-folder.test.js)
    - **[DELETE]** [shuffle-deck.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/shuffle-deck.test.js)
  - Verify before deletion that none import production code (`src/`, `dist/`, `packages/`): `inspect-save.test.js` (26 lines) and `save-editor-prototype.test.js` (41 lines) are standalone manual scripts lacking `node:test` and assertions with hardcoded local paths; `quick-folder.test.js` (265 lines) tests an inline copy for a deleted module; `shuffle-deck.test.js` (89 lines) tests an inline copy while real `getNextShuffledIndex` tests live in [mascot-domain.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/mascot/mascot-domain.test.ts).
  - Leave all remaining 25 `tests/*.test.js` files (and `tests/compare-lz-string.js`) untouched in this ticket (`game-annotations.test.js` is handled in Ticket `02`).
- [ ] 2. **Delete 3 double-execution cross-test-file shims in `@yumeshelf/engine`**:
  - **Files:**
    - **[DELETE]** [engine-rules-doujin.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/engine-rules-doujin.test.ts)
    - **[DELETE]** [engine-rules-if-web.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/engine-rules-if-web.test.ts)
    - **[DELETE]** [engine-rules-vn.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/engine-rules-vn.test.ts)
  - These 3 files only re-import `./engine-rules-doujin-rpg.test.ts`, `./engine-rules-interactive-fiction-web.test.ts`, and `./engine-rules-classic-vn.test.ts`, causing `node --experimental-strip-types --test tests/**/*.test.ts` to execute those 3 canonical suites twice.
  - Verify zero references to those 3 alias filenames remain anywhere in scripts, docs, or configs.
- [ ] 3. **Remove orphaned `packages/yume-engine/tests/tsconfig.json` and stale buildinfo**:
  - **Files:**
    - **[DELETE]** [tsconfig.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tsconfig.json)
    - **[DELETE]** [tsconfig.tsbuildinfo](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tsconfig.tsbuildinfo) *(delete from disk if untracked/present; remove from git only if tracked)*
  - `packages/yume-engine/package.json` `typecheck:tests` runs `tsc --noEmit -p tsconfig.test.json`, leaving `tests/tsconfig.json` unreferenced and missing `"rootDir": "./"`.
- [ ] 4. **Fix CI typecheck gaps, eliminate duplicate `@yumeshelf/library` CI run, and align `test:unit`**:
  - **Files:**
    - **[MODIFY]** [test.yml](file:///d:/Projects/YumeShelf-Org/YumeShelf/.github/workflows/test.yml)
    - **[MODIFY]** [package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/package.json)
  - In `.github/workflows/test.yml`:
    - Add `Typecheck Translator Package` (`pnpm --filter @yumeshelf/translator typecheck`) between `Build Translator Package` and `Run Translator Unit Tests`.
    - Add `Typecheck Addons Package` (`pnpm --filter @yumeshelf/addons typecheck`) between `Build Addons Package` and `Run Addons Unit Tests`.
    - Replace `pnpm run test:unit` at the `Run Main Process Unit Tests` step with `pnpm run test:vitest && pnpm run test:node` (or a dedicated script like `test:app`) so `@yumeshelf/library` `build`, `test:run`, and `test:smoke` are not executed a second time per OS matrix entry.
  - In `package.json`:
    - Designate `test:unit` explicitly as a **post-build** test runner requiring `packages/*/dist/` and `dist/main/` to be up to date (`npm run test` remains the full `npm run build:main && npm run test:unit` entrypoint).
    - Update `test:unit` (or add a clean `test:packages:run` helper script) so running `npm run test:unit` locally executes `test:vitest`, all 6 packages' `test:run`, `pnpm --filter @yumeshelf/library run test:smoke` (preserving packaged-artifact smoke parity since `packages/yume-library/vitest.config.ts` excludes `tests/exports-smoke.test.ts` from `test:run`), and `test:node` without redundantly rebuilding `@yumeshelf/library`. Preserve existing individual `test:engine`, `test:translator`, `test:addons`, `test:playtime`, `test:i18n`, `test:library`, `test:vitest`, and `test:node` scripts.
- [ ] 5. **Fix dormant `vitest.config.ts` `main`/`preload` test dead zone**:
  - **Files:** **[MODIFY]** [vitest.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts)
  - Add `'src/main.{test,spec}.{ts,tsx}'` and `'src/preload.{test,spec}.{ts,tsx}'` to the `main` project `include` list so they match the `renderer` project `exclude` list instead of silently dropping out of both projects if created later.
- [ ] 6. **Expand `@yumeshelf/engine` `exports-smoke.test.ts` to cover declared subpaths**:
  - **Files:** **[MODIFY]** [exports-smoke.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts)
  - Keep existing `.` (`dist/index.js` / `dist/index.cjs`) assertions and add dual ESM/CJS runtime checks for `./save-patch` (`dist/save-patch.js` and `dist/save-patch.cjs` matching `packages/yume-engine/package.json` `exports["./save-patch"]`) and verify `./types` compiles cleanly via `import type` assertions (and `dist/types.js` / `dist/types.cjs` existence per `exports["./types"]`).

## Acceptance Criteria
- [ ] `tests/inspect-save.test.js`, `tests/save-editor-prototype.test.js`, `tests/quick-folder.test.js`, and `tests/shuffle-deck.test.js` no longer exist; `tests/` still contains the other 26 `.test.js` files if executed before Ticket `02` (or 25 `.test.js` files if Ticket `02` has already deleted `tests/game-annotations.test.js`) plus `compare-lz-string.js`.
- [ ] `engine-rules-doujin.test.ts`, `engine-rules-if-web.test.ts`, and `engine-rules-vn.test.ts` no longer exist, while all tests in `engine-rules-doujin-rpg.test.ts`, `engine-rules-interactive-fiction-web.test.ts`, and `engine-rules-classic-vn.test.ts` execute exactly once under `@yumeshelf/engine` `test:run`.
- [ ] `packages/yume-engine/tests/tsconfig.json` and `packages/yume-engine/tests/tsconfig.tsbuildinfo` are removed, and `pnpm --filter @yumeshelf/engine typecheck:tests` passes.
- [ ] `.github/workflows/test.yml` runs `typecheck` for `@yumeshelf/translator` and `@yumeshelf/addons`, and runs `@yumeshelf/library` `build`, `test:run`, and `test:smoke` once (not twice) per matrix OS.
- [ ] `package.json` `test:unit` is a post-build runner executing root Vitest, all 6 packages' `test:run`, `pnpm --filter @yumeshelf/library run test:smoke`, and `test:node` without redundantly rebuilding `@yumeshelf/library` (with `npm run test` invoking `npm run build:main && npm run test:unit`), and `vitest.config.ts` routes `src/main.{test,spec}.{ts,tsx}` and `src/preload.{test,spec}.{ts,tsx}` to the `main` project.
- [ ] `packages/yume-engine/tests/exports-smoke.test.ts` verifies `.`, `./save-patch`, and `./types` against compiled `dist/` ESM and CJS outputs and passes.
- [ ] Execute automated verification command below and reconcile exact before/after test counts (confirming `@yumeshelf/engine` test delta equals only the 3 removed duplicate-run shims plus new `exports-smoke` cases, and `test:node` drops 4 files total: the 6 explicit `node:test` cases from `quick-folder.test.js` and `shuffle-deck.test.js` plus the 2 zero-assertion file-level entries `inspect-save.test.js` and `save-editor-prototype.test.js`).

## Verification Command
```bash
npm run build:main && pnpm --filter @yumeshelf/translator typecheck && pnpm --filter @yumeshelf/addons typecheck && pnpm --filter @yumeshelf/engine typecheck:tests && npm run typecheck && npm run test:unit
```
