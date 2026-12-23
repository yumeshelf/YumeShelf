# 03 — Cut Over `src/main/language-packs/`, `installer-shell`, and Renderer Matcher to `@yumeshelf/i18n`

## Epic
PRD: Headless Application Internationalization & Language Pack Package (`@yumeshelf/i18n`)

## Status
planned

## Blocked by
- `02` — Implement `LanguagePackManager` With Atomic Writes, SHA-256 Verification, and Timeout Seams

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Reduce `src/main/language-packs/service.ts` to Thin Electron Host Adapter & Propagate Startup Timeout**:
  - **Files:** **[MODIFY]** [src/main/language-packs/service.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/language-packs/service.ts), **[MODIFY]** [src/main/core/http-download.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/http-download.ts), **[MODIFY]** [src/main/startup.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts), **[MODIFY]** [src/main/ipc/controllers/translation.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.ts)
  - Replace all domain logic in `src/main/language-packs/service.ts` (including local `isPlainObject`, `writeJsonFile`, `normalizeLocalePack`, `normalizeManifest`, and `fsSync.existsSync`) with a thin host adapter instantiating `LanguagePackManager` (`@yumeshelf/i18n`) with `NodeI18nFileSystem` (`@yumeshelf/i18n/node`), `downloadBuffer`, zero-copy `sha256Hex: (bytes) => sha256Hex(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))`, `isNetworkLikeError: isOfflineNonI18nError` (guarding `LOCAL_FS_ERROR_CODES` consistently across `fetchLanguageManifest`, `installLanguagePack`, and `applyLanguagePackUpdates`, while leaving the returned public `LanguagePackServices.isNetworkLikeError` export pointing unchanged to [src/main/core/http-download.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/http-download.ts) per `service.ts:189,472`), `compareVersions: compareNumericVersions` ([src/shared/version-utils.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/version-utils.ts); switching to `compareAppReleaseVersions` follows Epic 34), `app.getVersion()`, `paths`, and a `sanitizeUserPaths`-wrapped `console`-backed `I18nLogger` (`0` `any`; `LanguagePackServicesOptions` has no `logger` field and defaults warnings to `console.warn`) that is the single owner of the `[MAIN][I18N]` prefix and sanitizes `meta` (converting `key === 'error' || value instanceof Error` into `errorChain` via `extractSanitizedCauseChain`, omitting raw `error`, skipping `__proto__`/`constructor`/`prototype`, recursively applying `sanitizeUserPaths` with a `WeakSet` cycle guard, and omitting trailing `undefined` when `meta === undefined`):
    ```ts
    import { DANGEROUS_RECORD_KEYS } from '../../shared/object-guards';

    function sanitizeLogValue(value: unknown, seen: WeakSet<object>): unknown {
      if (typeof value === 'string') {
        return sanitizeUserPaths(value);
      }
      if (value instanceof Error) {
        return extractSanitizedCauseChain(value);
      }
      if (Array.isArray(value)) {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        try {
          return value.map((item) => sanitizeLogValue(item, seen));
        } finally {
          seen.delete(value);
        }
      }
      if (value !== null && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        try {
          const sanitized: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value)) {
            if (DANGEROUS_RECORD_KEYS.has(k)) continue;
            if (k === 'error' || v instanceof Error) {
              sanitized[k === 'error' ? 'errorChain' : k] = extractSanitizedCauseChain(v);
            } else {
              sanitized[k] = sanitizeLogValue(v, seen);
            }
          }
          return sanitized;
        } finally {
          seen.delete(value);
        }
      }
      return value;
    }

    function sanitizeLogMeta(
      meta?: Readonly<Record<string, unknown>>
    ): Record<string, unknown> | undefined {
      if (!meta) return undefined;
      const seen = new WeakSet<object>([meta]);
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(meta)) {
        if (DANGEROUS_RECORD_KEYS.has(key)) continue;
        if (key === 'error' || value instanceof Error) {
          out[key === 'error' ? 'errorChain' : key] = extractSanitizedCauseChain(value);
        } else {
          out[key] = sanitizeLogValue(value, seen);
        }
      }
      return out;
    }

    const logger: I18nLogger = {
      warn: (message, meta) => {
        const safeMsg = `[MAIN][I18N] ${sanitizeUserPaths(message)}`;
        const safeMeta = sanitizeLogMeta(meta);
        if (safeMeta !== undefined) {
          console.warn(safeMsg, safeMeta);
        } else {
          console.warn(safeMsg);
        }
      },
    };
    ```
    Update `LanguagePackServices` signatures (`service.ts:183-191`) so `fetchLanguageManifest`, `installLanguagePack`, and `applyLanguagePackUpdates` accept `options?: LanguagePackRequestOptions` and drop all `any` annotations.
  - In [src/main/core/http-download.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/http-download.ts) (`isNetworkLikeError`), short-circuit deterministic non-network HTTP, protocol, redirect, and size refusal prefixes to `false` **before** substring token matching on `msg` so URLs containing `'network'` or `'offline'` never misclassify as `offline: true` cache fallbacks:
    ```ts
    const NON_NETWORK_ERROR_PREFIXES = [
      'refused https to http redirect downgrade',
      'unsupported download protocol:',
      'http ',
      'too many redirects',
      'invalid download url',
      'invalid redirect url',
      'download exceeded maximum allowed size',
    ];
    if (NON_NETWORK_ERROR_PREFIXES.some((prefix) => msg.startsWith(prefix))) {
      return false;
    }
    ```
  - Wrap `downloadBuffer` in the host `downloadBytes` adapter binding `userAgentVersion: app.getVersion()` and forwarding `maxBytes` when provided (and `requireHttps: true` once Epic 34 extends `HttpDownloadOptions`).
  - Preserve IPC contract parity with [src/shared/types/ipc.d.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts) (`L38-L90`) and [src/renderer/components/modals/LanguagePackModal.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/LanguagePackModal.tsx) (`L232-L240`), catching `I18nError`, `AbortSignal` cancellations, and unexpected **non-`I18nError`** rejections (such as `EACCES`/`ENOSPC`/`EIO`/`EBUSY` thrown by `NodeI18nFileSystem.writeFileAtomic`, `mkdir`, or `stat`) so raw OS errors containing user filesystem paths never leak across IPC:
    ```ts
    const LOCAL_FS_ERROR_CODES = new Set([
      'EACCES',
      'EPERM',
      'ENOSPC',
      'EROFS',
      'EISDIR',
      'ENOTDIR',
      'ENOENT',
      'EIO',
      'EBUSY',
      'EXDEV',
      'ELOOP',
      'EMFILE',
      'ENFILE',
      'ENAMETOOLONG',
      'EEXIST',
    ]);

    function toSafeErrorMessage(err: unknown): string {
      return sanitizeUserPaths(err instanceof Error ? err.message : err);
    }

    function isOfflineNonI18nError(err: unknown): boolean {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code).toUpperCase()
          : '';
      if (LOCAL_FS_ERROR_CODES.has(code)) {
        return false;
      }
      return isNetworkLikeError(err);
    }
    ```
    - Add a small helper `getErrorCode(err: unknown): string | undefined` (returning `sanitizeUserPaths(rawCode)` when `err` is an object with a non-empty string `code`) so host adapter unexpected-error warnings preserve OS/domain error codes alongside `extractSanitizedCauseChain(err)`.
    - In `fetchLanguageManifest(options?)`, on the **resolved** return path sanitize `result.error` when non-null (`return result.error !== null ? { ...result, error: sanitizeUserPaths(result.error) } : result;`) so `source: 'cache'` fallback errors never leak raw OS user paths across IPC. In `catch (err: unknown)`: if `options?.signal?.aborted`, resolve `{ ok: false, offline: false, source: 'none', manifest: null, error: toSafeErrorMessage(err) }` **without** calling `isOfflineNonI18nError` or `logger.warn`; else if `err instanceof I18nError`, resolve `{ ok: false, offline: Boolean(err.offline), source: 'none', manifest: null, error: toSafeErrorMessage(err) }`; otherwise compute `const errCode = getErrorCode(err);`, emit a sanitized warning via `logger.warn?.('Unexpected error fetching language manifest:', { ...(errCode ? { errCode } : {}), errorChain: extractSanitizedCauseChain(err) })` (from [src/shared/path-sanitizer.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/path-sanitizer.ts) `L37-L65`; no literal `'[MAIN][I18N] '` prefix since host `logger` owns the prefix) and resolve `{ ok: false, offline: isOfflineNonI18nError(err), source: 'none', manifest: null, error: toSafeErrorMessage(err) }`.
    - In `installLanguagePack(code, options?)`, declare `let validatedCode: LanguageCode | undefined;` and place `validatedCode = parseLanguageCode(code);` **inside** `try { ... } catch (err: unknown)` (capturing `validatedCode` only on success so raw untrusted input is never echoed in logs and direct callers receive `{ ok: false, reason: 'invalid-code', ... }` instead of a rejected promise), forward `options` explicitly to both the internal manifest fetch and pack download (so caller `{ timeoutMs, signal }` never reverts to the `8000ms` default on either hop), and in `catch (err: unknown)`: if `options?.signal?.aborted`, resolve `{ ok: false, reason: 'download', error: toSafeErrorMessage(err), offline: false }` **without** calling `isOfflineNonI18nError` or `logger.warn`; else if `err instanceof I18nError`, resolve `{ ok: false, reason: mapI18nErrorCodeToReason(err.code, Boolean(err.offline)), error: toSafeErrorMessage(err), offline: Boolean(err.offline) }` (`INVALID_LANGUAGE_CODE -> 'invalid-code'`, `MIN_APP_VERSION_UNMET -> 'not-compatible'`, `CHECKSUM_MISMATCH -> 'checksum'`, `INVALID_PACK_PAYLOAD -> 'schema'`, `INVALID_MANIFEST -> 'manifest'`, `PACK_NOT_FOUND -> 'not-found'`, `NETWORK_ERROR -> offline ? 'offline' : 'download'`); otherwise compute `const errCode = getErrorCode(err);`, emit `logger.warn?.('Unexpected error installing language pack:', { ...(validatedCode ? { code: validatedCode } : {}), ...(errCode ? { errCode } : {}), errorChain: extractSanitizedCauseChain(err) })` (no literal `'[MAIN][I18N] '` prefix), compute `const offline = isOfflineNonI18nError(err)`, and resolve `{ ok: false, reason: offline ? 'offline' : 'download', error: toSafeErrorMessage(err), offline }`.
    - In `applyLanguagePackUpdates(candidates, options?)` (typing host `failed` entries as `HostLanguagePackUpdateFailure = Partial<LanguagePackUpdateSummary> & { readonly offline: boolean; readonly error: string; readonly reason: string }` with zero `any`), wrap `await manager.applyLanguagePackUpdates(candidates, options)` in `try/catch`: on the `try` path, map each `failed[i]` entry (`LanguagePackUpdateFailure`) into `{ ...summaryFields, code: failure.languageCode, offline, error: sanitizeUserPaths(error), reason }` using the same `I18nErrorCode -> reason` mapper on `failure.code` (never wrapping per-candidate failures in a single throw); in `catch (err: unknown)`: if `options?.signal?.aborted`, resolve `{ installed: [], failed: [], state: null }` without calling `logger.warn` or `buildLanguageState()` *(this intentionally discards summaries of earlier candidates already written to disk and does not roll them back)*; otherwise (e.g., if post-loop `buildLanguageState()` or an unexpected pre-/post-loop error rejects while not aborted) compute `const errCode = getErrorCode(err);` and `const offline = isOfflineNonI18nError(err);`, emit `logger.warn?.('Unexpected error applying language pack updates:', { ...(errCode ? { errCode } : {}), errorChain: extractSanitizedCauseChain(err) })`, and resolve `{ installed: [], failed: [{ offline, error: toSafeErrorMessage(err), reason: offline ? 'offline' : 'download' }], state: null }`. Never leak unhandled `I18nError` or non-`I18nError` rejections across IPC.
  - Preserve `installLanguagePack` call flow expected by [src/main/core/app-paths.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/app-paths.test.ts) (`L347-L349`: `fetchLanguageManifest` + `installLanguagePack('ja')` invokes `downloadBuffer` 3 times total).
  - Update [src/main/startup.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts) `StartupServicesOptions` (`L9`, `L11`) so `fetchLanguageManifest` and `applyLanguagePackUpdates` accept optional `{ timeoutMs?: number; signal?: AbortSignal }`, update `triggerBackgroundChecks` (`L215`, `L221`) to pass `{ timeoutMs: startupNetworkTimeoutMs }` (`3500ms`, replacing `downloadTimeoutMs`) so startup background checks are no longer choked by an `8000ms` leaf constant, and import `sanitizeUserPaths` from `'../shared/path-sanitizer'` to sanitize the language-pack background error log at `L227`:
    ```ts
    import { sanitizeUserPaths } from '../shared/path-sanitizer';
    // ...
    } catch (error) {
      if (typeof logAppUpdateDebug === 'function') {
        await logAppUpdateDebug(
          `triggerBackgroundChecks language-pack error=${sanitizeUserPaths(String((error as { stack?: unknown } | null)?.stack || error || ''))}`
        );
      }
    }
    ```
  - Harden [src/main/ipc/controllers/translation.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.ts):
    - Import `type IpcMainInvokeEvent` (from `'electron'`), `parseLanguageCode`, `type LanguageCode` (from `'@yumeshelf/i18n'`), `isAllowedWindowNavigation` (from `'../../window/navigation-guard'`), and `sanitizeUserPaths` (from `'../../../shared/path-sanitizer'`).
    - Add a private `assertAllowedSenderFrame(event: IpcMainInvokeEvent | undefined, channel: string, options?: { readonly failClosed?: boolean }): void` method mirroring `src/main/ipc/controllers/addons.controller.ts:904-941`, throwing `new Error('disallowed-sender-frame')` when `failClosed: true` and either `event?.senderFrame?.url` is missing or `!allowedHtmlPath && !devServerUrl`.
    - Invoke `this.assertAllowedSenderFrame(event, channel, { failClosed: true })` **before** checking `if (!languagePackServices)` on **both** `get-language-pack-manifest` (`async (event: IpcMainInvokeEvent) =>`) and `install-language-pack`.
    - On `install-language-pack`, when `!languagePackServices`, return `{ ok: false, reason: 'services-unavailable', error: 'Language pack services unavailable.' }`.
    - Validate `code` via `parseLanguageCode` at the `install-language-pack` IPC boundary; on catch, compute `const safeMessage = sanitizeUserPaths(rawMessage).slice(0, 200);`, log `console.warn('[IPC][install-language-pack] Rejected invalid language code:', safeMessage);`, and return `{ ok: false, reason: 'invalid-code', error: safeMessage }`.

- [ ] 2. **Reuse `@yumeshelf/i18n` Locale Matching in Renderer & Installer Shell**:
  - **Files:** **[MODIFY]** [src/renderer/i18n/locale-strings.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.ts), **[MODIFY]** [src/renderer/i18n/locale-strings.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.test.ts), **[MODIFY]** [src/installer-shell/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/installer-shell/main.ts), **[MODIFY]** [src/installer-shell/main.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/installer-shell/main.test.ts)
  - Delegate locale code normalization, alias matching, and fallback string merging in `locale-strings.ts` (importing `isPlainObject` and `isSafeRecordKey` from `'../../shared/object-guards'` and adding `readonly aliases?: readonly string[]` to `LanguagePackMeta` at `locale-strings.ts:16-22` to match `src/shared/types/ipc.d.ts:46`) and `src/installer-shell/main.ts` (TypeScript + esbuild since Epic 29 `tickets/05.1`–`05.3`; `build/installer-shell-builder.js` needs no edits; note that standalone `npm run build:installer-shell:compile` requires `npm run build:i18n` to have run first) to `@yumeshelf/i18n` so locale selection behaves identically across the installer, main process, and renderer while keeping `placeholders` and `no_results` fallback parity. Order `builtIn` before `installed` inside `findPackStrings` to match `buildLanguageState`'s collision rule (`src/main/language-packs/service.ts:232-239`, replacing the old `installed`-first fallback at `locale-strings.ts:160`), include `state.locales`-only keys, and guard lookups with `isSafeRecordKey` + `Object.hasOwn`. Because `useLocaleStrings()` (`locale-strings.ts:292-311`) invokes `resolveStringsFromState(lang, cachedLanguageState)` on every render across 30+ components (including per-item `GameCard` and `StackCard`), memoize `resolveStringsFromState` via a bounded module-scoped `WeakMap<LanguageStatePayload, Map<string, LocaleStrings>>` (reset in `resetLocaleCacheForTests()`, capped at `MAX_RESOLVED_LANG_CACHE_PER_STATE = 16` via clear-on-overflow) and collapse the base + pack merge into a single variadic `mergeLocaleStrings(DEFAULT_EN_STRINGS, enFromState, packStrings)` call on cache miss (keeping `LocaleProvider` replacement deferred to PRD 36):
    ```ts
    const MAX_RESOLVED_LANG_CACHE_PER_STATE = 16;
    let resolvedStringsCache = new WeakMap<LanguageStatePayload, Map<string, LocaleStrings>>();

    export function resetLocaleCacheForTests(): void {
      cachedLanguageState = null;
      inflightFetch = null;
      lastKnownLang = null;
      resolvedStringsCache = new WeakMap();
    }

    function findPackStrings(
      state: LanguageStatePayload,
      normalized: string
    ): LocaleStringsRecord | undefined {
      const candidates: Array<{
        readonly code: string;
        readonly aliases?: readonly string[];
        readonly strings?: Record<string, unknown>;
      }> = [...(state.builtIn ?? []), ...(state.installed ?? [])];

      if (state.locales && typeof state.locales === 'object') {
        const knownCodes = new Set(candidates.map((c) => normalizeLanguageCode(c.code)));
        for (const key of Object.keys(state.locales)) {
          if (!isSafeRecordKey(key)) continue;
          const normKey = normalizeLanguageCode(key);
          if (normKey && !knownCodes.has(normKey)) {
            candidates.push({ code: key });
            knownCodes.add(normKey);
          }
        }
      }

      const matched = matchLocaleCandidate(candidates, normalized);
      if (!matched || !isSafeRecordKey(matched.code)) {
        return undefined;
      }

      if (state.locales && typeof state.locales === 'object') {
        if (Object.hasOwn(state.locales, matched.code)) {
          const fromLocales = state.locales[matched.code];
          if (isPlainObject(fromLocales)) {
            return fromLocales;
          }
        }
        const matchedNorm = normalizeLanguageCode(matched.code);
        const fallbackKey = Object.keys(state.locales).find(
          (k) => isSafeRecordKey(k) && normalizeLanguageCode(k) === matchedNorm
        );
        if (fallbackKey) {
          const fromLocales = state.locales[fallbackKey];
          if (isPlainObject(fromLocales)) {
            return fromLocales;
          }
        }
      }

      return isPlainObject(matched.strings) ? matched.strings : undefined;
    }

    export function resolveStringsFromState(
      lang: string,
      state: LanguageStatePayload | null
    ): LocaleStrings {
      const normalized = normalizeLanguageCode(lang) || 'en';
      if (!state) {
        return DEFAULT_EN_STRINGS;
      }

      let langCache = resolvedStringsCache.get(state);
      const cached = langCache?.get(normalized);
      if (cached) {
        return cached;
      }

      const enFromState = state.locales?.en as LocaleStringsRecord | undefined;
      let resolved: LocaleStrings;
      if (normalized === 'en') {
        resolved = enFromState
          ? (mergeLocaleStrings(DEFAULT_EN_STRINGS, enFromState) as LocaleStrings)
          : DEFAULT_EN_STRINGS;
      } else {
        const packStrings = findPackStrings(state, normalized);
        resolved = packStrings
          ? (mergeLocaleStrings(DEFAULT_EN_STRINGS, enFromState, packStrings) as LocaleStrings)
          : enFromState
            ? (mergeLocaleStrings(DEFAULT_EN_STRINGS, enFromState) as LocaleStrings)
            : DEFAULT_EN_STRINGS;
      }

      if (!langCache) {
        langCache = new Map();
        resolvedStringsCache.set(state, langCache);
      }
      if (langCache.size >= MAX_RESOLVED_LANG_CACHE_PER_STATE) {
        langCache.clear();
      }
      langCache.set(normalized, resolved);
      return resolved;
    }
    ```
  - In `src/renderer/i18n/locale-strings.test.ts`, add explicit unit tests covering `resolveStringsFromState` (`locale-strings.ts:136-185`) delegation to `@yumeshelf/i18n`: (1) alias, base-subtag, and NFC/NFD normalization matching through `matchLocaleCandidate` (e.g., `'vi-VN' -> 'vi'`, `'zh_CN' -> 'zh'`, NFC vs NFD inputs); (2) `placeholders: []` and `no_results: ''` fallback guards via `mergeLocaleStrings`; (3) legacy fallback branch parity (`locale-strings.ts:159-167`: resolving `.strings` from `state.builtIn` before `state.installed` when `state.locales[code]` is absent) PLUS `state.locales`-only matching (`{ locales: { en: {...}, vi: {...} } }` with `builtIn`/`installed` omitted); (4) adversarial/empty inputs (`''`, `'   '`, `'../evil'`, `'__proto__'`) AND rejecting prototype-key lookup when a forged metadata entry has `code: 'constructor'` or `'__proto__'` (returning English base strings cleanly without throwing `I18nError('INVALID_LANGUAGE_CODE')`); and (5) memoization referential equality (`expect(resolveStringsFromState('vi-VN', state)).toBe(resolveStringsFromState('vi-VN', state))`) and cache invalidation when `state` reference changes or `resetLocaleCacheForTests()` is called.
  - In `src/installer-shell/main.ts` (`buildLocaleStrings`), narrow the `Record<string, unknown>` output of `mergeLocaleStrings` back to `Record<string, string>` by keeping only entries where `isSafeRecordKey(key) && typeof value === 'string'` (or via a matching string-only overload), ensuring zero `any`, zero `undefined` keys, and zero non-string values leak into `InstallerShellBootstrap.strings`.
  - In `src/installer-shell/main.test.ts`, add a direct assertion on `bootstrap.strings` verifying that merged locales preserve only string entries with `Object.hasOwn(bootstrap.strings, 'placeholders') === false` and `Object.hasOwn(bootstrap.strings, 'no_results') === false` when absent from fixture packs.

- [ ] 3. **Host Adapter, HTTP Classifier, IPC Ingress & Startup Timeout Propagation Tests**:
  - **Files:** **[NEW]** [src/main/language-packs/service.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/language-packs/service.test.ts), **[MODIFY]** [src/main/core/http-download.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/http-download.test.ts), **[NEW]** [src/main/ipc/controllers/translation.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.test.ts), **[MODIFY]** [tests/app-updates-background.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/app-updates-background.test.js)
  - `src/main/core/http-download.test.ts`: Add an `it.each` suite asserting `isNetworkLikeError(new Error(...)) === false` across all 7 deterministic non-network prefixes (`Refused HTTPS to HTTP redirect downgrade`, `Unsupported download protocol:`, `HTTP `, `Too many redirects`, `Invalid download URL`, `Invalid redirect URL`, `Download exceeded maximum allowed size`) when embedded URLs/messages contain tokens like `network`, `offline`, or `timed out` (including mixed-case variants).
  - `src/main/language-packs/service.test.ts`: Follow `src/main/core/app-paths.test.ts` temp-directory teardown conventions (`afterEach` tmpdir cleanup + `vi.restoreAllMocks()`), verify `createLanguagePackServices` wires `NodeI18nFileSystem`, `isOfflineNonI18nError` (into `LanguagePackManager`, while preserving `LanguagePackServices.isNetworkLikeError`), `compareNumericVersions`, sanitizes logged paths, binds `userAgentVersion`, and catches both `I18nError` and unexpected non-`I18nError` filesystem errors across three isolated `it(...)` test cases (each attaching `const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})`, restored via `vi.restoreAllMocks()` in `afterEach` per `vitest.setup.node.ts:3-6`, and using `'network'`/`'offline'` path tokens so removing `LOCAL_FS_ERROR_CODES` fails the tests):
    - *Isolated `fetchLanguageManifest()` local FS (`EACCES`/`EIO`/`EBUSY`) & cache-preservation tests*: seed a **valid `manifestCacheFile`** first and parameterize `['EACCES', 'EIO', 'EBUSY']` by spying on `NodeI18nFileSystem.prototype.writeFileAtomic` with `.mockRejectedValueOnce(Object.assign(new Error(code + ": fs failure, open '/home/alice/.config/YumeShelf/network-locales/offline/manifest.json'"), { code }))`; assert `{ ok: false, offline: false, source: 'none', manifest: null, error: expect.stringContaining('<USER_DIR>') }` (never falling back to `source: 'cache'`), assert the pre-existing `manifestCacheFile` content remains **byte-for-byte unchanged**, `error` does not contain `'/home/alice'`, `warnSpy` was called with `'[MAIN][I18N] Unexpected error fetching language manifest:'` and `{ errCode: code, errorChain: expect.any(Array) }` (`errorChain.length >= 1`), and `JSON.stringify(warnSpy.mock.calls)` contains `'<USER_DIR>'` and does not contain `'alice'`.
    - *Isolated `fetchLanguageManifest()` resolved `source: 'cache'` path-redaction test*: seed a valid `manifestCacheFile` in the temp dir and stub `downloadBuffer` to reject with a deterministic network-like error containing a user path (`Object.assign(new Error("connect ECONNRESET '/home/alice/.config/YumeShelf/manifest.json'"), { code: 'ECONNRESET' })`); assert `res.ok === true`, `res.offline === true`, `res.source === 'cache'`, `res.manifest` deep-equals the seeded normalized cache manifest, `res.error` contains `'<USER_DIR>'`, and `res.error` does not contain `'/home/alice'` or `'alice'`.
    - *Isolated `installLanguagePack('ja')` local FS (`EACCES`/`EIO`/`EBUSY`) test*: parameterize `['EACCES', 'EIO', 'EBUSY']` spying on `NodeI18nFileSystem.prototype.writeFileAtomic` with `.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error(code + ": fs failure, open '/home/alice/.config/YumeShelf/network-locales/offline/ja.json'"), { code }))` (so hop 0 `manifestCacheFile` succeeds and hop 1 `ja.json` faults deterministically); assert `{ ok: false, reason: 'download', offline: false, error: expect.stringContaining('<USER_DIR>') }`, `error` does not contain `'/home/alice'`, `warnSpy` was called with `'[MAIN][I18N] Unexpected error installing language pack:'` and `{ code: 'ja', errCode: code, errorChain: expect.any(Array) }` (`errorChain.length >= 1`), and `JSON.stringify(warnSpy.mock.calls)` contains `'<USER_DIR>'` and does not contain `'alice'`.
    - *Isolated `applyLanguagePackUpdates([jaCandidate, frCandidate])` `EACCES` test*: order `'ja'` first (`[jaCandidate, frCandidate]`), spy on `NodeI18nFileSystem.prototype.writeFileAtomic` with `.mockRejectedValueOnce(Object.assign(new Error("EACCES: permission denied, open '/home/alice/.config/YumeShelf/network-locales/offline/ja.json'"), { code: 'EACCES' }))`; assert `result.installed` omits `'ja'` and includes `'fr'`, `result.failed[0]` has `offline: false`, `reason: 'download'`, `error` containing `'<USER_DIR>'`, `not.toContain('/home/alice')`, and `not.toContain('alice')`, and `warnSpy` was called with `'[MAIN][I18N] Unexpected error applying language pack update'` and `{ code: 'ja', errCode: 'EACCES', errorChain: expect.any(Array) }` (`errorChain.length >= 1`), with `JSON.stringify(warnSpy.mock.calls)` containing `'<USER_DIR>'` and not containing `'alice'`.
    - *Isolated `applyLanguagePackUpdates` non-abort batch-level `catch` test*: spy directly on `LanguagePackManager.prototype.applyLanguagePackUpdates` or `LanguagePackManager.prototype.buildLanguageState` (not `NodeI18nFileSystem.prototype.readdir`, which `loadLocaleDirectory` catches) to reject with `Object.assign(new Error("EACCES: permission denied, scandir '/home/alice/.config/YumeShelf/network-locales/offline'"), { code: 'EACCES' })` while not aborted; assert `service.applyLanguagePackUpdates` resolves `{ installed: [], failed: [{ offline: false, reason: 'download', error: expect.stringContaining('<USER_DIR>') }], state: null }` without throwing, `result.failed[0].error` omits `'/home/alice'` and `'alice'`, `warnSpy` was called with `'[MAIN][I18N] Unexpected error applying language pack updates:'` and `{ errCode: 'EACCES', errorChain: expect.any(Array) }` (`errorChain.length >= 1`), and `JSON.stringify(warnSpy.mock.calls)` contains `'<USER_DIR>'` and omits `'alice'`.
    - *`loadLocaleDirectory` invalid-file `meta.file` path-redaction test (cross-OS)*: avoid passing a literal POSIX `/home/alice/...` path through Node's platform-native `path.join` on Windows (where `\home\alice\...` would not match `linuxUserDirRegex`); instead construct:
      ```ts
      const simulatedUserDir =
        process.platform === 'win32'
          ? 'C:\\Users\\alice\\.config\\YumeShelf\\locales'
          : '/home/alice/.config/YumeShelf/locales';
      ```
      Use `simulatedUserDir` as `userLocalesDir` (stubbing `NodeI18nFileSystem.prototype.readdir` and `readFile` to return a malformed locale JSON file without touching the real filesystem), then assert `warnSpy` receives `'<USER_DIR>'` and does not contain `'alice'`.
    - *Mid-flight `'offline'`-reason `AbortSignal` tests across all three methods*: abort an `AbortController` with reason `'offline'` across `fetchLanguageManifest`, `installLanguagePack`, and `applyLanguagePackUpdates` — assert `fetchLanguageManifest` resolves `{ ok: false, offline: false, source: 'none', manifest: null, ... }`, `installLanguagePack` resolves `{ ok: false, reason: 'download', offline: false, ... }`, `applyLanguagePackUpdates` resolves `{ installed: [], failed: [], state: null }` with candidate 2 never invoked, and `warnSpy` (`console.warn`) is not called in any of the three cases.
    - Use an **8-row** `it.each` matrix across all 7 `I18nErrorCode` mappings (explicitly covering both `NETWORK_ERROR` with `offline: true -> 'offline'` and `NETWORK_ERROR` with `offline: false -> 'download'`) to legacy `InstallLanguagePackResult.reason` values in `installLanguagePack` and per-entry `applyLanguagePackUpdates().failed[i]`, redact simulated user paths (`C:\Users\alice\...` or `/home/alice/...`) to `<USER_DIR>` across `fetchLanguageManifest`, `installLanguagePack`, and `applyLanguagePackUpdates().failed[i].error`, prove that `downloadBuffer` rejecting with `new Error('Refused HTTPS to HTTP redirect downgrade to http://network.example/manifest.json')` or `new Error('HTTP 404 while downloading https://example.com/offline/manifest.json')` resolves `{ ok: false, offline: false, source: 'none', manifest: null }` without falling back to `manifestCacheFile`, add an isolated assertion with `const controller = new AbortController()` proving `service.installLanguagePack('ja', { timeoutMs: 3500, signal: controller.signal })` produces `calls.length === 2` on `downloadBuffer` with both hop 0 (manifest) and hop 1 (pack) receiving `timeoutMs: 3500` and strict `received.signal === controller.signal`, and preserve full IPC contract compatibility with `LanguagePackModal` and existing `app-paths.test.ts` assertions.
  - `src/main/ipc/controllers/translation.controller.test.ts`: Follow the `Map`-based `ipcMain.handle` capture pattern from `src/main/ipc/controllers/app.controller.test.ts:9-37`, seeding `paths: { indexHtmlPath: '/app/dist/index.html' }`, `platform: 'linux'`, passing `{ senderFrame: { url: 'file:///app/dist/index.html' } }` for allowed calls, and isolating `VITE_DEV_SERVER_URL` via `vi.stubEnv` / `vi.unstubAllEnvs()` in `afterEach`. Assert: (1) **both** `get-language-pack-manifest` and `install-language-pack` reject disallowed origins, missing/unset `senderFrame` origins fail-closed, AND missing origin config (`paths: {}` with `VITE_DEV_SERVER_URL` unset) with `'disallowed-sender-frame'`; (2) origin-check precedence runs before `!languagePackServices` on both handlers when `languagePackServices` is `undefined`; (3) valid-origin `install-language-pack` returns `{ ok: false, reason: 'services-unavailable', error: ... }` when `languagePackServices` is `undefined`; (4) `install-language-pack` returns `{ ok: false, reason: 'invalid-code', error: ... }` via `parseLanguageCode` without invoking `languagePackServices.installLanguagePack` and without throwing an unhandled rejection for `'../evil'`, `'__proto__'`, and malformed/non-string inputs (`''`, `null`, `undefined`, `123`), and spy on `console.warn` (mirroring `src/main/ipc/controllers/app.controller.test.ts:46-57`) for path-bearing / oversized (>200-char) invalid `code` inputs (e.g., `'/home/alice/evil'`, `'a'.repeat(250)`) to assert `res.ok === false`, `res.reason === 'invalid-code'`, `res.error.length <= 200`, `expect(res.error).not.toContain('alice')`, and `expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('alice')` (do **not** require `toContain('<USER_DIR>')` from `parseLanguageCode` itself and do **not** mock `parseLanguageCode` to inject a path); and (5) valid-origin calls delegate cleanly to `languagePackServices`.
  - `tests/app-updates-background.test.js`: Test `createStartupServices(...).triggerBackgroundChecks({ languagePackUpdatesMode: 'automatic' })` with non-short-circuiting mock fixtures (`src/main/startup.ts:216-222`): configure `fetchLanguageManifest` to resolve `{ ok: true, offline: false, manifest: { packs: [] } }`, `buildLanguageState` to return a non-null state, and `getLanguagePackUpdateCandidates` to return a non-empty array (e.g., `[{ code: 'ja' }]`), asserting that `fetchLanguageManifest` was called once with `{ timeoutMs: 3500 }` and `applyLanguagePackUpdates` was called once with `(candidates, { timeoutMs: 3500 })` (`'downloadTimeoutMs' in receivedOptions === false`). Also add a test case where `buildLanguageState` rejects with `new Error("EACCES: open '/home/alice/.config/YumeShelf/ja.json'")` during `triggerBackgroundChecks({ languagePackUpdatesMode: 'automatic' })` and assert the captured `logAppUpdateDebug` message contains `'<USER_DIR>'` and does not contain `'/home/alice'` or `'alice'`. *(Note: standalone execution requires `npm run build:main && node --test tests/app-updates-background.test.js` because it imports `../dist/main/startup`.)*

## Acceptance Criteria
- [ ] `src/main/language-packs/service.ts` contains zero `any` annotations and zero inline manifest/pack parsing logic, updates `LanguagePackServices` to accept `options?: LanguagePackRequestOptions`, delegates exclusively to `LanguagePackManager` from `@yumeshelf/i18n` while injecting `isNetworkLikeError: isOfflineNonI18nError` (with deterministic non-network refusal prefix short-circuiting in `src/main/core/http-download.ts` and all 15 `LOCAL_FS_ERROR_CODES` guarded across all three methods, preserving `LanguagePackServices.isNetworkLikeError`), zero-copy `sha256Hex`, `maxBytes` forwarding to `downloadBuffer`, `compareNumericVersions`, and a single-prefix `[MAIN][I18N]` `I18nLogger` using `sanitizeLogMeta`, catches `I18nError`, `AbortSignal` cancellations (resolving with `offline: false` and zero `console.warn` calls), and unexpected non-`I18nError` rejections (logging sanitized `console.warn` `extractSanitizedCauseChain` diagnostics with structured `errCode` and validated `code` verified with `errorChain.length >= 1`, `<USER_DIR>` present, and `'alice'` absent across `fetchLanguageManifest`, `installLanguagePack`, `applyLanguagePackUpdates` [both per-candidate and non-abort batch-level `catch` with `errCode: 'EACCES'`], and cross-OS `loadLocaleDirectory` `meta.file`) into existing IPC envelopes without leaking unhandled rejections, preserves pre-existing `manifestCacheFile` byte-for-byte on write failure, and sanitizes all forwarded error strings via `sanitizeUserPaths` (covering both thrown/rejected errors and resolved `source: 'cache'` fallback `result.error` strings).
- [ ] `startup.ts` declares optional `{ timeoutMs?: number; signal?: AbortSignal }` on `StartupServicesOptions`, forwards `{ timeoutMs: startupNetworkTimeoutMs }` (`3500ms`, omitting `downloadTimeoutMs`) to both `fetchLanguageManifest` and `applyLanguagePackUpdates`, and sanitizes the `startup.ts:227` language-pack error log line via `sanitizeUserPaths`, verified by `tests/app-updates-background.test.js`.
- [ ] `TranslationIpcController` enforces `assertAllowedSenderFrame(event, channel, { failClosed: true })` before checking `languagePackServices` on **both** `get-language-pack-manifest` and `install-language-pack` (rejecting disallowed origins, missing `senderFrame`, and missing origin config fail-closed), returns `{ ok: false, reason: 'services-unavailable' }` when services are unavailable on a valid origin, and validates `code` via `parseLanguageCode` at the `install-language-pack` IPC boundary (logging sanitized/truncated warnings and returning `{ ok: false, reason: 'invalid-code', error: ... }` without calling `installLanguagePack`), verified by `src/main/ipc/controllers/translation.controller.test.ts`.
- [ ] `src/renderer/i18n/locale-strings.ts` specifies `findPackStrings` (`builtIn`-before-`installed`, `state.locales`-only support, and `isSafeRecordKey` + `Object.hasOwn` prototype guards), delegates matching and single-pass variadic fallback merging to `@yumeshelf/i18n`, and memoizes `resolveStringsFromState` via a bounded `WeakMap` (`MAX_RESOLVED_LANG_CACHE_PER_STATE = 16`, reset in `resetLocaleCacheForTests()`), verified by delegation, `state.locales`-only, prototype-rejection, referential-equality (`toBe`), and cache-invalidation tests in `src/renderer/i18n/locale-strings.test.ts`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/i18n test && npm run build:main && npm run build:installer-shell:compile && npm run typecheck && npm run build:vite && npm run verify:deps && pnpm exec vitest run src/main/core/http-download.test.ts src/main/language-packs/service.test.ts src/main/ipc/controllers/translation.controller.test.ts src/main/core/app-paths.test.ts src/installer-shell/main.test.ts src/installer-shell/packaging.test.ts src/renderer/i18n/locale-strings.test.ts src/renderer/components/modals/LanguagePackModal.test.tsx && node --test tests/app-updates-background.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/i18n test && npm run build:main && npm run build:installer-shell:compile && npm run typecheck && npm run build:vite && npm run verify:deps && pnpm exec vitest run src/main/core/http-download.test.ts src/main/language-packs/service.test.ts src/main/ipc/controllers/translation.controller.test.ts src/main/core/app-paths.test.ts src/installer-shell/main.test.ts src/installer-shell/packaging.test.ts src/renderer/i18n/locale-strings.test.ts src/renderer/components/modals/LanguagePackModal.test.tsx && node --test tests/app-updates-background.test.js
```
