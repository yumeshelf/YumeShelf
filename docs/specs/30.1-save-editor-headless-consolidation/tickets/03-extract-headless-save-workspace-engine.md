# 03 — Async `SaveMappingManager` and Headless `SaveWorkspaceEngine` Extraction to `@yumeshelf/engine`

## Epic
PRD: Save Editor & Folder Resolver Headless Consolidation into `@yumeshelf/engine`

## Status
planned

## Blocked by
- `01` — Port Proton/Wine Discovery to `@yumeshelf/engine` and Decommission `src/main/save-folder-resolver/`
- `02` — Export `isValidSaveUpdateKey`, Extract Metadata Loaders, and Collapse `formats/*` Wrappers

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Extract Async `SaveMappingLoader` & Headless `SaveWorkspaceEngine` into `@yumeshelf/engine`**:
  - **Files:** **[NEW]** [packages/yume-engine/src/save-workspace/mapping-loader.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-workspace/mapping-loader.ts) (Replaces: [src/main/save-editor/mapping-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/mapping-manager.ts)), **[NEW]** [packages/yume-engine/src/save-workspace/workspace-engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-workspace/workspace-engine.ts) (Replaces: [src/main/save-editor/engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/engine.ts) and [src/main/save-editor/fs-utils.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/fs-utils.ts)), **[MODIFY]** [packages/yume-engine/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/index.ts)
  - Replace synchronous `SaveMappingManager` (`existsSync`/`readFileSync` + dead `saveAsync`/`addMapping*` methods + synchronous `Atomics.wait` `resilientRenameSync`) with a pure async `SaveMappingLoader` over `IFileSystem`.
  - Extract `SaveWorkspaceEngine` into `@yumeshelf/engine` owning candidate save listing (`listSaveFiles`), `.yumeshelf-backups` backup rotation, atomic temp-file staging + resilient async rename + orphaned `.yumeshelf-tmp-*` sweep (invoked explicitly via `initialize()` or lazy first-write per directory, never as an unawaited constructor side effect), per-file write mutex queueing, unified ES3 candidate trial helper (shared by both `loadSave` and `writeSave` with `AbortSignal` support), and `exeMtimeMs`-invalidated `autoKeyCache` / `unityAesKeyCache` (`0` `electron` imports, `0` `any`, `EngineLogger` with `NOOP_LOGGER` default). Preserve the optional `customFormats` override hook so legacy `unity-mono-bin.ts` continues working until `30.2` replaces it.
- [ ] 2. **Reduce `src/main/save-editor/index.ts` to Thin Electron Host Adapter**:
  - **Files:** **[DELETE]** [src/main/save-editor/engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/engine.ts), **[DELETE]** [src/main/save-editor/fs-utils.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/fs-utils.ts), **[DELETE]** [src/main/save-editor/mapping-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/mapping-manager.ts), **[DELETE]** [src/main/save-editor/engine.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/engine.test.ts), **[DELETE]** [src/main/save-editor/fs-utils.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/fs-utils.test.ts), **[DELETE]** [src/main/save-editor/mapping-manager.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/mapping-manager.test.ts), **[MODIFY]** [src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts), **[MODIFY]** [src/main.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Reduce `src/main/save-editor/index.ts` to a zero-`electron`-import host composition adapter (`customMappingDir` and `translationCache` passed explicitly from `paths` in `src/main.ts`) wiring `libraryState`, `SaveWorkspaceEngine`, legacy `unity-mono-bin.ts` (removed in `30.2`), and sanitized `EngineLogger` while preserving the exact `SaveEditorService` interface consumed by `SaveEditorIpcController`.
- [ ] 3. **Headless `SaveWorkspaceEngine` In-Memory VFS Tests & Export Smoke**:
  - **Files:** **[NEW]** [packages/yume-engine/tests/save-workspace-engine.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/save-workspace-engine.test.ts), **[NEW]** [packages/yume-engine/tests/exports-smoke.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts), **[MODIFY]** [tests/save-data-engine.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-data-engine.test.js)
  - Port all behavioral scenarios from `engine.test.ts`, `fs-utils.test.ts`, and `mapping-manager.test.ts` into `packages/yume-engine/tests/save-workspace-engine.test.ts` over in-memory `IFileSystem` across Windows, Linux, and macOS paths (including backup rotation, orphaned temp sweep, concurrent per-file write serialization, ES3 password discovery/cancellation, and `exeMtimeMs` key-cache invalidation), plus ESM/CJS dual-format export smoke assertions.

## Acceptance Criteria
- [ ] `SaveWorkspaceEngine` and `SaveMappingLoader` reside in `packages/yume-engine/` with zero `electron`, `src/`, synchronous `fs.*Sync`, or `Atomics.wait` usage, and single deduplicated ES3 retry + key-cache state machines across load and write paths.
- [ ] `src/main/save-editor/{engine,fs-utils,mapping-manager}.ts` are deleted, and `src/main/save-editor/index.ts` contains zero `electron` imports and zero `any` types.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/save-editor/translations.test.ts src/main/ipc/controllers/save-editor.controller.test.ts && node --test tests/save-data-engine.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/save-editor/translations.test.ts src/main/ipc/controllers/save-editor.controller.test.ts && node --test tests/save-data-engine.test.js
```
