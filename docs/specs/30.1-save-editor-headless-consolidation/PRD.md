# PRD: Save Editor & Folder Resolver Headless Consolidation into `@yumeshelf/engine`

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `TO_BE_REVIEWED`
- **Reviewed-At-Commit:** `ed07a80cd0f4619c91b1c072e4bed843ec94e326` *(split from Epic `30` at `6927a14b`; run `!REC` against `main` before deep review)*
- **Upstream Prerequisite:** `docs/specs/29-legacy-js-dead-code-and-host-hygiene`

## Problem Statement
Although `@yumeshelf/engine` (`packages/yume-engine/`) was designed to own all headless save folder resolution, binary inspection, and save codecs, substantial Electron-free save domain logic remains fragmented across `src/main/save-folder-resolver/`, `src/main/save-editor/`, and `src/renderer/save-editor/`:
1. **Broken `unifiedFs` Shim & Divergent Proton/Wine Prefix Logic (`src/main/save-folder-resolver/`):**
   - [src/main/save-folder-resolver/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-folder-resolver/index.ts) and [src/main/save-folder-resolver/fs-provider.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-folder-resolver/fs-provider.ts) have zero Electron dependencies yet duplicate `@yumeshelf/engine`'s `NodeFileSystemProvider` with divergent Proton/Wine prefix paths (`compatdata/*/pfx` + `prefix/drive_c/users` in `fs-provider.ts` vs `~/.wine/drive_c` + `prefix/users` in `@yumeshelf/engine`).
   - `SaveFolderResolver.resolve` builds `const unifiedFs: any` where `stat()` hardcodes `size: 0` (breaking Mach-O magic header inspection in `@yumeshelf/engine`) and `open()` calls `readFile(p, 'binary')`, loading entire 100 MB+ game executables into V8 heap as Latin-1 strings just to inspect an 8 KB header slice.
2. **IPC Update-Key & Format-Wrapper Dispatch Defects:**
   - [src/main/ipc/controllers/save-editor.controller.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts) enforces `QUALIFIED_KEY_REGEX = /^[a-zA-Z0-9_-]+:[^\0\r\n\t]+$/`, silently stripping dynamic percent-encoded or punctuated `tabId`s (`flow_${encodeURIComponent(name)}`) over Electron IPC while `@yumeshelf/engine` accepts any colon-free, non-dangerous `tabId`.
   - 13 of 16 files in `src/main/save-editor/formats/*` are shallow pass-through wrappers over `YumeEngine`, where [unity-mono-bin.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-mono-bin.ts), [renpy.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/renpy.ts), and [bakin-sgs.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/bakin-sgs.ts) declare `match(fileName: string)` and drop `(rawData, jsonData, options)`, hijacking `.bin` and `.save` files by extension before engine-aware buffer sniffing can execute.
3. **Fragmented Metadata Loaders, Sync `Atomics.wait` I/O, and Renderer-Trapped Save Parsers:**
   - RPG Maker RGSS metadata lives in `@yumeshelf/engine`, while RPG Maker MV/MZ `loadMetadata` ([src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts)) and Wolf RPG `SysDatabase.project` variable extraction ([src/main/save-editor/formats/rpg-wolf-sav.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-wolf-sav.ts), importing `node:fs/promises` directly with an unbounded global cache) live in `src/main/`.
   - [src/main/save-editor/mapping-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/mapping-manager.ts) runs synchronous FS calls and `Atomics.wait` (`resilientRenameSync`) inside async `loadSave`, and `SaveDataEngine` duplicates ES3 candidate loops and `exeMtimeMs` key caches across load and write paths.
   - Pure headless save-patch DSL parsing ([src/renderer/save-editor/domain/save-patch-dsl.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-patch-dsl.ts)), arithmetic expression evaluation (`SaveFieldInputs.tsx`), and engine field-importance/emptiness rules (`save-view-model.ts`) are trapped inside `src/renderer/`.

## Solution
Consolidate the Electron-free save folder resolver, strategy dispatch, metadata loaders, mapping/workspace engine, and save-patch DSL into `@yumeshelf/engine` while leaving the `.NET` BinaryFormatter codec replacement isolated in `docs/specs/30.2-pure-ts-nrbf-binary-formatter-codec`:
1. Port full Proton/Wine `compatdata/*/pfx` & `/drive_c` prefix discovery and `profileToEngineType` / `mapEngineType` into `@yumeshelf/engine`, and delete `src/main/save-folder-resolver/`.
2. Export canonical `isValidSaveUpdateKey` from `@yumeshelf/engine` (wired into `SaveEditorIpcController` so dynamic colon-free `tabId`s pass IPC ingress), relocate RPG Maker MV/MZ and Wolf RPG metadata extractors (over `IFileSystem` with bounded LRU caching) into `@yumeshelf/engine`, and delete all 15 shallow/metadata `src/main/save-editor/formats/*` wrappers (retaining `unity-mono-bin.ts` until `30.2` replaces `.NET` `ModernSaveConverter.dll` blobs) so strategy dispatch delegates directly to `YumeEngine.detectSaveStrategy(fileName, rawData, jsonData, options)`.
3. Convert `SaveMappingManager` to async `IFileSystem` I/O (deleting dead mutation methods and synchronous `Atomics.wait` `resilientRenameSync`), deduplicate ES3 retry and `exeMtimeMs` key caches, and extract headless `SaveWorkspaceEngine` into `@yumeshelf/engine`.
4. Relocate `save-patch-dsl.ts`, `evaluateArithmeticExpression`, and engine field classifiers into a browser-safe `@yumeshelf/engine/save-patch` subpath (`"sideEffects": false`).

## User Stories
1. As a YumeShelf maintainer, I want save folder discovery, strategy detection, metadata loading, update-key validation, and workspace file locking unified inside `@yumeshelf/engine` without shallow host wrappers dropping buffer/engine context or IPC regexes stripping dynamic `tabId`s.
2. As a CLI, add-on, or renderer consumer, I want save-patch DSL evaluation, arithmetic field expressions, and engine variable metadata available from `@yumeshelf/engine` without Electron or React dependencies.

## Implementation Decisions
- **Package & Subpath Discipline (`AGENTS.md`):** Add `"sideEffects": false` to `packages/yume-engine/package.json`, keep zero `electron` or `src/` imports, use explicit named exports (banning `export *`), ban loose `[key: string]: unknown/any` option bags, and expose `@yumeshelf/engine/save-patch` as a pure Node-free subpath safe for Vite browser bundles.
- **Canonical Update-Key Validation (`isValidSaveUpdateKey`):** Allow `<tabId>:<fieldKey>` where `tabId` is non-empty, contains no `:`, control characters (`\0\r\n\t`), or prototype-pollution keys (`__proto__`, `constructor`, `prototype`), and `fieldKey` is non-empty without control characters; reject invalid keys with an explicit IPC error rather than silently dropping partial edits.
- **Boundary With `30.2`:** `30.1` keeps `src/main/save-editor/formats/unity-mono-bin.ts` and `src/main/save-editor/bin/*` intact as an explicit legacy format hook until `30.2` replaces them with the pure-TS `MS-NRBF` + `finfo` codec. `30.1` does NOT depend on `30.2`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - `save-editor:write-data` IPC rejects batches containing malformed update keys (`{ ok: false, error: 'invalid-payload' }`) instead of silently skipping non-matching keys while writing partial updates.
  - Delete `src/main/save-folder-resolver/*`, 15 pass-through/metadata files in `src/main/save-editor/formats/*` (retaining `unity-mono-bin.ts` for `30.2`), dead `SaveMappingManager` write methods (`saveAsync`, `addMapping*`), and synchronous `resilientRenameSync`.

## Testing Decisions
- **Headless `@yumeshelf/engine` Tests (`packages/yume-engine/tests/`):** Test Proton/Wine `NodeFileSystemProvider` prefix discovery, RPG Maker MV/MZ + Wolf RPG `SysDatabase.project` metadata extraction over VFS, `SaveWorkspaceEngine` atomic staging/backup/ES3-retry/key-cache invariants, `save-patch-dsl` & arithmetic parser via `@yumeshelf/engine/save-patch`, and ESM/CJS export smoke tests.
- **Host & IPC Regression Parity:** Keep `src/main/ipc/controllers/save-editor.controller.test.ts`, `src/renderer/save-editor/**.test.tsx`, `tests/save-folder-resolver-cross-platform.test.js`, `tests/save-data-engine.test.js`, and `tests/rpg-wolf-sav.test.js` green.

## Out of Scope
- Replacing `.NET` `ModernSaveConverter.dll` blobs with a pure-TypeScript `MS-NRBF` BinaryFormatter + Hikari Sky `finfo` codec (split into `docs/specs/30.2-pure-ts-nrbf-binary-formatter-codec`).
- Relocating `FileTranslationCache` and `SaveEditorTranslationOrchestrator` to `@yumeshelf/translator` (covered by `PRD 31`).

## Tickets
- `01` — Port Proton/Wine Discovery to `@yumeshelf/engine` and Decommission `src/main/save-folder-resolver/` (`tickets/01-decommission-save-folder-resolver.md`)
- `02` — Export `isValidSaveUpdateKey`, Extract Metadata Loaders, and Collapse `formats/*` Wrappers (`tickets/02-collapse-save-format-wrappers-and-metadata.md`)
- `03` — Async `SaveMappingManager` and Headless `SaveWorkspaceEngine` Extraction to `@yumeshelf/engine` (`tickets/03-extract-headless-save-workspace-engine.md`)
- `04` — Extract Browser-Safe `@yumeshelf/engine/save-patch` Subpath for Save-Patch DSL and Field Rules (`tickets/04-extract-browser-safe-save-patch-subpath.md`)
