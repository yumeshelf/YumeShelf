# PRD: Headless Library Catalog & Category Tree Package (`@yumeshelf/library`)

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `TO_BE_REVIEWED`
- **Reviewed-At-Commit:** `ed07a80cd0f4619c91b1c072e4bed843ec94e326` *(split from Epic `33` at `6927a14b`; run `!REC` against `main` before deep review)*
- **Upstream Prerequisite:** `docs/specs/29-legacy-js-dead-code-and-host-hygiene`, `docs/specs/31-translator-cache-and-manifest-subpath`

## Problem Statement
Over 6,000 lines of Electron-free library catalog and category domain logic in `src/main/library-state/` and `src/main/category-state/` currently reside inside `src/main/` in violation of `AGENTS.md` (`All headless domain logic MUST reside in packages/*`), exhibiting severe type erosion and active runtime defects:
1. **Misplaced Headless Subsystems & Electron Dialog Entanglement:** Zero `electron` imports exist across `library-state/` and `category-state/`; the sole Electron host dependency is two untyped `context.dialog?.showOpenDialog(...)` calls in [config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/config.ts) and [actions.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/actions.ts).
2. **220+ `any` Annotations, Loose `[key: string]: any` Schemas & Arbitrary Duplicate Targeting:**
   - `StoredGameRecord` and `LibraryDatabase` ([migrations.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/migrations.ts)) declare `[key: string]: any`, `LibraryContext` types `categoryState`, `dialog`, `fs`, `fsSync`, `loadDB`, and `saveDB` as `any`, and `gameKey` / `logicalGameId` / `instanceId` share unbranded `string` parameters.
   - `getGameRecord`, `setSaveFolderOverride`, and `setGameEs3Password` ([actions.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/actions.ts)) stop at the **first** `Object.entries(games)` match instead of `choosePrimaryRecord`, targeting an arbitrary duplicate instance. *(Note: `es3Password` is intentionally persisted as plain text in `library_db.json`; see Implementation Decisions.)*
3. **Divergent Identity/Continuity Rules Across Main & Renderer:**
   - `WRAPPER_DIRECTORY_NAMES` in [scanner.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/scanner.ts) disagrees with `WRAPPER_NAMES` in `title-pipeline` and `title-resolver`; `TitleCleaningPipeline` recognizes `(RJ|VJ|BJ|RE)\d{6,8}` while `buildContinuitySignature` ([continuity.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/continuity.ts)) matches only `RJ\d{6,8}`; and [game-annotations.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/game-annotations.ts) maintains an ASCII-only `/[^a-z0-9]+/g` copy of `buildDuplicateSignature` that returns `null` on non-RJ CJK titles and unconditionally `.toLowerCase()`s Linux paths.
   - Game-record merge blocks are copy-pasted 5 times across `migrations.ts` and `loader.ts`, and `.app` fallback executable resolvers are duplicated 3 times across `scanner.ts` and `actions.ts`.
4. **Dead In-Memory DB Caches, Unbounded Scan Fan-Out & Host `node:path` Leakage:**
   - Both [library-state/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/index.ts) (`cachedDb`) and [category-state/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/category-state/index.ts) (`cachedState`) populate cache variables on read/write yet **never return them** on subsequent `loadDB()` / `loadCategoryState()` calls when file paths are configured.
   - [loader.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/loader.ts) executes unbounded `Promise.all(candidates.map(...))` across all discovered games (`EMFILE` hazard), mixes async `fs` with main-thread synchronous `fsSync`, defaults non-`.exe` binaries to `'linux'` (omitting `'macos'`), and leaks host `node:path` when `targetPlatform !== process.platform`.

## Solution
Extract engine-level directory/title inspection into `@yumeshelf/engine` and consolidate library catalog persistence, schema migrations, continuity identity, and category trees into a new headless workspace package `@yumeshelf/library` (`packages/yume-library/`), leaving MultiOS `GameRunnerManager` isolated in `docs/specs/33.2-multios-game-runner-package`:
1. Move engine-manifest title resolution (`title-resolver/*`, `title-pipeline/*`) and platform-aware executable/bundle tree scanning into `@yumeshelf/engine` over async `IFileSystem` and platform-aware path helpers, unifying `WRAPPER_DIRECTORY_NAMES` and `(RJ|VJ|BJ|RE)\d{6,8}` regexes.
2. Scaffold `@yumeshelf/library` (`packages/yume-library/`, `"sideEffects": false`, zero `electron`/`src/` imports, `0` `any`, zero `[key: string]: any`), exposing a browser-safe `@yumeshelf/library/identity` subpath (branded `GameKey` / `LogicalGameId` / `InstanceId`, Unicode-preserving `buildContinuitySignature` / `buildDuplicateSignature`, and MultiOS path matching shared directly by `src/renderer/game-annotations.ts`) alongside headless `CategoryStore` with active in-memory read caching.
3. Extract `LibraryDatabase` migrations (`V0 -> V5`), single canonical `mergeStoredGameRecords`, bounded-concurrency `loadGamesForConfig` (`maxScanConcurrency = 16`), active in-memory cached `LibraryStore` coordinator, and decomposed domain action modules into `@yumeshelf/library` (keeping `es3Password` on `StoredGameRecord` inside `library_db.json` with a clarifying non-secret JSDoc comment).
4. Shrink `src/main/library-state/` to a ~70-line Electron `dialog` host adapter.

## User Stories
1. As a YumeShelf maintainer preparing `PRD 03` (Virtual Nested Folders) and `PRD 33.2` (MultiOS Game Runner), I want all library catalog, category, and continuity logic unified in `@yumeshelf/library` with strict TypeScript contracts and zero Electron coupling.
2. As a player with CJK or DLSite `VJ`/`BJ`/`RE` titles across Windows, Linux, and macOS, I want duplicate stacking and folder-move metadata continuity to match identically across backend scans and frontend views without Linux case-folding corruption.

## Implementation Decisions
- **Package & Subpath Structure (`ARCH-LIBRARY-SDK`):**
  - `@yumeshelf/library` (root): Headless `LibraryStore`, `CategoryStore`, `runStorageMigrations`, domain actions, `ILibraryFileSystem`, `LibraryError` (`readonly code: LibraryErrorCode`), and strict DTOs (`0` `any`, zero `[key: string]: any`, explicit named exports).
  - `@yumeshelf/library/identity`: Zero-`node:*` browser-safe subpath exporting branded ID parsers/types (`GameKey`, `LogicalGameId`, `InstanceId`), `buildContinuitySignature`, `buildDuplicateSignature`, `DLSITE_PRODUCT_CODE_RE` (`/\b(?:RJ|VJ|BJ|RE)\d{6,8}\b/i`), and `annotateGamesForDisplay`.
  - `@yumeshelf/library/node`: Exports `NodeLibraryFileSystem` (async `node:fs/promises` + `resilientRename` atomic writes, zero `fsSync` requirement).
- **Active In-Memory Cache & Single-Coordinator Persistence:** Once `LibraryStore` or `CategoryStore` loads and validates disk state, subsequent read calls return immutable snapshots from `cachedDb` / `cachedState` in $O(1)$ without disk re-reads, while all mutations serialize through the store's FIFO write queue and update cache only after atomic disk commit succeeds.
- **Instance-Scoped Migration Registry:** Replace global `registerMigrationForTest` / `resetMigrationsForTest` mutators with an optional `migrations?: readonly StorageMigration[]` parameter on `runStorageMigrations` / `createLibraryStore`.
- **Non-Secret Game-Asset ES3 Keys (`StoredGameRecord.es3Password`):** `es3Password` stores the Unity Easy Save 3 save-asset decryption key for a game (discoverable from game binaries, not a user personal password or API credential). Keep it directly in `library_db.json` (`V5` schema), while preserving existing IPC `GameEntry` stripping and log redaction; annotate `StoredGameRecord.es3Password` with a concise JSDoc comment.
- **Boundary With `33.2`:** `33.1` does NOT depend on `33.2` and leaves `src/main/game-runner/` untouched until `33.2` extracts it into `packages/yume-library/src/runner/`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - Extract `library-state` and `category-state` into `@yumeshelf/library` (`packages/yume-library/`) and engine title/executable scanners into `@yumeshelf/engine`.
  - Expand `buildContinuitySignature` and renderer `buildDuplicateSignature` to recognize `VJ`, `BJ`, and `RE` product codes alongside `RJ`, preserve Unicode CJK characters in renderer fallback duplicate signatures, and preserve POSIX path casing on Linux.
  - Resolve `getGameRecord`, `setSaveFolderOverride`, and `setGameEs3Password` against `choosePrimaryRecord` on multi-instance logical groups instead of arbitrary `Object.entries` order.
- **`PRESERVE`**: Keep `es3Password` persisted as plain text on `StoredGameRecord` in `library_db.json` alongside existing IPC `GameEntry` omission and log redaction.

## Testing Decisions
- **Headless Package Suites (`packages/yume-library/tests/`, `packages/yume-engine/tests/`):** Test cross-OS VFS scanning (`win32`, `linux`, `darwin` `.app` bundles), `V0 -> V5` migrations, cached read hit verification (asserting `fs.readFile` count equals `1` across repeated reads), bounded `maxScanConcurrency`, primary-instance targeting on duplicate groups, compile-time `@ts-expect-error` strict option/schema checks, ESM/CJS export smoke, and zero `node:` imports in `dist/identity.js`.
- **Regression Parity:** Keep ported `library-state` tests, `tests/library-state*.test.js`, `tests/category-state*.test.js`, `tests/scanner-cross-platform.test.js`, `tests/title-resolution-engine.test.js`, `tests/game-annotations.test.js`, and `npm run verify:deps` green.

## Out of Scope
- Extracting and hardening MultiOS `GameRunnerManager` (`src/main/game-runner/`) and persisting `runnerSettings` (split into `docs/specs/33.2-multios-game-runner-package`).
- Virtual Nested Folders & Dual Workspaces (`PRD 03`).
- Encrypting per-game `es3Password` in `EncryptedJsonVault` / `safeStorage`.

## Tickets
- `01` — Extract Platform-Aware Directory Scanner and Engine Title Resolvers to `@yumeshelf/engine` (`tickets/01-extract-engine-title-resolvers-and-platform-scanner.md`)
- `02` — Scaffold `@yumeshelf/library` With Browser-Safe Identity Subpath and Cached `CategoryStore` (`tickets/02-scaffold-yume-library-identity-and-category-store.md`)
- `03` — Extract Strictly Typed Migrations, Bounded `LibraryLoader`, and Cached `LibraryStore` (`tickets/03-extract-library-migrations-loader-and-cached-coordinator.md`)
- `04` — Decompose Domain Actions, Fix Primary-Instance Targeting, and Cut Over `src/main/` to Thin Host Adapter (`tickets/04-decompose-library-actions-and-thin-host-adapter.md`)
