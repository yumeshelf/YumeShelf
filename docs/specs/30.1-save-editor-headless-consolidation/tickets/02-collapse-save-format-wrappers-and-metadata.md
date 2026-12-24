# 02 — Export `isValidSaveUpdateKey`, Extract Metadata Loaders, Unify Metadata Cache, and Collapse `formats/*` Wrappers

## Epic
PRD: Save Editor & Folder Resolver Headless Consolidation into `@yumeshelf/engine`

## Status
planned

## Blocked by
- `01` — Unify Proton/Wine Discovery in `StandardEnvironmentPaths` & `@yumeshelf/engine` and Decommission `src/main/save-folder-resolver/`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Canonical `parseSaveUpdateKey` / `isValidSaveUpdateKey`, Canonical `SaveFormatOverride` Types, & Headless RPG Maker MV/MZ + Wolf RPG Metadata Extractors in `@yumeshelf/engine`**:
  - **Files:** **[NEW]** [packages/yume-engine/src/save-codecs/update-key.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/update-key.ts) (Replaces: `QUALIFIED_KEY_REGEX` in [src/main/ipc/controllers/save-editor.controller.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)), **[NEW]** [packages/yume-engine/src/save-codecs/rpg-maker-mvmz-metadata.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/rpg-maker-mvmz-metadata.ts) (Replaces: `loadMetadata` in [src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts)), **[NEW]** [packages/yume-engine/src/save-codecs/wolf-rpg-metadata.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/wolf-rpg-metadata.ts) (Replaces: [src/main/save-editor/formats/rpg-wolf-sav.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-wolf-sav.ts)), **[MODIFY]** [packages/yume-engine/src/save-codecs/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/index.ts), **[MODIFY]** [packages/yume-engine/src/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/types.ts), **[MODIFY]** [packages/yume-engine/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/index.ts)
  - Implement and export `parseSaveUpdateKey(qualifiedKey: unknown): { readonly tabId: string; readonly fieldKey: string } | null` and `isValidSaveUpdateKey(qualifiedKey: unknown): qualifiedKey is string` in `@yumeshelf/engine`, rejecting control characters (`CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/`, full C0 control range plus DEL, aligned with `SAFE_FILENAME_REGEX` and `isValidGameKey` in `save-editor.controller.ts:15,37`) in **both** `tabId` and `fieldKey` alongside prototype-pollution tokens (`__proto__`, `constructor`, `prototype`, including `fieldKey` segments split on `/[.:/\\[\]]/`), and replace the inline key check inside `applySaveUpdates` (`packages/yume-engine/src/save-codecs/index.ts`) with `parseSaveUpdateKey` while preserving a clear warning message when skipping invalid keys:
    ```ts
    const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
    const DANGEROUS_SEGMENT_SPLIT_RE = /[.:/\\[\]]/;

    export function parseSaveUpdateKey(
      qualifiedKey: unknown
    ): { readonly tabId: string; readonly fieldKey: string } | null {
      if (typeof qualifiedKey !== 'string') return null;
      const colonIdx = qualifiedKey.indexOf(':');
      if (colonIdx <= 0 || colonIdx === qualifiedKey.length - 1) return null;
      const tabId = qualifiedKey.slice(0, colonIdx);
      const fieldKey = qualifiedKey.slice(colonIdx + 1);
      if (CONTROL_CHAR_RE.test(tabId) || CONTROL_CHAR_RE.test(fieldKey)) return null;
      if (
        isDangerousKey(tabId) ||
        isDangerousKey(fieldKey) ||
        fieldKey.split(DANGEROUS_SEGMENT_SPLIT_RE).some((seg) => isDangerousKey(seg))
      ) {
        return null;
      }
      return { tabId, fieldKey };
    }
    ```
  - Declare the canonical zero-`any` `SaveWorkspaceGamePaths`, `SaveWorkspaceLoadOptions`, and `SaveFormatOverride` contracts directly in `packages/yume-engine/src/types.ts` (re-exported via explicit named exports in `packages/yume-engine/src/index.ts`, with Ticket `03.1` importing and reusing them from `../types.js` rather than re-declaring them, and with zero temporary local copy in `src/main/save-editor/engine.ts`):
    ```ts
    export interface SaveWorkspaceGamePaths {
      readonly exeDir: string;
      readonly saveDir: string;
      readonly dataDir: string;
      readonly langDataDir: string | null;
      readonly engine?: string;
      readonly exePath?: string;
    }

    export type SaveWorkspaceLoadOptions = SaveCodecOptions & {
      readonly manualPassword?: string;
      readonly maxDecompressedBytes?: number;
      readonly resolveEs3Candidates?: (signal?: AbortSignal) => Promise<string[]>;
      readonly onEs3CandidateMatched?: (password: string) => void;
      readonly shouldCancel?: () => boolean;
    };

    export interface SaveFormatOverride {
      readonly match?: (
        fileName: string,
        rawData?: Buffer,
        jsonData?: unknown,
        options?: SaveCodecOptions
      ) => boolean;
      decode(
        rawData: Buffer,
        paths: SaveWorkspaceGamePaths,
        fileName: string
      ): Promise<unknown>;
      encode(
        jsonData: unknown,
        paths: SaveWorkspaceGamePaths,
        fileName: string
      ): Promise<Buffer>;
      metadata?(
        jsonData: unknown,
        paths: SaveWorkspaceGamePaths,
        fileName: string,
        options?: SaveWorkspaceLoadOptions
      ): Promise<SaveMetadataDto>;
    }
    ```
  - Update the stale JSDoc contracts on `SetSaveTabLabelFn` (`packages/yume-engine/src/types.ts:226-227`) and `JsonDialectExtractContext.setTabLabel` (`types.ts:233`; disjoint from Ticket `01`'s `IEnvironmentPaths` edits at `63,73-74`), removing references to the deleted IPC `QUALIFIED_KEY_REGEX` and explicitly documenting that schema-extraction `VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/` in `packages/yume-engine/src/save-codecs/schema/generic-json.ts:31` and `packages/yume-engine/src/save-codecs/schema/unity-es3.ts:16` remains intentionally stricter for schema extraction separately from `parseSaveUpdateKey`.
  - Extract RPG Maker MV/MZ metadata loading (`System.json`, `Items.json`, `Weapons.json`, `Armors.json`, honoring `dataDir` / `langDataDir` including `bin/www/data` and `bin/data` candidates from `resolveCandidateDataDir`) into `rpg-maker-mvmz-metadata.ts` over `IFileSystem` with optional `EngineLogger`, using POSIX-safe `joinPaths`/`baseName` from `../save-resolvers/path-utils.js` (matching `rpg-maker-rgss-metadata.ts:4,46-48` for cross-OS in-memory `IFileSystem` parity), importing `createSafeDict`, `isDangerousKey`, and `isPlainObject` alongside `safeJsonParse` from `./sanitize.js` (`packages/yume-engine/src/save-codecs/sanitize.ts:10,17,126,131`), wrapping each file's `readFile` + `safeJsonParse` in its own `try/catch` and shape-guarding parsed outputs per file (plain-object guard on `System.json` with field-level guards `if (isPlainObject(system)) { metadata.variables = Array.isArray(system.variables) ? system.variables : []; metadata.switches = Array.isArray(system.switches) ? system.switches : []; metadata.gameTitle = typeof system.gameTitle === 'string' ? system.gameTitle : ''; }` and `Array.isArray(...)` on `Items.json`/`Weapons.json`/`Armors.json`) so one malformed file or `SyntaxError` cannot throw and skip subsequent valid metadata files. Initialize `metadata.items`, `metadata.weapons`, and `metadata.armors` using `createSafeDict()` (null-prototype dicts instead of plain `{}` literals; existing Vitest assertions in `src/main/save-editor/engine.test.ts:1432-1434, 1645` use `toEqual(...)`, which stays compatible with `createSafeDict()`), and inside `loadItemType`, guard every element with `isPlainObject(item)`, reject non-finite numbers and `0` (preserving `if (item?.id)` parity at `src/main/save-editor/index.ts:173`, since RPG Maker MV/MZ databases are 1-indexed), trim string IDs to reject whitespace-only strings, guard `iconIndex` with `Number.isFinite`, and reject dangerous `idKey` values before indexing:
    ```ts
    if (!isPlainObject(item)) continue;
    const rawId = item.id;
    if (
      (typeof rawId !== 'number' || !Number.isFinite(rawId) || rawId === 0) &&
      typeof rawId !== 'string'
    ) {
      continue;
    }
    const idKey = typeof rawId === 'string' ? rawId.trim() : String(rawId);
    if (!idKey || isDangerousKey(idKey)) continue;
    target[idKey] = {
      name: typeof item.name === 'string' ? item.name : undefined,
      description: typeof item.description === 'string' ? item.description : undefined,
      iconIndex:
        typeof item.iconIndex === 'number' && Number.isFinite(item.iconIndex)
          ? item.iconIndex
          : undefined,
    };
    ```
    Deleting/replacing `loadMetadata` in `src/main/save-editor/index.ts:137-192` leaves no duplicate host copy.
  - Extract Wolf RPG `Data/BasicData/SysDatabase.project` (plus `SysDataBase.project`, `SysDatabase.dat`, `SysDataBase.dat` fallbacks) variable-name extraction (`'通常変数名'`) into `wolf-rpg-metadata.ts` over `IFileSystem` (using POSIX-safe `joinPaths`/`baseName` from `../save-resolvers/path-utils.js`) accepting optional `options?: { logger?: EngineLogger }` (matching `packages/yume-engine/src/save-codecs/rpg-maker-rgss-metadata.ts:34-36` and `rpg-maker-mvmz-metadata.ts`), checking `const stat = await fileSystem.stat(dbFile); if (!stat.isFile()) continue;` before reading so a directory named `SysDatabase.project` falls through cleanly instead of triggering `EISDIR`, normalizing `const raw = await fileSystem.readFile(dbFile); const buffer = typeof raw === 'string' ? Buffer.from(raw, 'latin1') : raw;` before the byte-scan loop (matching `rpg-maker-rgss-metadata.ts:305-306`), replacing `console.warn('[SAVE-EDITOR] Failed to parse WOLF RPG SysDatabase:', e)` (`rpg-wolf-sav.ts:104`) with `safeLog(options?.logger, 'warn', '[wolf-rpg-metadata] Failed to parse WOLF RPG SysDatabase', { sourcePath: dbFile ? baseName(dbFile) : undefined, error: e })` (passing the raw error `e` so host `sanitizeLoggerContext` preserves `name`, `message`, `stack`, and `causeChain`, leaving zero `console.*` calls inside `@yumeshelf/engine`), returning `{ metadata, sourcePath: string | null, mtimeMs: number | null }` (matching `RpgMakerRgssMetadataWithSource` at `rpg-maker-rgss-metadata.ts:38-42` verbatim so both share the single instance-scoped LRU cache in `SaveDataEngine` / `SaveWorkspaceEngine`, with zero module-global `Map`/`WeakMap` caches), and flushing any trailing `currentStr.length >= 2` after the byte-scan loop so the final variable name is not dropped if `SysDatabase.project` lacks a trailing NUL byte.
- [ ] 2. **Collapse 15 `src/main/save-editor/formats/*` Wrappers, Unify Metadata LRU Cache, & Wire `isValidSaveUpdateKey` in IPC**:
  - **Files:** **[DELETE]** [src/main/save-editor/formats/engine-backed-format.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/engine-backed-format.ts), **[DELETE]** [src/main/save-editor/formats/bakin-sgs.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/bakin-sgs.ts), **[DELETE]** [src/main/save-editor/formats/flash-sol.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/flash-sol.ts), **[DELETE]** [src/main/save-editor/formats/pure-json.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/pure-json.ts), **[DELETE]** [src/main/save-editor/formats/renpy.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/renpy.ts), **[DELETE]** [src/main/save-editor/formats/rpg-maker-mv.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-maker-mv.ts), **[DELETE]** [src/main/save-editor/formats/rpg-maker-mz.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-maker-mz.ts), **[DELETE]** [src/main/save-editor/formats/rpg-maker-rgss.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-maker-rgss.ts), **[DELETE]** [src/main/save-editor/formats/rpg-wolf-sav.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/rpg-wolf-sav.ts), **[DELETE]** [src/main/save-editor/formats/simple-keyed-json.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/simple-keyed-json.ts), **[DELETE]** [src/main/save-editor/formats/tinc-double-aes-json.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/tinc-double-aes-json.ts), **[DELETE]** [src/main/save-editor/formats/unity-aes-json.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-aes-json.ts), **[DELETE]** [src/main/save-editor/formats/unity-es3.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-es3.ts), **[DELETE]** [src/main/save-editor/formats/unity-utage.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-utage.ts), **[DELETE]** [src/main/save-editor/formats/unreal-gvas.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unreal-gvas.ts), **[DELETE]** [tests/test-extract-data-mutation.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/test-extract-data-mutation.js), **[DELETE]** [tests/test-rpgsave-cycle.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/test-rpgsave-cycle.js), **[DELETE]** [tests/test-rpgsave-mutation.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/test-rpgsave-mutation.js), **[MODIFY]** [src/main/save-editor/engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/engine.ts), **[MODIFY]** [src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts), **[MODIFY]** [src/main/ipc/controllers/save-editor.controller.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)
  - Update `SaveDataEngine` (`engine.ts`) to import `SaveWorkspaceGamePaths`, `SaveWorkspaceLoadOptions`, and `SaveFormatOverride` directly from `@yumeshelf/engine` (retiring the `any`-typed host `SaveFormatStrategy`), resolve canonical save strategies directly via `YumeEngine.detectSaveStrategy(fileName, rawData, jsonData, options)`, and decode/encode via `YumeEngine.decodeSaveFile` / `YumeEngine.encodeSaveFile`, replacing the 15-format wrapper table with a narrow `strategyOverrides?: Readonly<Partial<Record<CanonicalSaveStrategy, SaveFormatOverride>>>` hook carrying `src/main/save-editor/formats/unity-mono-bin.ts` directly without wrappers (retained untouched until `30.2`, since `unity-mono-bin.ts` implements `match`, `decode(rawData, paths, fileName)`, `encode(jsonData, paths, fileName)` without `metadata`) and test fixtures.
  - Dispatch strategy-specific metadata strictly for `'rpg-maker-mv' | 'rpg-maker-mz'` (`loadRpgMakerMvMzMetadata`), `'rpg-maker-rgss'` (`loadRpgMakerRgssMetadataWithSource`), and `'wolf-sav'` (`loadWolfRpgMetadataWithSource`), forwarding `{ logger: options?.logger }` from `SaveDataEngine` (since `SaveDataEngine` does not yet hold `this.logger`; Ticket `03.1`'s `SaveWorkspaceEngine` forwards `{ logger: options?.logger ?? this.logger }`), backed by **one** instance-scoped bounded LRU cache (`MAX_METADATA_CACHE_ENTRIES = 16`, negative misses with `sourcePath === null || mtimeMs === null` intentionally not cached, matching `rpg-maker-rgss.ts:77-81`) preserving the RGSS caching behavior verified in `engine.test.ts` without running spurious `System.json` probes on `.sgs`, `.sol`, or `savedata.json`:
    ```ts
    // Lookup key (computed before probing disk):
    // const ext = path.extname(fileName ?? '').toLowerCase();
    // `${strategy}::${paths.exeDir ?? ''}::${paths.dataDir ?? ''}::${paths.saveDir ?? ''}::${ext}`
    interface MetadataCacheEntry {
      readonly metadata: SaveMetadataDto;
      readonly sourcePath: string;
      readonly mtimeMs: number;
    }
    ```
  - Delete the 3 obsolete manual scripts (`tests/test-extract-data-mutation.js`, `tests/test-rpgsave-cycle.js`, `tests/test-rpgsave-mutation.js`) which already reference removed paths (`dist/renderer/save-editor/engines/rpg-maker`, `dist/main/core/lz-string`) and a non-existent hardcoded local game folder.
  - Replace `QUALIFIED_KEY_REGEX` in `save-editor.controller.ts` with `isValidSaveUpdateKey` from `@yumeshelf/engine` and fail fast with `{ ok: false, error: 'invalid-payload' }` if any update entry has an invalid key (or non-scalar value) rather than silently dropping partial keys.
- [ ] 3. **Headless Metadata, Strategy Dispatch, Contract Test Migration, & IPC Update-Key Tests**:
  - **Files:** **[NEW]** [packages/yume-engine/tests/metadata-and-update-keys.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/metadata-and-update-keys.test.ts), **[MODIFY]** [src/main/save-editor/engine.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/engine.test.ts), **[MODIFY]** [src/main/ipc/controllers/save-editor.controller.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts), **[MODIFY]** [tests/rpg-wolf-sav.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/rpg-wolf-sav.test.js), **[MODIFY]** [tests/save-editor-contracts.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-editor-contracts.test.js), **[MODIFY]** [tests/save-folder-resolver-cross-platform.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-folder-resolver-cross-platform.test.js)
  - Verify `parseSaveUpdateKey`/`isValidSaveUpdateKey` (importing from `../dist/index.js` using `node:test` + `node:assert/strict`) and `save-editor:write-data` accept percent-encoded/punctuated `tabId`s (`flow_Main%20Story%3A1:Love`, `sheet_(prologue)!:hp`), reject prototype-pollution / missing-colon keys, iterate all four legacy control characters (`['\0', '\r', '\n', '\t']`) plus representative widened C0/DEL characters (`'\x01'`, `'\x1f'`, `'\x7f'`) against **both** `tabId` and `fieldKey` asserting `parseSaveUpdateKey(k) === null` / `isValidSaveUpdateKey(k) === false`, and reject mixed valid+invalid key batches atomically.
  - Add an adversarial `loadRpgMakerMvMzMetadata` unit test in `packages/yume-engine/tests/metadata-and-update-keys.test.ts` importing `loadRpgMakerMvMzMetadata` from `../dist/index.js` using `node:test` + `node:assert/strict` (using `assert.equal(...)` / `assert.deepStrictEqual(Object.keys(...), [...])` rather than `assert.deepStrictEqual` against `{}` literals):
    - Seed `Items.json` with `null`, `42`, `[]` (non-plain elements), `{ "id": "__proto__", "name": "evil" }`, `{ "id": "constructor", "name": "evil" }`, `{ "id": "prototype", "name": "evil" }` (dangerous keys), `{ "id": {}, "name": "obj-id" }`, `{ "id": 0, "name": "zero-id" }`, `{ "id": "", "name": "empty" }`, `{ "id": "   ", "name": "blank" }` (invalid/empty/whitespace/`0` IDs), and `{ "id": 1, "name": "Potion", "iconIndex": 176 }` (valid entry).
    - Seed `Weapons.json` and `Armors.json` similarly with dangerous `id` entries (`"__proto__"`, `"constructor"`, `"prototype"`) and one valid `id: 1` entry each.
    - Assert `assert.deepStrictEqual(Object.keys(metadata.items), ['1'])` (and `['1']` for `weapons` and `armors`), `assert.equal(metadata.items[1]?.name, 'Potion')`, `assert.equal(Object.hasOwn(metadata.items, '__proto__'), false)`, `assert.equal(Object.hasOwn(metadata.items, 'constructor'), false)`, `assert.equal(Object.hasOwn(metadata.items, 'prototype'), false)`, and `assert.equal(Object.getPrototypeOf(metadata.items), null)`, `assert.equal(Object.getPrototypeOf(metadata.weapons), null)`, and `assert.equal(Object.getPrototypeOf(metadata.armors), null)`.
    - Verify synthetic non-JSON or malformed numeric cases (`NaN`, `Infinity` for `id` or `iconIndex`) are skipped / coerced to `undefined`.
  - Add two explicit headless `node:test` suites in `packages/yume-engine/tests/metadata-and-update-keys.test.ts` importing from `../dist/index.js`:
    - **`loadRpgMakerMvMzMetadata` per-file failure isolation, shape guards & `langDataDir` precedence**: seed `dataDir/System.json` with `'{ broken json'` (`SyntaxError`), `'[]'` (non-plain object), or `'{ "variables": "bad", "switches": 123, "gameTitle": {} }'` (non-array/non-string field values), `dataDir/Items.json` with `'{}'` (non-array), `langDataDir/Weapons.json` with `[{ id: 2, name: 'LangBlade', iconIndex: 5 }]`, `dataDir/Weapons.json` with `[{ id: 2, name: 'BaseBlade', iconIndex: 1 }]`, and `dataDir/Armors.json` with `[{ id: 3, name: 'Shield', iconIndex: 9 }]`; assert it does not throw, malformed `System.json` field values yield `metadata.variables` = `[]`, `metadata.switches` = `[]`, and `metadata.gameTitle` = `''`, `metadata.weapons[2]?.name === 'LangBlade'`, `metadata.armors[3]?.name === 'Shield'`, `Object.keys(metadata.items)` deepStrictEquals `[]`, and `logger.warn` is called for malformed `System.json` and non-array `Items.json`.
    - **`loadWolfRpgMetadataWithSource` trailing-string flush, fallback filenames, `logger.warn` on read failure & negative miss**: seed in-memory `IFileSystem` with `Data/BasicData/SysDataBase.dat` (no `SysDatabase.project`/`SysDataBase.project`/`SysDatabase.dat`) containing `Buffer.from('通常変数名\0Gold\0<なし>\0<変化なし>\0FinalVar', 'utf8')` (intentionally NO trailing `\0`); assert `result.sourcePath` ends with `'Data/BasicData/SysDataBase.dat'`, `result.metadata.variables[0] === 'Gold'`, `result.metadata.variables[1] === undefined && result.metadata.variables[2] === undefined`, `result.metadata.variables[3] === 'FinalVar'` (trailing `currentStr` flushed after byte-scan loop), and negative miss (no DB file present) returns `{ sourcePath: null, mtimeMs: null }`. Also add (a) a test where an in-memory `IFileSystem.readFile` returns a `'latin1'` string containing `'通常変数名\0Gold\0FinalVar'` (asserting `result.metadata.variables[0] === 'Gold'` and `result.metadata.variables[1] === 'FinalVar'`), and (b) a test where `fileSystem.readFile` throws an `Error` with `{ cause: new Error('root') }` on `SysDatabase.project`, asserting `logger.warn` is called once with the raw `Error` instance in `context.error` (preserving `context.error.cause`) AND that `loadWolfRpgMetadataWithSource` resolves without throwing returning `{ sourcePath: null, mtimeMs: null }` with empty `metadata.variables`.
  - Migrate `engine.test.ts` (keeping `engine.test.ts:1432-1434, 1645` on `toEqual` and including unified metadata LRU(16) assertions: (a) case-variant extension reuse `Save01.rvdata2` vs. `Save01.RVDATA2`, (b) distinct cache keys for identical `paths` + `ext` under `'rpg-maker-rgss'` vs. `'wolf-sav'`, and (c) clean eviction and reload when `stat(cached.sourcePath)` rejects or `mtimeMs` changes), `tests/rpg-wolf-sav.test.js` (replacing wall-clock `setTimeout(r, 10)` in the cache invalidation test with deterministic `fs.utimesSync(dbFile, ...)` or controlled in-memory `IFileSystem` `stat().mtimeMs`), `tests/save-editor-contracts.test.js`, and `tests/save-folder-resolver-cross-platform.test.js` off the deleted `dist/main/save-editor/formats/*` wrappers onto `@yumeshelf/engine` / `SaveDataEngine`. Specifically, Ticket `02` owns updating lines `301` and `305–306` (`renpy`) of `tests/save-folder-resolver-cross-platform.test.js` and leaves lines `300` and `303–304` (`unityMonoBin`) untouched until `docs/specs/30.2-pure-ts-nrbf-binary-formatter-codec`.

## Acceptance Criteria
- [ ] All 15 pass-through/metadata files in `src/main/save-editor/formats/` (excluding `unity-mono-bin.ts`, removed in `docs/specs/30.2-pure-ts-nrbf-binary-formatter-codec`) and the 3 dead `tests/test-*.js` scripts are deleted, `packages/yume-engine/src/types.ts` (re-exported via explicit named exports from `packages/yume-engine/src/index.ts`) is the single canonical owner of zero-`any` `SaveWorkspaceGamePaths`, `SaveWorkspaceLoadOptions`, and `SaveFormatOverride` (with `metadata?` typed using headless `SaveWorkspaceLoadOptions` rather than host `LoadSaveOptions`, zero temporary local copy in `engine.ts`), and `SaveDataEngine` dispatches directly via `YumeEngine.detectSaveStrategy` + `strategyOverrides` (verifying `unity-mono-bin.ts` zero-`any` compliance via `pnpm --filter @yumeshelf/engine typecheck && npm run compile:main`, while the negative `// @ts-expect-error` fixture on `SaveFormatOverride.metadata?` lands in Ticket `03.1`'s `save-workspace-engine.test.ts`).
- [ ] RPG Maker MV/MZ (using `safeJsonParse`, `createSafeDict()` null-prototype dicts for `items`/`weapons`/`armors`, `isPlainObject(item)` + finite non-zero numeric / trimmed string `id` + `isDangerousKey(idKey)` + finite `iconIndex` guards in `loadItemType`, per-file `try/catch` + plain-object/`System.json` field-level (`Array.isArray` / `typeof === 'string'`) / `Array.isArray` shape guards, and POSIX-safe `joinPaths`/`baseName`; verified in `packages/yume-engine/tests/metadata-and-update-keys.test.ts` via `../dist/index.js` and `node:test` + `node:assert/strict` covering `Items.json`/`Weapons.json`/`Armors.json` dangerous keys, non-plain elements, invalid/empty/whitespace/`0` IDs, `NaN`/`Infinity`, `Object.getPrototypeOf(...) === null`, malformed `System.json` field-level coercion (`[]`/`[]`/`''`), per-file error isolation/`langDataDir` precedence with `logger.warn` calls) and Wolf RPG (using POSIX-safe `joinPaths`/`baseName`, `stat.isFile()` directory guard, `string | Buffer` normalization via `Buffer.from(raw, 'latin1')`, optional `options?: { logger?: EngineLogger }` replacing `console.warn` at `rpg-wolf-sav.ts:104` with `safeLog(options?.logger, 'warn', ...)` passing raw `error: e` with `SaveDataEngine` forwarding `{ logger: options?.logger }`, and flushing trailing strings after byte scan; verified in `metadata-and-update-keys.test.ts` with `Data/BasicData/SysDataBase.dat` fallback, `'latin1'` string `readFile` normalization, no trailing `\0`, placeholder filtering, `readFile`-throws `logger.warn` preserving raw `context.error.cause` + empty `{ sourcePath: null, mtimeMs: null }` return assertion, and negative miss) metadata extractors reside in `@yumeshelf/engine` over `IFileSystem` with zero direct `node:fs` imports and zero `console.*` calls, and RGSS + Wolf RPG share a single instance-scoped bounded LRU(16) cache keyed by `${strategy}::${exeDir}::${dataDir}::${saveDir}::${ext}` (lowercased `ext`, not caching `sourcePath: null` misses, validated via `stat(cached.sourcePath).mtimeMs`, with case-variant extension, cross-strategy isolation, deterministic `utimesSync`/mock `mtimeMs` Wolf cache invalidation, and stat-error/mtime eviction tests).
- [ ] Both `applySaveUpdates` (preserving clear warning diagnostics) and `SaveEditorIpcController` validate update keys via `parseSaveUpdateKey` / `isValidSaveUpdateKey` from `@yumeshelf/engine` rejecting `/[\x00-\x1f\x7f]/` in both `tabId` and `fieldKey` (verified across `['\0', '\r', '\n', '\t', '\x01', '\x1f', '\x7f']` for both segments), `packages/yume-engine/src/types.ts` JSDoc (`226-227,233`) no longer references deleted `QUALIFIED_KEY_REGEX`, and malformed key batches fail fast atomically.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/save-editor/engine.test.ts src/main/ipc/controllers/save-editor.controller.test.ts && node --test tests/rpg-wolf-sav.test.js tests/save-data-engine.test.js tests/save-editor-contracts.test.js tests/save-folder-resolver-cross-platform.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/save-editor/engine.test.ts src/main/ipc/controllers/save-editor.controller.test.ts && node --test tests/rpg-wolf-sav.test.js tests/save-data-engine.test.js tests/save-editor-contracts.test.js tests/save-folder-resolver-cross-platform.test.js
```
