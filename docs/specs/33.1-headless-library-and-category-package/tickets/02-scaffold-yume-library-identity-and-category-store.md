# 02 — Scaffold `@yumeshelf/library` With Browser-Safe Identity Subpath, Atomic JSON Store, and Stat-Cached `CategoryStore`

## Epic
PRD: Headless Library Catalog & Category Tree Package (`@yumeshelf/library`)

## Status
planned

## Blocked by
- `01` — Extract Platform-Aware Directory Scanner and Engine Title Resolvers to `@yumeshelf/engine`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1a. **Scaffold `packages/yume-library/`, Bundler/Guard Wiring, Test Runner & CI Integration**:
  - **Files:** **[NEW]** [packages/yume-library/package.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/package.json), **[NEW]** [packages/yume-library/tsconfig.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tsconfig.json), **[NEW]** [packages/yume-library/tsconfig.test.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tsconfig.test.json), **[NEW]** [packages/yume-library/tsup.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tsup.config.ts), **[NEW]** [packages/yume-library/vitest.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/vitest.config.ts), **[MODIFY]** [package.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/package.json), **[MODIFY]** [pnpm-lock.yaml](file:///D:/Projects/YumeShelf-Org/YumeShelf/pnpm-lock.yaml), **[MODIFY]** [tsconfig.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/tsconfig.json), **[MODIFY]** [tsconfig.main.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/tsconfig.main.json), **[MODIFY]** [vite.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/vite.config.ts), **[MODIFY]** [vitest.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts), **[MODIFY]** [.github/workflows/test.yml](file:///D:/Projects/YumeShelf-Org/YumeShelf/.github/workflows/test.yml), **[MODIFY]** [src/main/core/vite-renderer-guard.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/core/vite-renderer-guard.test.ts), **[MODIFY]** [packages/README.md](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/README.md)
  - Configure `@yumeshelf/library` (`"type": "module"`, `"sideEffects": false`, `"files": ["dist"]`, top-level `"main": "dist/index.cjs"`, `"module": "dist/index.js"`, `"types": "dist/index.d.ts"`, `dependencies`: `@yumeshelf/engine`, `@yumeshelf/translator`, `@yumeshelf/addons` via `workspace:*`, and explicit `"devDependencies": { "@types/node": "^26.6.11", "tsup": "^9.0.0", "typescript": "^7.0.2", "vitest": "^5.1.2" }` matching sibling packages and root `package.json`) with exact `tsup.config.ts`, `package.json` `scripts` & `exports`, and `tsconfig` contracts:
    - `packages/yume-library/tsup.config.ts`:
      ```ts
      export default defineConfig({
        entry: {
          index: 'src/index.ts',
          identity: 'src/identity/index.ts',
          node: 'src/node.ts',
        },
        format: ['esm', 'cjs'],
        dts: false,
        clean: true,
        sourcemap: true,
        treeshake: true,
        splitting: false,
      });
      ```
    - `packages/yume-library/package.json` `scripts` & `exports`:
      ```json
      "main": "dist/index.cjs",
      "module": "dist/index.js",
      "types": "dist/index.d.ts",
      "scripts": {
        "build": "tsup && tsc --emitDeclarationOnly",
        "typecheck": "tsc --noEmit && tsc --noEmit -p tsconfig.test.json",
        "test:run": "vitest run",
        "test:smoke": "node --experimental-strip-types --test tests/exports-smoke.test.ts",
        "test": "npm run build && npm run test:run && npm run test:smoke"
      },
      "exports": {
        ".": {
          "types": "./dist/index.d.ts",
          "import": "./dist/index.js",
          "require": "./dist/index.cjs",
          "default": "./dist/index.js"
        },
        "./identity": {
          "types": "./dist/identity/index.d.ts",
          "import": "./dist/identity.js",
          "require": "./dist/identity.cjs",
          "default": "./dist/identity.js"
        },
        "./node": {
          "types": "./dist/node.d.ts",
          "import": "./dist/node.js",
          "require": "./dist/node.cjs",
          "default": "./dist/node.js"
        },
        "./package.json": "./package.json"
      }
      ```
    - `packages/yume-library/tsconfig.json`: follow `packages/yume-i18n/tsconfig.json` (`"composite": true`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"ignoreDeprecations": "6.0"`, `"outDir": "./dist"`, `"rootDir": "./src"`, `"tsBuildInfoFile": "./dist/tsconfig.tsbuildinfo"`, `"types": ["node"]`) so `tsconfig.main.json` `references` works cleanly with TypeScript `^7.0.2`.
    - `packages/yume-library/tsconfig.test.json`: configure `"extends": "./tsconfig.json"`, `"compilerOptions": { "noEmit": true, "rootDir": "./", "allowImportingTsExtensions": true }`, `"include": ["src/**/*", "tests/**/*"]`, and `"exclude": ["node_modules", "dist"]` (matching `packages/yume-engine/tsconfig.test.json` and preventing `TS6059`); mandate explicit test imports (`import { describe, it, expect, vi } from 'vitest'` vs `import { describe, it } from 'node:test'`) with zero ambient globals.
    - `packages/yume-library/vitest.config.ts`: isolate package unit-test discovery from root `vitest.config.ts` (which restricts `test.projects` to `src/*`), set `test: { environment: 'node', include: ['tests/**/*.test.ts'], exclude: ['tests/exports-smoke.test.ts'] }`, prepend longest-prefix-first self-aliases (`@yumeshelf/library/identity` -> `path.resolve(__dirname, './src/identity/index.ts')`, `@yumeshelf/library/node` -> `path.resolve(__dirname, './src/node.ts')`, `@yumeshelf/library` -> `path.resolve(__dirname, './src/index.ts')`), and resolve sibling workspace aliases relative to the repo root via `path.resolve(__dirname, '../../packages/...')` (matching root `vitest.config.ts:39-53`).
    - Run workspace linking (`pnpm install --offline`) so `node_modules/@yumeshelf/library` resolves under plain `node --test` and `scripts/verify-packaged-dependencies.js`.
  - Wire root configs and CI:
    - Root `package.json`: add `"@yumeshelf/library": "workspace:*"` in `dependencies`, add `build:library`, `test:library` (`"pnpm --filter @yumeshelf/library test"`), update `build:main` placing `build:library` after `build:engine && build:translator && build:addons && build:playtime && build:i18n` and before `compile:main`, update `test:unit` (line 61) canonically to `"test:unit": "npm run test:vitest && npm run test:library && npm run test:node"` (do **not** add `packages/yume-library/tests/` to root `vitest.config.ts`), and add `packages/yume-library/dist/**/*` and `packages/yume-library/package.json` to `build.files`.
    - `tsconfig.main.json` `paths` (longest-prefix-first) + `references`:
      ```json
      "@yumeshelf/library/identity": ["./packages/yume-library/dist/identity/index.d.ts"],
      "@yumeshelf/library/node": ["./packages/yume-library/dist/node.d.ts"],
      "@yumeshelf/library": ["./packages/yume-library/dist/index.d.ts"]
      ```
    - `tsconfig.json` `paths` (longest-prefix-first; root `tsconfig.json` has no `references` array):
      ```json
      "@yumeshelf/library/identity": ["./packages/yume-library/src/identity/index.ts"],
      "@yumeshelf/library/node": ["./packages/yume-library/src/node.ts"],
      "@yumeshelf/library": ["./packages/yume-library/src/index.ts"]
      ```
    - `vite.config.ts` & `vitest.config.ts`: longest-prefix-first aliases (`@yumeshelf/library/identity` -> `@yumeshelf/library/node` -> `@yumeshelf/library`), and `ban-engine-runtime-in-renderer` (block `packages/yume-library/src/` except anchored `normalized.startsWith('packages/yume-library/src/identity/') || normalized.includes('/packages/yume-library/src/identity/')`, with POSIX + Windows backslash + near-miss lookalike tests in `vite-renderer-guard.test.ts`).
    - `.github/workflows/test.yml`: after line 96 (`Run i18n Unit Tests`), add `Build Library Package` (`pnpm --filter @yumeshelf/library build`), `Typecheck Library Package` (`pnpm --filter @yumeshelf/library typecheck`), `Run Library Unit Tests` (`pnpm --filter @yumeshelf/library run test:run`), and `Run Library Smoke Tests` (`pnpm --filter @yumeshelf/library run test:smoke`) to avoid redundant rebuilding in CI (matching sibling packages at lines 66–96).
- [ ] 1b. **Core Runtime Primitives (`LibraryError`, `LibraryLogger`, `isSensitiveLogKey`, `ILibraryFileSystem`, `createNodeLibraryFileSystem`, `deep-freeze`, `atomic-json-store`)**:
  - **Files:** **[NEW]** [packages/yume-library/src/errors.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/errors.ts), **[NEW]** [packages/yume-library/src/logger.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/logger.ts), **[NEW]** [packages/yume-library/src/vfs.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/vfs.ts), **[NEW]** [packages/yume-library/src/node.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/node.ts), **[NEW]** [packages/yume-library/src/storage/deep-freeze.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/storage/deep-freeze.ts), **[NEW]** [packages/yume-library/src/storage/atomic-json-store.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/storage/atomic-json-store.ts)
  - In `packages/yume-library/src/logger.ts`:
    - Pin `LibraryLogger` explicitly (matching `EngineLogger` method syntax in `packages/yume-engine/src/types.ts:235-240`, intentionally tightening `context` to `Readonly<Record<string, unknown>>` while keeping method syntax bivariantly compatible) with a frozen `NOOP_LOGGER` singleton and a lazy, non-throwing `safeLog` helper mirroring `packages/yume-i18n/src/types.ts:12-29` (zero `console.*`):
      ```ts
      export interface LibraryLogger {
        debug?(message: string, context?: Readonly<Record<string, unknown>>): void;
        info?(message: string, context?: Readonly<Record<string, unknown>>): void;
        warn?(message: string, context?: Readonly<Record<string, unknown>>): void;
        error?(message: string, context?: Readonly<Record<string, unknown>>): void;
      }
      export const NOOP_LOGGER: LibraryLogger = Object.freeze({});

      export function safeLog(
        logger: LibraryLogger | undefined,
        level: keyof LibraryLogger,
        message: string,
        getContext?: () => Readonly<Record<string, unknown>>
      ): void {
        if (!logger || logger === NOOP_LOGGER) return;
        const fn = logger[level];
        if (typeof fn !== 'function') return;
        try {
          const context = getContext ? getContext() : undefined;
          fn.call(logger, message, context);
        } catch {
          // Logger failures must never crash domain logic
        }
      }
      ```
    - Define the canonical 10-key `SENSITIVE_LOG_KEYS` superset (matching `src/main/addons/addon-host-service.ts:71-82`) and separator-insensitive `isSensitiveLogKey(key: string): boolean`, and re-export `isSensitiveLogKey` explicitly from `packages/yume-library/src/index.ts`:
      ```ts
      const SENSITIVE_LOG_KEYS = new Set([
        'apikey',
        'key',
        'secret',
        'token',
        'password',
        'usedpassword',
        'es3password',
        'authorization',
        'cookie',
        'credential',
      ]);

      export function isSensitiveLogKey(key: string): boolean {
        const lower = key.toLowerCase();
        return SENSITIVE_LOG_KEYS.has(lower) || SENSITIVE_LOG_KEYS.has(lower.replace(/[_-]/g, ''));
      }
      ```
    - Ensure `CategoryStoreOptions` (and `LibraryStoreOptions`, `runStorageMigrations`, `loadGamesForConfig`, `normalizeLibraryConfigShape`, and all action modules in subsequent tickets) accept `logger?: LibraryLogger`.
  - Implement `LibraryError` in `packages/yume-library/src/errors.ts` (`readonly code: LibraryErrorCode`, `cause` chaining, dual-package `Symbol.for('@yumeshelf/library.LibraryError')` + `[Symbol.hasInstance]`, redacted `toJSON()` and `[Symbol.for('nodejs.util.inspect.custom')]` importing `isSensitiveLogKey` from `./logger.js`).
  - Implement the single shared internal `deepFreeze<T>` helper in `packages/yume-library/src/storage/deep-freeze.ts` (reused by both `CategoryStore` in Ticket `02` and `LibraryStore` in Ticket `03.2`), calling `Object.freeze(value)` **before** recursing into child properties alongside `Object.isFrozen(value)` short-circuiting and `WeakSet` cycle tracking so cyclic graphs terminate in a single pass:
    ```ts
    /** Recursively freezes plain objects/arrays. Assumes inputs are not shallow-frozen wrappers over mutable subtrees. */
    export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): Readonly<T> {
      if (value === null || typeof value !== 'object' || Object.isFrozen(value) || seen.has(value)) {
        return value as Readonly<T>;
      }
      seen.add(value);
      Object.freeze(value);
      if (Array.isArray(value)) {
        for (const item of value) {
          deepFreeze(item, seen);
        }
      } else {
        for (const key of Object.keys(value)) {
          deepFreeze((value as Record<string, unknown>)[key], seen);
        }
      }
      return value as Readonly<T>;
    }
    ```
  - In `packages/yume-library/src/vfs.ts`, define `ILibraryFileSystem` specifying optional vs. required methods for partial test/adapter mocks (matching `AtomicFsAdapter` in `src/main/core/shared-io.ts:20-30`, where `open`, `stat`, `chmod`, `rename`, `copyFile`, `unlink`, `mkdir` are optional), including `mtimeMs?: number`, optional `ino?: number` on the `stat` return type, and `readonly isNativeNodeFs?: true;`.
  - In `packages/yume-library/src/node.ts`, implement `createNodeLibraryFileSystem` with exact null-safe signature, non-enumerable `isNativeNodeFs` marker, and partial-adapter isolation:
    ```ts
    export type NodeLibraryFsPromisesLike = Partial<typeof fsPromises>;
    export function createNodeLibraryFileSystem(
      fsImpl?: NodeLibraryFsPromisesLike | null,
      renameFn?: (src: string, dest: string) => Promise<void>
    ): ILibraryFileSystem;
    ```
    - When `fsImpl` is `undefined` or `null`, bind the **entire** adapter to `node:fs/promises` (injecting `renameFn` when supplied, or bounded lock-retry default standalone; zero `fsSync`) and define `isNativeNodeFs` as **non-enumerable** so `{ ...createNodeLibraryFileSystem(), stat: customStat }` never silently propagates `isNativeNodeFs: true`:
      ```ts
      Object.defineProperty(adapter, 'isNativeNodeFs', {
        value: true,
        enumerable: false,
        writable: false,
        configurable: false,
      });
      ```
    - When `fsImpl` is a non-null partial object, omit `isNativeNodeFs` entirely and leave omitted optional methods (`rename`, `open`, `chmod`, `copyFile`, `unlink`, `mkdir`) as `undefined` rather than falling back per-method to real `node:fs/promises` (preventing mock reads from mixing with real-disk renames/unlinks).
    - Derive `exists` from `fsImpl.access` with a `stat` fallback.
  - Implement shared `storage/atomic-json-store.ts` (atomic sibling write + `fsync` + `.bak` snapshot + corrupt file quarantine + `readJsonWithBackupRecovery` + FIFO `createSerializedQueue`, zero `console.*`):
    - Add `readonly logger?: LibraryLogger` to `AtomicWriteOptions`, `QuarantineFileOptions` (forwarded by `readJsonWithBackupRecovery` into `quarantineOptions`), and `BackupRecoveryOptions`.
    - Route the storage-recovery warnings from `src/main/core/shared-io.ts` through `safeLog(options?.logger, 'warn', ...)` with structured `{ filePath, error }` context (passing the raw `Error` object so host adapters normalize it to `errorChain`) instead of swallowing them:
      - `[SHARED_IO][BACKUP_WRITE_FAIL] Failed to update rolling .bak snapshot:` (replaces `shared-io.ts:169`)
      - `[SHARED_IO][QUARANTINE_FAIL] Failed to quarantine corrupt file:` (replaces `shared-io.ts:206`)
    - Keep `readJsonFile` scoped to `src/main/core/shared-io.ts` (preserving `tests/shared-io.test.js:742,759`).
- [ ] 2. **Browser-Safe `@yumeshelf/library/identity` Subpath (Canonical `path-subsumption`, `object-guards`, Branded IDs, `getExecutableStem`, Signatures & Annotations)**:
  - **Files:** **[NEW]** [packages/yume-library/src/identity/object-guards.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/identity/object-guards.ts) (Replaces: canonical impl in [src/shared/object-guards.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/shared/object-guards.ts)), **[NEW]** [packages/yume-library/src/identity/path-subsumption.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/identity/path-subsumption.ts) (Replaces: canonical impl in [src/shared/path-subsumption.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/shared/path-subsumption.ts)), **[NEW]** [packages/yume-library/src/identity/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/identity/index.ts) (Replaces: identity logic in [src/main/library-state/continuity.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/continuity.ts) and [src/renderer/game-annotations.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/game-annotations.ts)), **[MODIFY]** [src/shared/object-guards.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/shared/object-guards.ts), **[MODIFY]** [src/shared/path-subsumption.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/shared/path-subsumption.ts), **[MODIFY]** [src/renderer/game-annotations.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/game-annotations.ts)
  - Move canonical zero-`node:*` `path-subsumption` and `object-guards` implementations into `packages/yume-library/src/identity/` and reduce `src/shared/path-subsumption.ts` and `src/shared/object-guards.ts` to thin re-exports (preserving 100% of existing exports for `app-updates`, `nsis-updater`, `window/navigation-guard`, and `src/renderer/*`).
  - Move `getExecutableStem(exePath: string): string` from `src/main/library-state/continuity.ts:92` into `packages/yume-library/src/identity/index.ts` as a zero-`node:*` pure helper exported from `@yumeshelf/library/identity` alongside `buildContinuitySignature` and `buildDuplicateSignature`.
  - Implement branded identifier types/parsers (`GameKey`, `LogicalGameId`, `InstanceId`) and canonical product-code regexes + signature builders in `@yumeshelf/library/identity` (`0` `node:*` imports, `0` runtime workspace deps):
    ```ts
    export const DLSITE_PRODUCT_CODE_RE = /(?<![A-Za-z0-9])(?:RJ|VJ|BJ|RE)\d{6,8}(?!\d)|\b\d{6,8}\b/i;
    /** Strictly for `.replace()` / `.matchAll()`; use non-global `DLSITE_PRODUCT_CODE_RE` for `.exec()` / `.test()`. */
    export const DLSITE_PRODUCT_CODE_GLOBAL_RE = /(?<![A-Za-z0-9])(?:RJ|VJ|BJ|RE)\d{6,8}(?!\d)|\b\d{6,8}\b/gi;
    ```
    - Update `normalizeComparableText` to replace `DLSITE_PRODUCT_CODE_GLOBAL_RE` with `' '` (replacing the legacy `/\b(rj\d{6,8}|\d{6,8})\b/gi` pattern).
    - Recognize `RJ`/`VJ`/`BJ`/`RE` product codes (including underscore-delimited filenames like `RY-RJ01415588_V1.0.11_EN`) and bare 6-8 digit numeric codes consistently across `buildContinuitySignature` (preserving `folder:<norm>|exe:<stem>` fallback) and `buildDuplicateSignature` (preserving `name:<norm>|exe:<stem>` fallback for renderer contract parity).
    - Preserve NFC Unicode letters (`/[^\p{L}\p{N}]+/gu`, allowing 2-char CJK stems) and strip `.app` alongside `.exe|.x86_64|.x86|.appimage|.sh`.
    - Accept optional `targetPlatform?: PlatformInput` in `annotateGamesForDisplay` using `normalizePathForPlatform` (preserving POSIX path case on `'linux'` while case-folding on `'win32'` / `'darwin'`).
  - Rewire `src/renderer/game-annotations.ts` to delegate directly to `@yumeshelf/library/identity`.
- [ ] 3. **Extract Headless `CategoryStore` With Deep-Frozen $O(1)$ Stat-Validated Caching, Shared Host Logger & Security Bounds**:
  - **Files:** **[NEW]** [packages/yume-library/src/categories/tree-utils.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/categories/tree-utils.ts) (Replaces: [src/main/category-state/tree-utils.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/category-state/tree-utils.ts)), **[NEW]** [packages/yume-library/src/categories/category-store.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/categories/category-store.ts) (Replaces: [src/main/category-state/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/category-state/index.ts)), **[NEW]** [packages/yume-library/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/index.ts), **[NEW]** [src/main/core/library-host-logger.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/core/library-host-logger.ts), **[DELETE]** [src/main/category-state/tree-utils.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/category-state/tree-utils.ts), **[MODIFY]** [src/main/category-state/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/category-state/index.ts), **[MODIFY]** [src/main/library-state/migrations.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/migrations.ts)
  - Harden `tree-utils.ts` with `isSafeRecordKey` guards on all `assignments` keys (`normalizeAssignments`, `pruneAssignments`), `maxDepth` ceiling (`64`) + `activeStack: Set<object>` cycle-detection guards across `normalizeTree` AND exported recursive helpers `flattenTree` and `removeCategorySubtree` (`0` `any`):
    - Wrap recursive descent in `try { activeStack.add(node); ... } finally { activeStack.delete(node); }` across `flattenTree`, `walk`, and `collectIds` (supporting valid DAG sibling reuse while terminating cycles).
    - Pass the current `depth` budget into `collectIds(node, depth)` so `removeCategorySubtree` shares a single depth ceiling, and guard `Array.isArray(node.children) ? node.children : []` in `flattenTree`, `walk`, and `collectIds` so malformed non-array `children` cannot throw `TypeError`.
    - Optionally emit a guarded `logger.warn?.(...)` with a structured reason code (omitting raw untrusted payloads) via injected `LibraryLogger` on `maxDepth`/cycle truncation.
  - Guard `getAssignmentsForGameId(gameId)` AND all three assignment mutation methods (`assignGameToCategory`, `assignGameCategories`, `removeGameFromCategory`) in `packages/yume-library/src/categories/category-store.ts` with `isSafeRecordKey`, `Object.hasOwn`, and shallow-copy isolation:
    ```ts
    async function getAssignmentsForGameId(gameId: string): Promise<string[]> {
      const normalizedGameId = String(gameId ?? '').trim();
      if (!isSafeRecordKey(normalizedGameId)) {
        return [];
      }
      const state = await loadCategoryState();
      return Object.hasOwn(state.assignments, normalizedGameId)
        ? [...state.assignments[normalizedGameId]]
        : [];
    }
    ```
    - `assignGameToCategory` and `removeGameFromCategory`: guard `if (!isSafeRecordKey(normalizedGameId) || !normalizedCategoryId) return { ok: false, reason: 'invalid-input' };` (matching `src/main/category-state/index.ts:254,297`).
    - `assignGameCategories`: guard `if (!isSafeRecordKey(normalizedGameId)) return { ok: false, reason: 'invalid-game-id' };` (matching `src/main/category-state/index.ts:274`).
    - Replace `state.assignments[normalizedGameId] || []` reads in `assignGameToCategory` and `removeGameFromCategory` with `Object.hasOwn(state.assignments, normalizedGameId) ? state.assignments[normalizedGameId] : []`.
    - Return shallow-copied `[...nextIds]` instead of exposing internal arrays, and annotate `getCategoryTree` as returning `Readonly<CategoryTree>`.
  - Implement `CategoryStore` with a Discriminated Union lifecycle state (`{ status: 'unloaded' } | { status: 'ready'; state: Readonly<CategoryState>; fingerprint: FileStatFingerprint | null; categoryIds: ReadonlySet<string> } | { status: 'degraded'; fallback: Readonly<CategoryState> }`, where `FileStatFingerprint` is `{ readonly size: number; readonly mtimeMs: number; readonly ino?: number }`), monotonic `commitEpoch = 0`, deep-frozen $O(1)$ cache hits, and copy-on-write mutations:
    - Increment `commitEpoch++` on every committed write-through (`persistCategoryStateDirectly` — including when post-write `fs.stat` fails and sets `fingerprint = null`) and on every degraded lifecycle transition.
    - Deep-freeze validated snapshots once on load/commit via `../storage/deep-freeze.js`; on `saveCategoryState(callerState)` write ingress, clone caller input (`structuredClone`) before calling `deepFreeze` for the internal cached snapshot so caller objects stay mutable and post-call caller mutations cannot corrupt the cache.
    - Apply immutable copy-on-write staging across all 6 mutations (`createCategory`, `renameCategory`, `deleteCategory`, `assignGameToCategory`, `assignGameCategories`, `removeGameFromCategory`) so a fresh `nextState` (`nextTree` / `nextAssignments`) is built without mutating the cached snapshot before `persistCategoryStateDirectly(nextState)` commits; if `writeAtomicJsonWithBackup` throws (`ENOSPC`/`EBUSY`/`EPERM`), the frozen `ready` snapshot remains intact and uncorrupted.
    - Add `maxDepth: 64`, `try/finally` `activeStack: Set<object>` cycle guards, and `Array.isArray(node.children)` checks to the local recursive `append` (`createCategory`) and `rename` (`renameCategory`) helpers, tracking `let hitMaxDepth = false;` so precedence is deterministic: `{ ok: true }` if matched at valid depth, else `{ ok: false, reason: 'max-depth-exceeded' }` if `hitMaxDepth` is `true`, else `{ ok: false, reason: 'parent-not-found' }` (`createCategory`) / `{ ok: false, reason: 'not-found' }` (`renameCategory`).
    - On `loadCategoryState()` when `status === 'ready'`, `fingerprint !== null`, and `stateFile` is configured, call `fs.stat(stateFile)`. Require:
      ```ts
      typeof stat?.size === 'number' && stat.size > 0 && typeof stat.mtimeMs === 'number'
      ```
      and `(size, mtimeMs)` (plus `ino` when `typeof stat.ino === 'number'`) matching `fingerprint` to return the **deep-frozen cached state reference** in $O(1)$ (`0` bytes cloned, `0` `fs.readFile`, `0` `JSON.parse`). Otherwise (when `status === 'degraded'`, `fingerprint === null`, `mtimeMs` is absent, `size === 0`, or fingerprint differs), capture `const entryEpoch = commitEpoch;` and `preStat = await fs.stat(stateFile).catch(() => null)` (falling back to `null` on `ENOENT` or transient `fs.stat` failure) immediately *before* running `readJsonWithBackupRecovery`. Assign `preStat` as cached `fingerprint` **only** when `recovery.status === 'ok'` (`size > 0 && typeof mtimeMs === 'number'`); set `fingerprint = null` unconditionally when `recovery.status === 'restored'` (since `readJsonWithBackupRecovery` atomically rewrote `stateFile` from `.bak`). On resume, commit the loaded snapshot and fingerprint to `lifecycle` **only** if `commitEpoch === entryEpoch`; if `commitEpoch !== entryEpoch`, do **not** overwrite `lifecycle` and exhaustively narrow all 3 `CategoryStore` states (`'ready'` -> return deep-frozen committed snapshot reference, `'degraded'` -> return degraded fallback, `'unloaded'` -> return loaded result without mutating `lifecycle`).
    - On write-through, if `writeAtomicJsonWithBackup` commits the primary file on disk but the subsequent `fs.stat(stateFile)` call fails or omits `mtimeMs`, set `fingerprint = null` without throwing (still incrementing `commitEpoch++`) so the already-committed write is not falsely reported as failed and the next read reloads safely from disk.
    - Use `Set` membership for $O(1)$ category existence and assignment checks.
  - **Symmetrical legacy caller update (`src/main/library-state/migrations.ts`)**: Because `CategoryStore` becomes the live host `categoryState` provider in this ticket, update `canonicalizeStoredGames` in `src/main/library-state/migrations.ts` to clone `catState.assignments` into a mutable staging map (`const nextAssignments: Record<string, string[]> = { ...initialAssignments };`) before Phase A/B reconciliation and pass `{ ...catState, assignments: nextAssignments }` to `categoryState.saveCategoryState(...)` so deep-frozen `CategoryState` returns never throw `TypeError` in strict mode.
  - Extract a single shared Electron host logger factory — **[NEW]** `src/main/core/library-host-logger.ts` exporting `createSanitizedLibraryHostLogger(options?: { target?: Partial<Pick<Console, 'debug' | 'info' | 'warn' | 'error'>> }): LibraryLogger` (defaulting `target` to `console`, matching `src/main/core/safe-console.ts:16` convention):
    - Wrap sink calls in `try/catch` (no-op on sink failure so telemetry outages never crash domain logic).
    - Enforce strict **redaction-before-path-sanitization** ordering using `isSensitiveLogKey` from `@yumeshelf/library` (10-key superset), explicit `*ErrorChain` normalization (`error` -> `errorChain` for `Error` instances while omitting raw `error`, `rollbackError`/`rollbackErr` -> `rollbackErrorChain`, `originalError` -> `originalErrorChain`, `backupError` -> `backupErrorChain`, and `cause` -> `extractSanitizedCauseChain` for any non-`undefined` value including thrown strings), and `redactSecrets` from `@yumeshelf/translator` on every `SanitizedErrorRecord` `message` and `stack`.
    - Guard plain-object recursion with `if (!isSafeRecordKey(key)) continue;` (importing `isSafeRecordKey` from `@yumeshelf/library/identity`) and a `WeakSet` cycle guard (returning `'[Circular]'`).
    - Apply `redactSecrets(sanitizeUserPaths(value))` to `message`, flat string metadata values, string arrays (`unreadableDirs`, `configuredRoots`), and string-valued `error` fields.
  - Reduce `src/main/category-state/index.ts` to a thin host adapter wiring `CategoryStore`, null-safe `createNodeLibraryFileSystem(options.fs, resilientRename)` (guarding `options.fs: null` so it never throws `TypeError`), and `createSanitizedLibraryHostLogger()` (preserving `[CATEGORY_STATE]` `errorChain` / `backupErrorChain` and `<USER_DIR>` redaction).
- [ ] 4. **Identity Parity, Stat-Cached `CategoryStore`, Shared Host Logger, Security Bounds & Built-Artifact Export Smoke Tests**:
  - **Files:** **[NEW]** [packages/yume-library/tests/helpers/recording-logger.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/helpers/recording-logger.ts), **[NEW]** [packages/yume-library/tests/identity-and-annotations.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/identity-and-annotations.test.ts), **[NEW]** [packages/yume-library/tests/category-store.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/category-store.test.ts), **[NEW]** [packages/yume-library/tests/exports-smoke.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/exports-smoke.test.ts), **[NEW]** [src/main/core/library-host-logger.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/core/library-host-logger.test.ts), **[MODIFY]** [src/renderer/game-annotations.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/game-annotations.test.ts)
  - Add a minimal shared `createRecordingLogger()` test helper under `packages/yume-library/tests/helpers/recording-logger.ts` typed strictly against `LibraryLogger` (capturing 2-argument `(message, context)` calls per level for reuse across `category-store.test.ts`, `config.test.ts`, `migrations.test.ts`, `loader.test.ts`, and all `actions-*.test.ts` suites).
  - In `packages/yume-library/tests/identity-and-annotations.test.ts` (Vitest):
    - Port the 4 identity/object-guard test cases from `src/main/library-state/scanner.test.ts` (line `45`: `buildGameKey`, `getFolderBaseName`, `getLeafFolderName`; lines `365, 372, 384`: `DANGEROUS_RECORD_KEYS`, `isSafeRecordKey`, `isPlainObject`).
    - Assert `getExecutableStem` on concrete literals across all supported OS extensions and empty input: `'/games/RPG/Game.exe' -> 'Game'`, `'C:\\games\\RPG\\Game.EXE' -> 'Game'`, `.x86_64`, `.x86`, `.AppImage`, `.sh`, `'/Applications/Game.app' -> 'Game'`, and `'' -> ''`.
    - Verify `VJ012345` / `BJ012345` / `RE012345` / `RY-RJ01415588_V1.0.11_EN` / bare numeric IDs and pure CJK titles produce deterministic continuity (`folder:`) and duplicate (`name:`) signatures, include an explicit NFC vs NFD test pair (e.g., composed vs decomposed kana/dakuten) asserting identical `normalizeComparableText`, `buildContinuitySignature`, and `buildDuplicateSignature` outputs, verify `normalizeComparableText` strips underscore-/hyphen-delimited `VJ`/`BJ`/`RE`/`RJ` codes cleanly AND returns identical strings across two consecutive calls (`lastIndex` safety), and verify Linux ext4 case-sensitive roots (`/Games` vs `/games`) do not collide.
  - In `packages/yume-library/tests/category-store.test.ts` (Vitest, importing from `@yumeshelf/library` public entrypoint):
    - Verify `CategoryStore` hits stat-validated cache with referential identity (`expect(second).toBe(first)`, `expect(Object.isFrozen(first)).toBe(true)`, `fs.readFile` count `=== 1` across repeated reads when `stat` is unchanged), write-through updates the cached fingerprint so the immediately following `loadCategoryState()` hits memory (`fs.readFile` count does not increase), a failed atomic write during `createCategory`/`renameCategory`/`assignGameToCategory` leaves the cached snapshot and fingerprint unchanged, caller-owned fixtures passed to `saveCategoryState` remain mutable (unfrozen) and post-save caller mutations do not affect subsequent `loadCategoryState()` results, and missing `mtimeMs` bypasses cache.
    - Add a deterministic deferred-promise-barrier test where a cache-miss `loadCategoryState()` suspends inside `readJsonWithBackupRecovery`, a queued write commits newer state (`F2`), and the stale load resolves (`F1`) — asserting the stale load resolves to the newer committed snapshot, a follow-up load with unchanged `fs.stat` returns the newer snapshot without incrementing `fs.readFile`, `'degraded'` state is preserved if transitioned mid-flight, and `Object.isFrozen(result) === true`.
    - Add `.bak` restore stat assertions using distinct corrupt vs restored stats (e.g., `{ size: 12, mtimeMs: 1000 }` vs `{ size: 80, mtimeMs: 2000 }`) verifying `recovery.status === 'restored'` sets `fingerprint = null` and never cache-hits on the corrupt file's `preStat`.
    - Using `createRecordingLogger()`, assert that a `.bak` write failure (`[SHARED_IO][BACKUP_WRITE_FAIL]`) and a corrupt-file quarantine failure (`[SHARED_IO][QUARANTINE_FAIL]`) each emit their `warn` event with the underlying error preserved instead of swallowing it silently.
    - Verify `createNodeLibraryFileSystem(null)` sets `isNativeNodeFs === true`, `createNodeLibraryFileSystem(mockFs)` leaves `isNativeNodeFs === undefined` and never triggers `nodeFsPromises.opendir`, `{ ...createNodeLibraryFileSystem(), stat: customStat }.isNativeNodeFs === undefined`, partial adapter `exists` fallback (`access` -> `stat`), partial adapter without `rename` (confirming no real-disk fallback), `options.fs: null` in host adapters, `ILibraryFileSystem` / `AtomicFsAdapter` type compatibility, and compile-time `@ts-expect-error` checks rejecting excess option keys.
    - Verify security bounds: `getAssignmentsForGameId` returns `[]` for `'__proto__'`, `'constructor'`, `'prototype'`, and unassigned `'toString'` (asserted before mutating `'toString'` or on a fresh `CategoryStore` instance); `assignGameToCategory`, `assignGameCategories`, and `removeGameFromCategory` reject `'__proto__'`, `'constructor'`, and `'prototype'` with their exact legacy `reason` strings (`'invalid-input'` / `'invalid-game-id'`) without throwing, polluting `Object.prototype`, or mutating cached state; for `'toString'` (allowed by `isSafeRecordKey`), verify `Object.hasOwn` own-property handling without reading or polluting `Object.prototype` (`assignGameToCategory('toString', validCatId)` resolves `{ ok: true, categoryIds: [validCatId] }` with `Object.hasOwn(state.assignments, 'toString') === true` and `typeof Object.prototype.toString === 'function'`; `assignGameCategories('toString', [validCatId])` and `[]` store/delete the own property and return `{ ok: true, categoryIds: ... }` with `[]` rather than `Object.prototype.toString`; `removeGameFromCategory('toString', validCatId)` resolves `{ ok: true, categoryIds: [] }` both when unassigned and when removing its sole assigned category, leaving `Object.hasOwn(state.assignments, 'toString') === false`); mutating the `categoryIds` array returned by `getAssignmentsForGameId`, `assignGameToCategory`, `assignGameCategories`, or `removeGameFromCategory` does not mutate cached `CategoryStore` state (shallow-copy isolation); direct calls to `flattenTree`, `removeCategorySubtree`, `createCategory`, and `renameCategory` handle valid DAG sibling reuse (`try/finally` backtracking), terminate on cyclic node graphs, handle malformed non-array `children` without throwing, and enforce deterministic `hitMaxDepth` precedence (`ok` > `max-depth-exceeded` > `parent-not-found`/`not-found`) past `maxDepth` (`64`).
  - In `src/main/core/library-host-logger.test.ts` (Vitest):
    - Unit-test `createSanitizedLibraryHostLogger()` covering injectable `target`, throwing-sink suppression (`try/catch`), `isSafeRecordKey` prototype-key skipping, 10-key separator-insensitive `isSensitiveLogKey` masking (`es3Password`, `es3_password`, `es3-password`, `usedPassword`, `authorization`, `cookie`, `credential`, `apiKey`), `*ErrorChain` normalization (`error` -> `errorChain`, `backupError` -> `backupErrorChain`, `rollbackError`/`rollbackErr` -> `rollbackErrorChain`, `originalError` -> `originalErrorChain`, `cause`), `redactSecrets(sanitizeUserPaths(...))` on `message`, flat strings, arrays, and string-valued `error`, and `WeakSet` circular reference handling (`'[Circular]'`).
  - In `packages/yume-library/tests/exports-smoke.test.ts` (`node:test`, run strictly via `test:smoke` and excluded from `vitest.config.ts`):
    - Import compiled `dist/` artifacts directly (`import * as esmExports from '../dist/index.js'`, `import * as esmIdentity from '../dist/identity.js'`, `import * as esmNode from '../dist/node.js'`, and `require('../dist/index.cjs')` + `require('../dist/identity.cjs')` + `require('../dist/node.cjs')` via `createRequire(import.meta.url)`).
    - Assert all 9 built artifacts exist (`dist/index.d.ts`, `dist/index.js`, `dist/index.cjs`, `dist/identity/index.d.ts`, `dist/identity.js`, `dist/identity.cjs`, `dist/node.d.ts`, `dist/node.js`, `dist/node.cjs`).
    - Mirror `packages/yume-i18n/tests/exports-smoke.test.ts:9-21` by defining an explicit `EXPECTED_ROOT_EXPORTS: ReadonlyArray<readonly [string, string]>` matrix verified identically against both `../dist/index.js` (ESM) and `../dist/index.cjs` (CJS), seeded in Ticket `02` with:
      ```ts
      const EXPECTED_ROOT_EXPORTS: ReadonlyArray<readonly [string, string]> = [
        ['LibraryError', 'function'],
        ['NOOP_LOGGER', 'object'],
        ['isSensitiveLogKey', 'function'],
        ['CategoryStore', 'function'],
      ];
      ```
      *(Extended incrementally in Tickets `03.1`, `03.2`, and `04.1` as new root exports are added.)*
    - Assert cross-format `esmErr instanceof cjsExports.LibraryError` and `cjsErr instanceof esmExports.LibraryError`, `typeof mod.getExecutableStem === 'function'` on both ESM and CJS `./identity` imports, `typeof mod.createNodeLibraryFileSystem === 'function'` with callable instantiation (`createNodeLibraryFileSystem(null)`) across both ESM and CJS `./node` imports (mirroring `packages/yume-i18n/tests/exports-smoke.test.ts:79-90`), and `NODE_BUILTIN_SPECIFIER_RE` (matching both `node:` and bare Node built-in specifiers, mirroring `packages/yume-i18n/tests/exports-smoke.test.ts:23-24`) passes against **both** `dist/identity.js` and `dist/identity.cjs`.

## Acceptance Criteria
- [ ] `@yumeshelf/library`, `@yumeshelf/library/identity` (including `getExecutableStem`), and `@yumeshelf/library/node` build cleanly via `tsup && tsc --emitDeclarationOnly` with pinned `tsup.config.ts`, explicit `devDependencies` (`@types/node`, `tsup`, `typescript`, `vitest`), top-level `main`/`module`/`types`, `tsconfig.json` (`composite: true`), `tsconfig.test.json` (`rootDir: "./"`), `vitest.config.ts`, `"sideEffects": false`, `"./package.json"` export, root `test:unit` + `.github/workflows/test.yml` wiring, pinned `LibraryLogger` / frozen `NOOP_LOGGER` / non-throwing `safeLog` / exported 10-key `isSensitiveLogKey`, shared internal `storage/deep-freeze.ts`, `logger?: LibraryLogger` on `AtomicWriteOptions`/`QuarantineFileOptions`/`BackupRecoveryOptions` emitting `[SHARED_IO][BACKUP_WRITE_FAIL]` & `[SHARED_IO][QUARANTINE_FAIL]`, null-safe & isolated `createNodeLibraryFileSystem` with non-enumerable `isNativeNodeFs: true` exclusively on real `node:fs/promises`, redacted `LibraryError`, zero `electron`/`src/` imports, zero `console.*`, zero `any`, all 9 `dist/` artifacts present, `EXPECTED_ROOT_EXPORTS` + `./node` runtime `createNodeLibraryFileSystem` smoke tests verified identically across ESM and CJS, and zero `node:`/bare built-in specifiers in both `dist/identity.js` and `dist/identity.cjs`.
- [ ] `vite.config.ts` / `vitest.config.ts` aliases and `ban-engine-runtime-in-renderer` allowlist only `@yumeshelf/library/identity` and block `@yumeshelf/library` root & `/node`, verified by `vite-renderer-guard.test.ts`.
- [ ] `normalizeComparableText` strips `RJ`/`VJ`/`BJ`/`RE` and bare 6-8 digit codes via `DLSITE_PRODUCT_CODE_GLOBAL_RE` with consecutive-call idempotency and NFC/NFD equivalence; `CategoryStore` returns a deep-frozen cached state reference in $O(1)$ on valid cache hits, clones caller input on `saveCategoryState` ingress before freezing, applies COW across all 6 mutations (with legacy `src/main/library-state/migrations.ts` `canonicalizeStoredGames` cloning `catState.assignments` into a mutable staging map), guards `commitEpoch` against stale cache-miss overwrites, sets `fingerprint = null` unconditionally on `recovery.status === 'restored'` and on post-write `stat` failure, guards `getAssignmentsForGameId`, `assignGameToCategory`, `assignGameCategories`, and `removeGameFromCategory` (`isSafeRecordKey` + exact legacy rejection reasons + `Object.hasOwn` + shallow copy) and `flattenTree`/`removeCategorySubtree`/`createCategory`/`renameCategory` (`maxDepth: 64` + `try/finally` `activeStack` + `Array.isArray` + `hitMaxDepth` precedence), and skips `fs.readFile` only when `size > 0 && typeof stat.mtimeMs === 'number'` matches the cached fingerprint while preserving 100% of external corruption, `.bak` restoration, write-through/failed-write non-mutation, and post-load `ENOENT` recovery contracts.
- [ ] `src/main/core/library-host-logger.ts` (`createSanitizedLibraryHostLogger`) is wired into `src/main/category-state/index.ts` and unit-tested by `src/main/core/library-host-logger.test.ts`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/library test && pnpm --filter @yumeshelf/library typecheck && npm run build:main && npm run typecheck && npm run build:vite && pnpm exec vitest run src/renderer/game-annotations.test.ts src/shared/path-subsumption.test.ts src/main/core/vite-renderer-guard.test.ts src/main/core/library-host-logger.test.ts && node --test tests/category-state.test.js tests/category-state-concurrency.test.js tests/game-annotations.test.js && npm run verify:deps`.

## Verification Command
```bash
pnpm --filter @yumeshelf/library test && pnpm --filter @yumeshelf/library typecheck && npm run build:main && npm run typecheck && npm run build:vite && pnpm exec vitest run src/renderer/game-annotations.test.ts src/shared/path-subsumption.test.ts src/main/core/vite-renderer-guard.test.ts src/main/core/library-host-logger.test.ts && node --test tests/category-state.test.js tests/category-state-concurrency.test.js tests/game-annotations.test.js && npm run verify:deps
```
