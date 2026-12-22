# 03 — Self-Contained `bergamot` Offline NMT Provider with Read-Only Shared Model Lookup

## Epic
PRD: Local LLM (Ollama) & Offline NMT (Bergamot) Pre-Translation with Provider-Scoped Manifest UI

## Status
planned

## Blocked by
- `02` — Dedicated `ollama` Local LLM Provider in `addon-rpgm-pretranslator` (introduces `collectProviderSecrets` in `src/cli-args.ts` and exhaustive `switch` + `never` guards for `modelName` in `src/actions.ts` and `computeModelHash` in `src/storage/translation-cache.ts`)
- `03.5` — Auto-Restore Legacy v1 Backups (`legacy-v1-migration.ts`) (adds the injectable `lstatFn` seam to `assertContainedPath` in `src/utils/path-safety.ts` and establishes the `tests/legacy-v1-migration.test.ts` Windows-safe symlink-spy pattern)

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Self-Contained Bergamot WASM Runtime & Pinned Model Catalog**:
  - **Files:**
    - **[NEW]** [`src/storage/bergamot-manifest.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/bergamot-manifest.ts) *(pure, zero Node I/O imports)*
    - **[NEW]** [`src/storage/bergamot-models.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/bergamot-models.ts) *(I/O boundary importing catalog/types/validators from `./bergamot-manifest.js`)*
    - **[MODIFY]** [`package.json`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/package.json)
    - **[MODIFY]** [`pnpm-lock.yaml`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/pnpm-lock.yaml)
    - **[MODIFY]** [`scripts/build.mjs`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/scripts/build.mjs)
  - Pin `@browsermt/bergamot-translator` (`^0.4.9`, matching `YumeShelf/package.json:191`) in `addon-rpgm-pretranslator/package.json` `devDependencies` (reflecting its build-time-only packaging role in `scripts/build.mjs`), and regenerate/commit `addon-rpgm-pretranslator/pnpm-lock.yaml` so `pnpm install --frozen-lockfile` succeeds in `release.yml`.
  - In `scripts/build.mjs` (`buildBundleAndZip()`), add `import { createRequire } from 'node:module';`, resolve the package root via `path.dirname(require.resolve('@browsermt/bergamot-translator/package.json'))` and locate `worker/bergamot-translator-worker.js` and `worker/bergamot-translator-worker.wasm` relative to it (avoiding deep-subpath `ERR_PACKAGE_PATH_NOT_EXPORTED` issues), read **both** files as raw `Buffer`s (`fs.readFileSync(srcPath)`, without `'utf8'`) when adding entries to `zipEntries` at fixed relative paths next to `dist/cli.mjs` (`dist/bergamot/bergamot-translator-worker.js` and `dist/bergamot/bergamot-translator-worker.wasm`, preserving exact bytes via the `Buffer` branch in `createDeterministicZip`), and also copy both files to `dist/bergamot/` on disk so direct execution of `dist/cli.mjs` works identically before ZIP extraction.
  - Mirror the two-module split in `YumeShelf/packages/yume-translator/src/bergamot/` (`model-manifest.ts` vs. `model-manager.ts`): keep `src/storage/bergamot-manifest.ts` strictly pure (zero Node I/O imports), exporting `BergamotArtifactSpec`, `BergamotModelManifestEntry`, `BERGAMOT_MODEL_MANIFEST` (mirrored from [`packages/yume-translator/src/bergamot/model-manifest.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-translator/src/bergamot/model-manifest.ts), recording source path and YumeShelf baseline commit `7494526809aac129fa8a5cd91f37dfc03bcc85ad` in a header comment), `ALLOWED_MODEL_HOSTS`, `PAIR_ID_REGEX`, `SAFE_FILENAME_REGEX`, `SHA256_HEX_REGEX`, `isValidPairId`, `assertValidPairId`, `isSafeArtifactFilename`, `assertSafeArtifactFilename`, `normalizeLangPrimarySubtag`, `planBergamotRoute`, and `computeBergamotModelDigest`. Keep `src/storage/bergamot-models.ts` strictly as the I/O boundary (`VerifyPairResult`, `verifyInstalledPairDir`, `assertAllowlistedHttpsUrl`, `fetchWithAllowlistedRedirects`, `cancelStreamBounded`, the `256 * 1024`-byte coalesced partial-write-safe writer, and Step A/B/C resolution with throttled `2..9%` progress emission), importing catalog types/validators from `./bergamot-manifest.js`. Validate every `pairId` and `artifact.filename` before path construction on both `--shared-models-dir` lookup and `<addonDataDir>/bergamot-models/<pairId>/` writes. Support direct pairs (`ja -> en`, `en -> vi`) and two-hop English pivot routing (`ja -> en -> vi`). Whenever `normalizeLangPrimarySubtag(sourceLang) === normalizeLangPrimarySubtag(targetLang)` (covering both exact matches such as `ja -> ja` / `en -> en` and primary-subtag collisions such as `zh-CN -> zh-TW` where `planBergamotRoute` would otherwise return `{ kind: 'noop' }`), fail fast before Step A/B/C lookup, network fetch, or `TranslationCache` construction with `new ProviderError(`Source and target languages resolve to the same Bergamot language ("${src}"); offline NMT requires distinct source and target languages`, 'UNSUPPORTED_LANGUAGE_PAIR', false)`.
  - Require an explicit (non-`auto`) `--source-lang` when `--provider bergamot` both at CLI ingress (`src/cli-args.ts`, throwing `CliUsageError` / exit code `2`) and inside `createProviderAndCacheKey` / `planBergamotRoute` (throwing `ProviderError(..., 'UNSUPPORTED_LANGUAGE_PAIR', false)` before any Step A/B/C filesystem or network work so direct programmatic callers of `runTranslateAction` bypassing `parseCliArgs` also fail fast with clear guidance explaining that offline NMT requires knowing the source language).

- [x] 2. **One-Way Read-Only `--shared-models-dir` Reuse, Redaction & On-Demand Download**:
  - **Files:**
    - **[MODIFY]** [`src/storage/bergamot-models.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/bergamot-models.ts)
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/cli.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
  - Register `'--shared-models-dir'` in `src/cli-args.ts` `VALUE_FLAGS`, validate against NUL and `CONTROL_CHAR_RE` (extending `validateDirectoryPath` at `src/cli-args.ts:140-156` to reject control characters uniformly without echoing the raw rejected path value in `CliUsageError`), and ignore it cleanly on non-`bergamot` providers.
  - Pin optional `readonly sharedModelsDir?: string` on `TranslateCommand` in `src/cli-args.ts` so both `src/actions.ts` (`:133`) and `src/cli.ts` (`:174`) redact any supplied `--shared-models-dir` via `sensitivePaths` / `mergedPaths` (even when ignored on non-`bergamot` providers) without duplicating flag parsing, ensuring host user-profile paths never leak into `stderr` diagnostics.
  - Define a single strictly read-only helper `verifyInstalledPairDir(rootDir, pairId, entry, lstatFn = fs.lstat): Promise<VerifyPairResult>` in `src/storage/bergamot-models.ts` (zero `mkdir`/`unlink`/`rename`) with deterministic return contract:
    ```ts
    export type VerifyPairResult =
      | { readonly status: 'ok' }
      | { readonly status: 'missing' }
      | {
          readonly status: 'invalid';
          readonly reason: 'sha256-mismatch' | 'size-mismatch' | 'symlink' | 'non-regular' | 'io-error';
          readonly errorCode?: string;
          readonly cause?: unknown;
        };
    ```
    `verifyInstalledPairDir` performs: (i) catalog/identifier validation (`assertValidPairId(pairId)`, `entry.artifacts.length > 0`, unique `artifact.filename` entries, required artifact roles present [`model` and either `vocab` or both `srcvocab` and `trgvocab`], `assertSafeArtifactFilename(artifact.filename)`, `SHA256_HEX_REGEX.test(artifact.sha256)`, `Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 0`, and `entry.totalBytes === entry.artifacts.reduce((sum, a) => sum + a.bytes, 0)`) *before* any filesystem check—throwing `ProviderError(..., 'MODEL_VERIFICATION_FAILED', false)` immediately on invalid catalog/identifier inputs (reserving thrown `MODEL_VERIFICATION_FAILED` strictly for invalid catalog/identifier inputs and Step B/C `localModelsRoot`/`addonDataDir`/`pairDir` symlink or non-directory checks); (ii) `pairDir` validation via `assertContainedPath(rootDir, pairDir, { lstatFn })` and `lstatFn(pairDir)` (`!stats.isSymbolicLink() && stats.isDirectory()`); and (iii) per-artifact validation via `assertContainedPath(rootDir, targetPath, { lstatFn })`, `lstatFn(targetPath)` (`!stats.isSymbolicLink() && stats.isFile() && stats.size === artifact.bytes`), and descriptor-bound streaming lowercase 64-hex SHA-256 verification (`fs.open(targetPath, O_RDONLY | (O_NOFOLLOW ?? 0))` + `handle.stat()` confirming `!isSymbolicLink() && isFile() && size === artifact.bytes` + streaming `bytesRead <= artifact.bytes` with exact final match in `try / finally { await handle.close(); }` rather than buffering full weights into memory), returning `{ status: 'missing' }` on `ENOENT` or `{ status: 'invalid', reason, errorCode, cause }` on hash/size mismatch, symlink (mapping POSIX `ELOOP` from `O_NOFOLLOW` cleanly to `reason: 'symlink', errorCode: 'ELOOP'`), non-regular file, or non-`ENOENT` I/O read failure. Run resolution in deterministic order for each required pair:
    - **Step A:** If `--shared-models-dir` is supplied, call `verifyInstalledPairDir(sharedModelsDir, pairId, entry, lstatFn)` strictly read-only. Reuse on `{ status: 'ok' }` without mutating `<sharedModelsDir>`. Perform zero OS-path convention guessing when `--shared-models-dir` is omitted. On `{ status: 'missing' }` (including if Save Editor concurrently deletes a shared model mid-read), fall back cleanly to Step B/C; on `{ status: 'invalid', reason, errorCode }`, emit a single redacted warning via `warnFn` naming `<pairId>`, `reason` (and `errorCode` when present, e.g. `EACCES`), never raw `sharedModelsDir` paths, and fall back cleanly to Step B/C (documenting in JSDoc that direct callers outside `actions.ts` must supply a redacting `warnFn`, and noting that `emitWarning` in `src/actions.ts:137-144` suppresses warnings under `--quiet`).
    - **Step B:** Otherwise (or if Step A returns `missing` or `invalid`), inspect `lstatFn(addonDataDir)` **before** calling `lstatFn(localModelsRoot)` or `verifyInstalledPairDir(localModelsRoot, ...)` (so symlinked or non-directory parent `addonDataDir` paths cannot bypass Step B on cache hits, while `ENOENT` skips `lstatFn(localModelsRoot)` cleanly without calling `fs.mkdir`):
      ```ts
      let addonDataDirStats: Stats | null = null;
      try {
        addonDataDirStats = await lstatFn(addonDataDir);
      } catch (err) {
        if (isEnoent(err)) {
          addonDataDirStats = null; // Clean cache miss; do NOT call fs.mkdir in Step B
        } else {
          throw err;
        }
      }
      if (addonDataDirStats !== null) {
        if (addonDataDirStats.isSymbolicLink() || !addonDataDirStats.isDirectory()) {
          throw new ProviderError(
            'addonDataDir must be a regular directory (not a symlink or file)',
            'MODEL_VERIFICATION_FAILED',
            false
          );
        }
      }
      ```
      Only when `addonDataDirStats !== null`, check `lstatFn(localModelsRoot)` where `localModelsRoot = path.join(addonDataDir, 'bergamot-models')`; treat `ENOENT` as a clean cache miss without calling `fs.mkdir`, reject symlink/non-directory `localModelsRoot` with `new ProviderError('Local Bergamot model cache directory (bergamot-models) must be a regular directory (not a symlink or file)', 'MODEL_VERIFICATION_FAILED', false)` and rethrow non-`ENOENT` errors, then call `verifyInstalledPairDir(localModelsRoot, pairId, entry, lstatFn)`. Reuse locally cached artifacts on `{ status: 'ok' }` without hitting the network. Mirroring Step A's diagnostic contract symmetrically, whenever `verifyInstalledPairDir` returns `{ status: 'invalid', reason, errorCode }`, emit a single redacted warning via `warnFn` explaining the fallback re-download for `<pairId>` (including `reason` and `errorCode` when present, never raw `sharedModelsDir`/`addonDataDir` paths).
    - **Step C:** Only if both Step A and Step B return missing or fail verification, ensure `addonDataDir` exists and is not a symlink (mirroring `src/storage/translation-cache.ts:234` and `src/actions.ts:155-164`) *before* calling `assertContainedPath(addonDataDir, localModelsRoot, { lstatFn })`:
      ```ts
      let addonDataDirStats: Stats | null = null;
      try {
        addonDataDirStats = await lstatFn(addonDataDir);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      if (addonDataDirStats !== null) {
        if (addonDataDirStats.isSymbolicLink() || !addonDataDirStats.isDirectory()) {
          throw new ProviderError('addonDataDir must be a regular directory (not a symlink or file)', 'MODEL_VERIFICATION_FAILED', false);
        }
      } else {
        await fs.mkdir(addonDataDir, { recursive: true });
        const createdStats = await lstatFn(addonDataDir);
        if (createdStats.isSymbolicLink() || !createdStats.isDirectory()) {
          throw new ProviderError('addonDataDir must be a regular directory (not a symlink or file)', 'MODEL_VERIFICATION_FAILED', false);
        }
      }
      await assertContainedPath(addonDataDir, localModelsRoot, { lstatFn });
      ```
      Then verify both `localModelsRoot` and `pairDir` are contained and non-symlink directories (ignoring `ENOENT` before `mkdir`; fail closed without calling `fetch` or writing `.tmp` files if `pairDir` itself is a symlink). Strictly **before** opening `tmpPath` via `openFn(tmpPath, 'wx')` or calling `res.body.getReader()`, guard `if (res.body === null)` and throw `new ProviderError(`Empty response body while downloading Bergamot artifact (${pairId}/${artifact.filename}, HTTP ${res.status})`, 'TRANSIENT', true)` (avoiding creating and immediately unlinking a zero-byte `.tmp` file on empty-body `200 OK` responses). Track `let tmpCreated = false;` (set `true` only **after** `await openFn(tmpPath, 'wx')` succeeds), `let renamed = false;` (set `true` only **after** `await renameWithRetry(tmpPath, targetPath, { signal })` succeeds), and `let streamFinished = false;` (set `true` immediately after `reader.read()` returns `{ done: true }`), mirroring `src/storage/atomic-fs.ts:98-129` and `YumeShelf/packages/yume-translator/src/bergamot/model-manager.ts:582,665,676-680`. Stream each missing/mismatched artifact into `<addonDataDir>/bergamot-models/<pairId>/` via a unique sibling `.tmp` file (`${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`, opened with `openFn(tmpPath, 'wx')` defaulting to `fs.open` as an optional internal-only test seam never wired to CLI flags/env — never opening `targetPath` for writing so symlinked leaf files are replaced safely without mutating the symlink target). Coalesce incoming stream chunks into a fixed-size `256 * 1024`-byte write buffer (avoiding per-chunk libuv write syscall amplification across 48–95 MB downloads): check `downloadedBytes += chunk.byteLength` and abort immediately if `downloadedBytes > artifact.bytes` **before** copying or flushing (including a diagnostic hint if `res.headers.get('content-encoding')` is present on a `.bin.gz` overflow); if `chunk.byteLength >= 256 * 1024`, flush any pending buffered bytes first and write `chunk` directly (preserving `Uint8Array` `byteOffset`/`byteLength`); flush any partial trailing `bufferedLength` bytes before `handle.sync()` + `handle.close()` (skipping flush on abort/oversize); and drain every write via a partial-write-safe helper that fails fast on `bytesWritten <= 0` (`throw new ProviderError('Short write returned 0 bytes while saving model artifact', 'TRANSIENT', true)`). Whenever Step C aborts mid-stream due to **byte-cap overflow** (`downloadedBytes > artifact.bytes`), **short-write / zero-byte write** (`bytesWritten <= 0`), or any **disk I/O error** (`ENOSPC` / `EIO`), call `if (!downloadController.signal.aborted) downloadController.abort(err);` **before** entering `finally` so the underlying undici HTTP socket is torn down immediately instead of waiting out the `2_000` ms cancel timer. Compute incremental SHA-256, reject if final `downloadedBytes !== artifact.bytes` or SHA-256 mismatches (also including the `res.headers.get('content-encoding')` diagnostic hint on `.bin.gz` mismatch), and promote via `renameWithRetry(tmpPath, targetPath, { signal })` from `src/storage/atomic-fs.ts` (without performing a redundant post-promotion full-file re-hash pass, since incremental SHA-256 and exact byte count are already verified before promotion). In `finally`, always: (a) if `reader !== null`, invoke `cancelStreamBounded(() => reader.cancel(), 2_000)` **only** when `!streamFinished` (avoiding unnecessary cancel/timer allocation on normal EOF), then always release the lock in `try / catch`:
      ```ts
      if (reader !== null) {
        try {
          if (!streamFinished) {
            await cancelStreamBounded(() => reader.cancel(), 2_000);
          }
        } finally {
          try {
            reader.releaseLock();
          } catch {
            /* best-effort */
          }
        }
      }
      ```
      (b) close any open `FileHandle` **before** unlinking `.tmp` (mirroring `src/storage/atomic-fs.ts:121-128` for Windows `EBUSY`/`EPERM` safety), and (c) only when `tmpCreated && !renamed`, wrap `.tmp` `fs.unlink(tmpPath)` in an idempotent best-effort guard (`try { await fs.unlink(tmpPath); } catch (err) { if (!isEnoent(err)) { /* best-effort */ } }`) so colliding `EEXIST` files are never unlinked and teardown errors never mask a primary download/abort `ProviderError`.
      - **Deterministic Throttled Progress Emission (`2..9%` Cumulative Sub-Range):** Track `let lastEmittedPercent = -1;` and `let lastEmittedAt = 0;` using an injectable `nowFn: () => number = () => performance.now()` (matching `src/storage/translation-cache.ts:103` for monotonic timing immune to wall-clock jumps). Accumulate `downloadedBytes` and `totalBytes` across all pairs/artifacts queued for download in the current `runTranslateAction` invocation (excluding or pre-crediting pairs already reused from `--shared-models-dir` or local cache so `2..9%` progresses smoothly to `9%` on partial-cache pivot routes), compute `const fraction = totalBytes > 0 ? downloadedBytes / totalBytes : 1;` and clamped integer percent `const nextPercent = Math.min(9, Math.max(2, 2 + Math.floor(fraction * 7)));` (matching `src/progress.ts:26-28` integer clamping), and invoke `deps.progress(...)` **only** when `Math.abs(nextPercent - lastEmittedPercent) >= 1` (`nextPercent !== lastEmittedPercent`) **or** `nowFn() - lastEmittedAt >= 250` (updating both sentinels on emission), plus **always** emit the terminal completion event for each artifact/pair even if `< 250ms` elapsed since the prior event. Do not emit unthrottled per-chunk `json-stream` lines.
  - Mirror the download-safety and per-chunk cleanup primitives from `YumeShelf/packages/yume-translator/src/bergamot/model-manager.ts:36-38,118-179,572-626,674` in `src/storage/bergamot-models.ts`, fixing its post-headers abort gap: immediately **before** entering the redirect hop loop and attaching the single caller-abort listener forwarding into a download-lifetime `AbortController` (`downloadController`) **once outside** the redirect hop loop, check an already-aborted `callerSignal` (mirroring `model-manager.ts:575-579` so pre-cancelled tasks never issue HTTP I/O or stall for `requestTimeoutMs`): 
    ```ts
    if (callerSignal?.aborted) {
      downloadController.abort(callerSignal.reason);
      callerSignal.throwIfAborted();
    }
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    ```
    and remove `onCallerAbort` only in the outer download `finally` block (safe no-op if never attached, never per hop), so aborting on `idleTimeoutMs` **or** caller `AbortSignal` aborts the underlying `fetch` socket even *after* HTTP response headers arrive. Implement `assertAllowlistedHttpsUrl(rawUrl: string): URL` (rejecting non-`https:`, embedded `username`/`password`, non-default `port !== ''`, and hosts outside `ALLOWED_MODEL_HOSTS`) and `fetchWithAllowlistedRedirects(fetchImpl, initialUrl, downloadController, { requestTimeoutMs = 30_000, idleTimeoutMs = 30_000 })` (validating both timeouts are finite numbers in `(0, MAX_SLEEP_MS]`, throwing `RangeError` otherwise; sending `headers: { 'Accept-Encoding': 'identity' }` on **every** hop including redirects so Node 22 undici does not transparently decompress `.bin.gz` artifacts behind proxies/CDNs) using `redirect: 'manual'`, `MAX_REDIRECTS = 5`, managing per-hop `requestTimeoutMs` strictly inside the `for (let hop = 0; hop <= MAX_REDIRECTS; hop++)` loop so hop `N`'s timer is cleared immediately when hop `N`'s headers arrive (at most one active hop timer at any moment across multi-hop redirects), and enforcing fail-closed `3xx` redirect handling (`301`, `302`, `303`, `307`, `308`) plus non-`2xx`/`3xx` body cancellation:
    ```ts
    downloadController.signal.throwIfAborted();
    let hopTimer: ReturnType<typeof setTimeout> | undefined;
    let response: Response;
    try {
      hopTimer = setTimeout(() => {
        if (!downloadController.signal.aborted) {
          downloadController.abort(
            new ProviderError(
              `Timed out waiting for headers (${pairId}/${artifact.filename}, hop ${hop}, ${requestTimeoutMs}ms)`,
              'TIMEOUT',
              true
            )
          );
        }
      }, requestTimeoutMs);
      response = await fetchImpl(currentUrl.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'Accept-Encoding': 'identity' },
        signal: downloadController.signal,
      });
    } finally {
      if (hopTimer !== undefined) {
        clearTimeout(hopTimer);
        hopTimer = undefined;
      }
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      // Always cancel the 3xx body before throwing or following the redirect
      await cancelStreamBounded(() => response.body?.cancel(), 2_000);
      if (hop >= MAX_REDIRECTS) {
        throw new ProviderError(
          `Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading Bergamot artifact (${pairId}/${artifact.filename}, hop ${hop})`,
          'MODEL_VERIFICATION_FAILED',
          false
        );
      }
      const rawLocation = response.headers.get('location')?.trim();
      if (!rawLocation) {
        throw new ProviderError(
          `Missing Location header on HTTP ${response.status} redirect (${pairId}/${artifact.filename}, hop ${hop})`,
          'MODEL_VERIFICATION_FAILED',
          false
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(rawLocation, currentUrl);
      } catch (err) {
        throw new ProviderError(
          `Invalid redirect Location URL on HTTP ${response.status} (${pairId}/${artifact.filename}, hop ${hop})`,
          'MODEL_VERIFICATION_FAILED',
          false,
          undefined,
          { cause: err }
        );
      }
      currentUrl = assertAllowlistedHttpsUrl(nextUrl.href);
      continue;
    }
    if (!response.ok) {
      await cancelStreamBounded(() => response.body?.cancel(), 2_000);
      throw new ProviderError(
        `Failed to download Bergamot artifact (${pairId}/${artifact.filename}, HTTP ${response.status})`,
        response.status >= 500 || response.status === 429 ? 'TRANSIENT' : 'MODEL_VERIFICATION_FAILED',
        response.status >= 500 || response.status === 429
      );
    }
    ```
    Enforce per-chunk `idleTimeoutMs` (`30_000` ms) that attaches `readPromise.catch(() => {});` immediately after `const readPromise = reader.read()` (preventing `unhandledRejection` crashes when idle timeout or caller abort wins the race), **explicitly omits `void reader.cancel().catch(() => {});` inside `onAbort`** (overriding `model-manager.ts:597-600` so the outer `finally` block is the sole owner of `reader.cancel()` via `cancelStreamBounded`, preventing double-cancel races and `EventTarget.dispatchEvent` `process.nextTick` crashes on synchronous throws), wraps every `reader.read()` in `try { ... } finally { if (idleTimer !== undefined) clearTimeout(idleTimer); if (onAbort) downloadController.signal.removeEventListener('abort', onAbort); }`, and reuses a shared sync-throw-safe `cancelStreamBounded` helper across **both** `reader.cancel()` (on `200 OK` teardown when `!streamFinished`) and `res.body?.cancel()` (on `3xx` redirect and non-`2xx` responses) so synchronous throws from `cancelFn()` are converted into swallowed rejections and the timer is always cleared in `finally`:
    ```ts
    const abortOrTimeout = new Promise<never>((_, reject) => {
      onAbort = () => {
        reject(toAbortError(downloadController.signal.reason));
        // Do NOT call reader.cancel() here; outer finally owns bounded,
        // sync-throw-safe cancellation via cancelStreamBounded().
      };
      if (downloadController.signal.aborted) {
        onAbort();
        return;
      }
      downloadController.signal.addEventListener('abort', onAbort, { once: true });
      idleTimer = setTimeout(() => {
        downloadController.abort(
          new ProviderError(
            `Model download stream stalled (${pairId}/${artifact.filename}, ${idleTimeoutMs}ms)`,
            'TIMEOUT',
            true
          )
        );
      }, idleTimeoutMs);
    });
    ```
    ```ts
    async function cancelStreamBounded(
      cancelFn: () => Promise<unknown> | void,
      timeoutMs = 2_000
    ): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutPromise = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        });
        const cancelPromise = Promise.resolve().then(cancelFn).catch(() => {});
        await Promise.race([cancelPromise, timeoutPromise]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    }
    ```
    Do **not** use bare `fetch(url)` and do **not** route downloads through `src/translate/retry.ts` `fetchTextWithRetry` (which blocks all `3xx` redirects at `:297-304`). Every `ProviderError` thrown during Step C download/redirect/verification MUST include structured entity context — `pairId`, `artifact.filename`, and either the HTTP status code (for non-2xx responses) or redirect hop count / failure phase (for `MAX_REDIRECTS`, `requestTimeoutMs`, `idleTimeoutMs`, byte-cap overflow, and SHA-256 mismatch) — while preserving `{ cause: err }` on wrapped network/timeout/abort/IO errors and omitting/redacting any URL query strings, userinfo, and local filesystem paths (mirroring `safeLocation` in `src/translate/endpoint-guard.ts:150`).
  - Honor `AbortSignal` / task cancellation cleanly during both model download and WASM translation, cleaning up partial `.tmp` files and releasing WASM memory unconditionally via `provider.dispose?.()` on exit.

- [x] 3. **Bergamot Provider, Exhaustive Pipeline Wiring, Serialization & Cache Isolation**:
  - **Files:**
    - **[NEW]** [`src/translate/providers/bergamot.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/bergamot.ts)
    - **[MODIFY]** [`src/translate/types.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/types.ts)
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/cli.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
    - **[MODIFY]** [`src/storage/translation-cache.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/translation-cache.ts)
  - In `src/translate/providers/bergamot.ts`, import `readBoundedFromHandle` from `../../storage/atomic-fs.js` (introduced in Ticket `03.5` Step 1) and import pure catalog/validator symbols (`BergamotModelManifestEntry`, `assertSafeArtifactFilename`, `planBergamotRoute`, etc.) from `../../storage/bergamot-manifest.js` (do **not** import HTTP download helpers from `bergamot-models.ts` into non-network consumers; likewise have `src/actions.ts` and `src/storage/translation-cache.ts` import pure catalog/digest types and `computeBergamotModelDigest` from `./bergamot-manifest.js` / `./storage/bergamot-manifest.js`). Export `initBergamotWasmRuntime` (accepting optional `assetPaths` override for unbundled unit tests), and re-export it from `src/cli.ts` (`export { initBergamotWasmRuntime } from './translate/providers/bergamot.js';` — safe on import because `src/cli.ts:209` guards `runMain(...)` and crash listeners behind `if (isDirectExecution())`; add a clear comment marking it as test-only for `dist/cli.mjs` default-resolution verification and never to be invoked with untrusted `assetPaths`). Resolve runtime worker/WASM asset paths relative to `const baseDir = path.dirname(fileURLToPath(import.meta.url))` (`path.join(baseDir, 'bergamot', 'bergamot-translator-worker.js')` and `bergamot-translator-worker.wasm`)—never via `createRequire(...).resolve(...)` at runtime. On the default runtime resolution path (skip `baseDir` containment only when an explicit in-process `assetPaths` override is supplied by tests), validate both files with `assertContainedPath(baseDir, targetPath)` and `fs.lstat` (rejecting symlinks and non-regular files) before calling `fs.readFile` and `vm.runInThisContext`. Mirror `GEMM_FALLBACK_MAP`, the Emscripten/VM bootstrap, and explicit Emscripten WASM heap disposal from `YumeShelf/packages/yume-translator/src/bergamot/bergamot-worker.ts:362-370,425-463,504-549` (explicitly **not** `fs.readdir` + `startsWith` at `:478-502` or unbounded `fs.readFile` at `:389-395`) with four runtime & model-load hardening invariants: (a) pass the exact verified `entry: BergamotModelManifestEntry` alongside `pairDir` from Steps A/B/C into `loadDiskModelIntoWasm` for both direct and pivot hops, resolving files strictly by verified manifest role & `artifact.filename` (never `fs.readdir`/`startsWith` sniffing) with `assertSafeArtifactFilename(artifact.filename)` and `assertContainedPath(modelDir, path.join(modelDir, artifact.filename), { lstatFn })`, then open each artifact via a descriptor-bound read (`fs.open(targetPath, ...)` with `O_NOFOLLOW` on POSIX where available, closed in `try / finally`), verify `const fdStats = await handle.stat()` reports `fdStats.isFile() && fdStats.size === artifact.bytes` (closing the `lstat` -> `open` TOCTOU window), and read via `readBoundedFromHandle(handle, artifact.bytes)` imported from `../../storage/atomic-fs.js` (rejecting with `new ProviderError(..., 'MODEL_VERIFICATION_FAILED', false)` if `bytes.byteLength !== artifact.bytes`); (b) when decompressing `.gz` artifacts during model load, bound `gunzip(raw, { maxOutputLength: MAX_DECOMPRESSED_ARTIFACT_BYTES })` (e.g., `256 * 1024 * 1024` bytes) and wrap `ERR_BUFFER_TOO_LARGE` / corrupt-gzip errors in `new ProviderError(..., 'MODEL_VERIFICATION_FAILED', false, undefined, { cause: err })` so a corrupted or swapped `.gz` file cannot OOM Node between `verifyInstalledPairDir` and WASM instantiation; (c) wrap `AlignedMemory` / `AlignedMemoryList` allocations and `new wasmModule.TranslationModel(...)` construction in `try / finally` cleanup keyed by `let ownershipTransferred = false;`, tracking each allocated vocab `AlignedMemory` in `allocatedVocabs` **before** calling `vocabList.push_back(vocabMem)` (handling `vocabList` ownership semantics so neither a leak nor a double-free occurs if `push_back` throws mid-loop or `TranslationModel` construction throws, and without double-deleting after ownership transfers on success); and (d) inside `initBergamotWasmRuntime`'s bootstrap `Promise`, guard settlement with `let settled = false;`, capture `const hadPreviousModule = Object.hasOwn(globalThis, 'Module');` and `const previousModule = (globalThis as { Module?: unknown }).Module;` immediately before assigning `globalThis.Module = bootstrapModule`, define a single idempotent `restoreGlobalModule()` helper:
    ```ts
    let moduleRestored = false;
    const restoreGlobalModule = (): void => {
      if (moduleRestored) return;
      moduleRestored = true;
      if (hadPreviousModule) {
        (globalThis as { Module?: unknown }).Module = previousModule;
      } else {
        delete (globalThis as { Module?: unknown }).Module;
      }
    };
    ```
    and wire `bootstrapModule.onAbort = (reason: unknown) => ...` to reject with `new ProviderError('Bergamot WASM runtime aborted during initialization', 'MODEL_VERIFICATION_FAILED', false, undefined, { cause: reason })`, invoking `restoreGlobalModule()` on **every** terminal exit path — `onRuntimeInitialized` (normal success), `onAbort`, `instantiateWasm` rejection, and synchronous `vm.runInThisContext` throw (clearing the cached singleton init promise only on failure so retries recover cleanly). **Decouple the process-wide cached WASM module singleton from per-provider `BlockingService` ownership** so `provider.dispose()` never causes a use-after-free on subsequent in-process runs, and **wrap multi-hop model loading in `try / catch` rollback** so partial pivot-route loads never leak WASM heap allocations if hop 2 fails or aborts before `BergamotProvider` is returned:
    ```ts
    // Cache ONLY the compiled/initialized Emscripten module singleton — never a shared BlockingService.
    let cachedWasmModulePromise: Promise<BergamotWasmModule> | null = null;

    export type BergamotRuntimeFactory = () => Promise<BergamotWasmModule>;

    export async function initBergamotWasmRuntime(
      options?: InitBergamotWasmRuntimeOptions
    ): Promise<BergamotWasmModule> {
      if (!cachedWasmModulePromise) {
        cachedWasmModulePromise = loadBergamotWasmModule(options).catch((err) => {
          cachedWasmModulePromise = null;
          throw err;
        });
      }
      return cachedWasmModulePromise;
    }

    // Inside createBergamotProvider (invoked by createProviderAndCacheKey, once per provider instance):
    const wasmModule = await runtimeFactory();
    signal?.throwIfAborted();
    const service = new wasmModule.BlockingService({ cacheSize: 0 });
    const loadedModels: BergamotLoadedModel[] = [];
    try {
      for (const { pairDir, entry } of resolvedHops) {
        signal?.throwIfAborted();
        const loaded = await loadDiskModelIntoWasm(wasmModule, service, pairDir, entry);
        loadedModels.push(loaded);
      }
      return new BergamotProvider(service, loadedModels, /* ... */);
    } catch (err) {
      for (let i = loadedModels.length - 1; i >= 0; i--) {
        try {
          loadedModels[i].dispose();
        } catch (rollbackErr) {
          warnFn?.(
            `Warning: failed to dispose Bergamot hop model during load rollback: ${
              rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
            }`
          );
        }
      }
      try {
        service.delete?.();
      } catch (rollbackErr) {
        warnFn?.(
          `Warning: failed to dispose Bergamot service during load rollback: ${
            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
          }`
        );
      }
      throw err;
    }
    ```
    Wrap every `translateBatch` call in nested `try ... finally` (`responses.delete()` in inner `finally`, `input.delete()` + `options.delete()` in outer `finally`), implement a strictly idempotent `dispose()` guarded by `let disposed = false;` that sets `disposed = true`, iterates `loadedModels` in reverse (`LIFO`) order invoking each `loadedModels[i].dispose()` **before** invoking `service.delete?.()`, and clears `loadedModels` references immediately so repeated calls to `dispose()` are safe no-ops and never double-free `translationModel.delete()` or `service.delete?.()`, and document pivot peak WASM heap expectation (~2× single-model weights when both hop models are resident simultaneously).
  - Extend `ProviderErrorCode` in `src/translate/types.ts` with dedicated error codes for unsupported language pairs and model verification failures, and add optional `readonly dispose?: () => void;` to `TranslationProvider` (`src/translate/types.ts:28-41`).
  - Add optional in-process test DI seams to `TranslateActionDeps` in `src/actions.ts` (`readonly bergamotCatalog?: readonly BergamotModelManifestEntry[]; readonly bergamotFetchFn?: typeof fetch; readonly bergamotRuntimeFactory?: BergamotRuntimeFactory; readonly nowFn?: () => number;`, where `BergamotRuntimeFactory = () => Promise<BergamotWasmModule>` so `createBergamotProvider` always owns per-provider `new wasmModule.BlockingService({ cacheSize: 0 })` construction) and move `createProviderAndCacheKey` (making Bergamot model resolution/download async in that window) strictly **after** `deps.progress({ percent: 2, step: 'Checking for legacy v1 backup' })` (`src/actions.ts:154`) and legacy v1 backup migration completes, and strictly **before** Phase 1 extraction (`src/actions.ts:190`) and `deps.progress({ percent: 10, step: 'Extracted ...' })` (`src/actions.ts:227`)—keeping `runTranslateAction` progress strictly monotonically non-decreasing (`0 -> 2 -> 2..9 -> 10 -> 10..85 -> 85 -> 85..99 -> 100`) and avoiding model downloads when layout detection or backup migration fails fast. Forward `deps.progress`, `deps.signal`, `deps.lstatFn`, `deps.nowFn`, `deps.bergamotCatalog`, `deps.bergamotFetchFn`, `deps.bergamotRuntimeFactory`, and redacted `emitWarning` (`warnFn`) through `createProviderAndCacheKey`, defaulting to the pinned `BERGAMOT_MODEL_MANIFEST`, `globalThis.fetch`, `() => initBergamotWasmRuntime()`, and `() => performance.now()` when omitted. Wrap everything after `createProviderAndCacheKey` in an **outer** `try / catch / finally` block surrounding the `cache.waitForIdle()` `try/finally` block (`src/actions.ts:349-364`) so that `provider.dispose?.()` is invoked unconditionally on normal completion, error, abort, or an unmasked `cache.waitForIdle()` throw—and never masks a `cache.waitForIdle()` durability failure on the `primaryError === undefined` path:
    ```ts
    let primaryError: unknown = undefined;
    try {
      try {
        // Phase 2 & Phase 3 ...
      } catch (err) {
        primaryError = err;
        throw err;
      } finally {
        if (primaryError !== undefined) {
          try {
            await cache.waitForIdle();
          } catch (secondaryErr) {
            const detail =
              secondaryErr instanceof Error ? secondaryErr.message : String(secondaryErr);
            emitWarning(`Warning: failed to flush translation cache during teardown: ${detail}`);
          }
        } else {
          await cache.waitForIdle();
        }
      }
    } catch (err) {
      primaryError ??= err;
      throw err;
    } finally {
      if (primaryError !== undefined) {
        try {
          provider.dispose?.();
        } catch (disposeErr) {
          const detail =
            disposeErr instanceof Error ? disposeErr.message : String(disposeErr);
          emitWarning(`Warning: failed to dispose translation provider during teardown: ${detail}`);
        }
      } else {
        provider.dispose?.();
      }
    }
    ``` **Security invariant:** these seams MUST NOT be wired to any CLI flag, environment variable, or `src/cli.ts` (`runMain`), and injected `bergamotCatalog` entries MUST still pass `PAIR_ID_REGEX`, `SAFE_FILENAME_REGEX`, `SHA256_HEX_REGEX`, `assertContainedPath`, `lstat` symlink/non-regular-file rejection, and `ALLOWED_MODEL_HOSTS` / HTTPS validation.
  - Convert `createProviderAndCacheKey` to an exhaustive `switch` + `never` guard; add `case 'bergamot':` branches to the exhaustive `switch` + `never` guards introduced by Ticket `02`: `collectProviderSecrets` in `src/cli-args.ts` (returning `[]`), `modelName` derivation in `src/actions.ts` (populating `modelName` for `'bergamot'`), and `computeModelHash` in `src/storage/translation-cache.ts`. Pin the exact canonical `'bergamot'` union variant and serialization in `src/storage/translation-cache.ts`:
    ```ts
    export type TranslationCacheKeyInput =
      | {
          readonly provider: 'openai' | 'ollama';
          readonly normalizedBaseUrl: string;
          readonly modelId: string;
          readonly promptVersion: string;
        }
      | {
          readonly provider: 'bergamot';
          readonly routeKey: string;       // e.g. 'ja-en' or 'ja-en>en-vi' (exact route order)
          readonly modelDigest: string;    // lowercase 64-hex SHA-256 over route-ordered `${pairId}:${version}:${sortedArtifacts.map(a => `${a.role}=${a.sha256}`).join(',')}` joined by '|'
        }
      | { readonly provider: 'google-gtx' | 'deepl' };
    ```
    Export a pure `computeBergamotModelDigest(entries: readonly BergamotModelManifestEntry[]): string` helper (used by `createProviderAndCacheKey` over the exact route-ordered pair entries verified in Steps A/B/C), throwing a `RangeError` if `entries.length === 0` (so an empty route can never produce a bogus digest) and sorting each pair's artifacts deterministically before joining (`[...entry.artifacts].sort((a, b) => `${a.role}:${a.filename}`.localeCompare(`${b.role}:${b.filename}`))`). Inside the exhaustive `switch (input.provider)` in `computeModelHash` (preserving the `default: { const _exhaustive: never = input; throw new Error(...); }` guard from Ticket `02`), validate non-empty `input.routeKey` and `SHA256_HEX_REGEX.test(input.modelDigest)` and return:
    ```ts
    case 'bergamot':
      return sha256Hex(`${input.routeKey}|${input.modelDigest}`).slice(0, 12);
    ```
  - Pin conservative batch ceilings on `BergamotProvider` in `src/translate/providers/bergamot.ts` mirroring `YumeShelf/packages/yume-translator/src/bergamot/bergamot-provider.ts:195-198` (`readonly maxItemsPerBatch = 32; readonly maxCharsPerBatch = 4_000;`, bounding synchronous main-thread Emscripten WASM execution, event-loop latency, and linear memory growth via `partitionChunks` while noting `partitionChunks` still passes a single string `> 4_000` chars through as a 1-item batch matching `openai`/`deepl`/`google-gtx`). Serialize WASM `translateBatch` calls inside `bergamot.ts` via an internal mutex (`maxInFlight === 1`) whose lock-wait promise races against `AbortSignal` (cleaning up its `'abort'` listener in `finally`), checks both `if (disposed) throw new ProviderError('Bergamot provider has been disposed', 'MODEL_VERIFICATION_FAILED', false);` and `signal?.throwIfAborted()` before acquiring the lock, after acquiring the lock, **and between pivot hops** (`ja -> en`, then `en -> vi`), and always releases the lock in `finally`. Keep `src/translate/pipeline.ts` (`deps.concurrency >= 1`) and `src/rpgm/token-shielder.ts` unchanged as read-only integration targets — the internal mutex in `bergamot.ts` is the single serialization boundary.
  - Handle NMT-specific placeholder preservation and fallback cleanly through the existing `TranslationProvider` contract.

- [x] 4. **Automated Tests**:
  - **Files:**
    - **[NEW]** [`tests/bergamot-models.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/bergamot-models.test.ts)
    - **[MODIFY]** [`tests/providers.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/providers.test.ts)
    - **[MODIFY]** [`tests/cli-actions.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-actions.test.ts)
    - **[MODIFY]** [`tests/translation-cache.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/translation-cache.test.ts)
  - Add a sibling-repo-gated catalog parity test inside `tests/bergamot-models.test.ts` (using `it.skipIf(!fs.existsSync(siblingPath))` anchored to `import.meta.url` — `path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'YumeShelf', 'packages', 'yume-translator', 'src', 'bergamot', 'model-manifest.ts')` — so standalone `release.yml` CI stays green while local multi-repo checkouts execute it without skipping) comparing `BERGAMOT_MODEL_MANIFEST` in `src/storage/bergamot-manifest.ts` against `YumeShelf/packages/yume-translator/src/bergamot/model-manifest.ts` for exact equality on every entry's `pairId`, `version`, `totalBytes`, and per-artifact `{ role, filename, bytes, sha256, url }`. Whenever fake timers (`vi.useFakeTimers()`) are used for `cancelStreamBounded`, `requestTimeoutMs`, `idleTimeoutMs`, or 200-chunk progress throttling, advance timers via `vi.advanceTimersByTimeAsync(...)` so async `fs` / promise microtasks settle deterministically without hanging. Test direct and pivot routing, same-language and primary-subtag collision rejection (`en -> en` and `zh-CN -> zh-TW` throwing `ProviderError` with `code: 'UNSUPPORTED_LANGUAGE_PAIR'`, `retryable: false`, and zero `fetch`/filesystem calls, plus `computeBergamotModelDigest([])` throwing `RangeError`), clean first run where `addonDataDir` does not yet exist on disk (no `--shared-models-dir`: asserting Step B returns a miss cleanly and `await fs.lstat(addonDataDir)` still rejects with `ENOENT` confirming zero directory creation, then Step C creates `addonDataDir/bergamot-models/<pairId>/`, promotes verified artifacts atomically, and leaves zero orphan `.tmp` files), symlinked or regular-file `addonDataDir` rejection in **both** Step B (cache-hit case where valid artifacts exist under `bergamot-models/<pairId>/` while `lstatFn(addonDataDir)` reports `isSymbolicLink() === true` or `isFile() === true`, asserting Step B rejects with `ProviderError` `code: 'MODEL_VERIFICATION_FAILED'`, `retryable: false`, and `fetch` called `0` times instead of silently reusing through the symlinked parent) and Step C (cache-miss case asserting `ProviderError` with `code: 'MODEL_VERIFICATION_FAILED'`, `retryable: false`, `fetch` called `0` times, and zero `.tmp` files or `bergamot-models/` directory created), read-only reuse from `--shared-models-dir` (valid SHA-256 reused without network; symlink/traversal/non-regular-file rejected via injected `lstatFn` spy on all platforms plus POSIX-gated real-symlink check mirroring `tests/legacy-v1-migration.test.ts`), local cache reuse without network when `--shared-models-dir` is omitted and `<addonDataDir>/bergamot-models/<pairId>/` already holds SHA-256-valid artifacts, symlink/non-directory `localModelsRoot` rejection in Step B (asserting `ProviderError` with `code: 'MODEL_VERIFICATION_FAILED'` whose message names `bergamot-models` and not `addonDataDir`), corrupt/truncated/symlinked local cache *leaf* file recovery via atomic sibling `.tmp` replace (asserting a redacted `warnFn` warning is emitted before re-downloading, the symlink target's content/SHA-256 is unchanged, `targetPath` becomes a regular file, and zero orphan `.tmp` files remain after both recovery and aborted/oversized downloads), symlinked `pairDir` failing closed in Step C without calling `fetch` or creating `.tmp` files outside `<addonDataDir>/bergamot-models/` (via injected `lstatFn` spy on all platforms plus POSIX-gated real symlink test), zero OS-path guessing when `--shared-models-dir` is omitted, fallback download when shared directory is missing, hash-mismatched, or fails with a non-`ENOENT` read error such as `EACCES` (snapshotting `<sharedModelsDir>` directory listing and file SHA-256 digests before/after to assert zero mutation, plus asserting a redacted warning via `warnFn` containing `<pairId>` and `reason`/`errorCode` without leaking `sharedModelsDir` and falling back to Step B/C rather than throwing `MODEL_VERIFICATION_FAILED`), adversarial download guards (outgoing requests on initial and redirect hops include `Accept-Encoding: identity`, redirect to non-allowlisted host, `https:` -> `http:` downgrade, redirect with userinfo or non-default port, pre-aborted `AbortController` passed into the download helper (asserting `fetchFn` is called `0` times, no `.tmp` file is created, `AbortError` is thrown immediately without waiting for `requestTimeoutMs`, and `getEventListeners(callerController.signal, 'abort').length === 0`), `302` redirect with missing/empty `Location` header and `302` with malformed `Location` header (asserting `ProviderError` with `code: 'MODEL_VERIFICATION_FAILED'`, `pairId`, `artifact.filename`, `hop`, `response.body.cancel()` called, and zero raw query/userinfo echoed), redirect loop exceeding `MAX_REDIRECTS = 5` (asserting `response.body.cancel()` is called before throwing), non-2xx HTTP status (asserting `response.body.cancel()` is called before throwing), `200 OK` with `body: null` throwing structured `ProviderError` containing `pairId` and `artifact.filename`, oversized `.bin.gz` response carrying `Content-Encoding: gzip` exceeding `artifact.bytes` surfacing the `content-encoding` diagnostic hint alongside `pairId` and `artifact.filename` with `downloadController.signal.aborted === true` observed by `fetchFn`, `.tmp` cleanup, and zero promote, normal EOF `done === true` asserting `reader.cancel()` is NOT called and `vi.getTimerCount() === 0`, deterministic `requestTimeoutMs` headers-hang and `idleTimeoutMs` mid-stream-stall tests using short injected timeouts such as `25` ms or `vi.useFakeTimers()` with `afterEach(() => vi.useRealTimers())` confirming zero real 30-second sleeps, download-lifetime `fetch` signal abort after headers return, a hung-cancel test where `reader.cancel()` returns a never-resolving promise when `idleTimeoutMs` fires or caller aborts AND a sync-throw cancel test where `reader.cancel()` throws synchronously during an aborted/errored download — both asserting the primary `ProviderError` is unmasked, `handle.close()` runs before `.tmp` unlink, `reader.releaseLock()` runs, and `vi.getTimerCount() === 0`, with the sync-throw test additionally asserting `expect(readerCancelSpy).toHaveBeenCalledTimes(1)` and zero uncaught exceptions / `unhandledRejection` events — plus a multi-hop redirect chain (`302 -> 302 -> 200 OK`) test with short `requestTimeoutMs` under `vi.useFakeTimers()` (with `afterEach(() => vi.useRealTimers())`) asserting `vi.getTimerCount() === 0` after headers return and after completion and `getEventListeners(callerController.signal, 'abort').length === 0` on completion, abort, and timeout — and typed `ProviderError` surfacing `pairId`, `artifact.filename`, and `{ cause }` where an underlying error exists without leaking URL query/userinfo/local paths, and invalid `pairId`/`artifact.filename` traversal inputs), 256 KiB write-coalescing, `openFn` `EEXIST` (`tmpCreated && !renamed` asserting `fs.unlink` is NOT called when `openFn(..., 'wx')` throws `EEXIST`), & zero-write guard tests in `tests/bergamot-models.test.ts` via injected `openFn` (asserting coalesced `handle.write` call count well below small-chunk count, byte-for-byte/SHA-256 equality across small chunks + a chunk `> 256 * 1024` bytes + trailing partial flush, partial-write offset advancement, and `bytesWritten === 0` observing `downloadController.signal.aborted === true` on `fetchFn`'s signal and rejecting with `ProviderError(..., 'TRANSIENT', true)` while calling `handle.close()` before unlinking `.tmp` with zero orphan `.tmp` files), `--shared-models-dir` path redaction in `stderr` (including when ignored on non-`bergamot` providers, plus asserting in `tests/cli-actions.test.ts` that a rejected `--shared-models-dir` containing a sentinel folder name does not appear in the thrown `CliUsageError.message`), throttled progress streaming & per-chunk resource cleanup in `tests/bergamot-models.test.ts` (streaming 200 small chunks under `vi.useFakeTimers()` with `afterEach(() => vi.useRealTimers())` or injectable `nowFn` asserting: emitted count is strictly bounded well below 200 with zero duplicate consecutive integer percents within `< 250 ms`, advancing fake clock by `>= 250 ms` emits a heartbeat, terminal completion always emits even if `< 250 ms` elapsed, `totalBytes === 0` produces no `NaN`, `vi.getTimerCount() === 0`, and `expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)` on completion, abort, and stall), end-to-end `runTranslateAction` progress monotonicity in `tests/cli-actions.test.ts` (`progressEvents[i].percent >= progressEvents[i - 1].percent` for all `i > 0` across `0 -> 2 -> 2..9 -> 10 -> 10..85 -> 85 -> 85..99 -> 100`), explicit Emscripten WASM `delete()` disposal spies, idempotent double-`dispose()` + post-`dispose()` `translateBatch` rejection (`loadedModels` disposed in LIFO order before `service.delete?.()`, each invoked exactly once when `provider.dispose()` is called twice, and subsequent `translateBatch` fails fast without invoking WASM `translate`), sequential two-run in-process reuse test (calling `createBergamotProvider` / `runTranslateAction` twice in the same worker process: asserting run #1 calls `service1.delete()` once on `dispose()`, run #2 succeeds without throwing a deleted-instance error, constructs a distinct `BlockingService` [`expect(service2).not.toBe(service1)`], reuses the cached `wasmModule` singleton [`expect(wasmModule2).toBe(wasmModule1)`, zero duplicate `vm.runInThisContext` / `WebAssembly.instantiate` calls with `vi.spyOn` restored in `afterEach`], and calls `service2.delete()` once on run #2's `dispose()`), pivot-route (`ja -> en -> vi`) partial-load failure rollback test in `tests/bergamot-models.test.ts` / `tests/providers.test.ts` driven via the public `BergamotRuntimeFactory` DI seam (stubbed `wasmModule.TranslationModel` constructor throwing on the 2nd call, or a corrupt hop-2 fixture — never mocking internal `loadDiskModelIntoWasm`, asserting the primary hop-2 error or `AbortError` propagates unmasked while `hop1Model.dispose()` runs before `service.delete?.()` and each is called exactly once, plus a companion rollback-error-isolation assertion where `hop1Model.dispose()` throws during rollback confirming `service.delete?.()` is still called once, redacted `warnFn` receives the rollback warning when supplied, and the primary hop-2 error propagates unmasked), `onAbort`, & manifest-exact descriptor-bound artifact loading in `tests/bergamot-models.test.ts` / `tests/providers.test.ts` (`responses.delete()`, `input.delete()`, `options.delete()` called once per batch on both happy and throw paths, a decoy-file test placing an earlier-sorting `model.000-decoy.bin.gz` in the pair directory alongside the valid manifest artifact asserting `loadDiskModelIntoWasm` loads the exact manifest filename, a size-drift test asserting an artifact whose size drifts between verification and model load rejects with `MODEL_VERIFICATION_FAILED` without reading unbounded bytes, a short-read test using a stubbed `FileHandle.read` returning multiple small chunks asserting the full artifact payload is assembled without false truncation or `MODEL_VERIFICATION_FAILED`, bootstrap tests asserting `Object.hasOwn(globalThis, 'Module')` and its value are restored identically on **both** successful `onRuntimeInitialized` initialization and async `globalThis.Module.onAbort('OOM')` rejection [which rejects with `MODEL_VERIFICATION_FAILED` and clears the cached init promise], a throwing `vocabList.push_back` test on the second vocab buffer and a throwing `TranslationModel` constructor test both verifying `.delete()` is called on allocated `AlignedMemory` / `AlignedMemoryList` mocks without leaking or double-deleting after ownership transfer, and an oversized/corrupt `.gz` model-load test verifying `MODEL_VERIFICATION_FAILED` via `maxOutputLength`) and `tests/cli-actions.test.ts` (`translationModel.delete()` and `service.delete?.()` called unconditionally on normal completion and mid-run abort/failure via `bergamotRuntimeFactory`, plus a case where `cache.waitForIdle()` rejects when no translation error occurred AND `provider.dispose` throws, asserting that the `cache.waitForIdle()` error is rethrown unmasked and `disposeErr` is logged via `warnFn`), `BergamotProvider` batch limits (`provider.maxItemsPerBatch === 32` and `provider.maxCharsPerBatch === 4_000`) and between-hop pivot abort (`hop-1` triggers `abortController.abort()`, asserting abort rejection, `hop-2` called `0` times, and zero lingering abort listeners) in `tests/providers.test.ts`, cancellation cleanup, explicit `--source-lang` enforcement, `ProviderErrorCode` for unsupported pairs and hash failures, WASM `translateBatch` concurrency serialization (`maxInFlight === 1`, including aborting a waiting caller without leaking `'abort'` listeners), `collectProviderSecrets` `'bergamot'` branch (`[]`), and `'bergamot'` `computeModelHash` + `modelName` isolation (in `tests/translation-cache.test.ts`, assert: (a) changing the route `ja-en` vs `ja-en>en-vi` changes `computeModelHash`, (b) changing any single artifact's `sha256` digest in a direct or pivot pair fixture passed through `computeBergamotModelDigest` invalidates the cache key, (c) at least one concrete pre-calculated 12-char lowercase hex literal assertion for `computeModelHash({ provider: 'bergamot', routeKey, modelDigest })` matching `/^[a-f0-9]{12}$/`, and (d) `path.basename(cache.cachePath)` contains the `'bergamot-'` prefix and never collides with `openai`, `ollama`, `google-gtx`, or `deepl`).
  - Split the `dist/cli.mjs` isolation test in `tests/bergamot-models.test.ts` into:
    - **Unconditional CI (zero `node_modules/`, zero internet):** (a) extract `dist/bergamot/bergamot-translator-worker.js` and `dist/bergamot/bergamot-translator-worker.wasm` from `dist/rpgm-pretranslator-v<version>.zip` asserting byte-for-byte parity (SHA-256 / `Buffer.equals`) against resolved `@browsermt/bergamot-translator`; (b) copy `dist/cli.mjs` and `dist/bergamot/*` into an isolated temp dir with zero `node_modules/` and spawn `node <tmp>/dist/cli.mjs` strictly on paths that fail **before** Step C network download — e.g., an unsupported language pair (`--provider bergamot --source-lang xx --target-lang yy`, asserting non-zero exit code, `[UNSUPPORTED_LANGUAGE_PAIR]` on `stderr`, and zero `MODULE_NOT_FOUND` / asset errors) and/or missing or `--source-lang auto` (asserting exit code `2` and `CliUsageError` guidance on `stderr`). Do **not** test missing/corrupt `--shared-models-dir` fallback via an unmocked `dist/cli.mjs` subprocess (Step A falls back to Step C `globalThis.fetch`); test missing/corrupt `--shared-models-dir` fallback **in-process** with injected `bergamotFetchFn`; and (c) run an isolated child `node --input-type=module` script (with `shell: false`, `cwd: tmpDir`, `env: { ...process.env, CLI_MODULE_URL: pathToFileURL(path.join(tmpDir, 'dist', 'cli.mjs')).href }`, tracked in `activeChildren` with `afterEach` cleanup and bounded timeout) running `const { initBergamotWasmRuntime } = await import(process.env.CLI_MODULE_URL); await initBergamotWasmRuntime();` with zero `assetPaths` and asserting `code === 0` (exercising default `import.meta.url` resolution against `<tmp>/dist/bergamot/*`, `assertContainedPath`, and `fs.lstat` offline without tainting Vitest's worker heap).
    - **Optional real-model subprocess E2E (`BERGAMOT_E2E_MODELS_DIR` env-gated):** Only when `process.env.BERGAMOT_E2E_MODELS_DIR` points to a real SHA-256-valid model directory (such as YumeShelf's local `userDataDir/translation-models/bergamot`), execute full `dist/cli.mjs translate --provider bergamot --source-lang ja --target-lang en --shared-models-dir <dir>`.

## Acceptance Criteria
- [x] `addon-rpgm-pretranslator` pins `@browsermt/bergamot-translator` (`^0.4.9`) in `devDependencies`, keeps `pnpm-lock.yaml` in sync (`pnpm install --frozen-lockfile`), splits the catalog and I/O modules into pure `[NEW] src/storage/bergamot-manifest.ts` (zero Node I/O imports) and I/O boundary `[NEW] src/storage/bergamot-models.ts` (importing catalog symbols from `./bergamot-manifest.js`, while `bergamot.ts`, `actions.ts`, and `translation-cache.ts` import pure catalog/digest symbols from `bergamot-manifest.js` without pulling in HTTP download machinery), packages `dist/bergamot/bergamot-translator-worker.js` and `dist/bergamot/bergamot-translator-worker.wasm` as raw binary `Buffer` entries in `dist/` ZIP (and on disk in `dist/bergamot/`), exports `initBergamotWasmRuntime` (`() => Promise<BergamotWasmModule>`, caching ONLY the compiled WASM module singleton and never a shared `BlockingService`) from `src/translate/providers/bergamot.ts` and re-exports it from `src/cli.ts` (`dist/cli.mjs`) with a test-only comment (resolving assets via `import.meta.url` with `assertContainedPath` + `lstat` checks, `GEMM_FALLBACK_MAP`, singleton lazy WASM init, and `globalThis.Module` `finally` restore), and runs `translate --provider bergamot` offline with zero `node_modules/` and zero runtime dependency on YumeShelf's main process or Save Editor IPC.
- [x] Unconditional tests verify byte-for-byte ZIP parity of `dist/bergamot/*`, isolated-directory offline `node <tmp>/dist/cli.mjs` execution without `node_modules/` strictly on pre-Step-C failure paths (unsupported language pair `[UNSUPPORTED_LANGUAGE_PAIR]` and/or missing or `--source-lang auto` exit code `2` with `CliUsageError`; missing/corrupt `--shared-models-dir` fallback is verified **in-process** with injected `bergamotFetchFn`), and an isolated child `node --input-type=module` smoke load of `initBergamotWasmRuntime` from `<tmp>/dist/cli.mjs` (via `CLI_MODULE_URL`, `shell: false`, `cwd: tmpDir`, zero `assetPaths`, `code === 0`, `activeChildren` cleanup); a sibling-repo-gated parity test in `tests/bergamot-models.test.ts` (executing, not reported as `skipped`, when `../YumeShelf` is checked out alongside `addon-rpgm-pretranslator`) asserts exact `pairId`, `version`, `totalBytes`, and per-artifact `{ role, filename, bytes, sha256, url }` equality between `src/storage/bergamot-manifest.ts` and `YumeShelf/packages/yume-translator/src/bergamot/model-manifest.ts`; full real-weights `dist/cli.mjs` subprocess E2E is gated behind `BERGAMOT_E2E_MODELS_DIR`.
- [x] `bergamotCatalog`, `bergamotFetchFn`, and optional `bergamotRuntimeFactory: BergamotRuntimeFactory` (`() => Promise<BergamotWasmModule>`) on `TranslateActionDeps` are forwarded through `createProviderAndCacheKey`, are NOT wired to any CLI flag/env/`src/cli.ts`, and still enforce `PAIR_ID_REGEX`, `SAFE_FILENAME_REGEX`, `SHA256_HEX_REGEX`, `assertContainedPath`, `lstat`, and `ALLOWED_MODEL_HOSTS` / HTTPS guards.
- [x] `src/storage/bergamot-models.ts` enforces `assertAllowlistedHttpsUrl`, `fetchWithAllowlistedRedirects` (pre-checking `if (callerSignal?.aborted)` before attaching the single outer `abort` listener so pre-cancelled calls perform `0` `fetchFn` calls, create no `.tmp`, and leave `0` listeners, calling `downloadController.signal.throwIfAborted()` at the top of each redirect hop, `redirect: 'manual'`, `MAX_REDIRECTS = 5`, `headers: { 'Accept-Encoding': 'identity' }` on every hop including redirects, cancelling `response.body` via `cancelStreamBounded` on every `3xx` before checking `hop >= MAX_REDIRECTS` or following redirects and on every non-`2xx` before throwing, fail-closed guards for missing/empty `Location` and `try/catch` around `new URL(rawLocation, currentUrl)` wrapping errors in `ProviderError(..., 'MODEL_VERIFICATION_FAILED', false, undefined, { cause: err })`, download-lifetime `downloadController.signal` aborted immediately on `idleTimeoutMs`, caller abort, byte-cap overflow, `bytesWritten <= 0`, or disk I/O error so the underlying `fetch` socket tears down even after response headers arrive, injectable/validated `requestTimeoutMs` and `idleTimeoutMs` defaulting to `30_000` ms in `(0, MAX_SLEEP_MS]` with per-chunk `readPromise.catch(() => {})` + `finally` `clearTimeout`/`removeEventListener` cleanup and `res.body?.cancel()`, tested deterministically with zero real 30-second sleeps in CI), `res.body === null` guard throwing structured `ProviderError` with `pairId`/`artifact.filename`/HTTP status, `256 * 1024`-byte coalesced partial-write-safe `FileHandle` writes with `bytesWritten <= 0` fail-fast guard (verified via optional internal-only `openFn` seam for coalesced write count, `> 256 KiB` chunk pass-through, partial trailing flush, `openFn` `EEXIST` zero-unlink, and `bytesWritten === 0` observing `downloadController.signal.aborted === true` + cleanup), streaming byte-cap (`downloadedBytes <= artifact.bytes` checked before buffering/flushing and exact match, observing `downloadController.signal.aborted === true` and emitting the `content-encoding` diagnostic hint on both `.bin.gz` byte-cap overflow and SHA-256 mismatch), `tmpCreated && !renamed` close-handle-before-unlink idempotent `.tmp` cleanup and `streamFinished`-guarded `2_000` ms `.unref()`-bounded sync-throw-safe `cancelStreamBounded(() => reader.cancel(), 2_000)` (also used for `res.body?.cancel()` on `3xx`/non-`2xx` responses via `Promise.resolve().then(cancelFn).catch(() => {})` + `finally { clearTimeout(timer); }`) + `reader.releaseLock()` in `finally` (verified by a never-resolving `reader.cancel()` test, a synchronously throwing `reader.cancel()` test asserting primary error unmasked, `expect(readerCancelSpy).toHaveBeenCalledTimes(1)` (no duplicate `reader.cancel()` inside `onAbort`), zero uncaught exceptions / `unhandledRejection` events, `handle.close()` before `.tmp` unlink, `reader.releaseLock()`, and `vi.getTimerCount() === 0`, a multi-hop `302 -> 302 -> 200 OK` per-hop `requestTimeoutMs` test asserting `vi.getTimerCount() === 0` and zero leaked `callerController.signal` abort listeners, and a normal-EOF test asserting `reader.cancel()` is not called and `vi.getTimerCount() === 0`), unique sibling `.tmp` naming + `fs.open('wx')` + `handle.sync()` + `renameWithRetry`, lowercase 64-hex streaming SHA-256 verification before atomic promote, structured `ProviderError` context (`pairId`, `artifact.filename`, HTTP status / redirect hop / failure phase, `{ cause: err }` on wrapped errors, zero URL query/userinfo/local paths), and deterministic throttled cumulative `2..9%` progress emissions (`nextPercent !== lastEmittedPercent` or `>= 250 ms` via injectable `nowFn`, guaranteed terminal emit, `totalBytes === 0` safe).
- [x] `src/actions.ts` executes async `createProviderAndCacheKey` strictly **after** `deps.progress({ percent: 2, step: 'Checking for legacy v1 backup' })` (`:154`) and legacy v1 backup migration completes, and strictly **before** Phase 1 extraction (`:190`) and `deps.progress({ percent: 10, step: 'Extracted ...' })` (`:227`), keeping `runTranslateAction` progress monotonically non-decreasing (`0 -> 2 -> 2..9 -> 10 -> 10..85 -> 85 -> 85..99 -> 100`, verified in `tests/cli-actions.test.ts`).
- [x] `verifyInstalledPairDir(rootDir, pairId, entry, lstatFn): Promise<VerifyPairResult>` is strictly read-only, validates catalog identifiers/hashes/sizes (including `entry.artifacts.length > 0`, unique `artifact.filename` entries, required `model` and `vocab` or `srcvocab`+`trgvocab` roles, and `entry.totalBytes === sum(artifacts.bytes)`) before filesystem checks (throwing `MODEL_VERIFICATION_FAILED` only on invalid catalog/identifier inputs), validates `pairDir` and artifact containment + non-symlink status (mapping POSIX `ELOOP` from `O_NOFOLLOW` to `reason: 'symlink', errorCode: 'ELOOP'`) + `stats.size === artifact.bytes` + streaming lowercase 64-hex SHA-256, and drives deterministic resolution: Step A (`--shared-models-dir` read-only reuse, zero mutation, redacted `warnFn` naming `<pairId>` and `reason`/`errorCode` on `{ status: 'invalid' }` including non-`ENOENT` I/O errors such as `EACCES`, falling back cleanly to Step B/C) -> Step B (inspecting `lstatFn(addonDataDir)` first—treating `ENOENT` as clean miss with zero `mkdir` and rejecting symlink/non-directory `addonDataDir` with `MODEL_VERIFICATION_FAILED` even on cache hits—then `lstatFn(localModelsRoot)` treating `ENOENT` as clean miss with zero `mkdir`, rejecting symlink/non-dir `localModelsRoot` with a `bergamot-models`-specific `MODEL_VERIFICATION_FAILED` message rather than `addonDataDir`, `<addonDataDir>/bergamot-models/<pairId>/` local cache reuse without network, and emitting a symmetrical redacted `warnFn` warning naming `<pairId>` and `reason`/`errorCode` on `{ status: 'invalid' }` before re-downloading) -> Step C (pre-`mkdir` `lstatFn(addonDataDir)` check, `mkdir`, post-`mkdir` `lstatFn(addonDataDir)` TOCTOU re-check, `assertContainedPath(addonDataDir, localModelsRoot, { lstatFn })`, non-symlink `localModelsRoot`/`pairDir` check, then atomic sibling `.tmp` download/replace for missing, corrupt, truncated, or symlinked leaf artifacts without redundant post-promotion re-hashing; zero OS-path guessing when `--shared-models-dir` is omitted).
- [x] `--shared-models-dir` is registered in `VALUE_FLAGS`, carried via `TranslateCommand.sharedModelsDir`, rejects NUL/control characters (`CONTROL_CHAR_RE`) without echoing raw paths (verified in `tests/cli-actions.test.ts` with a sentinel folder name absent from `CliUsageError.message`), is ignored on non-`bergamot` providers, and is redacted via `sensitivePaths` in both `src/actions.ts` and `src/cli.ts` (even when ignored).
- [ ] Tests in `tests/bergamot-models.test.ts` cover clean first run with non-existent `addonDataDir` (Step B leaves `addonDataDir` `ENOENT`, Step C creates & promotes atomically with zero orphan `.tmp` files), symlink/non-directory `addonDataDir` rejection in **both** Step B cache-hit and Step C cache-miss paths (`MODEL_VERIFICATION_FAILED`, `fetch` called `0` times), symlink/non-directory `localModelsRoot` rejection in Step B (asserting error message names `bergamot-models`, not `addonDataDir`), Step A non-`ENOENT` (`EACCES`) read failure emitting redacted `warnFn` with `<pairId>` + `reason`/`errorCode` and falling back to Step B/C, Step C download failure errors (non-2xx, `idleTimeoutMs`, oversize) surfacing `pairId` + `artifact.filename` + `{ cause }`, local cache reuse without network when `--shared-models-dir` is omitted, atomic recovery of corrupt/truncated/symlinked local cache leaf files (asserting a redacted `warnFn` call before re-downloading, leaving symlink targets unchanged and zero orphan `.tmp` files), fail-closed rejection when `pairDir` itself is a symlink (no `fetch`, no external `.tmp`), and 200-chunk fake-timer progress throttling with `vi.getTimerCount() === 0` and `getEventListeners(controller.signal, 'abort').length === 0`.
- [x] `collectProviderSecrets` in `src/cli-args.ts` (consumed by both `src/cli.ts` and `src/actions.ts`), `actions.ts` (`createProviderAndCacheKey`, `modelName`), and `translation-cache.ts` (`computeModelHash` with the canonical `'bergamot'` `TranslationCacheKeyInput` union variant, `computeBergamotModelDigest`, sorted artifacts, and `routeKey`/`modelDigest` validation verified in `tests/translation-cache.test.ts`) use exhaustive `switch` + `never` guards with zero non-exhaustive fallthroughs; `src/translate/pipeline.ts` and `src/rpgm/token-shielder.ts` remain unchanged.
- [x] `BergamotProvider` pins `readonly maxItemsPerBatch = 32` and `readonly maxCharsPerBatch = 4_000` (verified in `tests/providers.test.ts`), decouples the cached `wasmModule` singleton in `initBergamotWasmRuntime` from per-provider `new wasmModule.BlockingService({ cacheSize: 0 })` ownership (checking `signal?.throwIfAborted()` immediately before constructing `BlockingService`, verified by a sequential two-run in-process test asserting distinct `service1 !== service2`, `service1.delete()` and `service2.delete()` each called once, and `wasmModule2 === wasmModule1` singleton reuse with zero duplicate `vm.runInThisContext` / `WebAssembly.instantiate` calls), wraps multi-hop pivot model loading inside `createBergamotProvider` in a `try / catch` rollback that disposes already-loaded `loadedModels` in reverse (`LIFO`) order and then calls `service.delete?.()` before rethrowing the primary error unmasked (forwarding secondary rollback errors to redacted `warnFn` when supplied, verified via the public `BergamotRuntimeFactory` DI seam on hop-2 failure and `hop1Model.dispose()` throw isolation), wires `bootstrapModule.onAbort` in `initBergamotWasmRuntime` (guarded by `settled`, rejecting with `MODEL_VERIFICATION_FAILED`, invoking idempotent `restoreGlobalModule()` on **every** exit path including `onRuntimeInitialized` success, `onAbort`, `instantiateWasm` rejection, and sync throw, and clearing the singleton init promise on failure, verified by unit tests asserting `Object.hasOwn(globalThis, 'Module')` and value parity on both success and `onAbort('OOM')`), resolves model files strictly by verified manifest `entry.artifacts` role & filename with `assertSafeArtifactFilename` + `assertContainedPath` + descriptor-bound `fs.open` (`O_NOFOLLOW` on POSIX) + `handle.stat()` (`isFile() && size === artifact.bytes`) + `readBoundedFromHandle(handle, artifact.bytes)` imported from `../../storage/atomic-fs.js` (zero `fs.readdir`/`startsWith` sniffing or unbounded `fs.readFile`, verified by decoy-file, size-drift, and multi-chunk short-read unit tests), bounds `.gz` decompression via `gunzip(raw, { maxOutputLength: MAX_DECOMPRESSED_ARTIFACT_BYTES })` wrapping `ERR_BUFFER_TOO_LARGE` / corrupt-gzip errors in `ProviderError(..., 'MODEL_VERIFICATION_FAILED', false, undefined, { cause: err })`, cleans up allocated `AlignedMemory` / `AlignedMemoryList` handles in `try / finally` (`!ownershipTransferred`, tracking each vocab `AlignedMemory` before `vocabList.push_back`) when `push_back` or `TranslationModel` construction throws (verified by unit tests), implements strictly idempotent `dispose()` (`let disposed = false;` set before disposing `loadedModels` in LIFO order, calling `service.delete?.()`, and clearing model references, verified by double-`dispose()` and post-`dispose()` `translateBatch` unit tests), checks both `disposed` and `signal?.throwIfAborted()` before/after mutex acquisition and between pivot hops (`ja -> en`, `en -> vi`, verified by between-hop abort test), mirrors `bergamot-worker.ts:519-549` (`responses.delete()`, `input.delete()`, `options.delete()` in nested `try/finally`), `TranslationProvider` declares optional `readonly dispose?: () => void`, `runTranslateAction` invokes `provider.dispose?.()` unconditionally in an outer `try / catch (err) { primaryError ??= err; throw err; } / finally` wrapping `cache.waitForIdle()` (`src/actions.ts:349-364`) so neither translation errors nor `cache.waitForIdle()` durability failures are masked by disposal throws (calling `translationModel.delete()` + `service.delete?.()`, verified by spies in `tests/cli-actions.test.ts` on happy, throw, abort, and `cache.waitForIdle()`-rejects + `provider.dispose()`-throws paths), and concurrent calls serialize strictly (`maxInFlight === 1`) via a cancellable internal mutex.
- [x] Selecting an unsupported language pair, matching source/target primary subtags (`en -> en`, `zh-CN -> zh-TW`, rejected fail-fast with `UNSUPPORTED_LANGUAGE_PAIR` before Step A/B/C or cache construction, with `computeBergamotModelDigest([])` throwing `RangeError`), encountering a model verification failure, or omitting explicit `--source-lang` (enforced both at CLI ingress `src/cli-args.ts` via `CliUsageError` and inside `createProviderAndCacheKey` / `planBergamotRoute` via `ProviderError(..., 'UNSUPPORTED_LANGUAGE_PAIR', false)` for programmatic callers) fails fast with a typed `ProviderErrorCode` and clear diagnostic message.
- [x] Execute automated verification command: `pnpm install --frozen-lockfile && pnpm run build && pnpm test && pnpm run typecheck` in `addon-rpgm-pretranslator`.

## Verification Command
```bash
pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator install --frozen-lockfile && pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator run build && pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator test && pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator run typecheck
```
