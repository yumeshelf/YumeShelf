# 01 — Scaffold `@yumeshelf/i18n` With Locale Ingress Membrane, Matcher, and VFS Seam

## Epic
PRD: Headless Application Internationalization & Language Pack Package (`@yumeshelf/i18n`)

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Scaffold `packages/yume-i18n/` Package Configs & Wire Workspace/Bundler/CI Configs**:
  - **Files:** **[NEW]** [packages/yume-i18n/package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/package.json), **[NEW]** [packages/yume-i18n/tsconfig.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tsconfig.json), **[NEW]** [packages/yume-i18n/tsconfig.test.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tsconfig.test.json), **[NEW]** [packages/yume-i18n/tsup.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tsup.config.ts), **[MODIFY]** [package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/package.json), **[MODIFY]** [tsconfig.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/tsconfig.json), **[MODIFY]** [tsconfig.main.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/tsconfig.main.json), **[MODIFY]** [vite.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/vite.config.ts), **[MODIFY]** [vitest.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts), **[MODIFY]** [packages/README.md](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/README.md), **[MODIFY]** [.github/workflows/test.yml](file:///d:/Projects/YumeShelf-Org/YumeShelf/.github/workflows/test.yml)
  - Configure `@yumeshelf/i18n` with `"type": "module"`, `"sideEffects": false`, `"main": "dist/index.cjs"`, `"module": "dist/index.js"`, `"types": "dist/index.d.ts"`, `"files": ["dist"]`, dual ESM/CJS `"exports"` for `.` (zero `node:*` imports), `./node` (`NodeI18nFileSystem` only), and `"./package.json": "./package.json"` (ensuring `"types"` precedes `"import"`, `"require"`, and `"default"` inside both `"."` and `"./node"`, matching [packages/yume-addons/package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/package.json) `L7-L27` and [packages/yume-playtime/package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/package.json) `L7-L20`):
    - `"build": "tsup && tsc --emitDeclarationOnly"`
    - `"typecheck": "tsc --noEmit && tsc --noEmit -p tsconfig.test.json"`
    - `"test:run": "node --experimental-strip-types --test tests/**/*.test.ts"`
    - `"test": "npm run build && npm run test:run"`
    - `tsup.config.ts`: single `defineConfig` object declaring `entry: { index: 'src/index.ts', node: 'src/node.ts' }`, `format: ['esm', 'cjs']`, `dts: false`, and `clean: true` (matching `packages/yume-playtime/tsup.config.ts:3-13` so stale chunks/declarations are cleared before `tsc --emitDeclarationOnly` runs).
    - `tsconfig.json`: `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `outDir: "./dist"`, `rootDir: "./src"`, `tsBuildInfoFile: "./dist/tsconfig.tsbuildinfo"`, `composite: true`, `declaration: true`, `declarationMap: true`, `sourceMap: true`, `esModuleInterop: true`, `skipLibCheck: true`, `forceConsistentCasingInFileNames: true`, `types: ["node"]`, `ignoreDeprecations: "6.0"`, `strict: true`, `strictNullChecks: true`, and `allowImportingTsExtensions: true` (matching `packages/yume-playtime/tsconfig.json` for `node --experimental-strip-types` relative `.ts` imports; if using `.js` relative specifiers per `packages/yume-addons/tsconfig.json`, omit `allowImportingTsExtensions`). Configure `tsconfig.test.json` mirroring `packages/yume-playtime/tsconfig.test.json` verbatim.
  - Register `@yumeshelf/i18n` in root `package.json` (`dependencies: { "@yumeshelf/i18n": "workspace:*" }`, `build:i18n`, chained inside `build:main`, `test:i18n`, and `build.files`: `"packages/yume-i18n/dist/**/*"`, `"packages/yume-i18n/package.json"`), `tsconfig.json` `paths` (`.` and `./node`), `tsconfig.main.json` `paths` + `references`, and `packages/README.md`.
  - Update [.github/workflows/test.yml](file:///d:/Projects/YumeShelf-Org/YumeShelf/.github/workflows/test.yml) directly after the `@yumeshelf/playtime` steps (`L80-L87`) and before `Run Typecheck` / `Compile Main Process` (`L89-L94`) to build, typecheck, and test `@yumeshelf/i18n` across all matrix OSes (`ubuntu-latest`, `windows-latest`, `macos-15`) so `packages/yume-i18n/dist/` declarations exist before `pnpm run compile:main`:
    ```yaml
      - name: Build i18n Package
        run: pnpm --filter @yumeshelf/i18n build

      - name: Typecheck i18n Package
        run: pnpm --filter @yumeshelf/i18n typecheck

      - name: Run i18n Unit Tests
        run: pnpm --filter @yumeshelf/i18n run test:run
    ```
  - Update [vite.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/vite.config.ts) and [vitest.config.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts): order `'@yumeshelf/i18n/node'` **before** `'@yumeshelf/i18n'` in `resolve.alias` in BOTH files (matching existing subpath alias ordering at `vite.config.ts:49-58` and `vitest.config.ts:39-48`), and update `ban-engine-runtime-in-renderer` (`vite.config.ts:18-46`, including the thrown diagnostic message at `vite.config.ts:40` to explicitly name `@yumeshelf/i18n/node`) so browser-safe root `packages/yume-i18n/src/` (excluding `node.ts`) is permitted in renderer bundles while `packages/yume-i18n/src/node.ts` is explicitly blocked.

- [ ] 2. **Link `@yumeshelf/i18n` Workspace Package**:
  - **Files:** **[MODIFY]** [pnpm-lock.yaml](file:///d:/Projects/YumeShelf-Org/YumeShelf/pnpm-lock.yaml) *(if updated)*
  - Run `pnpm install` (or `pnpm install --offline` when cached) so `node_modules/@yumeshelf/i18n` links cleanly under `nodeLinker: hoisted` for `tsconfig.main.json` project references, runtime CJS `require()`, and `scripts/verify-packaged-dependencies.js`.

- [ ] 3. **Define `I18nError`, `II18nFileSystem` Seam, `InMemoryI18nFileSystem`, and `NodeI18nFileSystem`**:
  - **Files:** **[NEW]** [packages/yume-i18n/src/errors.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/errors.ts), **[NEW]** [packages/yume-i18n/src/vfs.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/vfs.ts), **[NEW]** [packages/yume-i18n/src/node.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/node.ts)
  - **Replaces:** `writeJsonFile` (`L94`), `fsSync.existsSync` (`L334`), and direct `fs.writeFile` (`L372`) in [src/main/language-packs/service.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/language-packs/service.ts).
  - Define `I18nError` and `I18nErrorOptions` in `packages/yume-i18n/src/errors.ts`:
    ```ts
    export type I18nErrorCode =
      | 'INVALID_LANGUAGE_CODE'
      | 'PACK_NOT_FOUND'
      | 'INVALID_MANIFEST'
      | 'INVALID_PACK_PAYLOAD'
      | 'CHECKSUM_MISMATCH'
      | 'MIN_APP_VERSION_UNMET'
      | 'NETWORK_ERROR';

    export interface I18nErrorOptions {
      readonly cause?: unknown;
      readonly offline?: boolean; // populated only for NETWORK_ERROR
    }

    const I18N_ERROR_BRAND = Symbol.for('@yumeshelf/i18n/I18nError');
    const INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom');

    export class I18nError extends Error {
      readonly [I18N_ERROR_BRAND] = true;
      readonly code: I18nErrorCode;
      readonly offline?: boolean;

      constructor(code: I18nErrorCode, message: string, options?: I18nErrorOptions) {
        super(message, options);
        this.name = 'I18nError';
        this.code = code;
        if (options?.offline !== undefined) {
          this.offline = options.offline;
        }
      }

      static [Symbol.hasInstance](instance: unknown): boolean {
        return (
          typeof instance === 'object' &&
          instance !== null &&
          I18N_ERROR_BRAND in instance
        );
      }

      toJSON(): Record<string, unknown> {
        return {
          name: this.name,
          code: this.code,
          message: this.message,
          ...(this.offline !== undefined ? { offline: this.offline } : {}),
        };
      }

      [INSPECT_CUSTOM](): Record<string, unknown> {
        return this.toJSON();
      }
    }
    ```
    *(Deliberately omits raw `cause` and `stack` from `toJSON()` / `[INSPECT_CUSTOM]()`—matching `packages/yume-translator/src/errors.ts:97-111` and `packages/yume-addons/src/errors.ts:85-99` with zero `node:*` imports—so `JSON.stringify(err)` preserves structured `{ name, code, message, offline }` instead of `{}`, and `console.error(err)` / `util.inspect(err)` never dumps raw unredacted `cause` URLs, credentials, or OS paths.)*
  - Explicitly declare and export `I18nDirEntry`, `I18nWriteFileOptions`, the full `II18nFileSystem` interface, an internal pure cross-platform `dirnameCrossPlatform(filePath: string): string` helper (exported from `vfs.ts` for sibling package modules only; NOT re-exported from `packages/yume-i18n/src/index.ts`), and zero-Node `InMemoryI18nFileSystem` inside `packages/yume-i18n/src/vfs.ts` (zero `node:*` imports so in-memory tests never touch `node:fs`/`node:path`, `dist/index.js` stays browser-safe, and `./node` ships no test doubles):
    ```ts
    export interface I18nDirEntry {
      readonly name: string;
      isFile(): boolean;
    }

    export interface I18nWriteFileOptions {
      readonly rootDir?: string;
      readonly signal?: AbortSignal;
    }

    export interface II18nFileSystem {
      readdir(dirPath: string): Promise<readonly I18nDirEntry[]>;
      readFile(filePath: string): Promise<string>;
      readFileBytes(filePath: string): Promise<Uint8Array>;
      writeFileAtomic(
        filePath: string,
        data: string | Uint8Array,
        options?: I18nWriteFileOptions
      ): Promise<void>;
      exists(filePath: string): Promise<boolean>;
      mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void>;
    }

    export function dirnameCrossPlatform(filePath: string): string;
    ```
    - Implement cross-platform path joining and lexical directory-containment helpers in browser-safe `packages/yume-i18n/src/vfs.ts` as pure string normalization/containment logic (adapting only the algorithmic pattern without `node:crypto`/`node:path` imports from `packages/yume-addons/src/path-utils.ts`), keeping any `node:path`-backed helpers strictly inside `packages/yume-i18n/src/node.ts`.
    - `InMemoryI18nFileSystem.readFileBytes` MUST return a cloned `Uint8Array` (preventing caller mutation of stored bytes), and `InMemoryI18nFileSystem.writeFileAtomic` MUST call `options?.signal?.throwIfAborted()` at the top for cancellation parity with `NodeI18nFileSystem` and defensively clone incoming `Uint8Array` inputs on store (`data instanceof Uint8Array ? new Uint8Array(data) : data`) so post-write caller mutation cannot corrupt stored VFS state.
  - Implement `NodeI18nFileSystem` inside `packages/yume-i18n/src/node.ts`: `readdir` calls `this.fsOps.readdir(dirPath, { withFileTypes: true })` and maps results to `I18nDirEntry[]` (matching `src/main/language-packs/service.ts:196` so subdirectories named `foo.json/` are skipped). In `writeFileAtomic(filePath, data, options?)`: use `options.rootDir` as the **single canonical containment seam** (no redundant `allowedRoots` option on `NodeI18nFileSystemOptions`) — when `options?.rootDir` is provided, enforce lexical containment first (rejecting raw `..` segments via segment-wise checks `filePath.split(/[\\/]/).includes('..')` rather than substring `includes('..')`, post-`path.resolve` escapes, and sibling-prefix escapes like `fresh-locales-evil` against `fresh-locales`, with static non-echoing error messages), then resolve canonical paths using a missing-suffix-aware ancestor resolver (never calling `this.fsOps.realpath(options.rootDir)` directly before `mkdir`, which would fail with `ENOENT` on fresh installs when `userLocalesDir` or `language-pack-cache` does not exist yet; failing fast on `ENOTDIR`/`EACCES`, and probing `lstatFn(current)` inside the `ENOENT` branch to reject dangling symlinks immediately):
    ```ts
    interface CanonicalPathResolution {
      readonly canonicalPath: string;
      readonly existingPrefix: string;
    }

    async function resolveCanonicalWithMissingSuffix(
      targetPath: string,
      realpathFn: (p: string) => Promise<string>,
      lstatFn: (p: string) => Promise<{ isSymbolicLink(): boolean }>
    ): Promise<CanonicalPathResolution> {
      const resolved = path.resolve(targetPath);
      const missingSegments: string[] = [];
      let current = resolved;

      while (true) {
        try {
          const realAncestor = await realpathFn(current);
          return {
            canonicalPath:
              missingSegments.length > 0
                ? path.join(realAncestor, ...missingSegments.reverse())
                : realAncestor,
            existingPrefix: realAncestor,
          };
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code !== 'ENOENT') {
            throw err;
          }
          try {
            const st = await lstatFn(current);
            if (st.isSymbolicLink()) {
              throw new Error('Target path traverses a dangling symbolic link.');
            }
          } catch (lstatErr: unknown) {
            const lstatCode = (lstatErr as NodeJS.ErrnoException | null)?.code;
            if (lstatCode !== 'ENOENT') {
              throw lstatErr;
            }
          }
          const parent = path.dirname(current);
          if (parent === current) {
            throw err;
          }
          missingSegments.push(path.basename(current));
          current = parent;
        }
      }
    }
    ```
    Resolve `const rootInfo = await resolveCanonicalWithMissingSuffix(options.rootDir, this.fsOps.realpath, this.fsOps.lstat);` and `const parentInfo = await resolveCanonicalWithMissingSuffix(path.dirname(filePath), this.fsOps.realpath, this.fsOps.lstat);`, and verify `parentInfo.existingPrefix` satisfies either: (a) inclusive containment inside `rootInfo.canonicalPath` (`const rel = path.relative(rootInfo.canonicalPath, parentInfo.existingPrefix); const isContained = rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));`), OR (b) exact equality `parentInfo.existingPrefix === rootInfo.existingPrefix` (when `options.rootDir` itself does not yet exist, supporting single- and multi-level missing roots while blocking escaping symlinks below `rootDir`). Throw a static non-echoing containment error if neither holds; only after containment passes, call `this.fsOps.mkdir(parentDir, { recursive: true })`. Clamp `maxRetries` and `initialBackoffMs` in the `NodeI18nFileSystem` constructor matching `src/main/core/resilient-rename.ts:43-51` and apply the clamped values to both the primary `tmpPath -> dest` rename loop and the `EXDEV` `stagingPath -> dest` rename loop:
    ```ts
    const DEFAULT_MAX_RETRIES = 5;
    const DEFAULT_INITIAL_BACKOFF_MS = 50;

    const safeMax = Number.isFinite(options?.maxRetries)
      ? Math.trunc(options!.maxRetries!)
      : DEFAULT_MAX_RETRIES;
    this.maxRetries = Math.max(1, safeMax);

    const safeBackoff = Number.isFinite(options?.initialBackoffMs)
      ? Math.trunc(options!.initialBackoffMs!)
      : DEFAULT_INITIAL_BACKOFF_MS;
    this.initialBackoffMs = Math.max(1, safeBackoff);
    ```
    Before calling `stat`/`chmod` on a pre-existing `dest` inside `EPERM` recovery (in **both** the primary `tmpPath -> dest` loop and the `EXDEV` `stagingPath -> dest` retry loop, mirroring `src/main/core/resilient-rename.ts:35-37, 90-92`), call `this.fsOps.lstat(dest)` (ignoring `ENOENT` if `dest` disappeared concurrently) and refuse if `dest` `isSymbolicLink()`. Generate CSPRNG temp-file suffixes via `crypto.randomBytes(6).toString('hex')` instead of `Math.random()`, create the sibling temp file exclusively via `this.fsOps.open(tmpPath, 'wx')` (`O_CREAT | O_EXCL`), `writeFile(data)`, `sync()`, close, and retry rename handling `EXDEV`, `EBUSY`, `EPERM`, and `EACCES` (using the clamped `this.maxRetries`, `this.initialBackoffMs`, and `jitterFn` matching `src/main/core/resilient-rename.ts:43-51`). On `EXDEV`, check `options?.signal?.throwIfAborted()`, open `stagingPath` exclusively via `stagingHandle = await this.fsOps.open(stagingPath, 'wx')`, write `data` directly to the handle (`await stagingHandle.writeFile(data)`), call `await stagingHandle.sync()`, null-out and close (`const openStaging = stagingHandle; stagingHandle = null; await openStaging.close()`), run the retryable rename loop `stagingPath -> dest` (reusing the same `lstat(dest)` symlink-safe `EPERM` recovery), and after `stagingPath -> dest` succeeds, unlink `tmpPath` inside a local `try/catch` (ignoring `ENOENT`, without failing the committed write). Enforce `AbortSignal` cancellation throughout `writeFileAtomic`: check `options?.signal?.throwIfAborted()` before creating temp/staging files, before each `EBUSY`/`EPERM`/`EACCES` retry backoff sleep (including inside any `EXDEV` retry loop), and **again immediately after `sleepFn` returns**; whenever racing a backoff `sleepFn` promise against an `abort` listener via `Promise.race`, invoke `const sleepPromise = sleepFn(ms); sleepPromise.catch(() => {});` **inside** the `try { ... } finally { options.signal.removeEventListener('abort', onAbort); }` block so neither late rejections nor synchronous `sleepFn` throws trigger `unhandledRejection` or leak the `abort` listener, and clear the underlying `setTimeout` handle on abort inside `defaultSleep` so cancelled retries do not leave an active timer on the Node event loop. Track `tmpCreated` and `stagingCreated` booleans (setting each to `true` only *after* `this.fsOps.open(..., 'wx')` resolves) so if `open(..., 'wx')` fails with `EEXIST`/`EACCES`/`ENOSPC`, cleanup never unlinks a path it did not create. Inside the outer `catch (err)` block for **all** failures (both `AbortSignal` cancellations and non-abort errors such as `ENOSPC`, `EIO`, or terminal `EBUSY`/`EPERM`/`EACCES`), close any still-open `FileHandle` (`tmpHandle`, `stagingHandle`) **before** unlinking incomplete `tmpPath` (only if `tmpCreated`) and `stagingPath` (only if `stagingCreated`) inside nested `try/catch` blocks (ignoring `ENOENT` on unlink) so cleanup errors never mask the original error or abort reason, then **rethrow `err` verbatim**. Export a flat `NodeI18nFsOps` and strict `readonly` `NodeI18nFileSystemOptions` seam mirroring [packages/yume-addons/src/fs-adapter.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/fs-adapter.ts) (`L38-L62`, not `resilient-rename.ts`'s nested `{ promises }` shape) with an optional constructor parameter:
    ```ts
    import type * as fsPromises from 'node:fs/promises';

    export type NodeI18nFsOps = Pick<
      typeof fsPromises,
      | 'readdir'
      | 'readFile'
      | 'mkdir'
      | 'open'
      | 'rename'
      | 'unlink'
      | 'stat'
      | 'lstat'
      | 'chmod'
      | 'access'
      | 'realpath'
    >;

    export interface NodeI18nFileSystemOptions {
      readonly maxRetries?: number; // default 5
      readonly initialBackoffMs?: number; // default 50
      readonly jitterFn?: () => number;
      readonly sleepFn?: (ms: number) => Promise<void>;
      readonly fsOps?: Partial<NodeI18nFsOps>; // defaults to node:fs/promises
    }

    export class NodeI18nFileSystem implements II18nFileSystem {
      constructor(options?: NodeI18nFileSystemOptions);
    }
    ```

- [ ] 4. **Implement Browser-Safe Locale Ingress Parser, Matcher, Prototype-Safe String Merger, and Root Barrel**:
  - **Files:** **[NEW]** [packages/yume-i18n/src/locale-code.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/locale-code.ts), **[NEW]** [packages/yume-i18n/src/index.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/index.ts)
  - **Replaces:** `normalizeLanguageCode` (`L86`) and `isPlainObject` (`L90`) in [src/main/language-packs/service.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/language-packs/service.ts); `normalizeLocaleCode` (`L65`), `matchLocale` (`L72`), and `buildLocaleStrings` (`L177`) in [src/installer-shell/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/installer-shell/main.ts); inline locale normalization/key lookup and `placeholders`/`no_results` fallback merge in `resolveStringsFromState` (`L136-L185`) in [src/renderer/i18n/locale-strings.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.ts).
  - Implement small browser-safe `isPlainObject`/`isSafeRecordKey` helpers (mirroring [packages/yume-addons/src/capabilities.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/capabilities.ts)), strict ingress parsing vs. non-throwing alias lookup, and prototype-safe `mergeLocaleStrings` (`Object.create(null)` or `isSafeRecordKey` guard, `0` `any`):
    ```ts
    export type LanguageCode = string & { readonly __brand: 'LanguageCode' };
    export type LocaleStringsRecord = Readonly<Record<string, unknown>>;
    export const MAX_LANGUAGE_CODE_LENGTH = 64;
    export const MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH = 256;
    const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

    /** Display/alias-lookup only. NEVER use for filesystem paths, manifest validation, or IPC writes. */
    export function normalizeLanguageCode(raw: string): string;
    export function parseLanguageCode(raw: unknown): LanguageCode; // throws I18nError('INVALID_LANGUAGE_CODE')
    export function matchLocaleCandidate<
      T extends { readonly code: string; readonly aliases?: readonly string[] }
    >(locales: readonly T[], requestedCode: string): T | null;
    export function mergeLocaleStrings(
      base: LocaleStringsRecord,
      ...overrides: readonly (LocaleStringsRecord | undefined)[]
    ): Record<string, unknown>;
    ```
    - `parseLanguageCode(raw)` enforces `typeof raw !== 'string' || raw.length > MAX_LANGUAGE_CODE_LENGTH` **before** calling `.trim()`, `.normalize('NFC')`, `.replaceAll('_', '-')`, `.toLowerCase()`, or regex matching, then trims, applies `.normalize('NFC')`, normalizes `_` to `-`, lowercases, and rejects empty strings, `__proto__`/`constructor`/`prototype`, path separators, Windows reserved device basenames (`WINDOWS_RESERVED_BASENAME_RE.test(normalized)`), and codes not matching `/^[a-z0-9]{2,8}(?:-[a-z0-9]{1,12})*$/` by throwing `I18nError('INVALID_LANGUAGE_CODE', ...)` with static messages that do **not** echo raw untrusted input (e.g., `'Language code must be a string.'`, `'Language code exceeds maximum length of 64 characters.'`, `'Invalid language code.'`).
    - `normalizeLanguageCode(raw)` enforces `typeof raw !== 'string' || raw.length > MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH` (returning `''` immediately before any normalization) and otherwise applies `.trim().normalize('NFC').replaceAll('_', '-').toLowerCase()` (display/alias-lookup only; never throws).
    - `matchLocaleCandidate` uses `normalizeLanguageCode` (never `parseLanguageCode`) and `Set`/`Map` lookup, returns `null` immediately on empty normalized input, checks exact normalized matches first (code and aliases), and falls back to the non-empty base subtag (`normalizedRequestedCode.split('-')[0]`) without throwing.
    - `mergeLocaleStrings(base, ...overrides)` uses sequential left-to-right accumulator semantics: initialize a prototype-safe accumulator `acc` from `base` (copying only own entries passing `isSafeRecordKey`), then fold left-to-right over `overrides` (skipping `undefined` or non-plain-object overrides and unsafe keys). For `placeholders`, set `acc.placeholders = value` only when `Array.isArray(value) && value.length > 0` (otherwise leave `acc` unchanged); for `no_results`, set `acc.no_results = value` only when `typeof value === 'string' && value.length > 0` (otherwise leave `acc` unchanged); for all other keys, assign `value` directly (replacing arrays atomically, never merging by index). NEVER materialize `{ placeholders: undefined, no_results: undefined }` when neither `base` nor `overrides` contains those keys (preserving `src/renderer/i18n/locale-strings.ts:173-184` fallback parity and `src/installer-shell/main.ts:111-118, 177-191` `Record<string, string>` shape).
  - Export public symbols explicitly from `packages/yume-i18n/src/index.ts` (including `LanguageCode`, `I18nDirEntry`, `I18nWriteFileOptions`, `MAX_LANGUAGE_CODE_LENGTH`, and `MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH`; zero `node:*` imports).

- [ ] 5. **Package Entrypoint, Browser-Purity, Vite Guard & Security Ingress Tests**:
  - **Files:** **[NEW]** [packages/yume-i18n/tests/locale-code-and-vfs.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/locale-code-and-vfs.test.ts), **[NEW]** [packages/yume-i18n/tests/exports-smoke.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/exports-smoke.test.ts), **[NEW]** [src/main/core/vite-renderer-guard.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/vite-renderer-guard.test.ts)
  - **Public-Entrypoint-Only Import Boundary**: `packages/yume-i18n/tests/locale-code-and-vfs.test.ts` MUST import `I18nError`, `MAX_LANGUAGE_CODE_LENGTH`, `MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH`, `parseLanguageCode`, `normalizeLanguageCode`, `matchLocaleCandidate`, `mergeLocaleStrings`, and `InMemoryI18nFileSystem` exclusively from `../src/index.ts`, and import `NodeI18nFileSystem` (and its types) exclusively from `../src/node.ts` (zero deep imports to internal `../src/*.ts` files).
  - Verify `I18nError` serialization and custom inspection redaction by constructing `new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest.', { cause: new Error('connect failed /home/alice/secret'), offline: true })` and asserting that `JSON.stringify(err)` parses to `{ name: 'I18nError', code: 'NETWORK_ERROR', message: 'Unable to fetch language manifest.', offline: true }` without `'alice'`, and that `util.inspect(err)` (imported in the test file only via `node:util`, never in `src/`) omits `'alice'` while preserving `'I18nError'` and `'NETWORK_ERROR'`.
  - Verify `parseLanguageCode` accepts valid codes (`en`, `ja`, `zh-cn`, `pt-br`, and a valid `64`-character code), normalizes `zh_TW` -> `zh-tw`, and throws `I18nError('INVALID_LANGUAGE_CODE')` with static messages that never echo raw input (e.g., `err.message` does not contain `'secret'` or `'alice'` for `'../secret'` or `'/home/alice/evil'`) on `../secret`, `en/../../x`, `en\0`, `__proto__`, `constructor`, `prototype`, empty inputs, non-strings (`null`, `undefined`, `123`), `65`-character inputs, and case/whitespace Windows reserved device names (`'con'`, `' CON '`, `'NUL'`, `'prn'`, `'aux'`, `'Com9'`, `'Lpt9'`). Include a compile-time `@ts-expect-error` assertion verifying that an unbranded `string` is not assignable to `LanguageCode`. Verify `normalizeLanguageCode` normalizes a `256`-character input while returning `''` without throwing on `257`-character and non-string inputs.
  - Verify `matchLocaleCandidate` matches `vi` via both NFC and NFD-encoded `'tiếng việt'` / `'vietnamese'`, matches `zh` via `'simplified chinese'` / `'zh_CN'`, matches base-subtag fallback `'ja-JP'` -> `'ja'`, and returns `null` without throwing on empty/whitespace inputs, `'../evil'`, and `'__proto__'`.
  - Verify `mergeLocaleStrings` strips dangerous prototype keys, replaces arrays instead of index-merging, preserves base `placeholders` when override is `[]` and base `no_results` when override is `""`, and passes three explicit variadic/absent-key assertions: (a) `mergeLocaleStrings({ title: 'A' }, { settings: 'B' }, undefined)` returns `{ title: 'A', settings: 'B' }` with `Object.hasOwn(result, 'placeholders') === false` and `Object.hasOwn(result, 'no_results') === false`; (b) `mergeLocaleStrings({ title: 'A', placeholders: ['base'], no_results: 'Base' }, { placeholders: ['p1'], no_results: 'P1' }, { placeholders: [], no_results: '' })` yields `placeholders: ['p1']` and `no_results: 'P1'`; and (c) `mergeLocaleStrings({ title: 'A' }, { placeholders: [], no_results: '' })` omits both `placeholders` and `no_results`.
  - Verify `NodeI18nFileSystem` and `InMemoryI18nFileSystem` atomic write parity (including `readFileBytes` returning cloned `Uint8Array`, `InMemoryI18nFileSystem.writeFileAtomic` cloning incoming `Uint8Array` buffers so mutating the caller's buffer after `writeFileAtomic` leaves `readFileBytes` unchanged, and `InMemoryI18nFileSystem.writeFileAtomic` rejecting immediately when `options.signal` is already aborted), fresh-install non-existent `rootDir` creation, directory-containment rejection (Windows-safe via injected `fsOps.realpath`/`fsOps.lstat`/`fsOps.mkdir` stubs, no OS symlink privilege required, plus `lstat` refusing `isSymbolicLink()` during `EPERM` recovery), and zero `node:` / bare Node built-in imports in both `dist/index.js` and `dist/index.cjs` (verified statically in `exports-smoke.test.ts` below): for partial `fsOps` tests on `NodeI18nFileSystem`, use isolated `fs.mkdtemp(...)` temp directories with `afterEach` cleanup (`rm(..., { recursive: true, force: true })`), construct `new NodeI18nFileSystem({ fsOps, sleepFn, jitterFn })` and test:
    - **Fresh-install non-existent `rootDir` & containment matrix**: (a) *Fresh-install multi-level missing root*: call `writeFileAtomic(path.join(tmpDir, 'fresh-locales', 'sub', 'ja.json'), '{}', { rootDir: path.join(tmpDir, 'fresh-locales') })` where `fresh-locales` does **not** exist yet — assert the call resolves and `assert.equal(await fs.readFile(target, 'utf8'), '{}')`; (b) *Raw `../escape` & sibling-prefix escape*: reject `path.join(rootDir, '../escape.json')` and `path.join(tmpDir, 'fresh-locales-evil', 'ja.json')` against `rootDir: path.join(tmpDir, 'fresh-locales')` with `mkdirCalls === 0`; (c) *Branch (a) symlink escape below `rootDir`*: with `rootDir = path.join(tmpDir, 'fresh-locales')` existing and `filePath = path.join(rootDir, 'link', 'nested', 'ja.json')`, stub `fsOps.realpath` so `path.join(rootDir, 'link')` resolves outside `rootDir` — assert rejection and `mkdirCalls === 0`; (d) *Dangling symlink*: stub `fsOps.realpath` to reject with `ENOENT` on `sub` and `fsOps.lstat` to return `{ isSymbolicLink: () => true }` — assert rejection and `mkdirCalls === 0`; (e) *Non-`ENOENT` `realpath` failure*: stub `fsOps.realpath` to reject with `{ code: 'EACCES' }` on `rootDir` — assert `EACCES` propagates without walking above `rootDir` and `mkdirCalls === 0`.
    - **Retryable lock rename (`EBUSY` / `EPERM` / `EACCES`) & constructor boundary clamping**: parameterize `fsOps.rename` rejecting with `{ code: 'EBUSY' }`, `{ code: 'EPERM' }`, and `{ code: 'EACCES' }` on attempt 1 and succeeding on attempt 2; assert: (a) `fsOps.open` was invoked with `'wx'` (not `'w'`), (b) final target file contains the written payload, (c) `sleepFn` was called with the expected backoff + jitter (zero real wait timers), and (d) on terminal rename failure or write failure, the sibling `.tmp` file is unlinked via `fsOps.unlink`. Split constructor boundary clamping into two independent parameterized matrices: (1) **`maxRetries` matrix (`[0, -1, NaN]`)**: when `rename` succeeds on attempt 1, assert `rename` was called `1` time and the target file contains the payload; when `rename` rejects with `{ code: 'EBUSY' }` on attempt 1 and succeeds on attempt 2, assert that for `0` and `-1` (clamped to `1`), `rename` was called `1` time, `sleepFn` was called `0` times, and `writeFileAtomic` rejects with `EBUSY`, whereas for `NaN` (falls back to `DEFAULT_MAX_RETRIES = 5`), `rename` was called `2` times, `sleepFn` was called `1` time with a finite delay `>= 1ms`, and the target file contains the payload; (2) **`initialBackoffMs` matrix (`[0, -1, NaN]`)** with fixed `maxRetries: 2`, `jitterFn: () => 0`, and `rename` rejecting with `{ code: 'EBUSY' }` on attempt 1 then succeeding on attempt 2: assert `sleepFn` receives `1` for `0` and `-1` (clamped to `Math.max(1, ...)`) and `50` for `NaN` (`DEFAULT_INITIAL_BACKOFF_MS`), and the target file contains the payload.
    - **`AbortSignal` cancellation during retry backoff**: abort an `AbortController` with a custom reason while `writeFileAtomic` is awaiting a deferred `sleepFn` promise (including a late-rejecting `sleepFn` promise) — assert `writeFileAtomic` rejects with the abort reason verbatim, unlinks the `.tmp` file, removes the `abort` listener, and triggers zero `unhandledRejection`. Additionally, add a deterministic zero-real-wait `defaultSleep` abort test constructing `new NodeI18nFileSystem({ initialBackoffMs: 60_000, fsOps, jitterFn: () => 0 })` **without** overriding `sleepFn`, triggering `{ code: 'EBUSY' }` on attempt 1, and verifying via `setTimeout`/`clearTimeout` spying and `getEventListeners` (imported from `'node:events'`, matching `src/main/core/http-download.test.ts:3`) that `defaultSleep` actually registered the `60_000ms` timer and cleared it on abort (never aborting inside the `rename` stub, which would hit the pre-sleep `throwIfAborted()` guard before `defaultSleep` runs):
      ```ts
      // Verify defaultSleep actually scheduled the 60_000ms timer and cleared it on abort.
      let scheduledTimer: ReturnType<typeof setTimeout> | undefined;
      let scheduledDelay: number | undefined;
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const clearedTimers: unknown[] = [];

      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        scheduledDelay = ms;
        const handle = origSetTimeout(fn, ms, ...args);
        if (ms === 60_000) {
          scheduledTimer = handle;
          queueMicrotask(() => controller.abort(customAbortReason));
        }
        return handle;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
        clearedTimers.push(handle);
        return origClearTimeout(handle);
      }) as typeof clearTimeout;

      try {
        await assert.rejects(
          () => fsAdapter.writeFileAtomic(target, '{}', { signal: controller.signal }),
          (err) => err === customAbortReason
        );
        assert.equal(scheduledDelay, 60_000);
        assert.ok(scheduledTimer !== undefined && clearedTimers.includes(scheduledTimer));
        assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
        assert.equal(await fileExists(tmpPath), false);
      } finally {
        if (scheduledTimer !== undefined) origClearTimeout(scheduledTimer);
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
      ```
    - **Cross-device `EXDEV` fallback staging (`'wx'` exclusive create & cleanup)**: `fsOps.rename` rejects with `{ code: 'EXDEV' }` on attempt 1 (temp -> target):
      1. *Success path*: assert `fsOps.open` was called with `'wx'` for **both** the sibling temp file and the `EXDEV` staging file, the staging handle had `.sync()` and `.close()` called before the second rename, the final target file contains the written payload, and the original source temp file is unlinked via `fsOps.unlink`.
      2. *Failure path* (staging write or staging -> target rename fails with a non-retryable error): assert that when the staging write fails while `stagingHandle` is open, `stagingHandle.close()` is called **once** and **before** `fsOps.unlink(stagingPath)`, both the staging file and original source temp file are unlinked via `fsOps.unlink`, the final target file is not created/corrupted, and `sleepFn` was called only for retryable lock codes (zero real wait timers).
    - **Primary & `EXDEV` `EPERM` recovery `lstat(dest)` symlink refusal**: parameterize across (i) primary `tmpPath -> dest` `EPERM` and (ii) `EXDEV` fallback `stagingPath -> dest` `EPERM`, stubbing `fsOps.lstat` on `dest` to return `{ isSymbolicLink: () => true }` and spying on both `fsOps.stat` and `fsOps.chmod`; assert `writeFileAtomic` rejects with the symlink-refusal error, `stat` is called `0` times, `chmod` is called `0` times, and temp cleanup unlinks `tmpPath` (only) on the primary loop and both `stagingPath` and `tmpPath` on the `EXDEV` loop.
    - **Primary & `EXDEV` concurrent `ENOENT` on `lstat(dest)` during `EPERM` recovery**: parameterize across (i) primary `tmpPath -> dest` `EPERM` and (ii) `EXDEV` fallback `stagingPath -> dest` `EPERM`, stubbing `fsOps.lstat(dest)` to reject with `{ code: 'ENOENT' }` on attempt 1 while `fsOps.rename` returns `EPERM` on attempt 1 and succeeds on attempt 2, and spying on both `fsOps.stat` and `fsOps.chmod`; the `ENOENT` branch must short-circuit `EPERM` recovery (returning before calling `stat`/`chmod` and leaving `sleepFn` retry logic to re-attempt the rename); assert `stat` is called `0` times, `chmod` is called `0` times, and the target payload commits cleanly in both paths.
  - In `packages/yume-i18n/tests/exports-smoke.test.ts` (required because `scripts/verify-packaged-dependencies.js:167-171` skips runtime `require()` for `"type": "module"` packages), test both ESM via native `await import(...)` and CJS via `createRequire(import.meta.url)` from `'node:module'`:
    - On both `../dist/index.js` (ESM) and `../dist/index.cjs` (CJS), assert `typeof mod[key]` for the full Ticket 01 public runtime export list (`I18nError`, `parseLanguageCode`, `normalizeLanguageCode`, `matchLocaleCandidate`, `mergeLocaleStrings`, `InMemoryI18nFileSystem`, `MAX_LANGUAGE_CODE_LENGTH`, `MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH`), assert `assert.equal('NodeI18nFileSystem' in mod, false)`, invoke `mod.parseLanguageCode('../evil')`, and assert `err instanceof mod.I18nError`, `assert.equal(err.name, 'I18nError')`, and `err.code === 'INVALID_LANGUAGE_CODE'`.
    - Add cross-format `instanceof` assertions verifying that an `I18nError` thrown by `esmMod.parseLanguageCode('../evil')` satisfies `esmErr instanceof cjsMod.I18nError` and an `I18nError` thrown by `cjsMod.parseLanguageCode('../evil')` satisfies `cjsErr instanceof esmMod.I18nError`.
    - On both `../dist/node.js` (ESM) and `../dist/node.cjs` (CJS), assert `typeof mod.NodeI18nFileSystem === 'function'` and instantiate `new mod.NodeI18nFileSystem()`.
    - Statically inspect both compiled root bundles (`../dist/index.js` and `../dist/index.cjs`) on disk to assert zero `node:*` or bare Node built-in module imports:
      ```ts
      import * as fs from 'node:fs';
      import { fileURLToPath } from 'node:url';

      const NODE_BUILTIN_SPECIFIER_RE =
        /(?:\bfrom\s+['"]|\bimport\s*\(\s*['"]|\brequire\s*\(\s*['"])(?:node:|(?:fs|path|crypto|os|util|stream|buffer|module|events)(?:\/|['"]))/;

      for (const relPath of ['../dist/index.js', '../dist/index.cjs'] as const) {
        const absPath = fileURLToPath(new URL(relPath, import.meta.url));
        const source = fs.readFileSync(absPath, 'utf8');
        assert.equal(
          NODE_BUILTIN_SPECIFIER_RE.test(source),
          false,
          `${relPath} must not import node:* or bare Node built-in modules`
        );
      }
      ```
  - In `src/main/core/vite-renderer-guard.test.ts` (matched by `vitest.config.ts:26-30` `main` project with `environment: 'node'`), invoke `ban-engine-runtime-in-renderer`'s `generateBundle` hook from `vite.config.ts:18-46` with synthetic chunk module maps to prove `packages/yume-i18n/src/index.ts` and `packages/yume-i18n/src/locale-code.ts` are allowed while both POSIX `packages/yume-i18n/src/node.ts` and Windows backslash `packages\\yume-i18n\\src\\node.ts` throw `[Vite Build Error]`.

## Acceptance Criteria
- [ ] `@yumeshelf/i18n` builds, typechecks, and passes `npm run verify:deps` with `"sideEffects": false`, declaration-first `"exports"` (`"."`, `"./node"`, `"./package.json"`), zero `electron` or `src/` imports, zero `node:*` or bare Node built-in imports in `dist/index.js` and `dist/index.cjs` (verified statically in `exports-smoke.test.ts`), explicit named exports (`'NodeI18nFileSystem' in mod === false` on root), `Symbol.for('@yumeshelf/i18n/I18nError')`-branded `I18nError` with `static [Symbol.hasInstance]`, `toJSON()`, and `[Symbol.for('nodejs.util.inspect.custom')]()` (excluding raw `cause`/`stack`, verified by `JSON.stringify` and `util.inspect` redaction tests in `locale-code-and-vfs.test.ts` and cross-format `esmErr instanceof cjsMod.I18nError` / `cjsErr instanceof esmMod.I18nError` assertions in `exports-smoke.test.ts`), compile-time `@ts-expect-error` `LanguageCode` brand enforcement, full `II18nFileSystem`/`I18nDirEntry`/`I18nWriteFileOptions` signatures with `'lstat'` in `NodeI18nFsOps`, `InMemoryI18nFileSystem` defensive `Uint8Array` cloning on both `readFileBytes` and `writeFileAtomic`, public-entrypoint-only imports (zero internal deep imports) in `packages/yume-i18n/tests/locale-code-and-vfs.test.ts`, and `NodeI18nFileSystem` atomic-write tests covering `EBUSY`/`EPERM`/`EACCES` retries, independent `maxRetries` (`0`, `-1` -> `1` attempt / `0` sleeps on `EBUSY`; `NaN` -> `5`) and `initialBackoffMs` (`0`, `-1` -> `1ms`; `NaN` -> `50ms`) constructor boundary clamping, `AbortSignal` cancellation (including `defaultSleep` timer cancellation with `initialBackoffMs: 60_000`, no `sleepFn` override, `setTimeout`/`clearTimeout` spy verifying the `60_000ms` handle is scheduled and cleared, and `getEventListeners(controller.signal, 'abort').length === 0`), `EXDEV` `'wx'` fallback staging + cleanup, `EPERM` recovery `lstat(dest)` symlink-refusal (`statCalls === 0`, `chmodCalls === 0`, primary `tmpPath` / `EXDEV` `stagingPath` + `tmpPath` unlink cleanup) and parameterized concurrent `ENOENT` assertions (`statCalls === 0`, `chmodCalls === 0`) on both primary and `EXDEV` loops, fresh-install non-existent `rootDir` creation, and lexical/sibling-prefix/Branch-(a)-symlink/dangling-symlink/`EACCES` directory-containment enforcement.
- [ ] `.github/workflows/test.yml` builds (`pnpm --filter @yumeshelf/i18n build`), typechecks (`pnpm --filter @yumeshelf/i18n typecheck`), and tests (`pnpm --filter @yumeshelf/i18n run test:run`) `@yumeshelf/i18n` directly after `@yumeshelf/playtime` and before `pnpm run typecheck` / `pnpm run compile:main`.
- [ ] `vite.config.ts` and `vitest.config.ts` order `'@yumeshelf/i18n/node'` before `'@yumeshelf/i18n'`, and `vite.config.ts` permits `@yumeshelf/i18n` root in renderer bundles while blocking `@yumeshelf/i18n/node` (both POSIX and Windows backslash paths), verified by `src/main/core/vite-renderer-guard.test.ts`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/i18n test && pnpm --filter @yumeshelf/i18n typecheck && npm run build:main && npm run typecheck && npm run build:vite && npm run verify:deps && pnpm exec vitest run --project main src/main/core/vite-renderer-guard.test.ts`.

## Verification Command
```bash
pnpm --filter @yumeshelf/i18n test && pnpm --filter @yumeshelf/i18n typecheck && npm run build:main && npm run typecheck && npm run build:vite && npm run verify:deps && pnpm exec vitest run --project main src/main/core/vite-renderer-guard.test.ts
```
