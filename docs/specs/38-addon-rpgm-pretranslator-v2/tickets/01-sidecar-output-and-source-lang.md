# 01 — Non-Destructive Sidecar Translation Output, Nested Layouts, Item Descriptor & Optional `--source-lang`

## Epic
PRD: RPG Maker MV/MZ Pre-Translator v2 (Non-Destructive Managed Translations & Directory Swap)

## Status
planned

## Blocked by
- None — can start immediately

## What to Build
> **Scope Guard:** Implement only non-destructive sidecar output generation, nested `bin/data` and `bin/www/data` layout support, `.yumeshelf-item.json` descriptor writing, pristine-source resolution under active host swaps, and optional `--source-lang` propagation; preserve all existing extraction, token shielding, word-wrapping, lossless JSON patching, SSRF/redaction, and retry/bisecting behavior. Do **not** expand `src/storage/backup-store.ts` to `'bin/data' | 'bin/www/data'` or delete it early in this ticket (decommissioning is cleanly scoped to Ticket `02`; `runRestoreAction` at `src/actions.ts:329-340` does not pass `detected.layout` to `restoreBackup`, so `backup-store.ts`'s narrow `'data' | 'www/data'` type stays green under `pnpm run typecheck` once `ensureBackup` is removed from `runTranslateAction`).

Update the `addon-rpgm-pretranslator` translation CLI and provider pipeline so `translate` supports all four RPGM data layouts (`www/data`, `data`, `bin/www/data`, `bin/data`), writes complete translated JSON sets into a non-destructive sidecar directory with a host-readable descriptor file, and supports an optional `--source-lang` parameter.

- [x] 1. **Shared Language & Validation Utilities (`src/utils/lang.ts`, `src/utils/validation.ts`), Optional `--source-lang` CLI Argument, Pipeline Forwarding, Cache Key Isolation & Provider Contracts**:
  - **Files:**
    - **[NEW]** [`src/utils/lang.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/utils/lang.ts)
    - **[NEW]** [`src/utils/validation.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/utils/validation.ts)
    - **[MODIFY]** [`src/utils/secret-redactor.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/utils/secret-redactor.ts)
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/translate/types.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/types.ts)
    - **[MODIFY]** [`src/translate/pipeline.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/pipeline.ts)
    - **[MODIFY]** [`src/storage/translation-cache.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/translation-cache.ts)
    - **[MODIFY]** [`src/translate/providers/openai-compatible.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/openai-compatible.ts)
    - **[MODIFY]** [`src/translate/providers/google-gtx.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/google-gtx.ts)
    - **[MODIFY]** [`src/translate/providers/deepl.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/deepl.ts)
  - Create `[NEW] src/utils/validation.ts` as the single source of truth for shared boundary-safety constants imported downward by `cli-args.ts`, `storage/*`, and `rpgm/*` (leaving `src/storage/backup-store.ts:39` untouched until Ticket `02` deletes it):
    ```ts
    export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
      '__proto__',
      'constructor',
      'prototype',
    ]);
    /** Must remain stateless (no `g` or `y` flag) because it is shared across modules. */
    export const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
    ```
  - Create `[NEW] src/utils/lang.ts` as the single source of truth for language-tag validation/normalization so `cli-args.ts`, `storage/translation-cache.ts`, `storage/sidecar-store.ts`, `actions.ts`, and `translate/providers/*` all depend downward on `src/utils/` with zero layering inversions:
    ```ts
    export const TARGET_LANG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$/;
    const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

    /**
     * Normalizes optional sourceLang: trims, maps empty/'auto' (case-insensitive) to 'auto',
     * validates explicit tags against TARGET_LANG_RE, and lowercases; throws RangeError on invalid input.
     * Cache filenames prefix explicit values with `src-` (`.src-${safeSourceLang}.json`), naturally
     * avoiding bare Windows reserved device names on that segment, whereas `sanitizeTargetLangSegment`
     * enforces reserved-device rejection directly for sidecar directories and cache filenames.
     */
    export function normalizeSourceLang(raw?: string): string;

    /** Validates and lowercases targetLang against trailing '.'/space (checked BEFORE .trim() so inputs like 'en.' or 'en ' fail fast), TARGET_LANG_RE, and Windows reserved device names; throws RangeError on invalid input. */
    export function sanitizeTargetLangSegment(raw: string): string;
    ```
  - In `src/cli-args.ts`:
    - Remove the local `TARGET_LANG_RE` (`line 65`), add `'--source-lang'` to `VALUE_FLAGS` (`lines 73-83`), add `readonly sourceLang?: string` to `TranslateCommand`, reuse `sanitizeTargetLangSegment` for `--target-lang` and `normalizeSourceLang` for `--source-lang`, wrap `RangeError` into `CliUsageError` with `{ cause: err }` (matching `validateProviderUrlOrUsageError` at `src/cli-args.ts:210` and preserving POSIX exit code `2` in `src/cli.ts:209-210`, including for Windows reserved names like `CON` and leading `-`/`_` tags), and update the hardcoded regex literal in the `CliUsageError` message (`lines 360-362`, for both `--target-lang` and `--source-lang`) to reference `/${TARGET_LANG_RE.source}/` (`/^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$/`).
    - Import `CONTROL_CHAR_RE` from `./utils/validation.js`, fail-fast validate `--model` against `CONTROL_CHAR_RE` and `<= 1024` chars in `resolveProviderConfig` before API calls or descriptor generation, and validate trimmed `OPENAI_API_KEY`/`DEEPL_API_KEY` (`lines 256, 281`) against `CONTROL_CHAR_RE` (rejecting `\r`/`\n` and all control characters `\u0000-\u001f`, `\u007f`) with `CliUsageError`.
  - In `src/utils/secret-redactor.ts`: add linear-time URL userinfo and sensitive query-parameter redaction regexes applied immediately after `secretRegexes` and `AUTH_HEADER_RE` and before `pathRegexes`:
    ```ts
    // Excludes quotes to avoid crossing JSON/quoted string boundaries; explicit secrets are already scrubbed by secretRegexes above.
    const URL_USERINFO_RE = /(https?:\/\/)[^/\s?#"']+@/gi;
    const SENSITIVE_QUERY_PARAM_RE =
      /([?&](?:api[_-]?key|key|token|access[_-]?token|auth[_-]?key|secret)=)[^&#\s"']+/gi;
    // Inside returned redactor closure:
    out = out.replace(URL_USERINFO_RE, '$1[REDACTED]@');
    out = out.replace(SENSITIVE_QUERY_PARAM_RE, '$1[REDACTED]');
    ```
  - Add `readonly sourceLang?: string` to `TranslationProvider.translateBatch` options (`src/translate/types.ts`) and `TranslationPipelineDeps` (`src/translate/pipeline.ts`), and forward `sourceLang: deps.sourceLang` inside `runTranslationPipeline` into `deps.provider.translateBatch(..., { targetLang: deps.targetLang, sourceLang: deps.sourceLang, signal: internalController.signal })`.
  - **Canonical `sourceLang` normalization & collision-free cache key (`src/storage/translation-cache.ts`):**
    - Remove duplicate local `TARGET_LANG_RE` (`line 32`) and `FORBIDDEN_KEYS` (`line 33`), import only `{ normalizeSourceLang, sanitizeTargetLangSegment } from '../utils/lang.js'` (dropping unused `TARGET_LANG_RE`), import `{ FORBIDDEN_KEYS } from '../utils/validation.js'`, and add `readonly sourceLang?: string;` to `TranslationCacheOptions`.
    - Replace both `lines 80-82` (`TARGET_LANG_RE.test(...)`) and `line 108` (`options.targetLang.toLowerCase()`) with a single `const safeTargetLang = sanitizeTargetLangSegment(options.targetLang);` alongside `const safeSourceLang = normalizeSourceLang(options.sourceLang);` so programmatic callers cannot bypass Windows reserved-device or trailing-dot/space guards.
    - Preserve `schemaVersion: 1` for the `TranslationCache` JSON envelope.
    - When normalized `sourceLang === 'auto'`, preserve the legacy filename `${provider}-${modelHash}-${safeTargetLang}.json` (keeping existing v1 `google-gtx`/`deepl` caches and `tests/translation-cache.test.ts` intact; `openai` intentionally shifts `modelHash` due to `OPENAI_PROMPT_VERSION = 'v2'`).
    - When explicit `sourceLang !== 'auto'`, use a delimiter outside `TARGET_LANG_RE`: `${provider}-${modelHash}-${safeTargetLang}.src-${safeSourceLang}.json` so no two `(targetLang, sourceLang)` pairs can collide.
  - **Provider forwarding contracts** (all three providers import `normalizeSourceLang` from `../../utils/lang.js` and validate `const safeSourceLang = normalizeSourceLang(options.sourceLang);` **before** the `items.length === 0` early return so invalid `sourceLang` always throws `RangeError` before calling `fetchFn`):
    - `openai-compatible.ts`: Keep `sourceLang` strictly inside the JSON `userPayload` (never interpolated into `SYSTEM_INSTRUCTION`), omit `sourceLang` from `userPayload` when normalized to `'auto'` and include `sourceLang` only when explicit, and bump `OPENAI_PROMPT_VERSION` from `'v1'` to `'v2'` so older auto-detect OpenAI responses cannot collide with source-constrained prompts.
    - `google-gtx.ts`: Forward normalized `sourceLang` (falling back to `'auto'` when omitted).
    - `deepl.ts`: Omit `source_lang` from the request payload when normalized `sourceLang === 'auto'`, and when explicit derive `const baseSourceLang = safeSourceLang.split(/[-_]/)[0].toUpperCase();` with a fail-fast defense-in-depth guard (`if (baseSourceLang.length === 0) throw new RangeError(...)`) before assigning `bodyObj['source_lang'] = baseSourceLang` and calling `fetchFn` (preserving existing `target_lang` handling).

- [x] 2. **Nested Layout Detection (`RPGM_CONTENT_ROOTS`), Dedicated `sidecar-store.ts` & Thin `actions.ts` Cutover**:
  - **Files:**
    - **[NEW]** [`src/storage/sidecar-store.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/sidecar-store.ts) *(Replaces: `src/storage/backup-store.ts` for `translate` output; `backup-store.ts` is decommissioned in Ticket `02`)*
    - **[MODIFY]** [`src/rpgm/layout.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/rpgm/layout.ts)
    - **[MODIFY]** [`src/storage/atomic-fs.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/atomic-fs.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
  - In `src/rpgm/layout.ts`:
    - Extend `RpgmLayoutKind` to `'data' | 'www/data' | 'bin/data' | 'bin/www/data'` and replace the binary ternary (`lines 68-69`) with a single declarative table mirroring YumeShelf's `RPG_MAKER_CONTENT_ROOTS` while preserving v1 `www/data`-before-`data` probe precedence (`www/data` -> `data` -> `bin/www/data` -> `bin/data`):
      ```ts
      export const RPGM_CONTENT_ROOTS: Readonly<Record<RpgmLayoutKind, readonly string[]>> = {
        'www/data': ['www'],
        data: [],
        'bin/www/data': ['bin', 'www'],
        'bin/data': ['bin'],
      };

      export function resolveContentRootSegments(layout: RpgmLayoutKind): readonly string[] {
        return RPGM_CONTENT_ROOTS[layout];
      }
      ```
    - Add `import type { Stats } from 'node:fs';` and an injectable `lstatFn` options seam matching `sidecar-store.ts`, `actions.ts`, and `plugins-config.ts`:
      ```ts
      import type { Stats } from 'node:fs';

      export interface DetectLayoutOptions {
        readonly lstatFn?: (targetPath: string) => Promise<Stats>;
      }

      export async function detectLayout(
        gameDir: string,
        options?: DetectLayoutOptions
      ): Promise<RpgmLayout>
      ```
      Thread `const lstatFn = options?.lstatFn ?? fs.lstat;` into both `probeLayout` (`line 74`, replacing `fs.stat`) and `detectLayout`'s file loop (`line 121`, replacing `fs.stat`), keeping `assertContainedPath(gameDir, ...)` strictly prior to `await lstatFn(...)` and passing the **pre-resolution candidate path** (never `assertContainedPath`'s realpath-resolved return value) to `lstatFn`, while preserving the existing `isNotFoundError(err)` handlers (leaf-only semantics: `assertContainedPath` enforces containment across all path segments and `lstatFn` rejects leaf symlinks without rejecting symlinked OS ancestor directories such as macOS `/var -> /private/var`):
      ```ts
      // probeLayout:
      await assertContainedPath(gameDir, candidateSystem);
      try {
        const stats = await lstatFn(candidateSystem);
        if (stats.isSymbolicLink() || !stats.isFile()) {
          return null;
        }
      } catch (err) {
        if (isNotFoundError(err)) {
          return null;
        }
        throw err;
      }
      return assertContainedPath(gameDir, candidateDataDir);

      // detectLayout file loop:
      const candidateFilePath = path.join(safeDataDir, fileName);
      await assertContainedPath(gameDir, candidateFilePath);
      try {
        const stats = await lstatFn(candidateFilePath);
        if (!stats.isSymbolicLink() && stats.isFile()) {
          files.push(fileName);
        }
      } catch (err) {
        if (isNotFoundError(err)) {
          continue;
        }
        throw err;
      }
      ```
      Update the no-layout diagnostic error (`line 109`) to name all four roots (`www/data/System.json`, `data/System.json`, `bin/www/data/System.json`, `bin/data/System.json`), and keep `detected.files` strictly filtered to `isWhitelistedRpgmDataFile(fileName)` so in-tree symlinks fail fast at discovery time.
  - Extract a shared `renameWithRetry` helper in `src/storage/atomic-fs.ts` (reused by both `writeFileAtomic` and `sidecar-store.ts`) preserving injectable `maxRenameAttempts`, `retryDelayMs`, `sleepFn`, and `renameFn` options for deterministic unit testing of Windows `EBUSY`/`EPERM`/`EACCES` retry handling, and validate `!Number.isInteger(maxRenameAttempts) || maxRenameAttempts < 1` and `!Number.isFinite(retryDelayMs) || retryDelayMs < 0` at ingress (throwing `RangeError` for invalid attempt counts or delays).
  - Create `[NEW] src/storage/sidecar-store.ts` (importing `FORBIDDEN_KEYS` and `CONTROL_CHAR_RE` from `../utils/validation.js` and `sanitizeTargetLangSegment` from `../utils/lang.js`) owning:
    - `SidecarDescriptor` interface & `buildSidecarDescriptor(...)` accepting optional `redact?: (text: string) => string` (wired from `src/actions.ts:126` and applied to `label` and `metadata.model` **before** length, `CONTROL_CHAR_RE`, and UTF-8 byte bounds; omit `metadata.model` when `undefined`/not configured, e.g., `google-gtx`/`deepl`), conforming strictly to YumeShelf's `ManagedItemsService` descriptor contract and bounds: guard `metadata` against `FORBIDDEN_KEYS`, strip/reject `CONTROL_CHAR_RE`, enforce `<= 32` metadata entries and `<= 1024` chars per string (`label` and every `metadata` key/value), validate `swapTarget` in `["data", "www/data", "bin/data", "bin/www/data"]`, and verify `Buffer.byteLength(serialized, 'utf8') <= 65_536`:
      ```json
      {
        "label": "English (openai / gpt-4o-mini)",
        "swapTarget": "bin/www/data",
        "metadata": {
          "targetLang": "en",
          "sourceLang": "auto",
          "provider": "openai",
          "model": "gpt-4o-mini",
          "createdAt": "2026-12-20T00:00:00.000Z"
        }
      }
      ```
    - Callback-driven `stageAndPromoteSidecarDir` owning 100% of `stagingDir` allocation, containment checks, static copy, descriptor write, 5-step promotion/rollback, and `finally` cleanup while preserving `src/actions.ts`'s `O(maxSingleFileBytes)` streaming Phase 3:
      ```ts
      export interface StageAndPromoteSidecarOptions {
        readonly gameDir: string;
        readonly layout: RpgmLayoutKind;
        readonly sourceDataDir: string;
        readonly targetLang: string;
        readonly descriptor: SidecarDescriptor;
        readonly signal?: AbortSignal;
        /** Streams translated/unchanged whitelisted JSON files into `stagingDir`; returns count written. */
        readonly populateWhitelisted: (stagingDir: string) => Promise<number>;
        readonly renameFn?: (oldPath: string, newPath: string) => Promise<void>;
        readonly sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
        readonly lstatFn?: (targetPath: string) => Promise<Stats>;
        readonly rmFn?: typeof fs.rm;
        /** Caller-supplied redacting warning callback (e.g. `emitWarning` from `src/actions.ts`). */
        readonly warnFn?: (message: string) => void;
      }

      export interface StageAndPromoteSidecarResult {
        readonly targetSidecarDir: string;
        readonly writtenFiles: number;
      }

      export function stageAndPromoteSidecarDir(
        options: StageAndPromoteSidecarOptions
      ): Promise<StageAndPromoteSidecarResult>;
      ```
      - Use the `<layout>.tmp-yumeshelf-` prefix (NEVER `<layout>.yumeshelf-lang-`) with `crypto.randomBytes` for `<rand>` so `ManagedItemsService` wildcard patterns (`<layout>.yumeshelf-lang-*`) never match staging or rollback directories:
        - `stagingDir`: `<layout>.tmp-yumeshelf-<rand>`
        - `oldBackupDir`: `<layout>.tmp-yumeshelf-old-<rand>`
        - `targetSidecarDir`: `<layout>.yumeshelf-lang-<safeTargetLang>` (validated via `sanitizeTargetLangSegment`)
      - Assert `assertContainedPath(gameDir, ...)` on `stagingDir`, `oldBackupDir`, and `targetSidecarDir`.
      - Execute this exact intra-`try` sequence inside `stageAndPromoteSidecarDir`:
        1. Create fresh CSPRNG `stagingDir` via non-recursive `await fs.mkdir(stagingDir)` (for `EEXIST` fail-fast collision safety) + verify `assertContainedPath(gameDir, stagingDir)`.
        2. Copy non-whitelisted static files from `sourceDataDir` via a contained recursive static-copy step (`assertContainedPath` + `lstatFn` on the pre-resolution candidate path + `fs.copyFile` to preserve `O(maxSingleFileBytes)` JS heap under the single-user local filesystem threat model, checking `signal?.throwIfAborted()` at each directory/file iteration) rejecting symlinks and non-regular/non-directory entries. Scope **both** the `.yumeshelf-item.json` skip (case-insensitive, checked strictly **prior to `lstatFn`** so file/directory descriptors in `sourceDataDir` never collide with Step (4)) **and** the `isWhitelistedRpgmDataFile(entry.name)` skip strictly to **`depth === 0`** so nested files (e.g., `data/nested/System.json`, `data/nested/.yumeshelf-item.json`) are preserved verbatim:
           ```ts
           if (depth === 0 && entry.name.toLowerCase() === '.yumeshelf-item.json') {
             continue;
           }
           if (depth === 0 && isWhitelistedRpgmDataFile(entry.name)) {
             continue;
           }
           ```
           For each subdirectory encountered during recursion, enforce containment strictly before directory creation:
           ```ts
           const safeDestDir = await assertContainedPath(stagingDir, destEntryPath);
           await fs.mkdir(safeDestDir, { recursive: true });
           ```
        3. Invoke `const writtenFiles = await populateWhitelisted(stagingDir)`.
        4. Atomically write `.yumeshelf-item.json` descriptor (bounded UTF-8 JSON) after `populateWhitelisted` resolves and strictly before promotion via:
           ```ts
           const safeDescriptorPath = await assertContainedPath(
             stagingDir,
             path.join(stagingDir, '.yumeshelf-item.json')
           );
           await writeFileAtomic(safeDescriptorPath, serializedDescriptor, { signal });
           ```
        5. Promote `stagingDir` to `targetSidecarDir` via the 5-step state machine:
           1. Verify `assertContainedPath(gameDir, targetSidecarDir)` and inspect `lstatFn(targetSidecarDir)` (catching only `ENOENT`), rejecting symlink or non-directory targets; if an existing directory is present, move it to `oldBackupDir` via `renameWithRetry`.
           2. Move `stagingDir` to `targetSidecarDir` via `renameWithRetry`.
           3. If step (2) fails and `oldBackupDir` exists, roll back `oldBackupDir -> targetSidecarDir` via `renameWithRetry` with `signal: undefined`, invoking `options.warnFn?.(...)` (formatting concise basename + errno `code` fingerprints) inside its own `try/catch` before rethrowing the original step (2) error (keeping `emitWarning`/`redact` solely at the `src/actions.ts` caller boundary).
           4. After step (2) succeeds, mark `promoted = true` and run best-effort `rmFn(oldBackupDir, { recursive: true, force: true })` catching any cleanup error and invoking `options.warnFn?.(...)` (formatting concise basename + errno `code` fingerprints) inside its own `try/catch` (matching Step (3)) so a transient Windows file lock or throwing logger cannot reject an already-promoted swap.
           5. In `finally`, guard best-effort `rmFn(stagingDir, { recursive: true, force: true }).catch(() => {})` with `if (!promoted)` so any error or abort in static copy, `populateWhitelisted`, descriptor write, or promotion leaves zero `.tmp-yumeshelf-*` leftovers.
  - In `src/actions.ts` (thin orchestrator):
    - Export `isEnoent` from `src/utils/path-safety.ts` (`line 7`) as the single source of truth and import `{ computeGameHash, isEnoent }` in `src/actions.ts` (also removing the now-unused `sha256Hex` import at `src/actions.ts:9`), expose optional `readonly lstatFn?: (targetPath: string) => Promise<Stats>` on `TranslateActionDeps` (defaulting to `fs.lstat`), and run a lightweight V1 -> V2 pre-flight guard **before Phase 1** (without retaining `backup-store.ts` or coupling to `.yumeshelf-orig`) that guards `command.addonDataDir` existence **before** `assertContainedPath(command.addonDataDir, ...)` (matching `TranslationCache.load()` and `clearCache()`):
      ```ts
      let addonDataDirExists = true;
      try {
        await (deps.lstatFn ?? fs.lstat)(command.addonDataDir);
      } catch (err) {
        if (isEnoent(err)) {
          addonDataDirExists = false;
        } else {
          throw err;
        }
      }

      if (addonDataDirExists) {
        const gameHash = computeGameHash(command.gameDir);
        const candidateLegacyBackupDir = path.join(command.addonDataDir, 'backups', gameHash);
        await assertContainedPath(command.addonDataDir, candidateLegacyBackupDir);
        try {
          await (deps.lstatFn ?? fs.lstat)(candidateLegacyBackupDir);
          throw new Error(/* actionable message naming backups/${gameHash}/, manifest.json, files/ */);
        } catch (err) {
          if (!isEnoent(err)) {
            throw err;
          }
        }
      }
      ```
      *(Update the Phase 1 progress label at `src/actions.ts:148` from `'Verifying immutable backup snapshot'` to `'Checking for legacy v1 backup'`. On the outer `lstat`, dangling symlinks return a symlink `Stats` object rather than `ENOENT`, so `addonDataDirExists` stays `true` and `assertContainedPath` fails closed on `realpath` `ENOENT`; non-directories similarly fail closed in `assertContainedPath` / downstream directory reads; live symlinks pointing to an existing directory resolve via `realpath` before containment checking. The inner `lstatFn` runs on the pre-resolution `candidateLegacyBackupDir` and keeps throw-if-exists directory semantics—do NOT apply `!stats.isFile()` here. If a legacy v1 backup directory exists, fail fast with an actionable error naming `backups/${gameHash}/`, `manifest.json`, and `files/` instructing the user to restore original `files/*.json` into `gameDir/<manifest.layout>/` and remove `backups/${gameHash}/` before running v2 `translate`.)*
    - Thread `deps.lstatFn` consistently into `detectLayout(command.gameDir, { lstatFn: deps.lstatFn })`, `stageAndPromoteSidecarDir({ ..., lstatFn: deps.lstatFn, warnFn: emitWarning })`, and all Phase 1 / Phase 3 data-file guards.
    - Pass `command.sourceLang` into both `TranslationCache` (`TranslationCacheOptions.sourceLang`) and `runTranslationPipeline` deps, and pass the active `redact` function (`src/actions.ts:126`) into `buildSidecarDescriptor(...)`.
    - Remove `ensureBackup(...)` and `BackupIntegrityError` calls/imports from `runTranslateAction` (switching Phase 1 and Phase 3 from `backup.backupFilesDir` / `backup.manifest.files` to `detected.dataDir` / `detected.files`), and on both Phase 1 and Phase 3 source reads verify `const candidateSrcPath = path.join(safeGameDataDir, relPath); await assertContainedPath(command.gameDir, candidateSrcPath);` followed by `const stats = await (deps.lstatFn ?? fs.lstat)(candidateSrcPath);` rejecting `stats.isSymbolicLink() || !stats.isFile()` before reading, leaving `runRestoreAction`, `runClearCacheAction`, and `src/storage/backup-store.ts` untouched until Ticket `02`.
    - In Phase 3, emit `deps.progress({ percent: 85, step: 'Staging sidecar translation directory' })`, invoke `stageAndPromoteSidecarDir({ ..., lstatFn: deps.lstatFn, warnFn: emitWarning })` (wiring `emitWarning` so Step (3) rollback and Step (4) cleanup warnings receive `--quiet` suppression, `redact(msg)` scrubbing, and `try/catch` fault isolation), and execute the per-file streaming loop inside `populateWhitelisted(stagingDir)`: (a) check source `assertContainedPath(command.gameDir, candidateSrcPath)` + `(deps.lstatFn ?? fs.lstat)(candidateSrcPath)` rejecting `stats.isSymbolicLink() || !stats.isFile()`, (b) read/extract/patch and verify destination `const destPath = await assertContainedPath(stagingDir, path.join(stagingDir, relPath));` before **unconditionally** writing `outputBuffer = patched.changed ? patched.buffer : raw` via `writeFileAtomic(destPath, outputBuffer, { signal })` for every whitelisted file in `detected.files`, and (c) retain per-file `deps.progress({ percent: phase3Percent, step: ... })` inside the closure and return `writtenFiles` (zero writes to the pristine original game directory).

- [x] 3. **Unit & Integration Tests & Release-ZIP Gate**:
  - **Files:**
    - **[NEW]** [`tests/sidecar-store.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/sidecar-store.test.ts)
    - **[MODIFY]** [`tests/layout.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/layout.test.ts)
    - **[MODIFY]** [`tests/cli-actions.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-actions.test.ts)
    - **[MODIFY]** [`tests/pipeline.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/pipeline.test.ts)
    - **[MODIFY]** [`tests/providers.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/providers.test.ts)
    - **[MODIFY]** [`tests/translation-cache.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/translation-cache.test.ts)
    - **[MODIFY]** [`tests/manifest-contract.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/manifest-contract.test.ts)
  - In `tests/manifest-contract.test.ts`: wrap **ONLY lines `224-227`** (live `dist/rpgm-pretranslator-v${pkg.version}.zip` existence and SHA-256 parity check) inside `if (process.env.VERIFY_RELEASE_ZIP === '1') { ... }`, keeping static registry format checks (`lines 216-222`) and `createDeterministicZip` wire-format tests (`lines 231-282`) unconditionally active on every run.
  - In `tests/layout.test.ts`: add direct contract tests for `RPGM_CONTENT_ROOTS`, `resolveContentRootSegments`, multi-root `detectLayout` precedence (`www/data` > `data` > `bin/www/data` > `bin/data`), two atomic `DetectLayoutOptions.lstatFn` symlink-rejection tests: (a) in-tree symlinked `System.json` in `probeLayout` (`lstatFn` returns `isSymbolicLink() => true, isFile() => false`) asserting `detectLayout` does not accept the symlink as a valid layout (falls through or throws not-found), and (b) in-tree symlinked `Map001.json` in `detectLayout`'s file loop (`lstatFn` returns `isFile() => false` for `Map001.json` while `System.json` is a regular file) asserting `detected.files` excludes `Map001.json` — asserting in both cases that the `lstatFn` spy receives the un-resolved candidate path using platform-safe matching (`endsWith(path.join('data', 'System.json'))` / `endsWith(path.join('data', 'Map001.json'))`) **and** `expect(calledPath).not.toBe(realTargetPath)` — plus real POSIX `it.skipIf(process.platform === 'win32')` in-tree symlink tests (`System.json` and `Map001.json` symlinked to regular files inside `gameDir`).
  - In `tests/sidecar-store.test.ts`: test `sanitizeTargetLangSegment` (case-folding, Windows reserved device names `CON`/`NUL`/`COM1`, trailing `.`/space rejected before trim, leading `-`/`_` tags `'-ja'`, `'_en'`, `'--'`, `'__'`, `RangeError`), symlink/non-directory rejection on static copy and Step (1) `targetSidecarDir`, descriptor bounds + `FORBIDDEN_KEYS` + multi-byte UTF-8 CJK `Buffer.byteLength` (`65_536` UTF-8 bytes where `.length < 65_536`), `buildSidecarDescriptor` `redact` scrubbing `label` & `metadata.model` prior to bounds checks (and omitting `metadata.model` when `undefined`), depth-`0` `.yumeshelf-item.json` (and case variant `.YumeShelf-Item.JSON`, file or directory) skipped during static copy and replaced cleanly by Step (4) with zero leftover `.tmp` files in `targetSidecarDir` and deep-equal `.yumeshelf-item.json` content parity, depth-`0` vs. nested static-copy regression (seeding `sourceDataDir/System.json` with distinct sentinel bytes from what `populateWhitelisted` writes to `stagingDir/System.json` and asserting promoted `System.json` matches the callback's exact bytes, while seeding both `data/nested/System.json` and `data/nested/.yumeshelf-item.json` and asserting both are preserved byte-identically inside the promoted sidecar directory), `renameWithRetry` (`EBUSY`/`EPERM`/`EACCES`, `RangeError` for invalid `maxRenameAttempts` `0`/`-1`/`1.5`/`NaN`/`Infinity` and invalid `retryDelayMs` `-1`/`NaN`/`Infinity`, deterministic `sleepFn: async () => {}`), non-`ENOENT` `lstatFn` error rethrow, Step (3) rollback succeeding even when caller's `AbortSignal` is aborted and invoking `options.warnFn` on rollback failure (asserting `expect(warnMsg).not.toContain(gameDir)`) while preserving the primary Step (2) error and staying fault-isolated when `options.warnFn` throws, Step (4) `rmFn` rejecting with `EBUSY` on `oldBackupDir` invoking `options.warnFn` (asserting `expect(warnMsg).not.toContain(gameDir)`, fault-isolated even if `warnFn` throws) while still resolving cleanly with the promoted sidecar intact, throwing `populateWhitelisted` callback (seeding a pre-existing `targetSidecarDir` sentinel file, capturing `stagingDir` and writing a file before throwing, asserting the sentinel stays byte-identical, `readdir` of the layout parent has zero `.tmp-yumeshelf-*` siblings, and `expect(renameFn).not.toHaveBeenCalled()`), and `afterEach` temp dir cleanup.
  - In `tests/cli-actions.test.ts`:
    - Remove the unused `BackupIntegrityError` import (`line 21`) and replace `lines 632-677` with a Phase 3 failure test asserting: (a) original `dataDir/System.json` stays byte-identical, (b) no promoted `<layout>.yumeshelf-lang-<targetLang>` sidecar exists on failure, and (c) zero unpromoted `.tmp-yumeshelf-*` sibling leftovers remain (retain the `ensureBackup` import for lines `1026-1118` until Ticket `02`).
    - Update `isChoice` (`line 780`) and `isSpeaker` (`line 859`) assertions to read from `<gameDir>/data.yumeshelf-lang-en/Map001.json` while asserting pristine `data/Map001.json` remains byte-identical, and assert unchanged whitelisted files (e.g., `System.json` with empty `gameTitle`) are present in `data.yumeshelf-lang-en/`.
    - Add legacy v1 backup pre-flight and `lstatFn` spy tests: (a) seeding `<addonDataDir>/backups/<computeGameHash(gameDir)>/manifest.json` alongside `data/System.json` causes `runTranslateAction` to reject with an error naming `backups/<gameHash>/`, `manifest.json`, and `files/`, zero HTTP calls, no sidecar dir, and pristine `dataDir`; (b) injecting a non-`ENOENT` `lstatFn` error (`EACCES`/`ENOTDIR`) fails closed before Phase 1 (scoping the `lstatFn` spy to throw on `targetPath` matching `path.join('backups', gameHash)` while delegating `command.addonDataDir` to `fs.lstat` to cover the inner branch, alongside an outer `addonDataDir` non-`ENOENT` case); (c) calling `runTranslateAction` with a **non-existent** `makeTempDir`-scoped `addonDataDir` (`const addonDataDir = path.join(await makeTempDir('rpgm-missing-data-'), 'nested-addon-data');`) and at least one translatable string (e.g., `System.json` with non-empty `gameTitle`) + mock server skips the pre-flight check cleanly without throwing `ENOENT`, creates `data.yumeshelf-lang-en/` with translated content, and lazily creates `addonDataDir`; and (d) assert `TranslateActionDeps.lstatFn` receives the un-resolved `candidateLegacyBackupDir` and `candidateSrcPath` (Phase 1 and Phase 3) rather than realpath-resolved symlink targets.
    - Add an in-process `runTranslateAction` integration test for `--source-lang` wiring (`sourceLang: 'ja-JP'`): assert the mock OpenAI HTTP server receives `sourceLang: 'ja-jp'` inside the JSON `userPayload` and `expect(systemMsg?.content).not.toContain('ja-jp')` on the `system` message, assert the persisted cache file ends with `.src-ja-jp.json` (not legacy `auto`), and assert a second run with `sourceLang: undefined` keeps `userPayload.sourceLang === undefined` and writes the legacy `auto` cache filename (cache miss against `ja-jp`).
    - Add a `runTranslateAction` regression verifying that `redact` (`src/actions.ts:126`) scrubs an `OPENAI_API_KEY` accidentally echoed in `--model` out of `.yumeshelf-item.json`, and verify `emitWarning` redaction and `--quiet` suppression via `deps.warnFn` (without monkey-patching `fs.rename`).
    - Verify `--target-lang CON`, separator-prefixed `--target-lang` and `--source-lang` values (`'-ja'`, `'_en'`, `'--'`, `'__'`, including `--source-lang=-ja`), invalid `--source-lang` / `--model`, and control chars (`\r`/`\n`/`\u0000`) in `OPENAI_API_KEY`/`DEEPL_API_KEY` throw `CliUsageError` in `parseCliArgs`.
  - In `tests/pipeline.test.ts`, `tests/providers.test.ts`, and `tests/translation-cache.test.ts`: verify `sourceLang` propagation (explicit and omitted `undefined`), `translateBatch(['hello'], ...)` (and empty-batch `[]`) rejecting invalid/separator-prefixed `sourceLang` (`'-ja'`, `'-en'`, `'_en'`, `'--'`, `'__'`) with `RangeError` and `expect(fetchFn).not.toHaveBeenCalled()` across all 3 providers (running `DeepLProvider.translateBatch` against the real, unmocked `normalizeSourceLang` — never mocking `src/utils/lang.ts`), `openai-compatible` `OPENAI_PROMPT_VERSION === 'v2'` (also verifying `computeModelHash` shifts relative to `'v1'`) JSON `userPayload`-only (`sourceLang` omitted when `'auto'`), `google-gtx`, `deepl` base-language subtag stripping and `'auto'` omission (`'  AUTO  '` -> `'auto'`, `'JA'` -> `'ja'`, `'ja-JP'` -> `'ja-jp'` -> DeepL `'JA'`), `normalizeSourceLang` / `.src-${safeSourceLang}.json` isolation with v1 `'auto'` filename preservation, `new TranslationCache({ ..., targetLang, sourceLang })` throwing `RangeError` for `'CON'`, `'con'`, `'Com1'`, `'NUL'`, `'en.'`, `'en '`, `'-ja'`, `'_en'`, `'--'`, and `'__'`, and extend `createSecretRedactor` tests in `tests/providers.test.ts` (alongside `lines 865-918`) to assert `URL_USERINFO_RE` (including unescaped `@` in passwords, double-quoted compact JSON containing a benign URL and an email field returned unmodified, single-quoted compact string with no intervening whitespace containing a benign URL and email returned unmodified, and mixed compact JSON preserving the benign URL field while redacting the credentialed URL field), `SENSITIVE_QUERY_PARAM_RE` (`API_KEY`/`apiKey`/`key`/`token`/`access_token`/`auth_key`/`secret` while preserving non-sensitive params and `#frag`), plain emails (`user@example.com`) and benign URLs intact, and idempotence.
  - Note: `dist/` is gitignored and absent on a clean checkout, and `tests/cli-e2e.test.ts:256` still asserts v1 in-place mutation of `dataDir/Map001.json` until Ticket `02` migrates it and rebuilds `dist/cli.mjs`; Ticket `01` therefore excludes `tests/cli-e2e.test.ts` in its verification command.

## Acceptance Criteria
- [x] `src/utils/validation.ts` exports `FORBIDDEN_KEYS` and stateless `CONTROL_CHAR_RE` (consumed by `src/cli-args.ts`, `src/storage/sidecar-store.ts`, and `src/storage/translation-cache.ts`, removing local `FORBIDDEN_KEYS` at `translation-cache.ts:33` while leaving `src/storage/backup-store.ts:39` untouched until Ticket `02`), `src/utils/lang.ts` centralizes tightened `TARGET_LANG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$/` (rejecting leading `-`/`_` tags like `'-ja'`, `'_en'`, `'--'`, `'__'`), `normalizeSourceLang`, and `sanitizeTargetLangSegment` (adding `'--source-lang'` to `VALUE_FLAGS` in `src/cli-args.ts`, updating the `CliUsageError` message regex literal in `src/cli-args.ts:360-362`, routing `src/cli-args.ts`, `src/storage/sidecar-store.ts`, and `src/storage/translation-cache.ts` through `sanitizeTargetLangSegment`, mapping `RangeError` -> `CliUsageError` with `{ cause: err }` and exit code `2`, fail-fast validating `--model` against `CONTROL_CHAR_RE` and `<= 1024` chars, validating API keys against `CONTROL_CHAR_RE`, and validating `sourceLang` before `items.length === 0` / `fetchFn` across all 3 providers with a `baseSourceLang.length === 0` defense-in-depth guard in `deepl.ts`), and `src/utils/secret-redactor.ts` scrubs generic URL userinfo (`URL_USERINFO_RE` excluding `"` and `'`) and sensitive query params (`SENSITIVE_QUERY_PARAM_RE`) with double-quoted/single-quoted/mixed compact-JSON negative and redaction unit tests across `tests/providers.test.ts`, `tests/sidecar-store.test.ts`, `tests/cli-actions.test.ts`, and `tests/translation-cache.test.ts`.
- [x] `detectLayout` (`DetectLayoutOptions.lstatFn`) and `RPGM_CONTENT_ROOTS` / `resolveContentRootSegments` recognize `www/data`, `data`, `bin/www/data`, and `bin/data` in v1 precedence order (`www/data` > `data` > `bin/www/data` > `bin/data`) using `lstatFn` on the **pre-resolution candidate path** (defaulting to `fs.lstat`, strictly after `assertContainedPath` and preserving `isNotFoundError(err)` handlers), list all four roots in the no-layout diagnostic error, and keep `detected.files` strictly filtered to whitelisted RPGM data JSONs, with `lstatFn` spy un-resolved path assertions and real POSIX `it.skipIf(process.platform === 'win32')` in-tree symlink tests in `tests/layout.test.ts`.
- [x] `runTranslateAction` exports and imports `isEnoent` from `src/utils/path-safety.ts` (removing unused `sha256Hex` at `src/actions.ts:9`), exposes `TranslateActionDeps.lstatFn` (threaded into `detectLayout`, `stageAndPromoteSidecarDir`, Phase 1/3 pre-resolution `candidateSrcPath` reads, and the legacy v1 backup pre-flight check on pre-resolution `candidateLegacyBackupDir`), updates `src/actions.ts:148` to `'Checking for legacy v1 backup'`, guards `command.addonDataDir` existence (`ENOENT` skip) before calling `assertContainedPath(command.addonDataDir, candidateLegacyBackupDir)` (failing closed on existing backup dirs, dangling symlinks, non-directories, or non-`ENOENT` I/O errors with an actionable error naming `backups/<gameHash>/`, `manifest.json`, and `files/`), passes active `redact` into `buildSidecarDescriptor`, emits `deps.progress({ percent: 85, step: 'Staging sidecar translation directory' })`, and passes `warnFn: emitWarning` into `stageAndPromoteSidecarDir` (covered by non-existent `addonDataDir`, un-resolved `lstatFn` spy, and `emitWarning` redaction/`--quiet` tests in `tests/cli-actions.test.ts`).
- [x] `src/storage/sidecar-store.ts` owns 100% of `stagingDir` (`<layout>.tmp-yumeshelf-<rand>`) lifecycle via callback-driven `stageAndPromoteSidecarDir` (`populateWhitelisted: (stagingDir: string) => Promise<number>`): creates `stagingDir` via non-recursive `fs.mkdir` and verifies containment, copies non-whitelisted static files via `fs.copyFile` (checking `signal?.throwIfAborted()` per entry, calling `assertContainedPath(stagingDir, destEntryPath)` strictly before `fs.mkdir(safeDestDir, { recursive: true })` for subdirectories) while rejecting symlinks/special files and scoping **both** `.yumeshelf-item.json` (case-insensitive, prior to `lstatFn`) and `isWhitelistedRpgmDataFile(entry.name)` skipping strictly to `depth === 0` (preserving nested `data/nested/System.json` and `data/nested/.yumeshelf-item.json` byte-identically, verified in `tests/sidecar-store.test.ts`), streams all whitelisted files via `populateWhitelisted` (with pre-resolution source `lstatFn` regular-file check, destination `assertContainedPath(stagingDir, ...)`, unconditional writes, and per-file `deps.progress`), atomically writes `.yumeshelf-item.json` via `assertContainedPath` + `writeFileAtomic` (with `redact` applied before bounds checks and `metadata.model` omitted when `undefined`) after `populateWhitelisted` resolves, promotes to `<layout>.yumeshelf-lang-<safeTargetLang>` via the 5-step swap state machine (with `renameWithRetry` DI options, `maxRenameAttempts` and `retryDelayMs` ingress guards, `assertContainedPath` + symlink rejection at Step 1, `signal: undefined` + `try/catch` `options.warnFn?.(...)` basename/errno rollback warning at Step 3, fault-isolated best-effort `oldBackupDir` cleanup + `options.warnFn?.(...)` basename/errno warning at Step 4 with `EBUSY`, `expect(warnMsg).not.toContain(gameDir)`, and throwing-`warnFn` unit tests, and `if (!promoted)` cleanup at Step 5), and leaves original game data files 100% byte-identical.
- [x] Optional `--source-lang` forwards through `actions.ts` -> `TranslationCacheOptions` & `runTranslationPipeline` -> all 3 providers (`openai-compatible` `v2` JSON payload, `google-gtx`, `deepl` base-language stripping/`auto` omission/empty-subtag guard) and isolates cache keys collision-free via `.src-${safeSourceLang}.json` while preserving v1 legacy filenames for `'auto'`, verified end-to-end in-process via `runTranslateAction` in `tests/cli-actions.test.ts` (including `system` message non-interpolation check).
- [x] `tests/manifest-contract.test.ts` gates only lines `224-227` behind `VERIFY_RELEASE_ZIP=1` while keeping static registry format checks (`lines 216-222`) unconditional, and `tests/cli-actions.test.ts` replaces `lines 632-677`, updates `isChoice`/`isSpeaker` sidecar assertions (`data.yumeshelf-lang-en/`), and verifies legacy v1 backup pre-flight rejection, non-existent `addonDataDir` handling, `--source-lang` wiring, and descriptor redaction.
- [x] Execute standalone verification command: `pnpm vitest run --exclude tests/cli-e2e.test.ts && pnpm run typecheck`.

## Verification Command
```bash
pnpm vitest run --exclude tests/cli-e2e.test.ts && pnpm run typecheck
```
