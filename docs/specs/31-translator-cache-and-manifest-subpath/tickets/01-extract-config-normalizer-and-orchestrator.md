# 01 — Extract `normalizeSaveEditorTranslationConfig` and `SaveEditorTranslationOrchestrator` to `@yumeshelf/translator`

## Epic
PRD: Translator File Cache, Orchestrator Consolidation, and Browser-Safe Bergamot Manifest Subpath

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Canonical Shared DTO Types, Config Normalizer & Headless `SaveEditorTranslationOrchestrator` in `@yumeshelf/translator`**:
  - **Files:** **[NEW]** [packages/yume-translator/src/config-normalizer.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/src/config-normalizer.ts), **[NEW]** [packages/yume-translator/src/orchestrator.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/src/orchestrator.ts) (Replaces: [src/main/save-editor/translation-orchestrator.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/translation-orchestrator.ts)), **[MODIFY]** [packages/yume-translator/src/types.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/src/types.ts), **[MODIFY]** [packages/yume-translator/src/index.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/src/index.ts)
  - Add and export canonical cross-package DTO/port types in `packages/yume-translator/src/types.ts` using `readonly` modifiers matching existing DTO conventions in `types.ts` (zero `node:*` imports), and re-export them (along with `type UpdateTranslationConfigPatch` from `./orchestrator.js`) from `packages/yume-translator/src/index.ts` via explicit named `export type { ... }` (no `export *`):
    ```ts
    export type SecretProviderId = 'azure' | 'deepl' | 'openai';
    export type SecretPersistenceMode = 'os-keychain' | 'session-memory';

    export interface TranslationSecretStatus {
      readonly persistenceMode: SecretPersistenceMode;
      readonly configured: Readonly<Record<SecretProviderId, boolean>>;
    }

    export interface TranslationCacheLanguageStats {
      readonly entries: number;
      readonly bytes: number;
    }

    export interface TranslationCacheStats {
      readonly totalEntries: number;
      readonly totalBytes: number;
      readonly languages: Readonly<Record<string, TranslationCacheLanguageStats>>;
    }

    export interface TranslationCacheFlushResult {
      readonly ok: boolean;
      readonly error?: string;
    }

    export interface TranslationCacheWithStatsPort extends TranslationCache {
      flush(lang?: string): Promise<TranslationCacheFlushResult>;
      flushAll(): Promise<void>;
      getStats(lang?: string): Promise<TranslationCacheStats>;
      clearCache(lang?: string): Promise<void>;
    }
    ```
  - Move `VALID_TRANSLATION_PROVIDERS` (exported as `ReadonlySet<TranslationProviderId>` with 6 providers: `'google-gtx'`, `'google-v2'`, `'azure'`, `'deepl'`, `'openai'`, `'bergamot'`), `normalizeSaveEditorTranslationConfig` (defaulting to `'google-v2'`), and Bergamot idle-timeout bounds (`BERGAMOT_MIN_IDLE_TIMEOUT_MS = 60_000`, `BERGAMOT_MAX_IDLE_TIMEOUT_MS = 3_600_000`, `BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS = 300_000`) out of `src/main/library-state/scanner.ts` into `packages/yume-translator/src/config-normalizer.ts` (`0` `node:*` imports, package-local `isPlainObject` helper with zero `src/` imports).
  - Relocate `SaveEditorTranslationOrchestrator`, `createSaveEditorTranslationOrchestrator`, and `UpdateTranslationConfigPatch` into `packages/yume-translator/src/orchestrator.ts` (defaulting active config to `{ provider: 'google-v2' }`), depending strictly on narrow ports:
    - `TranslationSecretStorePort`: `getKey(provider: SecretProviderId): Promise<string | undefined>`, `setKey(provider: SecretProviderId, key: string): Promise<void>`, `clearKey(provider: SecretProviderId): Promise<void>`, `getSecretStatus(): Promise<TranslationSecretStatus>` (matching existing `TranslationSecretStore` structurally with zero churn; keep `src/main/save-editor/translation-secret-store.ts` and `src/main/core/secret-store-types.ts` untouched).
    - `TranslationCacheWithStatsPort`: imported from `./types.js` (extends `TranslationCache` with `flush(lang?)`, `flushAll()`, `getStats(lang?)`, and `clearCache(lang?)`).
    - `SaveEditorTranslationOrchestratorLibraryPort`: `resolveLibraryConfig()` and `updateLibraryConfig(...)`.
  - Enforce `redactSecrets(sanitize(rawMessage), secretsToRedact)` ordering (path sanitization *before* secret redaction, matching `src/main/save-editor/translation-orchestrator.ts:300`) when constructing `testProvider()` error strings.
  - **Cache Flush Failure Observability (`translateBatch`):** On **both** the periodic flush and the `finally` flush (replacing `src/main/save-editor/translation-orchestrator.ts:191-196, 212`), inspect the resolved `TranslationCacheFlushResult` instead of discarding it or swallowing rejections via `.catch(() => {})`:
    - When `!res.ok`, emit `this.logger?.warn('Failed to flush translation cache', { lang: targetLang, error: res.error !== undefined ? sanitize(res.error) : undefined })` (applying `this.sanitizeErrorMessage` when provided so any custom `TranslationCacheWithStatsPort` adapter cannot leak raw host paths).
    - When the `flush()` promise rejects, catch and emit `this.logger?.warn('Failed to flush translation cache', { lang: targetLang, error: sanitize(err instanceof Error ? err.message : String(err)) })`, while preserving `.finally(() => { flushInFlight = null; })` and `translateBatch()` return/throw semantics.
  - Inject operational governance parameters (`periodicFlushChunks = 10`, `periodicFlushMs = 10_000`, `defaultTestTimeoutMs = 15_000`, `sanitizeErrorMessage?: (msg: string) => string` — with JSDoc noting that omitting it leaves host filesystem paths unsanitized in returned error strings) via strict `SaveEditorTranslationOrchestratorOptions` (no `[key: string]: any` or `[key: string]: unknown` index signatures). Validate and clamp the numeric thresholds to safe positive finite integers: `periodicFlushChunks = typeof rawChunks === 'number' && Number.isFinite(rawChunks) && rawChunks >= 1 ? Math.trunc(rawChunks) : 10`, `periodicFlushMs = typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs >= 1 ? Math.trunc(rawMs) : 10_000`, and `defaultTestTimeoutMs = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout >= 1 ? Math.trunc(rawTimeout) : 15_000`. Export all public symbols via explicit named exports in `packages/yume-translator/src/index.ts` (zero `export *`, zero `node:*`, zero `src/` imports).
- [x] 2. **Rewire Main Process, Scanner, Lifecycle, and IPC Callers**:
  - **Files:** **[DELETE]** [src/main/save-editor/translation-orchestrator.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/translation-orchestrator.ts), **[MODIFY]** [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts), **[MODIFY]** [src/main/library-state/scanner.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/scanner.ts), **[MODIFY]** [src/main/ipc/controllers/save-editor.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts), **[MODIFY]** [src/main/ipc/types.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/types.ts), **[MODIFY]** [src/main/window/app-lifecycle.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts), **[MODIFY]** [src/main/window/app-lifecycle.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.test.ts)
  - Delete `src/main/save-editor/translation-orchestrator.ts`, update `src/main.ts` to import `createSaveEditorTranslationOrchestrator` from `@yumeshelf/translator` with `sanitizeErrorMessage: sanitizeUserPaths`, delegate `normalizeSaveEditorTranslationConfig` in `scanner.ts` directly to `@yumeshelf/translator`, and update `src/main/ipc/types.ts`, `src/main/window/app-lifecycle.ts`, and `src/main/window/app-lifecycle.test.ts` to import `SaveEditorTranslationOrchestrator` from `@yumeshelf/translator`.
  - In `src/main/ipc/controllers/save-editor.controller.ts`, import `VALID_TRANSLATION_PROVIDERS` and `type UpdateTranslationConfigPatch` from `@yumeshelf/translator` while preserving strict throw-on-invalid `parseTranslationConfigPatch` IPC validation semantics (do not replace it with lenient disk normalization).
- [x] 3. **Headless Orchestrator, Config Normalizer, and Host-Wiring Tests (Explicit 5-Test Split)**:
  - **Files:** **[NEW]** [packages/yume-translator/tests/orchestrator.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/tests/orchestrator.test.ts), **[NEW]** [packages/yume-translator/tests/config-normalizer.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/tests/config-normalizer.test.ts), **[MODIFY]** [src/main/save-editor/translation-orchestrator.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/translation-orchestrator.test.ts)
  - Explicitly map all 5 existing `it(...)` tests from `src/main/save-editor/translation-orchestrator.test.ts` to preserve 100% test-case parity:
    - **Retain in `src/main/save-editor/translation-orchestrator.test.ts` (host wiring):** line `148` (`shares FileTranslationCache with SaveEditorService so translateBatch and clearCache stay immediately consistent`), keeping `createTestHarness()` (including lines `118–122`) intact alongside real `TranslationSecretStore` + `FileTranslationCache` + `createSaveEditorService` + `@yumeshelf/translator`'s `createSaveEditorTranslationOrchestrator` so Ticket `02.1` Step 2 applies cleanly.
    - **Port to `packages/yume-translator/tests/orchestrator.test.ts` (`node:test` over `../dist/index.js`):**
      - line `180` (`flushes partial translations to disk in finally when aborted mid-batch`) using an in-memory `TranslationCacheWithStatsPort` stub recording `setMany(...)` entries and `flush()` calls in `finally` (zero `src/` imports before Ticket `02.1`);
      - line `222` (`forwards injected logger to TranslationPipeline on recoverable and terminal failures`);
      - line `264` (`redacts draft and stored secrets in testProvider errors and never exposes plaintext in getConfigStatus`), injecting a `sanitizeErrorMessage` spy/stub that replaces user-dir prefixes (e.g., `C:\Users\alice` -> `<USER_DIR>`);
      - line `316` (`persists bergamot.idleTimeoutMs via updateConfig and propagates normalized timeout to BergamotWorkerHost.setIdleTimeoutMs`).
  - Add headless unit tests in `packages/yume-translator/tests/orchestrator.test.ts` for:
    - `'google-v2'` default active config;
    - `periodicFlushChunks`, `periodicFlushMs` (exercised via injectable `now?: () => number` clock seam without wall-clock sleeps, explicitly verifying `periodicFlushMs: 0`, `-1`, and `NaN` all fall back to `10_000` so chunk batching is not bypassed), and `defaultTestTimeoutMs` (asserting the `timeoutMs` argument forwarded to `provider.testConnection`), plus fallback clamping when `<= 0` or `NaN`;
    - **Cache flush failure logging**: (a) a periodic flush (triggered with `periodicFlushChunks: 1`) whose stubbed `flush()` resolves to `{ ok: false, error: 'DISK_FULL' }` emits `logger.warn` containing `'DISK_FULL'`; and (b) a rejected `flush()` promise (e.g., rejecting with `new Error('ENOSPC at C:\\Users\\alice\\cache.json')`) in `finally` emits `logger.warn` whose sanitized error contains `'<USER_DIR>'` and not `'alice'`;
    - **Distinguishing `redactSecrets(sanitize(rawMessage), secretsToRedact)` call-ordering assertion**: pass a raw error message containing **both** a user-dir prefix and a secret token (e.g., `'C:\\Users\\alice\\SUPER_SECRET'`) and assert (a) the `sanitizeErrorMessage` spy received the **unredacted** raw message containing `'SUPER_SECRET'` (proving `sanitize` ran before `redactSecrets`) and (b) the returned `result.error` contains `'<USER_DIR>'` with neither `'alice'` nor `'SUPER_SECRET'`;
    - `@ts-expect-error` excess-property checks on option bags;
    - compile-time assignability checks (using `import type` per `node --experimental-strip-types --test`) verifying the relocated `readonly` DTO types (`SecretProviderId`, `SecretPersistenceMode`, `TranslationSecretStatus`, `TranslationCacheLanguageStats`, `TranslationCacheStats`, `TranslationCacheFlushResult`, `TranslationCacheWithStatsPort`) and `TranslationSecretStorePort` compatibility.
  - Add headless unit tests in `packages/yume-translator/tests/config-normalizer.test.ts` (`node:test`, importing exclusively from `../dist/index.js`) covering:
    - `VALID_TRANSLATION_PROVIDERS` contains all 6 canonical provider IDs (`'google-gtx'`, `'google-v2'`, `'azure'`, `'deepl'`, `'openai'`, `'bergamot'`) and exposes `ReadonlySet` immutability;
    - `normalizeSaveEditorTranslationConfig` defaults absent, `null`, primitive, array, and unknown-provider inputs to `{ provider: 'google-v2' }`;
    - `deepl.tier` defaults to `'auto'` when missing/invalid and preserves `'free'` / `'pro'`;
    - `bergamot.idleTimeoutMs` preserves `src/main/library-state/scanner.ts:121-129` verbatim: defaults to `BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS` (`300_000`) when missing, non-number, or non-finite (`undefined`, `null`, `'fast'`, `NaN`, `Infinity`, `-Infinity`), clamps finite values below `BERGAMOT_MIN_IDLE_TIMEOUT_MS` (`60_000`) — including `59_999`, `0`, and `-1` — to `60_000`, and clamps values above `BERGAMOT_MAX_IDLE_TIMEOUT_MS` (`3_600_000`) to `3_600_000`;
    - secret-like keys (`apiKey`, `secret`, `token`) are stripped while valid non-secret fields (e.g., `azure.region`) are preserved;
    - compile-time `@ts-expect-error` / `ReadonlySet` type check verifying `VALID_TRANSLATION_PROVIDERS` cannot be mutated via `.add(...)` / `.delete(...)`.

## Acceptance Criteria
- [x] Canonical `readonly` DTO/port types (`SecretProviderId`, `SecretPersistenceMode`, `TranslationSecretStatus`, `TranslationCacheLanguageStats`, `TranslationCacheStats`, `TranslationCacheFlushResult`, `TranslationCacheWithStatsPort`), `type UpdateTranslationConfigPatch`, `SaveEditorTranslationOrchestrator`, `normalizeSaveEditorTranslationConfig`, and `VALID_TRANSLATION_PROVIDERS` (`ReadonlySet<TranslationProviderId>`, 6 providers, default `'google-v2'`) are exported via explicit named exports from `@yumeshelf/translator` with zero `node:*`, `electron`, or `src/` imports, strict option bags (no index signatures), validated positive finite flush/timeout/`sanitizeErrorMessage` options, sanitized `logger.warn` logging on `!res.ok` or rejected periodic/`finally` cache flushes, and `redactSecrets(sanitize(rawMessage), secretsToRedact)` ordering in `testProvider()`.
- [x] `TranslationSecretStorePort` matches existing `TranslationSecretStore` methods (`getKey`, `setKey`, `clearKey`, `getSecretStatus`) without mutating `src/main/save-editor/translation-secret-store.ts` or `src/main/core/secret-store-types.ts`.
- [x] `src/main/save-editor/translation-orchestrator.ts` is deleted, all callers (`src/main.ts`, `scanner.ts`, `save-editor.controller.ts`, `ipc/types.ts`, `app-lifecycle.ts`, `app-lifecycle.test.ts`) compile cleanly against `@yumeshelf/translator`, all 5 `it(...)` tests from `src/main/save-editor/translation-orchestrator.test.ts` are accounted for (line 148 + `createTestHarness()` retained; lines 180, 222, 264, 316 ported to `orchestrator.test.ts`), both the periodic/`finally` flush-warning tests and distinguishing `sanitizeErrorMessage` -> `redactSecrets` ordering spy test pass, and `packages/yume-translator/tests/config-normalizer.test.ts` passes all 6 package-boundary normalizer and `ReadonlySet` immutability checks.
- [x] Execute automated verification command: `pnpm --filter @yumeshelf/translator test && pnpm --filter @yumeshelf/translator typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/library-state/config.test.ts src/main/ipc/controllers/save-editor.controller.test.ts src/main/window/app-lifecycle.test.ts src/main/save-editor/translation-orchestrator.test.ts`.

## Verification Command
```bash
pnpm --filter @yumeshelf/translator test && pnpm --filter @yumeshelf/translator typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/library-state/config.test.ts src/main/ipc/controllers/save-editor.controller.test.ts src/main/window/app-lifecycle.test.ts src/main/save-editor/translation-orchestrator.test.ts
```
