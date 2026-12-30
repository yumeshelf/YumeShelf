# 04 — Extract ES3 Auto-Key Suite & Deduplicate `yume-library` `createVirtualFs`

## Epic
PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

## Status
planned

## Blocked by
- `None — can start immediately`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Separate the isolated Unity ES3 auto-key harness out of `save-editor.controller.test.ts` and extract the duplicated `createVirtualFs` helper inside `packages/yume-library/tests/helpers/` reusing the existing package helper directory.

- [ ] 1. **Extract Unity ES3 auto-key suite out of `save-editor.controller.test.ts`**:
  - **Files:**
    - **[MODIFY]** [save-editor.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[NEW]** [save-editor-es3-auto-key.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts)
  - Move `describe('Unity ES3 Auto-Key Resolution, Verify-Before-Commit & IPC Hardening', ...)` (currently lines 1260-2033) together with its local-only helpers (`encodeUnityString`, `buildSyntheticEs3Assets`, `createMemoryFsPromises`) into `save-editor-es3-auto-key.controller.test.ts`.
  - Keep a top-level `vi.mock('electron', ...)` inside `save-editor-es3-auto-key.controller.test.ts` (Vitest hoists `vi.mock` per module and cannot import hoisted factories from another module).
  - Keep the remaining IPC channel handler describes (`save-folder:open`, `save-editor:select-directory`, `save-editor:load-data`, `save-editor:write-data`, `save-editor:export-json`, before-quit abort, wrapped game `engineExePath`, outcome redaction) together in `save-editor.controller.test.ts`.
  - Preserve 100% of test cases and assertions with zero behavioral changes.
- [ ] 2. **Extract shared `createVirtualFs` helper inside `packages/yume-library/tests/helpers/`**:
  - **Files:**
    - **[NEW]** [virtual-fs.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/helpers/virtual-fs.ts)
    - **[MODIFY]** [actions-manual-game.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/actions-manual-game.test.ts)
    - **[MODIFY]** [loader.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/loader.test.ts)
  - Re-use the existing helper directory convention alongside [recording-logger.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/helpers/recording-logger.ts): import via `./helpers/virtual-fs.js` (matching `packages/yume-library/tsconfig.test.json` `NodeNext` resolution) and explicitly `import { vi } from 'vitest'` if the helper invokes `vi.fn` (since `packages/yume-library/vitest.config.ts` keeps `globals: false`).
  - Reconcile any minor option/method differences between `actions-manual-game.test.ts:13` and `loader.test.ts:50` without altering observable behavior or turning the helper into an opaque DSL (preserve clean typed `VirtualFsEntry` inputs and `ILibraryFileSystem` contract).
  - **Scope boundary:** Do NOT migrate [host-manual-game.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/host-manual-game.test.ts) across the package `rootDir` boundary, and leave `packages/yume-library/tests/game-runner.test.ts` and `library-store.test.ts` local because their fault-injection/probe APIs differ materially.

## Acceptance Criteria
- [ ] `src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts` contains the complete Unity ES3 auto-key suite and its `encodeUnityString`, `buildSyntheticEs3Assets`, and `createMemoryFsPromises` helpers with top-level `vi.mock('electron', ...)`; `save-editor.controller.test.ts` retains all other channel suites.
- [ ] Combined passing test count across `save-editor.controller.test.ts` and `save-editor-es3-auto-key.controller.test.ts` equals the pre-split `save-editor.controller.test.ts` count exactly (1-to-1 parity).
- [ ] `packages/yume-library/tests/helpers/virtual-fs.ts` is imported via `./helpers/virtual-fs.js` by both `actions-manual-game.test.ts` and `loader.test.ts` with zero duplicate `function createVirtualFs` definitions remaining in either file, and zero cross-package imports from `src/` into `packages/yume-library/tests/helpers/`.
- [ ] `pnpm --filter @yumeshelf/library typecheck`, `pnpm --filter @yumeshelf/library run test:run`, `npm run typecheck`, and `npm run test:vitest` on the split `save-editor` suites all pass.

## Verification Command
```bash
npm run typecheck && npm run test:vitest -- src/main/ipc/controllers/save-editor.controller.test.ts src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts && pnpm --filter @yumeshelf/library typecheck && pnpm --filter @yumeshelf/library run test:run
```
