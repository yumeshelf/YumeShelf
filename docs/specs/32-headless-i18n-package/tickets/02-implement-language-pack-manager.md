# 02 — Implement `LanguagePackManager` With Atomic Writes, SHA-256 Verification, and Timeout Seams

## Epic
PRD: Headless Application Internationalization & Language Pack Package (`@yumeshelf/i18n`)

## Status
planned

## Blocked by
- `01` — Scaffold `@yumeshelf/i18n` With Locale Ingress Membrane, Matcher, and VFS Seam

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Headless `LanguagePackManager` & Pure Version Comparator in `@yumeshelf/i18n`**:
  - **Files:** **[NEW]** [packages/yume-i18n/src/types.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/types.ts), **[NEW]** [packages/yume-i18n/src/version.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/version.ts), **[NEW]** [packages/yume-i18n/src/language-pack-manager.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/language-pack-manager.ts), **[MODIFY]** [packages/yume-i18n/src/index.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/index.ts)
  - **Replaces:** `LanguagePackMeta`, `LanguagePack`, `ManifestPack`, `LanguageManifest`, `LanguageState`, `normalizeLocalePack` (`L99`), `normalizeManifest` (`L138`), `summarizeLanguagePackUpdate` (`L171`), `loadLocaleDirectory` (`L193`), and `createLanguagePackServices` domain orchestration (`buildLanguageState`, `readCachedLanguageManifest`, `fetchLanguageManifest`, `installLanguagePackFromManifestEntry`, `applyLanguagePackUpdates`, `installLanguagePack`, `getLanguagePackUpdateCandidates`) in [src/main/language-packs/service.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/language-packs/service.ts).
  - Implement a pure zero-dependency default numeric comparator `compareVersions(left: string | null | undefined, right: string | null | undefined): number` in `packages/yume-i18n/src/version.ts` (re-exported from `packages/yume-i18n/src/index.ts`):
    - Sign contract: returns `< 0` when `left < right`, `0` when equal, and `> 0` when `left > right` (matching [src/shared/version-utils.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/version-utils.ts) without importing `src/`).
    - Pre-parse input ceiling: treat any operand exceeding `64` characters or `16` dot-separated parts as `'0'` (no throw, zero nested-quantifier regexes).
  - Define `I18nLogger`, `NOOP_LOGGER`, and a non-blocking `safeLog` helper in `packages/yume-i18n/src/types.ts` (matching `packages/yume-addons/src/types.ts:10-38`), re-export `I18nLogger` and `NOOP_LOGGER` from `packages/yume-i18n/src/index.ts`, and route **all** `this.logger` emissions inside `LanguagePackManager` through `safeLog(this.logger, level, message, () => (...))` so zero metadata objects are allocated when `logger === NOOP_LOGGER` and a throwing host logger never aborts pack loading or updates:
    ```ts
    export interface I18nLogger {
      debug?(message: string, meta?: Readonly<Record<string, unknown>>): void;
      info?(message: string, meta?: Readonly<Record<string, unknown>>): void;
      warn?(message: string, meta?: Readonly<Record<string, unknown>>): void;
      error?(message: string, meta?: Readonly<Record<string, unknown>>): void;
    }

    export const NOOP_LOGGER: I18nLogger = Object.freeze({});

    export function safeLog(
      logger: I18nLogger | undefined,
      level: keyof I18nLogger,
      message: string,
      getMeta?: () => Readonly<Record<string, unknown>>
    ): void {
      if (!logger || logger === NOOP_LOGGER) return;
      const fn = logger[level];
      if (typeof fn !== 'function') return;
      try {
        const meta = getMeta ? getMeta() : undefined;
        fn.call(logger, message, meta);
      } catch {
        // Logger failures must never crash domain logic
      }
    }
    ```
  - Implement `LanguagePackManager` encapsulating built-in locale loading, user-installed locale loading, manifest parsing/caching, SHA-256 digest verification (injected `sha256Hex` helper so root remains Node-free), `minAppVersion` compatibility gating (via injected `compareVersions` defaulting to `packages/yume-i18n/src/version.ts`), `getLanguagePackUpdateCandidates`, `installLanguagePack`, and `applyLanguagePackUpdates` (`0` `any`, zero loose `[key: string]: any` option bags, `I18nLogger` with `NOOP_LOGGER` default):
    ```ts
    export interface LanguagePackRequestOptions {
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
    }

    export interface LanguagePackManagerOptions {
      readonly appVersion: string;
      readonly isDev?: boolean;
      readonly builtInLocalesDir: string;
      readonly userLocalesDir: string;
      readonly manifestCacheFile: string;
      readonly localManifestFile?: string | null;
      readonly localLanguagePacksDir?: string | null;
      readonly repoUrl?: string;
      readonly manifestUrl?: string;
      readonly defaultTimeoutMs?: number;
      readonly maxManifestBytes?: number; // default 2 * 1024 * 1024; downloaded Uint8Array ceiling
      readonly maxPackBytes?: number; // default 4 * 1024 * 1024; downloaded Uint8Array ceiling
      readonly fs: II18nFileSystem;
      readonly downloadBytes: (
        url: string,
        options: { timeoutMs: number; signal?: AbortSignal; maxBytes?: number }
      ) => Promise<Uint8Array>;
      readonly sha256Hex: (bytes: Uint8Array) => Promise<string> | string;
      readonly isNetworkLikeError?: (error: unknown) => boolean; // defaults to () => false
      readonly compareVersions?: (
        left: string | null | undefined,
        right: string | null | undefined
      ) => number;
      readonly logger?: I18nLogger;
    }

    export interface LanguageManifestFetchResult {
      readonly ok: true;
      readonly offline: boolean;
      readonly source: 'local' | 'remote' | 'cache';
      readonly manifest: LanguageManifest;
      readonly error: string | null;
    }

    export interface LanguagePackUpdateSummary {
      readonly code: LanguageCode;
      readonly englishName: string;
      readonly nativeName: string;
      readonly currentPackVersion: string | null;
      readonly nextPackVersion: string | null;
      readonly minAppVersion: string | null;
      readonly reviewedForAppVersion: string | null;
    }

    export interface LanguagePackUpdateCandidate {
      readonly summary: LanguagePackUpdateSummary;
      readonly manifestEntry: ManifestPack;
    }

    export interface LanguagePackUpdateFailure extends Omit<LanguagePackUpdateSummary, 'code'> {
      readonly languageCode: LanguageCode;
      readonly code: I18nErrorCode;
      readonly offline: boolean;
      readonly error: string;
    }

    export interface ApplyLanguagePackUpdatesResult {
      readonly installed: LanguagePackUpdateSummary[];
      readonly failed: LanguagePackUpdateFailure[];
      readonly state: LanguageState | null;
    }
    ```
  - Validate `maxManifestBytes` and `maxPackBytes` at construction: if provided and `!Number.isFinite(value) || value <= 0`, throw `RangeError` (matching `src/main/core/http-download.ts:119-124`).
  - Enforce strict ingress normalization in `normalizeLocalePack` and `normalizeManifest`:
    - Both `normalizeLocalePack` and `normalizeManifest` MUST call `parseLanguageCode` (never `normalizeLanguageCode`), rethrowing `I18nError('INVALID_LANGUAGE_CODE')` as `I18nError('INVALID_PACK_PAYLOAD', ..., { cause })` / `I18nError('INVALID_MANIFEST', ..., { cause })`.
    - In `normalizeLocalePack`, copy `raw.strings` through `isSafeRecordKey` into a clean plain `{}` object (optionally emitting via `safeLog(this.logger, 'warn', ...)` when unsafe keys are dropped), and carry forward the legacy required-key check from `src/main/language-packs/service.ts:19, 108-114` with an `Object.hasOwn` guard and a static, path-free error message (never interpolating `sourceLabel` / raw `filePath` into `I18nError.message`; diagnostic file-path context flows strictly through `loadLocaleDirectory`'s `safeLog` warning metadata):
      ```ts
      const LOCALE_REQUIRED_STRING_KEYS = [
        'title',
        'settings',
        'lang',
        'welcome',
        'welcome_desc',
        'placeholders',
      ] as const;

      // Inside normalizeLocalePack(raw, ...), after populating prototype-safe `safeStrings`:
      const missingKeys = LOCALE_REQUIRED_STRING_KEYS.filter((key) => {
        if (!Object.hasOwn(safeStrings, key)) return true;
        if (key === 'placeholders') {
          return !Array.isArray(safeStrings.placeholders) || safeStrings.placeholders.length === 0;
        }
        const value = safeStrings[key];
        return typeof value !== 'string' || value.trim().length === 0;
      });
      if (missingKeys.length > 0) {
        throw new I18nError(
          'INVALID_PACK_PAYLOAD',
          `Locale pack is missing required keys: ${missingKeys.join(', ')}.`
        );
      }
      ```
    - In `normalizeManifest`, verify `typeof entry.downloadUrl === 'string'`, parse via `new URL(...)` inside `try/catch`, enforce `parsed.protocol === 'https:'`, reject embedded credentials (`parsed.username !== '' || parsed.password !== ''`), store `parsed.href`, and throw static `I18nError('INVALID_MANIFEST', ...)` messages that never echo raw URL or credentials.
  - Preserve warning diagnostic parity with `src/main/core/shared-io.ts:426-432` (`readJsonFile`), `src/installer-shell/main.ts:142-150`, and `src/main/language-packs/service.ts` using a small local browser-safe `getErrorCode(err: unknown): string | undefined` helper inside `language-pack-manager.ts` (zero `node:*` or `src/` imports) to check `code !== 'ENOENT'` on **both** `this.fs.readdir(...)` and `this.fs.readFile(...)` as well as corrupt/invalid payloads (skipping `ENOENT` / `exists === false` silently without warning, and emitting `safeLog(this.logger, 'warn', ...)` for all non-`ENOENT` I/O errors and parse/schema failures):
    - `loadLocaleDirectory` (replaces `service.ts:207-213`): skip `readdir` errors silently only when `error?.code === 'ENOENT'`; for any non-`ENOENT` `readdir` failure (e.g., `EACCES`, `EPERM`, `EIO`, `ENOTDIR`), emit `safeLog(this.logger, 'warn', 'Skipping unreadable locale directory', () => ({ dir: dirPath, code: getErrorCode(error), error }))` before returning `[]`. For each individual file, wrap `readFile`/`JSON.parse`/`normalizeLocalePack` in its own `try/catch` (skipping `ENOENT` silently if a file disappears between `readdir` and `readFile`), emitting `safeLog(this.logger, 'warn', 'Skipping invalid locale file', () => ({ file: filePath, code: getErrorCode(error), error }))` so one corrupt or unreadable file never drops remaining valid packs.
    - `readCachedLanguageManifest` (replaces `service.ts:264-267`): skip missing `manifestCacheFile` (`error?.code === 'ENOENT'` / `exists === false`) silently; for non-`ENOENT` `readFile` errors (e.g., `EACCES`, `EIO`, `EISDIR`) as well as `JSON.parse` or `normalizeManifest` failures, emit `safeLog(this.logger, 'warn', 'Ignoring invalid cached manifest', () => ({ file: this.manifestCacheFile, code: getErrorCode(error), error }))`.
    - `fetchLanguageManifest` local dev manifest (replaces `service.ts:277-279`): skip missing `localManifestFile` (`error?.code === 'ENOENT'` / `exists === false`) silently; for non-`ENOENT` `readFile` errors as well as `JSON.parse` or `normalizeManifest` failures, emit `safeLog(this.logger, 'warn', 'Ignoring invalid local dev manifest', () => ({ file: localManifestFile, code: getErrorCode(error), error }))`.
  - Enforce exact method return-vs-throw and `AbortSignal` cancellation contracts:
    - **`fetchLanguageManifest(options?: LanguagePackRequestOptions): Promise<LanguageManifestFetchResult>`**:
      - Call `options?.signal?.throwIfAborted()` at the top of `fetchLanguageManifest` (before probing `localManifestFile` in `isDev` mode). Valid local (when `isDev === true && localManifestFile`) or remote manifest returns `{ ok: true, offline: false, source: 'local' | 'remote', manifest, error: null }`.
      - Isolate the `try/catch` around `options?.signal?.throwIfAborted(); this.downloadBytes(...)` from `decodeAndParseManifest`, `normalizeManifest`, `options?.signal?.throwIfAborted()`, and `this.fs.writeFileAtomic(this.manifestCacheFile, ...)` (passing `maxBytes: this.maxManifestBytes` to `downloadBytes` and `{ rootDir: dirnameCrossPlatform(this.manifestCacheFile), signal: options?.signal }` to `writeFileAtomic`, using browser-safe `dirnameCrossPlatform` from `packages/yume-i18n/src/vfs.ts` with zero `node:path` imports in `dist/index.js`) so post-download parse/validation/FS write errors and `AbortSignal` cancellations never fall back to `manifestCacheFile`:
        ```ts
        let bytes: Uint8Array;
        try {
          options?.signal?.throwIfAborted();
          bytes = await this.downloadBytes(this.manifestUrl, {
            timeoutMs: effectiveTimeoutMs,
            signal: options?.signal,
            maxBytes: this.maxManifestBytes,
          });
        } catch (err: unknown) {
          if (err instanceof I18nError) throw err;
          if (options?.signal?.aborted) throw err;
          if (this.isNetworkLikeError(err)) {
            const cached = await this.readCachedLanguageManifest();
            options?.signal?.throwIfAborted();
            if (cached) {
              return {
                ok: true,
                offline: true,
                source: 'cache',
                manifest: cached,
                error: err instanceof Error ? err.message : String(err),
              };
            }
            throw new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest while offline.', {
              cause: err,
              offline: true,
            });
          }
          throw new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest.', {
            cause: err,
            offline: false,
          });
        }

        const raw = this.decodeAndParseManifest(bytes); // throws INVALID_MANIFEST; never enters catch above
        const manifest = normalizeManifest(raw);       // throws INVALID_MANIFEST; never enters catch above
        options?.signal?.throwIfAborted();
        await this.fs.writeFileAtomic(
          this.manifestCacheFile,
          JSON.stringify(manifest, null, 2),
          { rootDir: dirnameCrossPlatform(this.manifestCacheFile), signal: options?.signal }
        ); // local FS errors propagate unchanged
        return { ok: true, offline: false, source: 'remote', manifest, error: null };
        ```
    - **`installLanguagePack(code: string, options?: LanguagePackRequestOptions): Promise<{ installedCode: LanguageCode; state: LanguageState }>`** & **`installLanguagePackFromManifestEntry`**:
      - When `isDev === true` and `localLanguagePacksDir` is configured, call `this.fs.readFileBytes(localPackPath)` directly inside `try/catch` (preserving exact raw bytes including CRLF/BOM/non-UTF-8 for `sha256Hex(bytes)` and `TextDecoder('utf-8', { fatal: true })`, avoiding TOCTOU `exists()` checks), call `options?.signal?.throwIfAborted()` immediately after `readFileBytes(localPackPath)` (before computing `sha256Hex(bytes)`), and fall through to `this.downloadBytes(..., { maxBytes: this.maxPackBytes, ... })` **only** when `getErrorCode(err) === 'ENOENT'` while rethrowing non-`ENOENT` errors (e.g., `EACCES`); otherwise pass `maxBytes: this.maxPackBytes` to `this.downloadBytes(...)`.
      - Inside `installLanguagePackFromManifestEntry`'s `downloadBytes` `catch` block, check `if (options?.signal?.aborted) throw err;` **before** `isNetworkLikeError(err)` or `new I18nError('NETWORK_ERROR', ...)` wrapping. Check `options?.signal?.throwIfAborted()` before `this.fs.writeFileAtomic(targetPath, ..., { rootDir: this.userLocalesDir, signal: options?.signal })` so an abort triggered while hashing/validating does not commit `${code}.json` to disk.
      - Normalize the injected `sha256Hex` return value before comparing against the lowercased `entry.sha256` so uppercase-hex headless adapters do not spuriously fail checksum verification:
        ```ts
        const rawDigest = await this.sha256Hex(bytes);
        const digest = typeof rawDigest === 'string' ? rawDigest.trim().toLowerCase() : '';
        if (digest !== entry.sha256) {
          throw new I18nError('CHECKSUM_MISMATCH', `Checksum verification failed for '${validatedCode}'.`);
        }
        ```
      - Throws `I18nError` with `cause` chaining (populating `offline` only on `NETWORK_ERROR` via `isNetworkLikeError(cause)`), preserving `pack.code === requestedCode` verification (`service.ts:356`) before writing `${code}.json`.
    - **`applyLanguagePackUpdates(candidates: readonly LanguagePackUpdateCandidate[], options?: LanguagePackRequestOptions): Promise<ApplyLanguagePackUpdatesResult>`**:
      - Iterates all candidates without aborting on the first non-abort failure, catching both `I18nError` and unexpected non-`I18nError` per candidate, with one explicit **rethrow-on-abort** contract: call `options?.signal?.throwIfAborted()` at the top of the `for (const candidate of candidates)` loop before invoking `installLanguagePackFromManifestEntry`, and inside the per-candidate `catch (err)` check `if (options?.signal?.aborted) throw err;` **before** calling `safeLog` or pushing to `failed[]` (so abort rethrows immediately out of the loop, `this.buildLanguageState()` is never called post-abort, no warning is logged, and no aborted candidate is recorded as `NETWORK_ERROR` / `offline: true`).
      - For non-abort unexpected non-`I18nError` catches, reuse `getErrorCode(err)` and emit a package-neutral diagnostic warning (never hardcoding `[MAIN][I18N]` inside `@yumeshelf/i18n`) via `safeLog`:
        ```ts
        const errCode = getErrorCode(err);
        safeLog(this.logger, 'warn', 'Unexpected error applying language pack update', () => ({
          code: candidate.manifestEntry.code,
          ...(errCode ? { errCode } : {}),
          error: err,
        }));
        ```
      - Record into `failed[]` (`code: err instanceof I18nError ? err.code : 'NETWORK_ERROR'`, `offline: err instanceof I18nError ? Boolean(err.offline) : isNetworkLikeError(err)`, `error: err instanceof Error ? err.message : String(err)`), check `options?.signal?.throwIfAborted()` immediately before `await this.buildLanguageState()`, and return `{ installed, failed, state: installed.length > 0 ? await this.buildLanguageState() : null }`.
  - Enforce deterministic built-in precedence (`PRESERVE`) and `isDev`-gated single-pass overlay in `buildLanguageState`:
    - Construct `locales` as a clean plain `{}` populated strictly with keys guarded by `isSafeRecordKey(pack.code)`.
    - Populate `seenCodes` from `builtInPacks` first; skip any downloaded pack in `userLocalesDir` whose `code` collides with a built-in pack so colliding downloaded packs are excluded from `installed[]` and never overwrite `locales[code]` (preserving `service.ts:230, 234, 239, 246`, `service.ts:452`, and `locale-strings.ts:105-108`).
    - Compute strings in single deterministic order `mergeLocaleStrings(englishBaseStrings, pack.strings, isDev && localOverlay ? localOverlay.strings : undefined)` and never probe `localLanguagePacksDir` or `localManifestFile` when `isDev !== true` (in `buildLanguageState`, `fetchLanguageManifest`, or `installLanguagePackFromManifestEntry`).
  - Sanitize `options.defaultTimeoutMs` at construction against `DEFAULT_TIMEOUT_MS = 8000` (matching `src/main/core/http-download.ts:112-117`) so non-positive or non-finite values (`0`, `-1`, `NaN`, `Infinity`) never become the fallback timeout for headless `downloadBytes` adapters:
    ```ts
    const DEFAULT_TIMEOUT_MS = 8000;
    const rawDefaultTimeout = options.defaultTimeoutMs;
    this.defaultTimeoutMs =
      rawDefaultTimeout !== undefined &&
      Number.isFinite(rawDefaultTimeout) &&
      rawDefaultTimeout > 0
        ? rawDefaultTimeout
        : DEFAULT_TIMEOUT_MS;
    ```
    Propagate per-call `{ timeoutMs?: number; signal?: AbortSignal }` into `fetchLanguageManifest(options?)`, `installLanguagePack(code, options?)`, and `applyLanguagePackUpdates(candidates, options?)` (sanitizing non-positive/non-finite per-call `timeoutMs` values such as `0`, `-1`, `NaN`, `Infinity` back to `this.defaultTimeoutMs`, matching `http-download.ts:112-117`, without overriding valid positive caller `options.timeoutMs`).
  - Before decoding downloaded `Uint8Array` payloads with a module-scoped `const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });`, enforce `bytes.byteLength <= maxManifestBytes` / `maxPackBytes` and reject raw UTF-16 BOMs (`0xFF 0xFE` / `0xFE 0xFF`) and raw null bytes (`bytes.includes(0)`), throwing `I18nError('INVALID_MANIFEST')` or `I18nError('INVALID_PACK_PAYLOAD')` with safe diagnostic context (observed byte length/ceiling or `'UTF-16 BOM'`/`'null byte'`, never raw buffer content). Decode strictly via `UTF8_FATAL_DECODER.decode(bytes)` (never Node `Buffer`, so root stays browser-safe and invalid UTF-8 fails deterministically as typed `I18nError`: `INVALID_MANIFEST` or `INVALID_PACK_PAYLOAD`). Write both `manifestCacheFile` and `${code}.json` pack files atomically via `fs.writeFileAtomic` with `{ rootDir, signal }` after verifying `parseLanguageCode(code)` and target directory containment:
    - In `fetchLanguageManifest()`, unconditionally serialize and write the **normalized `LanguageManifest` DTO** (`await this.fs.writeFileAtomic(this.manifestCacheFile, JSON.stringify(manifest, null, 2), { rootDir: dirnameCrossPlatform(this.manifestCacheFile), signal: options?.signal })`), never the raw parsed remote JSON object `raw` (`readCachedLanguageManifest()` at `src/main/language-packs/service.ts:259-268` always projects through `normalizeManifest(raw)`).
    - When persisting `${code}.json`, preserve safe raw validated pack JSON fields by filtering both top-level `raw` and `raw.strings` through `isSafeRecordKey` before `JSON.stringify` and writing with `{ rootDir: this.userLocalesDir, signal: options?.signal }` so unsafe prototype keys (`__proto__`, `constructor`, `prototype`) are never persisted while all safe unknown metadata fields remain intact.

- [ ] 2. **In-Memory `LanguagePackManager` Unit & Security Tests**:
  - **Files:** **[NEW]** [packages/yume-i18n/tests/language-pack-manager.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/language-pack-manager.test.ts), **[MODIFY]** [packages/yume-i18n/tests/exports-smoke.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/exports-smoke.test.ts)
  - **Public-Entrypoint-Only Import Boundary**: `packages/yume-i18n/tests/language-pack-manager.test.ts` MUST import `LanguagePackManager`, `compareVersions`, `I18nError`, `InMemoryI18nFileSystem`, and all tested DTO/option types exclusively from `../src/index.ts` (zero deep imports to `../src/language-pack-manager.ts`, `../src/version.ts`, `../src/vfs.ts`, `../src/errors.ts`, or `../src/locale-code.ts`).
  - Test `buildLanguageState` overlay precedence, `isDev` gating, and deduplication: `isDev: false` with non-null `localLanguagePacksDir` ignores local repo packs so downloaded `userLocalesDir` updates win; `isDev: false` with a valid `localManifestFile` in `InMemoryI18nFileSystem` ignores `localManifestFile` and returns `source: 'remote'`; `isDev: false` on `installLanguagePack('ja')` with non-null `localLanguagePacksDir` and a local `ja.json` present invokes `downloadBytes` rather than reading from `localLanguagePacksDir`; `isDev: true` on `installLanguagePack('ja')` with `localLanguagePacksDir` falls through to `downloadBytes` (called once) on `ENOENT` and rethrows without calling `downloadBytes` (`0` calls) on non-`ENOENT` errors (e.g., `EACCES`); `isDev: true` applies dev overlay once cleanly; `no_results: ""` falls back to English; a downloaded pack in `userLocalesDir` whose `code` collides with a built-in pack (e.g., `ja`) is excluded from `installed[]` and does not overwrite `locales['ja']`.
  - Test manifest and install security/error contracts using a single injected `isNetworkLikeError` stub (returning `true` for `ECONNRESET` and `false` for `Refused HTTPS to HTTP redirect downgrade`):
    - Path-traversal and prototype-key `code` rejections: `installLanguagePack('../evil')`, manifest/pack entries with `"code": "../evil"` or `"__proto__"` throw `I18nError('INVALID_MANIFEST')` / `I18nError('INVALID_PACK_PAYLOAD')`. Build a pack fixture via `JSON.parse` containing own `"__proto__": { "polluted": true }`, `"constructor"`, and `"prototype"` inside `strings` and assert `Object.hasOwn(..., '__proto__' | 'constructor' | 'prototype') === false` and `('polluted' in ...) === false`.
    - Constructor byte-ceiling validation (`RangeError` for `0`, `-1`, `NaN`, `Infinity` on `maxManifestBytes` / `maxPackBytes`), custom `64`-byte valid vs `65`-byte rejected and default `2 MiB + 1` / `4 MiB + 1` rejections (confirming no `manifestCacheFile` fallback on manifest rejection).
    - Fatal UTF-8 & binary payload rejections: stub `downloadBytes` with UTF-16 LE BOM (`new Uint8Array([0xff, 0xfe])`), UTF-16 BE BOM (`new Uint8Array([0xfe, 0xff])`), embedded `0x00`, and non-BOM invalid UTF-8 (`new Uint8Array([0xc3, 0x28])`); assert `fetchLanguageManifest()` rejects with `I18nError('INVALID_MANIFEST')` (no `manifestCacheFile` fallback) and `installLanguagePack('ja')` (with matching `sha256`) rejects with `I18nError('INVALID_PACK_PAYLOAD')` (never `TypeError` or `NETWORK_ERROR`).
    - Remote JSON `SyntaxError`, invalid `sha256` format, non-HTTPS `downloadUrl`, and credentialed URLs (`user:pass`, `user@`, `:pass@`) throw `I18nError('INVALID_MANIFEST')` without falling back to `manifestCacheFile`, and for credentialed URLs assert `err.message` contains neither `'user'` nor `'pass'`.
    - Network error (`ECONNRESET`) falls back to valid `manifestCacheFile` (`source: 'cache', offline: true`); redirect downgrade throws `I18nError('NETWORK_ERROR')` (`offline: false`) without falling back to `manifestCacheFile`.
    - SHA-256 mismatch throws `I18nError('CHECKSUM_MISMATCH')` without mutating `userLocalesDir`, and an injected `sha256Hex` callback returning the valid digest in uppercase hex (`digest.toUpperCase()`) succeeds.
    - **Persisted `manifestCacheFile` prototype-key round-trip**: Fetch a remote manifest built via `JSON.parse` containing own `"__proto__": { "polluted": true }`, `"constructor"`, and `"prototype"` keys at top-level and inside `packs[0]`; read back `manifestCacheFile` via `JSON.parse(await fs.readFile(manifestCacheFile))`, assert `Array.isArray(cached.packs) && cached.packs.length >= 1`, and verify individually for `cached` and each entry in `cached.packs` that `Object.hasOwn(target, '__proto__') === false`, `Object.hasOwn(target, 'constructor') === false`, `Object.hasOwn(target, 'prototype') === false`, and `('polluted' in target) === false`.
    - **Persisted `${code}.json` prototype-key round-trip & metadata preservation**: Build a valid `'ja'` pack payload via `JSON.parse` containing safe unknown metadata (e.g., `"translator": "alice"`) and unsafe own keys (`"__proto__": { "polluted": true }`, `"constructor"`, `"prototype"`) at both top-level `raw` and inside `raw.strings`, compute its matching `sha256`, call `installLanguagePack('ja')`, read back `JSON.parse(await fs.readFile(`${userLocalesDir}/ja.json`))`, and assert `persisted.translator === 'alice'`, `Object.hasOwn(persisted, key) === false` and `Object.hasOwn(persisted.strings, key) === false` for each of `'__proto__'`, `'constructor'`, `'prototype'`, and `('polluted' in ({} as Record<string, unknown>)) === false`.
    - **Downloaded `pack.code !== requestedCode` guard (`service.ts:356`)**: Configure a manifest entry for `'ja'` whose downloaded payload (with matching `sha256`) is a valid pack with `"code": "fr"`; assert `installLanguagePack('ja')` rejects with `I18nError` where `err.code === 'INVALID_PACK_PAYLOAD'` and `await fs.exists(`${userLocalesDir}/ja.json`) === false`.
    - **Required locale string keys (`LOCALE_REQUIRED_STRING_KEYS`) validation (`service.ts:19, 108-114`)**: Parameterize over all 6 `LOCALE_REQUIRED_STRING_KEYS` (`title`, `settings`, `lang`, `welcome`, `welcome_desc`, `placeholders`) plus a whitespace-only string value (e.g., `title: '   '`) and empty array (`placeholders: []`), asserting that (a) `installLanguagePack('ja')` (with matching `sha256`) rejects with `I18nError` where `err.code === 'INVALID_PACK_PAYLOAD'`, `err.message` names the missing key(s) without echoing any OS path, and `await fs.exists(`${userLocalesDir}/ja.json`) === false`; and (b) `buildLanguageState()` skips a locale file in `userLocalesDir` with `placeholders: []` without crashing or loading it into `locales`, and invokes `logger.warn` with `'Skipping invalid locale file'` and structured metadata asserting `meta.file` equals the offending locale file path, `meta.code === 'INVALID_PACK_PAYLOAD'`, and `meta.error instanceof I18nError && meta.error.code === 'INVALID_PACK_PAYLOAD'`.
    - Partial-batch `applyLanguagePackUpdates` continues after a `CHECKSUM_MISMATCH` and after an unexpected non-`I18nError` filesystem `EACCES` throw (with `'network'`/`'offline'` path tokens), asserting that `logger.warn` is invoked with `'Unexpected error applying language pack update'` and `{ code: ..., errCode: 'EACCES', error: ... }`, `failed[i].code === 'NETWORK_ERROR'`, `failed[i].offline === false` when the injected `isNetworkLikeError` seam guards `LOCAL_FS_ERROR_CODES`, and remaining valid candidates are installed. Also add a unit test asserting that a throwing `logger.warn` implementation does not crash `applyLanguagePackUpdates` and that `failed[]` records the failing candidate, `installed[]` includes the remaining valid candidates, and `state` is non-null.
    - **Post-download `manifestCacheFile` write-failure isolation & bare-filename `rootDir` normalization**: seed a **valid `manifestCacheFile`** in `InMemoryI18nFileSystem`, stub `fs.writeFileAtomic` to reject with `EACCES`/`ENOSPC` (with a `'network'`/`'offline'` path token), call `fetchLanguageManifest()`, and assert it rejects with the raw FS error rather than returning stale `source: 'cache'`, AND assert the pre-existing `manifestCacheFile` content remains **byte-for-byte unchanged**. Also verify bare-filename normalization indirectly through the public API by constructing `LanguagePackManager` with `manifestCacheFile: 'manifest.json'`, calling `fetchLanguageManifest()`, and asserting `fs.writeFileAtomic` receives `{ rootDir: '.' }`.
    - **Warning diagnostic parity on corrupt payloads AND non-`ENOENT` `readdir`/`readFile` failures (public-interface tests, zero internal deep imports)**: (a) `buildLanguageState()` skips a corrupt locale JSON file (excluding it while valid packs still load) and invokes `logger.warn`, emits `logger.warn` with `{ dir, code: 'EACCES', error }` when `fs.readdir` rejects with `EACCES` (while remaining silent on `ENOENT`), AND for per-file `fs.readFile` errors inside `loadLocaleDirectory` when `fs.readdir` succeeds with `[en.json, ja.json]`: when `fs.readFile(ja.json)` rejects with `{ code: 'EACCES' }`, `buildLanguageState()` still loads `en.json` and emits `logger.warn` with `'Skipping invalid locale file'` and `{ file: jaPath, code: 'EACCES', error }`, while when `fs.readFile(ja.json)` rejects with `{ code: 'ENOENT' }`, `buildLanguageState()` still loads `en.json` and emits **zero** `logger.warn` calls; (b) `fetchLanguageManifest()` under a network error with a corrupt `manifestCacheFile` invokes `logger.warn` and throws `I18nError('NETWORK_ERROR')` (`offline: true`), AND emits `logger.warn` with `{ file, code: 'EACCES', error }` when `fs.readFile(manifestCacheFile)` rejects with `EACCES` (while remaining silent on `ENOENT`); (c) `fetchLanguageManifest()` with `isDev: true` and a corrupt `localManifestFile` invokes `logger.warn` and falls through to remote (`source: 'remote'`), AND emits `logger.warn` with `{ file, code: 'EACCES', error }` when `fs.readFile(localManifestFile)` rejects with `EACCES` (while remaining silent on `ENOENT`).
  - Test `compareVersions` for `'1.3'` vs `'1.3.0'` (`=== 0`), `'3.0.0'` vs `'3.5.0'` (`< 0`), independent pre-parse guard thresholds (`65`-character string and `17`-part `'1.'.repeat(16) + '1'` treated as `'0'`), `null`/`undefined` inputs, and custom injected `compareVersions` wired through `LanguagePackManager.getLanguagePackUpdateCandidates` and `installLanguagePack`. Add explicit `MIN_APP_VERSION_UNMET` and `getLanguagePackUpdateCandidates` tests: (i) *manifest-level `entry.minAppVersion` gate*: with `appVersion: '3.0.0'` and `entry.minAppVersion: '3.5.0'`, `installLanguagePack('ja')` rejects with `I18nError` where `err.code === 'MIN_APP_VERSION_UNMET'` and `downloadBytes` for the pack URL is called `0` times (no pack download or write); (ii) *pack-payload-level `pack.minAppVersion` gate*: with `appVersion: '3.0.0'`, `entry.minAppVersion: null`, and downloaded pack payload `minAppVersion: '3.5.0'` (with matching `sha256`), `installLanguagePack('ja')` rejects with `I18nError` where `err.code === 'MIN_APP_VERSION_UNMET'` and ``await fs.exists(`${userLocalesDir}/ja.json`) === false``; and (iii) *`getLanguagePackUpdateCandidates` filtering matrix*: returns `[]` for `null`/invalid `languageState` or `manifest`, skips installed packs absent from the manifest, skips packs with `manifestEntry.minAppVersion > appVersion`, skips packs with `manifestEntry.packVersion <= installedPack.packVersion` (both equal and older versions), and returns the exact `{ manifestEntry, summary }` DTO (with `currentPackVersion`, `nextPackVersion`, `minAppVersion`, `reviewedForAppVersion`) for a newer compatible pack.
  - Test constructor `defaultTimeoutMs` sanitization (`0`, `-1`, `NaN`, `Infinity` -> `downloadBytes` receives `timeoutMs: 8000` when per-call `options.timeoutMs` is omitted or invalid), caller `timeoutMs: 50` + `AbortSignal` propagation, and mid-flight cancellation deterministically with zero real sleeps/timers using `const controller = new AbortController()` across all three public methods: (a) `fetchLanguageManifest({ timeoutMs: 50, signal: controller.signal })` forwards `{ timeoutMs: 50, maxBytes: ... }` and strict `received.signal === controller.signal`; (b) isolated `installLanguagePack('ja', { timeoutMs: 50, signal: controller.signal })` produces `calls.length === 2` on `downloadBytes` with both hop 0 (manifest URL) and hop 1 (pack `downloadUrl`) receiving `timeoutMs: 50` and strict `received.signal === controller.signal`; (c) `applyLanguagePackUpdates(candidates, { timeoutMs: 50, signal: controller.signal })` forwards `timeoutMs: 50` and strict `received.signal === controller.signal` for every candidate; and (d) abort a real `AbortController` with custom reason `new Error('offline')` / `'offline'` mid-flight (using deferred promises, zero real timers) across: (i) `fetchLanguageManifest` with a valid `manifestCacheFile` present — assert it rejects with the abort reason verbatim (never `source: 'cache'` or `offline: true`); (ii) `installLanguagePack` — assert `writeFileAtomic` is never called after abort; and (iii) 2-candidate `applyLanguagePackUpdates([ja, fr], { signal })` aborting during candidate 1 — assert it rejects with the abort reason verbatim, candidate 2 is never invoked, `logger.warn` is not called, and `buildLanguageState` is not called post-abort. Include compile-time `@ts-expect-error` checks on option-bag excess properties and `readonly` enforcement on `LanguageManifestFetchResult`, `LanguagePackUpdateFailure`, and `ApplyLanguagePackUpdatesResult`.
  - In `packages/yume-i18n/tests/exports-smoke.test.ts`, assert on both `../dist/index.js` (ESM) and `../dist/index.cjs` (CJS) `typeof mod[key]` for the full public runtime export list (`I18nError`, `NOOP_LOGGER`, `parseLanguageCode`, `normalizeLanguageCode`, `matchLocaleCandidate`, `mergeLocaleStrings`, `compareVersions`, `LanguagePackManager`, `InMemoryI18nFileSystem`, `MAX_LANGUAGE_CODE_LENGTH`, `MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH`) and `mod.compareVersions('1.3', '1.3.0') === 0`.

## Acceptance Criteria
- [ ] `LanguagePackManager` executes 100% in-memory over `II18nFileSystem` with zero `node:*`, `electron`, `src/`, or `console.*` references, exports `I18nLogger` and `NOOP_LOGGER` with `safeLog`-guarded diagnostics (including corrupt locale/cached-manifest/local-dev-manifest warnings AND non-`ENOENT` `readdir`/`readFile` warnings with silent `ENOENT` skips matching `readJsonFile`/`installer-shell` parity, throwing-logger isolation, and package-neutral `applyLanguagePackUpdates` warnings emitting structured `errCode` alongside `code`), atomic JSON writes with `{ rootDir, signal }` (isolating post-download `manifestCacheFile` writes from `downloadBytes` fallback; normalized `LanguageManifest` DTO to `manifestCacheFile` and prototype-key-filtered `${code}.json` preserving safe metadata), strict `parseLanguageCode` / `pack.code === requestedCode` / `LOCALE_REQUIRED_STRING_KEYS` (`Object.hasOwn` guard + path-free `I18nError` messages, with synchronized `buildLanguageState` `no_results: ""` fallback and parameterized rejection + structured `logger.warn` metadata tests) / prototype-key filtering / pre-decode byte-ceiling / BOM & fatal UTF-8 / case-insensitive `sha256` / credential-free `https:` ingress validation, single-pass `isDev`-gated overlay & `localManifestFile` precedence (including `isDev: true` local pack `ENOENT` fallthrough vs. `EACCES` rethrow tests), built-in collision preservation, `isNetworkLikeError` & `compareVersions` seams (with explicit tests for per-file `loadLocaleDirectory` `readFile` `EACCES` warning vs. silent `ENOENT` skip, dual `MIN_APP_VERSION_UNMET` gates on both manifest `entry.minAppVersion` [0 pack downloads] and downloaded `pack.minAppVersion` [no persisted file], and the full `getLanguagePackUpdateCandidates` filtering matrix), complete `AbortSignal` cancellation semantics (including `'offline'`-reason non-misclassification and `applyLanguagePackUpdates` rethrow), public-entrypoint-only imports in `packages/yume-i18n/tests/language-pack-manager.test.ts`, constructor `defaultTimeoutMs` sanitization (`0`, `-1`, `NaN`, `Infinity` -> `8000`), and caller `timeoutMs` + `maxBytes` propagation.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/i18n test && pnpm --filter @yumeshelf/i18n typecheck`.

## Verification Command
```bash
pnpm --filter @yumeshelf/i18n test && pnpm --filter @yumeshelf/i18n typecheck
```
