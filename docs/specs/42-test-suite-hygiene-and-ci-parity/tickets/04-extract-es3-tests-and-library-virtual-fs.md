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

- [x] 1. **Extract Unity ES3 auto-key suite out of `save-editor.controller.test.ts`**:
  - **Files:**
    - **[MODIFY]** [save-editor.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[NEW]** [save-editor-es3-auto-key.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts)
  - Move `describe('Unity ES3 Auto-Key Resolution, Verify-Before-Commit & IPC Hardening', ...)` (currently lines 1260–2033) together with its local-only helpers (`encodeUnityString`, `buildSyntheticEs3Assets`, `createMemoryFsPromises`) into `save-editor-es3-auto-key.controller.test.ts`.
  - Copy `unwrapForSaveEditorLegacy` (lines 19–37) and `createIpcHarness` (lines 44–202) locally into `save-editor-es3-auto-key.controller.test.ts` together with their required top-level imports (`pathToFileURL`, `IpcDomainError`, `type IpcWireResponse`, `createIpcRegistrar`, `SaveEditorIpcController`, `createSaveEditorService`, etc.), adding **zero** non-`.test.ts` helper files under `src/main/`, `src/shared/`, or `packages/*/src/` (avoiding `tsconfig.main.json` `dist/main/` compilation leakage and upholding `PRD.md` §Hard Constraints).
  - Keep a top-level `vi.mock('electron', ...)` inside `save-editor-es3-auto-key.controller.test.ts` (Vitest hoists `vi.mock` per module and cannot import hoisted factories from another module).
  - Keep the remaining IPC channel handler describes (`save-folder:open`, `save-editor:select-directory`, `save-editor:load-data`, `save-editor:write-data`, `save-editor:export-json`, before-quit abort, wrapped game `engineExePath`, outcome redaction) together in `save-editor.controller.test.ts`.
  - Preserve 100% of test cases and assertions with zero behavioral changes.
- [x] 2. **Extract shared `createVirtualFs` helper inside `packages/yume-library/tests/helpers/`**:
  - **Files:**
    - **[NEW]** [virtual-fs.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/helpers/virtual-fs.ts)
    - **[MODIFY]** [actions-manual-game.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/actions-manual-game.test.ts)
    - **[MODIFY]** [loader.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/loader.test.ts)
  - Re-use the existing helper directory convention alongside [recording-logger.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/helpers/recording-logger.ts): import in test files via `./helpers/virtual-fs.js` (matching `packages/yume-library/tsconfig.test.json` `NodeNext` resolution), and inside `virtual-fs.ts` pin explicit imports (`packages/yume-library/vitest.config.ts` keeps `globals: false` and `recording-logger.ts:1` imports types via `../../src/...js`):
    ```ts
    import { vi } from 'vitest';
    import type { ILibraryFileSystem, LibraryDirEntry, LibraryFileStat } from '../../src/vfs.js';
    ```
  - Reconcile the concrete behavioral differences between `actions-manual-game.test.ts:13-88` and `loader.test.ts:50-145` into a clean canonical superset without altering observable behavior or turning the helper into an opaque DSL (preserve clean typed `VirtualFsEntry` inputs and `ILibraryFileSystem` contract):
    - `readFile`: return `encoding ? content : Buffer.from(content)` so both string-encoding and `Buffer` callers pass cleanly.
    - `readdir`: support optional `opts?: { withFileTypes?: boolean }` returning `readonly (string | LibraryDirEntry)[]`, stripping leading slashes when `prefix` is empty so both relative keys (`'games/a.exe'`) and POSIX absolute keys (`'/games/a.exe'`) resolve cleanly on `dir = '/'` or `dir = ''` (matching `stat('/').isDirectory() === true` and `exists('/') === true`) without emitting `''`, and tracking `dirFlags` in a `Map<string, boolean>` so `isDir` is independent of map insertion order:
      ```ts
      const ndir = norm(dir);
      const prefix = ndir ? `${ndir}/` : '';
      const dirFlags = new Map<string, boolean>();

      for (const [k, v] of normalizedMap.entries()) {
        if (k.startsWith(prefix) && k !== ndir) {
          const rest = prefix ? k.slice(prefix.length) : k.replace(/^\/+/, '');
          const seg = rest.split('/')[0];
          if (seg) {
            const isDir = rest.includes('/') || Boolean(v.isDir);
            dirFlags.set(seg, (dirFlags.get(seg) ?? false) || isDir);
          }
        }
      }

      if (opts?.withFileTypes) {
        return Array.from(dirFlags.entries()).map(([name, isDir]): LibraryDirEntry => ({
          name,
          isFile: () => !isDir,
          isDirectory: () => isDir,
        }));
      }
      return Array.from(dirFlags.keys());
      ```
    - `exists`: include on `fs` alongside `stat`, `readdir`, `readFile`, and `writeFile`, and confirm that unconditionally attaching `exists` on `fs` does not alter `actions-manual-game.test.ts` branch coverage or assertions (in particular `expect(vfs.stat).not.toHaveBeenCalled()`).
    - Timestamp fallback: use nullish coalescing (`?? 1000`) rather than `|| 1000` so `mtimeMs: 0` is preserved accurately.
    - Return type & shape: preserve Vitest mock methods directly on `fs` via intersection typing (since `packages/yume-library/src/vfs.ts:33,42-49` defines `writeFile` as required and `stat?`, `readdir?`, `readFile?`, `exists?` as optional, retaining the `readFile` overload cast) and return `{ fs, stat, readdir, readFile, exists, writeFile, normalizedMap }` so `actions-manual-game.test.ts` callers can still mutate `vfs.normalizedMap.set(...)` and assert `expect(vfs.stat).not.toHaveBeenCalled()`, while `loader.test.ts` destructures `{ fs }`:
      ```ts
      const fs: ILibraryFileSystem & {
        stat: typeof stat;
        readdir: typeof readdir;
        readFile: typeof readFile;
        exists: typeof exists;
        writeFile: typeof writeFile;
      } = {
        writeFile,
        stat,
        readdir,
        readFile: readFile as unknown as ILibraryFileSystem['readFile'] & typeof readFile,
        exists,
      };
      return { fs, stat, readdir, readFile, exists, writeFile, normalizedMap };
      ```
  - **Scope boundary:** Do NOT migrate [host-manual-game.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/host-manual-game.test.ts) across the package `rootDir` boundary, and leave `packages/yume-library/tests/game-runner.test.ts` and `library-store.test.ts` local because their fault-injection/probe APIs differ materially.

## Acceptance Criteria
- [x] `src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts` contains the complete Unity ES3 auto-key suite together with local `unwrapForSaveEditorLegacy`, `createIpcHarness`, `encodeUnityString`, `buildSyntheticEs3Assets`, and `createMemoryFsPromises` helpers and top-level `vi.mock('electron', ...)` (with zero non-`.test.ts` helper files added under `src/main/`); `save-editor.controller.test.ts` retains all other channel suites.
- [x] Combined passing test count across `save-editor.controller.test.ts` and `save-editor-es3-auto-key.controller.test.ts` equals the pre-split `save-editor.controller.test.ts` count exactly (1-to-1 parity).
- [x] `packages/yume-library/tests/helpers/virtual-fs.ts` is imported via `./helpers/virtual-fs.js` by both `actions-manual-game.test.ts` and `loader.test.ts` with zero duplicate `function createVirtualFs` definitions remaining in either file, zero cross-package imports from `src/` into `packages/yume-library/tests/helpers/`, root-entry parity preserved (`readdir('/')` and `readdir('')` over `{ '/games/a.exe': {} }` both return `['games']`, matching `stat('/').isDirectory() === true` and `exists('/') === true`), and strict typing preserved for direct `fs.readdir` (`mockImplementation` / `getMockImplementation` / `mockRejectedValueOnce`) and `fs.stat` (`getMockImplementation` / `mockImplementation`) calls in `loader.test.ts` with zero new casts.
- [x] `pnpm --filter @yumeshelf/library typecheck`, `pnpm --filter @yumeshelf/library run test:run`, `npm run typecheck`, and `npm run test:vitest` on the split `save-editor` suites all pass.

## Verification Command
```bash
npm run typecheck && npm run test:vitest -- src/main/ipc/controllers/save-editor.controller.test.ts src/main/ipc/controllers/save-editor-es3-auto-key.controller.test.ts && pnpm --filter @yumeshelf/library typecheck && pnpm --filter @yumeshelf/library run test:run
```
