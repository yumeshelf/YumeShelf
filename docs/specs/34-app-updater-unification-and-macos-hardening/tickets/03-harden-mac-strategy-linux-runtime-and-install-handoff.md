# 03 — Harden `MacUpdaterStrategyAdapter`, Linux Runtime Strategy, and MultiOS `install-handoff`

## Epic
PRD: App Updater Unification, Strict Typing, and MultiOS Strategy Hardening

## Status
planned

## Blocked by
- `02.3` — Strictly Type Updater Modules, Consolidate Release Utils, Sanitize URLs, and Deduplicate Broadcasts

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Harden `MacUpdaterStrategyAdapter` (`VerifiedArtifactDownloader`, Hardened Manifest Fetch, Sanitized URLs, Versioned Staged State, Legacy `post-update.json` Guard, Cycle-Free Imports & Honest Install Contract)**:
  - **Files:** **[MODIFY]** [src/main/app-updates/mac-strategy.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/mac-strategy.ts), **[MODIFY]** [src/main/app-updates/updater-strategy.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/updater-strategy.ts), **[MODIFY]** [src/main/app-updates/post-update.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/post-update.ts)
  - Refactor `MacUpdaterStrategyAdapter` (`0` `any`) in `checkForUpdates()`:
    - Harden `manifestUrl` ingress (`mac-strategy.ts:191-207`) **before** calling either `downloadBuffer` or injected `this.options.fetch`: reject `parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== ''`, logging `feedUrl=${formatSafeUrlForError(parsed)}` (reusing exported `formatSafeUrlForError`/`formatSafeUrlForLog` from `../core/http-download`) and returning `{ attempted: true, available: false, fallbackReason: 'insecure-transport' }`; in the adjacent URL-parse `catch` block (`mac-strategy.ts:201-207`), log `await this.log(\`MacUpdaterStrategyAdapter: rejected invalid feedUrl=${formatSafeUrlForLog(String(manifestUrl ?? ''))}\`)` before returning `{ attempted: true, available: false, fallbackReason: 'invalid-feed-url' }`.
    - Harden `latest-mac.yml` retrieval (`mac-strategy.ts:209-216`), hoisting validated finite positive `timeoutMs` above `if (this.options.fetch)` (matching `sanitizeTimeoutMs` in `src/main/core/http-download.ts:112-117` so `0`, negative, `NaN`, or `Infinity` never clamp `setTimeout` to `1ms`): `const rawTimeoutMs = this.options.downloadTimeoutMs; const timeoutMs = rawTimeoutMs === undefined || !Number.isFinite(rawTimeoutMs) || rawTimeoutMs <= 0 ? 30000 : rawTimeoutMs;`
      - **Default (non-injected `this.options.fetch`)**: Route through `downloadBuffer(manifestUrl, { requireHttps: true, timeoutMs, maxBytes: 1024 * 1024, signal: this.abortController.signal, httpsClient: this.options.httpsClient })`, and in `checkForUpdates()`'s `catch (error: unknown)` block (`mac-strategy.ts:259-267`) narrow `const errObj = typeof error === 'object' && error !== null ? (error as { code?: unknown; message?: unknown; stack?: unknown }) : null;`, log `formatSanitizedErrorForLog(error)` (from `../../shared/path-sanitizer`, preserving nested `Error.cause` chains — also used at `mac-strategy.ts:174` `resolveFeedOverride` catch and `mac-strategy.ts:420` `downloadUpdate` catch), compute `const sanitizedError = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));`, and return `fallbackReason: errObj?.code === 'INSECURE_TRANSPORT' ? 'insecure-transport' : 'check-failed'` so `INSECURE_TRANSPORT` thrown by `downloadBuffer` on `http://` redirect downgrades or credentialed redirects maps deterministically to `'insecure-transport'`.
      - **Injected `this.options.fetch`**: Wrap the **entire** request lifecycle (`fetchFn(...)`, `!res.ok`, `res.url` validation, `content-length` check, and full `res.body.getReader()` / `res.text()` consumption) inside a **single** outer `try { ... } finally { ... }` with rolling inactivity timeout (`resetTimeout()` refreshed per chunk) so timeouts and `this.abortController` aborts continue to cancel stalled mid-body streams after headers arrive:
        ```ts
        const requestController = new AbortController();
        const onParentAbort = (): void => requestController.abort(this.abortController.signal.reason);
        if (this.abortController.signal.aborted) {
          onParentAbort();
        } else {
          this.abortController.signal.addEventListener('abort', onParentAbort, { once: true });
        }
        let timeoutTimer: NodeJS.Timeout | null = null;
        const resetTimeout = (): void => {
          if (timeoutTimer) clearTimeout(timeoutTimer);
          timeoutTimer = setTimeout(() => {
            requestController.abort(new Error(`Manifest fetch timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timeoutTimer.unref?.();
        };
        if (!requestController.signal.aborted) {
          resetTimeout();
        }
        try {
          const res = await fetchFn(manifestUrl, { signal: requestController.signal });
          if (!res.ok) {
            await res.body?.cancel?.().catch(() => {});
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }
          // 1. Validate res.url fail-closed: wrap new URL(res.url) in local try/catch that calls
          //    await res.body?.cancel?.().catch(() => {}), logs formatSafeUrlForLog(res.url),
          //    and returns { attempted: true, available: false, fallbackReason: 'check-failed' } on empty/malformed res.url.
          //    When parsedResUrl.protocol !== 'https:' || parsedResUrl.username !== '' || parsedResUrl.password !== '',
          //    cancel res.body, log formatSafeUrlForLog(res.url), and return { attempted: true, available: false, fallbackReason: 'insecure-transport' }.
          // 2. Enforce 1 MiB (1024 * 1024) via content-length header check (cancelling res.body before throwing)
          //    plus streaming res.body.getReader(): call resetTimeout() on each chunk, accumulate Uint8Array[] chunks,
          //    call await reader.cancel().catch(() => {}) on overflow AND in streaming catch before rethrowing,
          //    release via finally { reader.releaseLock(); }, and decode once after EOF with
          //    Buffer.concat(chunks, totalBytes).toString('utf8') (falling back to Buffer.byteLength(text, 'utf8') only if no stream body).
        } finally {
          if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          this.abortController.signal.removeEventListener('abort', onParentAbort);
        }
        ```
    - Validate untrusted YAML output immediately after `const rawManifest: unknown = load(manifestText);` using `isPlainObject` (`../../shared/object-guards`):
      ```ts
      if (!isPlainObject(rawManifest)) {
        throw new Error('Invalid manifest: expected YAML mapping');
      }
      const version = typeof rawManifest.version === 'string' && rawManifest.version.trim().length > 0
        ? rawManifest.version.trim()
        : '';
      if (!version) {
        throw new Error('Invalid manifest: missing or non-string version property');
      }
      if (rawManifest.path !== undefined && typeof rawManifest.path !== 'string') {
        throw new Error('Invalid manifest: path must be a string');
      }
      const rawPath = typeof rawManifest.path === 'string' ? rawManifest.path.trim() : '';
      const files = (Array.isArray(rawManifest.files) ? rawManifest.files : []).filter(isPlainObject);
      const rawReleaseUrl = typeof rawManifest.releaseUrl === 'string' ? rawManifest.releaseUrl : '';
      ```
      Narrow `candidateFile.url`/`name`/`path` (aligning `mac-strategy.ts:231` with `mac-strategy.ts:227`), `rawManifest.releaseName`, and `rawManifest.releaseNotes` with `typeof === 'string'` before passing to `compareFn`, `artifactFileName` sanitization, or `checkResult`:
      ```ts
      const candidatePath = typeof candidateFile?.path === 'string' ? candidateFile.path.trim() : '';
      const candidateUrl = typeof candidateFile?.url === 'string' ? candidateFile.url.trim() : '';
      const candidateName = typeof candidateFile?.name === 'string' ? candidateFile.name.trim() : '';
      const artifactFileName = rawPath || candidateUrl || candidateName || candidatePath || '';
      ```
    - Import `assertSafeArtifactFileName` from `./verified-downloader` in `checkForUpdates()`: call `assertSafeArtifactFileName(artifactFileName)` unconditionally whenever `artifactFileName` is **non-empty** (rejecting raw/encoded traversal, separator names, and absolute URLs such as `manifest.path: 'https://evil.example/YumeShelf.dmg'` regardless of `isNewer`, without echoing raw untrusted strings) **before** constructing `artifactUrl`; replace `manifestUrl.substring(0, manifestUrl.lastIndexOf('/'))` (`mac-strategy.ts:232`) with URL-parsed pathname slicing (reusing hoisted `parsed` from `mac-strategy.ts:192` or `new URL(manifestUrl)`) and trailing-slash normalization so query strings, fragments, or consecutive slashes cannot corrupt `baseDownloadUrl`:
      ```ts
      const parsedManifestUrl = parsed; // hoisted from mac-strategy.ts:192 (or new URL(manifestUrl))
      const lastSlashIndex = parsedManifestUrl.pathname.lastIndexOf('/');
      const basePath = lastSlashIndex >= 0
        ? parsedManifestUrl.pathname.slice(0, lastSlashIndex).replace(/\/+$/, '')
        : '';
      const baseDownloadUrl = `${parsedManifestUrl.origin}${basePath}`;
      const artifactUrl = artifactFileName
        ? `${baseDownloadUrl}/${encodeURIComponent(artifactFileName)}`
        : '';
      ```
      When `artifactFileName === ''`, throw `new Error('Invalid update artifact filename')` if `isNewer === true`, and keep `artifactUrl = ''` with `downloadable: false` if `isNewer === false` (so valid up-to-date manifests omitting `path`/`files[]` return `{ attempted: true, available: false, downloadable: false, ... }` instead of `fallbackReason: 'check-failed'`). Apply `sanitizeHttpsReleaseUrl(rawReleaseUrl || undefined, ...)` (`mac-strategy.ts:250`) when constructing `checkResult.releaseUrl`, and redact `artifactUrl` logs at `mac-strategy.ts:257` and `mac-strategy.ts:284` via `formatSafeUrlForLog(artifactUrl)`. Check SHA-512 presence/version ordering in `checkForUpdates()`: specifically `if (isNewer && !expectedSha512)` (running only when `isNewer === true`) returns `{ attempted: true, available: false, fallbackReason: 'missing-checksum' }` before `VerifiedArtifactDownloader` validates SHA-512 format on download.
  - Refactor `MacUpdaterStrategyAdapter.downloadUpdate()` to download `.dmg` / `.zip` artifacts exclusively via `VerifiedArtifactDownloader`, forwarding **all** transport/FS/platform DI seams (never passing `this.options.fetch`):
    ```ts
    const downloader = new VerifiedArtifactDownloader({
        downloadFileImpl: this.options.downloadFile,
        httpClient: this.options.httpClient,
        httpsClient: this.options.httpsClient,
        fs: this.options.downloadFs,
        renameFn: this.options.renameFn,
        targetPlatform: this.options.targetPlatform,
    });
    ```
    Forward both `timeoutMs: this.options.downloadTimeoutMs` and `signal: this.abortController.signal` on `downloader.download({ ... })`, delegate all `.tmp` file creation, `fsync`, rename, and failure cleanup to `VerifiedArtifactDownloader` / `downloadFile` (removing duplicate `tempPath` creation and `fs.rm(tempPath, ...)` cleanup in `mac-strategy.ts`), and preserve HTTPS + credential validation ahead of `MISSING_CHECKSUM` at `mac-strategy.ts:283-289`: check `if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '')`, log via `formatSafeUrlForError(parsed)`, and return `{ ok: false, reason: 'insecure-transport' }`; in the adjacent URL-parse `catch` block (`mac-strategy.ts:287-289`), log `await this.log(\`MacUpdaterStrategyAdapter: download rejected invalid artifactUrl=${formatSafeUrlForLog(String(artifactUrl ?? ''))}\`)` before returning `{ ok: false, reason: 'invalid-artifact-url' }`. Immediately after the URL/credential guard and before `this.ensureDir(cacheDir)` and `download-started`, guard missing cache directory:
    ```ts
    const cacheDir = this.resolveUpdateCacheDir();
    if (!cacheDir) {
        await this.log('MacUpdaterStrategyAdapter: download rejected (missing-cache-dir)');
        return { ok: false, reason: 'missing-cache-dir' };
    }
    ```
    Inspect `error?.code` first in `downloadUpdate()` (`mac-strategy.ts:416-427`) to map deterministic failure reasons (both returned `reason` and emitted `download-failed` `reason`):
    - `'INSECURE_TRANSPORT'` -> `{ ok: false, reason: 'insecure-transport' }`
    - `'MISSING_CHECKSUM'` -> `{ ok: false, reason: 'missing-checksum' }`
    - `'CHECKSUM_MISMATCH'` -> `{ ok: false, reason: 'checksum-mismatch' }` (logging `'SHA-512 checksum mismatch'` via `this.log(...)` so `tests/app-updates.test.js:273`'s `'checksum mismatch'` assertion stays intact)
    - Timeout / abort / other transport errors -> `{ ok: false, reason: 'download-error' }`
    Centralize `sanitizeUserPaths(message)` directly inside `private async log(message: string)` (`mac-strategy.ts:142-148`) so every `this.log(...)` call site is redacted automatically, AND apply `sanitizeUserPaths` (`src/shared/path-sanitizer.ts`, protecting direct-instantiation callers) to all returned/emitted error strings at `mac-strategy.ts:264` (`checkForUpdates()` catch returned `error`), `mac-strategy.ts:423` (`downloadUpdate()` `emitStatus`), and `mac-strategy.ts:427` (`downloadUpdate()` catch returned `error`, reusing the same `sanitizedError` variable computed for `L423`).
  - Extract a single private helper `resolveUpdateCacheDir(): string | null` that validates trimmed non-empty strings before calling `path.join` (removing the `process.cwd()` fallback and relative-path bypass across both `downloadUpdate()` at `mac-strategy.ts:291` and `scheduleInstallOnNextLaunch()` at `mac-strategy.ts:500-533`):
    ```ts
    private resolveUpdateCacheDir(): string | null {
        if (typeof this.options.updateCacheDir === 'string' && this.options.updateCacheDir.trim().length > 0) {
            return this.options.updateCacheDir.trim();
        }
        if (typeof this.options.app?.getPath === 'function') {
            const userData = this.options.app.getPath('userData');
            if (typeof userData === 'string' && userData.trim().length > 0) {
                return path.join(userData.trim(), 'app-update-cache');
            }
        }
        return null;
    }
    ```
    Never write deferred-install metadata to `this.options.postUpdateMarkerFile` (`post-update.json`); store versioned macOS staged metadata in `path.join(updateCacheDir, 'mac-staged-update.json')` using `writeAtomicJson` from `src/main/core/shared-io.ts` with fail-closed error handling: when `resolveUpdateCacheDir()` returns `null`, log a sanitized warning via `this.log(...)` and return `{ ok: false, reason: 'missing-cache-dir' }` without emitting `phase: 'install-deferred'`; when `writeAtomicJson(stagedFilePath, payload)` throws, log a sanitized error via `this.log(...)` (applying `sanitizeUserPaths` to message/stack) and return `{ ok: false, reason: 'write-failed', error: sanitizeUserPaths(...) }` without emitting `phase: 'install-deferred'`. Persist schema `{ schemaVersion: 1, deferredAt: string, version: string, artifactPath: string, expectedSha512: string | null }`, sourcing and canonicalizing 128-char hex `expectedSha512` to Base64 before persisting:
    ```ts
    const rawExpectedSha512 =
        this.downloadedArtifactSha512 ??
        updateInfo?.checksumSha512 ??
        pickExpectedSha512(updateInfo?.manifest ?? updateInfo) ??
        null;
    const trimmedExpectedSha512 = typeof rawExpectedSha512 === 'string' ? rawExpectedSha512.trim() : null;
    const expectedSha512 =
        trimmedExpectedSha512 && /^[0-9a-fA-F]{128}$/.test(trimmedExpectedSha512)
            ? Buffer.from(trimmedExpectedSha512, 'hex').toString('base64')
            : (trimmedExpectedSha512 || null);
    ```
  - Refactor `src/main/app-updates/post-update.ts` (`L10-L59`): bind `PostUpdateReleaseResolver` via type-only import to `FeedResolver` (`import type { FeedResolver } from './feed-resolver';`), define a narrow function-typed `PostUpdateMarkerFs` DI seam (`readFile?`, `unlink?`, `rename?`, `writeFile?` — omitting unused `stat?`), add `fs?: PostUpdateMarkerFs;` and optional `quarantineFile?: (filePath: string) => Promise<string | null>;` to `PostUpdateMarkerOptions`, destructure `fs: fsOverride` and `quarantineFile` in `setupPostUpdateMarker` (so fallbacks never shadow the module-level `import * as fs from 'node:fs/promises'`), and route `readFile`, **both** `unlink` call sites, and **both** `quarantineCorruptFile` call sites inside `consumePostUpdateMarker` through `readFileFn`, `unlinkFn`, and `quarantineFn` (gating `quarantineCorruptFile` adapter forwarding on `fsOverride` with a fail-fast `writeFile` fallback rather than a silent no-op or ambient `node:fs` leak):
    ```ts
    import type { FeedResolver } from './feed-resolver';

    export type PostUpdateReleaseResolver = Pick<
        FeedResolver,
        'resolveNewerReleases' | 'resolveLatestRelease'
    >;

    export interface PostUpdateMarkerFs {
        readFile?: (filePath: string, encoding: BufferEncoding) => Promise<string>;
        unlink?: (filePath: string) => Promise<void>;
        rename?: (oldPath: string, newPath: string) => Promise<void>;
        writeFile?: (filePath: string, data: string) => Promise<void>;
    }

    export interface PostUpdateMarkerOptions {
        app: Pick<Electron.App, 'getVersion'>;
        postUpdateMarkerFile: string;
        compareVersions: (left: string, right: string) => number;
        resolver: PostUpdateReleaseResolver;
        appendUpdateLog: (message: string) => Promise<void>;
        appendVerboseUpdateLog: (message: string) => Promise<void>;
        fs?: PostUpdateMarkerFs;
        quarantineFile?: (filePath: string) => Promise<string | null>;
    }
    ```
    Inside `setupPostUpdateMarker({ ..., fs: fsOverride, quarantineFile }: PostUpdateMarkerOptions)`, define:
    ```ts
    const readFileFn = fsOverride?.readFile ?? ((p: string, enc: BufferEncoding) => fs.readFile(p, enc));
    const unlinkFn = fsOverride?.unlink ?? ((p: string) => fs.unlink(p));
    const quarantineFn = quarantineFile ?? ((p: string) =>
        quarantineCorruptFile(
            p,
            fsOverride
                ? {
                    fs: {
                        readFile: fsOverride.readFile,
                        unlink: fsOverride.unlink,
                        rename: fsOverride.rename,
                        writeFile: fsOverride.writeFile ?? (async () => {
                            throw new Error('PostUpdateMarkerFs.writeFile not implemented for quarantine fallback');
                        }),
                    },
                }
                : undefined
        ));
    ```
    Separate `readFileFn` from `JSON.parse` (matching Ticket `02.2`'s `readStateJson` pattern), import `quarantineCorruptFile` from `../core/shared-io` and `isPlainObject` from `../../shared/object-guards`, move `await unlinkFn(postUpdateMarkerFile)` **after** the `isPlainObject(marker)` and `schemaVersion !== 1` checks so transient read errors (`EACCES`/`EBUSY`) and unsupported future versions (e.g., `schemaVersion: 2`) preserve `post-update.json` intact on disk while corrupt JSON is quarantined to `.corrupt.*` via `quarantineFn` (never silently deleted or leaking to ambient `node:fs` when `fs` is injected), discard legacy pre-upgrade macOS deferred markers (`deferredAt` without `toVersion`/`installedAt`), and sanitize `releaseUrl` through `sanitizeHttpsReleaseUrl` at all three assignment sites (`L71`: `marker.releaseUrl`, `L95`: `newReleases[0].htmlUrl`, `L101`: `latestRelease.htmlUrl`) before returning `notice`:
    ```ts
    let rawText: string;
    try {
        rawText = await readFileFn(postUpdateMarkerFile, 'utf8');
    } catch (error: unknown) {
        const errObj = typeof error === 'object' && error !== null
            ? (error as { code?: unknown; stack?: unknown; message?: unknown })
            : null;
        if (errObj?.code === 'ENOENT') {
            return null;
        }
        await appendUpdateLog(`consumePostUpdateMarker read-failed code=${String(errObj?.code ?? 'unknown')} error=${formatSanitizedErrorForLog(error)}`);
        return null; // Preserve valid marker for retry on next launch
    }

    const sanitizedText = rawText.replace(/^\uFEFF/, '');
    const hasBom = rawText.codePointAt(0) === 0xFEFF;
    await appendVerboseUpdateLog(`consumePostUpdateMarker raw length=${rawText.length} hasBom=${hasBom}`);

    let marker: unknown = null;
    try {
        marker = JSON.parse(sanitizedText);
    } catch (error: unknown) {
        await appendUpdateLog(`consumePostUpdateMarker parse-failed error=${formatSanitizedErrorForLog(error)}`);
        await quarantineFn(postUpdateMarkerFile);
        return null;
    }

    if (!isPlainObject(marker)) {
        await appendUpdateLog('consumePostUpdateMarker invalid-marker');
        await quarantineFn(postUpdateMarkerFile);
        return null;
    }
    const record = marker as Record<string, unknown>;
    const schemaVersion = record.schemaVersion === undefined ? 1 : record.schemaVersion;
    if (schemaVersion !== 1) {
        await appendUpdateLog(`consumePostUpdateMarker unsupported-schema-version version=${String(schemaVersion)}`);
        return null; // Preserve future-schema marker intact on disk
    }
    if ('deferredAt' in record && !record.toVersion && !record.installedAt) {
        await appendUpdateLog('consumePostUpdateMarker legacy-deferred-marker');
        await unlinkFn(postUpdateMarkerFile).catch((error: unknown) => {
            const errCode = typeof error === 'object' && error !== null && (error as { code?: unknown }).code
                ? String((error as { code?: unknown }).code)
                : 'unknown';
            return appendUpdateLog(`consumePostUpdateMarker delete-failed code=${errCode} error=${formatSanitizedErrorForLog(error)}`);
        });
        return null;
    }

    try {
        await unlinkFn(postUpdateMarkerFile);
        await appendVerboseUpdateLog('consumePostUpdateMarker deleted-marker-file');
    } catch (error: unknown) {
        const errCode = typeof error === 'object' && error !== null && (error as { code?: unknown }).code
            ? String((error as { code?: unknown }).code)
            : 'unknown';
        await appendUpdateLog(`consumePostUpdateMarker delete-failed code=${errCode} error=${formatSanitizedErrorForLog(error)}`);
    }
    ```
  - Align all `darwin` capability flags honestly until signed `.app` bundle replacement lands (`PRD 05`):
    - `MacUpdaterStrategyAdapter.checkForUpdates()` returns `canSelfUpdate: false` and `selfApplicable: false` (keeping `downloadable: isNewer && !!artifactUrl`).
    - `MacUpdaterStrategyAdapter.downloadUpdate()` emits `downloadReady: true` with `canSelfUpdate: false` and `selfApplicable: false`.
    - Eliminate the misleading no-op `installDownloadedUpdateNow` stub that attached and immediately detached `.dmg` while returning `{ ok: true }`: return `{ ok: false, reason: 'manual-install-required', artifactPath: this.downloadedArtifactPath }` when invoked directly.
  - Break the runtime value import cycle (`updater-strategy.ts <-> mac-strategy.ts`) and purge all dead `hdiutil`/downloader leftovers:
    - Update `src/main/app-updates/mac-strategy.ts:11-19` to import `defaultDeferredInstallLifecycle`, `formatDefaultAppUpdateSummary`, `pickExpectedSha512`, and `sanitizeHttpsReleaseUrl` directly from `./release-utils`, and switch strategy interface imports (`AppUpdateCheckResult`, `AppUpdaterActionResult`, `AppUpdaterStrategy`, `AppUpdaterStrategyOptions`) to `import type`.
    - Delete `parseMountPointFromHdiutil`, `computeFileSha512`, `defaultExecCommand`, `private mountPoint: string | null = null` (`L120`), `private activeTimers: Set<NodeJS.Timeout>` (`L116, L125, L563-568`), `private async execCommand(...)` (`L155-L162`), `getMountPoint(): string | null` (`L555-L557`), and `createDownloadProgressTracker(...)` (`L60-L95`) in `mac-strategy.ts`, and prune orphaned `node:crypto`, `node:fs`, `node:child_process`, `node:util`, and `execFileAsync` imports/declarations.
    - Remove unused `execCommand?` from `AppUpdaterStrategyOptions` (`updater-strategy.ts:43`) and remove the remaining `[key: string]: any` index signature from `AppUpdaterActionResult` in `updater-strategy.ts`.
- [x] 2a. **Explicit Linux Runtime Strategy & Honest Darwin `supportsInPlaceApply`**:
  - **Files:** **[MODIFY]** [src/main/app-updates/runtime-strategy.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/runtime-strategy.ts)
  - Update the exported union types:
    ```ts
    export type UpdateChannel = 'nsis' | 'mac' | 'manual' | 'development' | 'portable-legacy';
    export type UpdateArtifactKind = 'nsis-installer' | 'mac-dmg' | 'mac-zip' | 'linux-package' | 'portable-exe';
    ```
  - Using the `targetPlatform` seam added in Ticket `02`:
    - On `'darwin'`, return `supportsInPlaceApply: false`, `supportsUpdater: true` (can check & download verified `.dmg`/`.zip`, cannot apply in-place).
    - On `'linux'`, return `{ artifactKind: 'linux-package', channel: 'manual', manualFallbackReason: 'manual-installer-required', supportsInPlaceApply: false, supportsUpdater: false }` instead of falling through to Windows `'nsis'`.
- [x] 2b. **Case-Preserving MultiOS `install-handoff.ts` With Typed FS/Delay Seams, `lstat` Installer Guard & Centralized Path Sanitization**:
  - **Files:** **[MODIFY]** [src/main/install-handoff.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/install-handoff.ts)
  - Declare the exact `InstallHandoffFs` (`readFile` matching `AtomicFsAdapter.readFile` in `src/main/core/shared-io.ts:23`, with required `lstat`) and `InstallHandoffServiceOptions` interfaces in `src/main/install-handoff.ts` (`0` `any`):
    ```ts
    export interface InstallHandoffFs {
        mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<string | undefined | void>;
        appendFile(filePath: string, data: string, encoding: BufferEncoding): Promise<void>;
        unlink(filePath: string): Promise<void>;
        readFile(path: string, encoding: BufferEncoding): Promise<string>;
        lstat(filePath: string): Promise<{ isSymbolicLink(): boolean; isFile(): boolean }>;
        stat?(filePath: string): Promise<{ isFile(): boolean; size: number }>;
        rename?(oldPath: string, newPath: string): Promise<void>;
    }

    export interface InstallHandoffServiceOptions {
        app: Pick<Electron.App, 'getPath'>;
        markerFile: string;
        fallbackMarkerFiles?: string[];
        logFile?: string;
        maxLogBytes?: number;
        targetPlatform?: PlatformInput;
        fs?: InstallHandoffFs;
        delayFn?: (ms: number) => Promise<void>;
    }
    ```
  - Route **every** FS call in `install-handoff.ts` (`writeLog` delegating to `appendRotatingLogLine` from `./core/shared-io` with `{ dirPath: path.dirname(logFile), maxBytes: options.maxLogBytes, fs: fsImpl }` so rotation runs only when both `fsImpl.stat` and `fsImpl.rename` are defined without ever falling back to ambient `node:fs`, `deleteMarkerFiles` `unlink`, installer `lstat`/`unlink`, and `readInstallerContract(candidate, { fs: fsImpl })` from `src/main/core/installer-contract-io.ts`) through `options.fs ?? fs`, import `resolvePlatform` from `'../shared/path-subsumption'` alongside `normalizePathForPlatform` and `type PlatformInput` (computing `const resolvedPlatform = resolvePlatform(options.targetPlatform);` with zero `as PlatformInput` casts so all five `PlatformInput` members including `'windows'` and `'macos'` map deterministically to `'win32' | 'darwin' | 'linux'`), and replace hardcoded `[0, 400, 1200, 3000, 7000]` real-timer waits via `delayFn`.
  - Before entering the retry `unlink` loop (`src/main/install-handoff.ts:124-131`), validate `installerPath` using resolved platform-aware path semantics (`const p = resolvedPlatform === 'win32' ? path.win32 : path.posix; const normalized = p.normalize(installerPath);`):
    - Reject strings containing NUL/control characters (`/[\0\r\n]/`) or trailing path separators (`/[\\/]$/`).
    - Reject non-absolute paths — when `resolvedPlatform === 'win32'`, require local drive-letter paths (`/^[A-Za-z]:[\\/]/.test(installerPath) && p.isAbsolute(installerPath)`), explicitly rejecting drive-relative POSIX paths, rootless backslash paths (`\Users\...`), remote SMB/UNC paths (`\\server\share\...`), and device-namespace paths (`\\.\...`, `\\?\...`); on POSIX, require `p.isAbsolute(installerPath)` — and reject filesystem roots (`p.parse(normalized).root === normalized`).
    - Verify `p.basename(installerPath)` matches `/^(yumeshelf).*\.(exe|dmg|appimage|deb|rpm|zip)$/i`.
    - Wrap `await fsImpl.lstat(installerPath)` in `try/catch` (strict `unknown` narrowing, `0` `any`, matching `InstallHandoffResult`) to reject symlinks/non-regular files, preserve `ENOENT` idempotency, and avoid unhandled rejections on `EACCES`:
      ```ts
      try {
          const stat = await fsImpl.lstat(installerPath);
          if (stat.isSymbolicLink() || !stat.isFile()) {
              await writeLog(`cleanup_skipped_non_regular_file installerPath=${installerPath}`);
              return { cleaned: false, markerPath, installerPath, shouldDeleteSetupFile };
          }
      } catch (error: unknown) {
          const errObj = typeof error === 'object' && error !== null
              ? (error as { code?: unknown; message?: unknown })
              : null;
          const code = String(errObj?.code ?? '');
          if (code === 'ENOENT') {
              await writeLog(`cleanup_already_missing installerPath=${installerPath}`);
              return { cleaned: true, markerPath, installerPath, shouldDeleteSetupFile };
          }
          const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
          await writeLog(`cleanup_lstat_failed installerPath=${installerPath} code=${code || 'unknown'} error=${errorMessage}`);
          return { cleaned: false, error: errorMessage, markerPath, installerPath, shouldDeleteSetupFile };
      }
      ```
  - Preserve original path casing when reading and unlinking `markerFile` / `fallbackMarkerFiles` (using `normalizePathForPlatform(..., resolvedPlatform)` only for deduplication keys and the same-exe check `normalizePathForPlatform(installerPath, resolvedPlatform) === normalizePathForPlatform(currentExePath, resolvedPlatform)`, so Linux `/home/User/.config/YumeShelf/install-handoff.ini` is never lowercased on disk).
  - Narrow `catch (error: unknown)` and preserve **both** machine-readable error `code` and sanitized `errorMessage` symmetrically across `readAvailableContract()` (`src/main/install-handoff.ts:67-70`), `deleteMarkerFiles()` (`src/main/install-handoff.ts:75-87`, replacing `if (code && code !== 'ENOENT')` with `if (code !== 'ENOENT')` so code-less errors are never silently dropped), and the `unlink` retry `catch` block (`src/main/install-handoff.ts:140-152`, keeping returned `{ cleaned: false, error: errorMessage }` at `L157` sanitized):
    ```ts
    // readAvailableContract() (L67-70)
    } catch (error: unknown) {
        const errObj = typeof error === 'object' && error !== null
            ? (error as { code?: unknown; message?: unknown })
            : null;
        const code = String(errObj?.code ?? '');
        const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
        await writeLog(`marker_read_miss path=${candidate} code=${code || 'unknown'} error=${errorMessage}`);
    }

    // deleteMarkerFiles() (L75-87)
    } catch (error: unknown) {
        const errObj = typeof error === 'object' && error !== null
            ? (error as { code?: unknown; message?: unknown })
            : null;
        const code = String(errObj?.code ?? '');
        if (code !== 'ENOENT') {
            const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
            await writeLog(`marker_delete_failed path=${candidate} code=${code || 'unknown'} error=${errorMessage}`);
        }
    }

    // unlink retry catch (L140-152)
    } catch (error: unknown) {
        const errObj = typeof error === 'object' && error !== null
            ? (error as { code?: unknown; message?: unknown })
            : null;
        const errorCode = String(errObj?.code ?? '');
        const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
        // ... on retry log (L152):
        await writeLog(`cleanup_retry installerPath=${installerPath} attempt=${index + 1} waitMs=${waitMs} code=${errorCode || 'unknown'} error=${errorMessage}`);
    ```
  - Apply `sanitizeUserPaths` (`src/shared/path-sanitizer.ts`) centrally inside `writeLog` (`L57`, covering all file-log call sites `L65..L152`) **plus** explicitly on `console.log` (`L133`) and `console.warn` (`L154`).
- [x] 3. **macOS, Linux & Case-Sensitive Handoff Unit Tests**:
  - **Files:** **[NEW]** [src/main/install-handoff.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/install-handoff.test.ts), **[MODIFY]** [tests/app-updates.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/app-updates.test.js) *(keep `tests/macos-packaging.test.js` and `tests/linux-packaging.test.js` unmodified as regression checks in the Verification Command)*
  - Update `tests/app-updates.test.js` across all affected sites:
    - `L15-L19`, `L24` & `L31-L61`: remove `parseMountPointFromHdiutil`, `computeFileSha512`, and `defaultExecCommand` imports, replace `Date.now()`/`Math.random()` in `createSampleDmgBuffer` (`L24`) with a fixed constant buffer for deterministic CI reproducibility, and delete the two obsolete helper unit tests (`L31-L43`, `L45-L61`).
    - `L85-L93`, `L123-L128`, `L174-L183`, `L232-L241`: update all 4 existing `mockFetch` stubs to include `url: manifestUrl` and `headers: { get: () => null }` (and update `sha512: mockhash` at `L121` to a valid 64-byte base64 fixture); add unit tests covering:
      - (a) the **default (non-injected `fetch`)** `checkForUpdates()` path passing a mock `httpsClient` (omitting `options.fetch`), asserting `latest-mac.yml` routes through `downloadBuffer` with `requireHttps: true` (asserting `result.available === false` and `result.fallbackReason === 'insecure-transport'` on an `http://` redirect downgrade and/or credentialed redirect `Location:`), `maxBytes: 1024 * 1024`, and `httpsClient` forwarding;
      - (b) **initial credentialed and malformed `manifestUrl`/`artifactUrl`**: (i) credentialed `manifestUrl` (`https://user:pass@github.com/org/repo/latest-mac.yml?token=SECRET`) on the injected-`fetch` path asserts `result.available === false`, `result.fallbackReason === 'insecure-transport'`, `fetchFn` call count is `0`, and `logs` contains `https://github.com/org/repo/latest-mac.yml` while omitting `user:pass` and `SECRET`; (ii) malformed inputs (`'not-a-valid-url?token=SECRET'`) for both `manifestUrl` (`checkForUpdates()`) and `artifactUrl` (`downloadUpdate()`) assert exact return values (`fallbackReason: 'invalid-feed-url'` / `reason: 'invalid-artifact-url'`), `logs.some(l => l.includes('[invalid-url]'))`, `!logs.some(l => l.includes('SECRET'))`, and `fetchFn`/`downloadFile` call count is `0`;
      - (c) **injected-`fetch` non-OK, redirect, streaming cap, hanging-stream timeout, split-UTF-8 & `dispose()` boundaries**: `!res.ok` returns `{ attempted: true, available: false, fallbackReason: 'check-failed' }` with `cancelCalled === true`; redirected non-`https:` / credentialed `res.url` returns `{ attempted: true, available: false, fallbackReason: 'insecure-transport' }` with `cancelCalled === true` and redacted `formatSafeUrlForLog(res.url)` logs; malformed `res.url` cancels `res.body` (`cancelCalled === true`) and returns `{ attempted: true, available: false, fallbackReason: 'check-failed' }`; streaming `res.body.getReader()` `> 1 MiB` overflow asserting **both** `reader.cancel()` and `reader.releaseLock()` are called; hanging mid-stream timeout test (HTTP `200` headers resolving immediately, `reader.read()` pending until `signal` aborts with short `downloadTimeoutMs`) asserting `{ attempted: true, available: false, fallbackReason: 'check-failed' }`, `reader.releaseLock()` called, and no lingering timer; non-positive/non-finite `downloadTimeoutMs` boundary test (`0`, `-1`, `NaN`) on the injected-`fetch` path asserting the manifest fetch does not immediately abort at `1ms`; deterministic mid-stream `dispose()` abort test (controllable fake `reader.read()` yielding a partial `Uint8Array` chunk on first `read()` and triggering `adapter.dispose()` on second `read()`) asserting `reader.cancel()` and `reader.releaseLock()` are called, `{ attempted: true, available: false, fallbackReason: 'check-failed' }`, and `signal.aborted === true`; positive multi-chunk UTF-8 test splitting a multi-byte character across two `Uint8Array` chunks under `1 MiB` asserting exact decoded `releaseNotes` and `reader.releaseLock()` on EOF; and pre-aborted `adapter.dispose()` before `checkForUpdates()` asserting injected `fetch` receives `signal.aborted === true` and returns `fallbackReason: 'check-failed'`;
      - (d) **YAML ingress type validation & up-to-date empty-path guard**: separate assertions returning `{ attempted: true, available: false, fallbackReason: 'check-failed' }` for non-string `version: 2.1`, whitespace-only `version: '   '`, non-string `path: 123` with valid `version: '2.1.0'` AND a valid fallback `files: [{ url: 'YumeShelf-2.1.0.dmg', sha512: validSha512 }]` entry (plus `isNewer === false` so the failure cannot be masked by the empty-`artifactFileName` branch), and non-object YAML root (`'[]'` and `'"scalar"'`), **plus** a valid up-to-date `latest-mac.yml` (`version <= currentVersion`, `isNewer === false`) omitting `path` and `files: []` asserting `available === false`, `downloadable === false`, and `fallbackReason !== 'check-failed'`;
      - (e) **`baseDownloadUrl` / `artifactUrl` derivation & log redaction** (`mac-strategy.ts:232`, `L257`, `L284`): assert concrete `artifactUrl` literals for query string with `/` (`https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml?foo=bar/baz` -> `https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg`), fragment with `/` (`https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml#section/sub` -> `https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg`), root path (`https://example.com/latest-mac.yml` -> `https://example.com/YumeShelf-2.1.0.dmg`, no double slash), consecutive slashes (`https://example.com//latest-mac.yml` -> `https://example.com/YumeShelf-2.1.0.dmg`), and filename encoding (`YumeShelf 2.1.0.dmg` -> `YumeShelf%202.1.0.dmg`), plus assert **both** presence of the sanitized `${origin}${pathname}` log entry **and** absence of `user:pass@` and `?token=SECRET`; and
      - (f) **`manifest.releaseUrl` sanitization** (`'file:///etc/passwd'`, `'http://evil.example/'`, `'https://user:pass@evil.example/'` falling back to `APP_UPDATE_RELEASE_PAGE_URL`, while `'  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  '` is accepted and trimmed) and `openAppUpdateDownloadPage` spy assertions confirming non-`https:` and credentialed URLs never reach `openExternalUrl`.
    - `L154-L158`: preserve and verify `insecure-transport` rejection ahead of `MISSING_CHECKSUM` when `http://` URL omits `checksumSha512`.
    - `L161-L314` (plus `L104-L114` & `L215` capability assertions): keep `fetch: mockFetch` strictly for `latest-mac.yml` in `checkForUpdates()`, assert `canSelfUpdate === false` and `selfApplicable === false` on both `checkForUpdates()` (`L104-L114`) and emitted `download-ready` events (`L215`), add pre-download guard tests verifying credentialed `https://user:pass@host/file.dmg?token=SECRET` without `checksumSha512` returns `{ ok: false, reason: 'insecure-transport' }` (with `downloadFile` called `0` times and sanitized logs omitting `user:pass@` and `?token=SECRET`) and `resolveUpdateCacheDir() === null` (including omitted config, whitespace-only `updateCacheDir: '   '`, and empty `app: { getPath: () => '' }`) returns `{ ok: false, reason: 'missing-cache-dir' }` in both `downloadUpdate()` and `scheduleInstallOnNextLaunch()` (with `downloadFile` called `0` times and zero writes under `process.cwd()`), migrate `.dmg` artifact downloads (`L197`, `L255`, `L295`) onto injected `httpsClient` / `downloadFs` / `renameFn` (when exercising real `downloadFile`) or `downloadFile` (when asserting forwarded `VerifiedArtifactDownloader` options), asserting forwarded options (`requireHttps: true`, `emitUnknownTotalProgress: true`, `verifyDigest`, `timeoutMs`, `signal`), temp-file side effects, and both returned `reason` and emitted `download-failed` `reason` for every branch (`MISSING_CHECKSUM`, malformed format, byte mismatch, `INSECURE_TRANSPORT` including redirect downgrade, and timeout/abort `'download-error'`), split `downloadUpdate()` `dispose()` cancellation into **(a) pre-aborted** (`adapter.dispose()` before `downloadUpdate()` with stubbed `downloadFile`, asserting `options.signal.aborted === true`, `{ ok: false, reason: 'download-error' }`, and `download-failed`) and **(b) mid-download abort** (real `downloadFile` + injected `httpsClient` deferred stream emitting `>= 1` chunk before `adapter.dispose()`, asserting `{ ok: false, reason: 'download-error' }`, `download-failed`, and `dirEntries.filter(f => f.includes('.tmp.')).length === 0`), verify `checkForUpdates()` (`L264`) and `downloadUpdate()` (`L427`) returned `.error` values redact `/Users/<user>/...` and `/home/<user>/...` to `<USER_DIR>`, replace malformed `wrongSha512` at `L226` (`'WRONG_INVALID_HASH_BASE64_ABC123=='`, 24 decoded bytes) with a valid 64-byte Base64 mismatched digest (keeping malformed-format rejection as a separate assertion), and supply a valid `checksumSha512` in `L276`/`L302-L305` so the timeout/abort test exercises download cleanup rather than exiting early at `MISSING_CHECKSUM`.
    - `L315-L475`: remove `execCommand: mockExecCommand` (`L347`, `L401`, `L434`) and `assert.equal(adapter.getMountPoint(), null)` (`L366`), prefer driving `downloadedArtifactPath` through public `checkForUpdates()` + `downloadUpdate()` with injected `downloadFile` instead of direct private field assignment (`adapter['downloadedArtifactPath']`), replace legacy `hdiutil attach/detach` `{ ok: true }` / `exitCode` / `postUpdateMarkerFile` assertions, and add tests verifying `MacUpdaterStrategyAdapter` rejects YAML `path: ../../evil.dmg`, absolute URL `path: 'https://evil.example/YumeShelf.dmg'`, and missing `sha512` (`fallbackReason: 'missing-checksum'` when `isNewer === true`), preserves `post-update.json` untouched (writing `mac-staged-update.json` with `schemaVersion: 1` and `expectedSha512` covering both `downloadedArtifactSha512` and `updateInfo` fallback, explicitly asserting 128-char hex `expectedSha512` is canonicalized to Base64 on disk, asserting that when neither `updateCacheDir` nor `app` is provided `scheduleInstallOnNextLaunch` returns `{ ok: false, reason: 'missing-cache-dir' }`, does not emit `phase: 'install-deferred'`, does not write into `process.cwd()`, logs a sanitized warning, and leaves `post-update.json` untouched, and adding a deterministic `write-failed` test passing an existing regular file path inside a temp dir as `updateCacheDir` with `t.after` cleanup asserting `ok === false`, `reason === 'write-failed'`, sanitized `error` containing `<USER_DIR>` with no raw username, sanitized failure log, and no `phase: 'install-deferred'` broadcast), and reports `canSelfUpdate: false` / `selfApplicable: false` / `manual-install-required` truthfully.
    - Add temp-dir readback assertions in `tests/app-updates.test.js` confirming `appendUpdateLog` redacts OS user paths inside multiline Windows (`C:\Users\Alice\...`), macOS (`/Users/alice/...`), and Linux (`/home/alice/...`) `error.stack` strings.
    - Add `consumePostUpdateMarker` and summary URL-sanitization tests in `tests/app-updates.test.js`: (a) seeding `post-update.json` with `{ deferredAt, version: '<currentVersion>', artifactPath }` asserts `null`, unlinked file, and `'consumePostUpdateMarker legacy-deferred-marker'` log; (b) hermetic control test injecting deterministic `app`, `compareVersions`, and `resolver` stubs with a valid marker (`toVersion` and `installedAt`, including legacy `schemaVersion: undefined`) verifies normal consumption and single unlink; (c) unsupported `schemaVersion` values (`2`, `0`, `'1'`, `null`) — including a future-schema marker combining `deferredAt` with `schemaVersion: 2` (`{ schemaVersion: 2, deferredAt: '2026-12-23T00:00:00Z', targetVersion: '3.0.0' }`) — return `null`, leave `post-update.json` intact on disk (never unlinked as a legacy deferred marker), and log `'consumePostUpdateMarker unsupported-schema-version'`; (d) malformed JSON in `post-update.json` returns `null`, creates a `.corrupt.*` sibling via `quarantineFn` (`quarantineCorruptFile`), and removes the original `post-update.json` (verified both on an isolated `fs.mkdtemp` dir with `options.fs` omitted and via injected `quarantineFile` / `options.fs.rename` without touching host disk); (e) all three `post-update.ts` sanitization branches (`marker.releaseUrl` at `L71`, `newReleases[0].htmlUrl` at `L95`, and `latestRelease.htmlUrl` at `L101`) reject `'file:///etc/passwd'` and `'https://user:pass@evil.example/'` in favor of `APP_UPDATE_RELEASE_PAGE_URL`; (f) `formatDefaultAppUpdateSummary`, `NsisUpdaterStrategyAdapter.summarizeUpdateState` fallback, and `nsis-updater.ts:87` reject non-`https:` and credentialed URLs (and resolve empty/missing `releaseUrl` to `APP_UPDATE_RELEASE_PAGE_URL` when `defaultReleaseUrl` is empty or invalid); (g) positive normalization controls (`'  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  '` -> trimmed URL) pass across `post-update.ts`, `formatDefaultAppUpdateSummary`, and `nsis-updater.ts:87`; and (h) wire transient read-error (`options.fs.readFile` rejecting with `EACCES`/`EBUSY`, never OS-dependent `chmod 0o000`, asserting `post-update.json` stays intact on disk) and failing `unlink` (`options.fs.unlink` rejecting with `EACCES` + nested `cause`, asserting `delete-failed`, `code=EACCES`, `causedBy[1]=`, and `<USER_DIR>` omitting `'alice'`) plus nested `Error('refresh outer', { cause: new Error('inner ECONNRESET /Users/alice/cache') })` thrown by `resolver.resolveNewerReleases` / `resolveLatestRelease` (recording `causedBy[1]=` and `<USER_DIR>` omitting `'alice'`) via `appendUpdateLog`.
  - Test `resolveRuntimeUpdateStrategy` returning `{ artifactKind: 'linux-package', channel: 'manual', manualFallbackReason: 'manual-installer-required', supportsInPlaceApply: false, supportsUpdater: false }` on `targetPlatform: 'linux'` and `supportsInPlaceApply: false` on `targetPlatform: 'darwin'` (including end-to-end through `checkForAppUpdate`, asserting `fallbackReason: 'manual-installer-required'` and `source: 'manual'` on Linux, while keeping `tests/app-updates-background.test.js:770-771`'s `createAppUpdaterStrategy({}, 'linux') instanceof NoopUpdaterStrategy` passing).
  - Test `createInstallHandoffService` in `src/main/install-handoff.test.ts` (calling `vi.restoreAllMocks()` in `afterEach` so `console.log`/`console.warn` spies never leak across test cases) over a case-sensitive in-memory POSIX `InstallHandoffFs` (`/home/Alice/.config/YumeShelf/install-handoff.ini`) verifying exact-case read/unlink, bounded `writeLog` rotation via injected `stat`/`rename` and `maxLogBytes` (`first write` when `stat` throws `ENOENT` still appends; `size === maxLogBytes - 1` does **not** rotate; `size === maxLogBytes` rotates `<logFile>` to `<logFile>.1` preserving prior content and writing only the new line in `<logFile>`), `<USER_DIR>` redaction (absence of raw usernames) on **both** the written file log and `console.log`/`console.warn`, `'windows'` `PlatformInput` alias handling (asserting for `C:\Users\Alice\Downloads\YumeShelf-Setup-2.1.0.exe` with `lstat` returning `{ isSymbolicLink: () => false, isFile: () => true }` that `consumeManualInstallHandoff()` returns `{ cleaned: true, installerPath: 'C:\\Users\\Alice\\Downloads\\YumeShelf-Setup-2.1.0.exe', ... }` and `fsImpl.unlink` is called with that exact path, while `/home/Alice/Downloads/YumeShelf-Setup-2.1.0.dmg`, rootless backslash `\Users\Alice\Downloads\YumeShelf-Setup-2.1.0.exe`, remote SMB/UNC `\\server\share\YumeShelf-Setup-2.1.0.exe`, and device-namespace `\\.\pipe\YumeShelf.exe` all return `{ cleaned: false, ... }` and never call `fsImpl.lstat` or `fsImpl.unlink`), adversarial `install.source` rejection (relative path, NUL byte, trailing separator, filesystem root, non-installer `/home/Alice/Documents/notes.db`, and symlink `isSymbolicLink() => true`, asserting `unlink` is never called), `readAvailableContract()` / `marker_read_miss` logging (`fsImpl.readFile` rejecting with both `EACCES` and a code-less `new Error('read boom /home/Alice/.config/YumeShelf/install-handoff.ini')`, asserting `consumeManualInstallHandoff()` returns `null` and the file log contains `marker_read_miss`, `code=EACCES` / `code=unknown`, sanitized `<USER_DIR>`, and no raw `'Alice'`), distinct `lstat` `ENOENT` and `EACCES` cases asserting for **both** that `fsImpl.unlink` and `delayFn` are NOT called, the file log contains `cleanup_already_missing` (`ENOENT`) or `cleanup_lstat_failed` (`EACCES`, asserting both `code=EACCES` and sanitized error message text) with `<USER_DIR>` redaction, `ENOENT` returns `{ cleaned: true }`, and `EACCES` returns `{ cleaned: false, error }` with a non-empty `error: string` without throwing, plus deterministic retry tests with injected `delayFn: async (ms) => { delays.push(ms); }`: (a) retry exhaustion (`unlink` throws `Object.assign(new Error("EBUSY: resource busy or locked, unlink '/home/Alice/Downloads/YumeShelf-Setup-2.1.0.exe'"), { code: 'EBUSY' })` x5 -> `unlink` called 5 times, `delays` deep-equals `[400, 1200, 3000, 7000]`, `{ cleaned: false, error }`, and `<USER_DIR>` redaction omitting `Alice` on `result.error`, file log `cleanup_retry` — asserting both `code=EBUSY` and sanitized error message text — and `console.warn`), (b) transient recovery (`unlink` throws `EBUSY` once then succeeds -> `delays` deep-equals `[400]`, `{ cleaned: true }`, and `<USER_DIR>` redaction on `console.log`), and (c) `deleteMarkerFiles()` error handling where `fsImpl.unlink(markerPath)` rejects with a code-less `new Error('delete boom for /home/Alice/.config/YumeShelf/install-handoff.ini')` and with an `EACCES` error, asserting `marker_delete_failed` is logged with `code=unknown` / `code=EACCES` and `<USER_DIR>` redaction (omitting `Alice`) while `ENOENT` remains silent.

## Acceptance Criteria
- [x] Zero `any` annotations and zero `[key: string]: any` index signatures (including `AppUpdaterActionResult`) remain anywhere in `src/main/app-updates*`, `src/main/nsis-updater*`, or `src/main/install-handoff.ts`, and zero circular runtime value imports exist between `updater-strategy.ts` and `mac-strategy.ts`.
- [x] `MacUpdaterStrategyAdapter` rejects non-`https:` and credentialed `manifestUrl` upfront (before `downloadBuffer` or injected `fetch`) and logs sanitized `[invalid-url]` diagnostics on malformed `manifestUrl` (`mac-strategy.ts:201-207`) and `artifactUrl` (`mac-strategy.ts:287-289`), hardens `latest-mac.yml` retrieval (`downloadBuffer` with `checkForUpdates()` `catch` mapping `errObj?.code === 'INSECURE_TRANSPORT'` to `fallbackReason: 'insecure-transport'`, or hardened injected `fetch` with hoisted `timeoutMs`, single outer `try/finally` covering `fetchFn`/`!res.ok`/`res.url`/full body read, rolling `resetTimeout()` with `.unref?.()` guarded against pre-aborted signals, body cancellation on `!res.ok`/redirect/malformed `res.url`, fail-closed `res.url` validation, `1 MiB` streaming cap with `reader.cancel().catch(() => {})` on overflow and catch + `finally { reader.releaseLock(); }` + `Buffer.concat` UTF-8 decoding), validates YAML root/string fields (`isPlainObject`, `version`, fail-fast non-string `rawManifest.path` rejection before `files[]` fallback, `files[]` including `candidateFile.path`, `releaseUrl`, `releaseName`, `releaseNotes`), validates non-empty `artifactFileName` unconditionally via shared `assertSafeArtifactFileName` and derives `baseDownloadUrl` via URL-parsed pathname slicing with trailing-slash normalization (`.replace(/\/+$/, '')`) before constructing `artifactUrl` (throwing when `artifactFileName === '' && isNewer === true`, while keeping `artifactUrl = ''` and `downloadable: false` on valid up-to-date manifests omitting `path`/`files[]`), returns `{ attempted: true, available: false, fallbackReason: 'missing-checksum' }` when `isNewer && !expectedSha512`, sanitizes `releaseUrl` (`sanitizeHttpsReleaseUrl`), redacts URL logs (`mac-strategy.ts:194,257,284`) via `formatSafeUrlForLog`/`formatSafeUrlForError`, uses `formatSanitizedErrorForLog` at `mac-strategy.ts:174,260,420` and `post-update.ts` (`read-failed`/`parse-failed`/`delete-failed` preserving `code=`/`refresh-failed`), checks HTTPS + credentials ahead of `MISSING_CHECKSUM` and guards `cacheDir === null` (`missing-cache-dir`) in `downloadUpdate()`, forwards all DI seams (`downloadFileImpl`, `httpClient`, `httpsClient`, `downloadFs`, `renameFn`, `targetPlatform`, `timeoutMs`, `signal`) into `VerifiedArtifactDownloader`, maps error codes (`INSECURE_TRANSPORT`, `MISSING_CHECKSUM`, `CHECKSUM_MISMATCH`) deterministically to both returned and emitted `reason`, centralizes `sanitizeUserPaths` inside `this.log()` and sanitizes all returned/emitted error strings (`mac-strategy.ts:264,423,427`), uses `resolveUpdateCacheDir()` (zero `process.cwd()` fallback) to write versioned `mac-staged-update.json` (`schemaVersion: 1`, `expectedSha512`) via `writeAtomicJson` with fail-closed `missing-cache-dir`/`write-failed` returns (no `phase: 'install-deferred'` on failure) without overwriting `post-update.json`, exposes optional `fs?: PostUpdateMarkerFs` (`readFile?`, `unlink?`, `rename?`, `writeFile?`) and `quarantineFile?` (`fs: fsOverride` alias routing `readFile`, both `unlink` call sites, and both `quarantineCorruptFile` call sites through `readFileFn`/`unlinkFn`/`quarantineFn` without silent ambient `node:fs` fallback) and `PostUpdateReleaseResolver` (`import type { FeedResolver }`) on `PostUpdateMarkerOptions` in `post-update.ts` while discarding legacy deferred markers in `consumePostUpdateMarker`, deletes all obsolete `hdiutil`/downloader leftovers (`parseMountPointFromHdiutil`, `computeFileSha512`, `defaultExecCommand`, `mountPoint`, `activeTimers`, `execCommand`, `getMountPoint`, `createDownloadProgressTracker`, `AppUpdaterStrategyOptions.execCommand?`, and orphaned imports), removes `[key: string]: any` from `AppUpdaterActionResult`, and reports `canSelfUpdate: false` / `selfApplicable: false` / `manual-install-required` truthfully.
- [x] `tests/app-updates.test.js` runs 100% hermetically and verifies `insecure-transport` ordering (`L154-L158`, including credentialed URLs and `missing-cache-dir` with `downloadFile` called `0` times), initial credentialed `manifestUrl` rejection and malformed `manifestUrl`/`artifactUrl` `[invalid-url]` logging without leaking secrets (`0` network/download calls), both default `downloadBuffer` (`httpsClient`, asserting `result.available === false` and `result.fallbackReason === 'insecure-transport'` on `http://` redirect downgrade / credentialed redirect) and injected-`fetch` (`!res.ok` / credentialed redirect / malformed `res.url` with `cancelCalled === true`, redaction, `reader.cancel()` + `reader.releaseLock()` `> 1 MiB` cap, hanging-stream timeout, mid-stream `dispose()` abort, split-UTF-8 positive decode, pre-aborted `dispose()` check) manifest bounds, separate YAML non-string `version`/`path` (including `path: 123` alongside a valid `files[]` fallback entry and/or `isNewer === false`)/non-object root tests plus up-to-date empty-`path`/`files: []` manifest returning `available === false`, `downloadable === false`, and `fallbackReason !== 'check-failed'`, `baseDownloadUrl`/`artifactUrl` derivation (query `/`, fragment `/`, root path, consecutive slashes, filename encoding) and `artifactUrl` log redaction (`L257`/`L284`), `checkForUpdates`/`downloadUpdate` returned `.error` `<USER_DIR>` redaction, `releaseUrl` / `openAppUpdateDownloadPage` / `post-update.ts` (`L71/L95/L101`, `schemaVersion: undefined -> 1`, unsupported `2`/`0`/`'1'`/`null` rejection including `{ schemaVersion: 2, deferredAt: ... }` leaving `post-update.json` intact on disk, malformed JSON quarantined to `.corrupt.*` via `quarantineCorruptFile`, transient read error preservation, and nested `Error.cause` + `<USER_DIR>` redaction on `refresh-failed` and `delete-failed` with `code=`) / `formatDefaultAppUpdateSummary` / `NsisUpdaterStrategyAdapter` / `nsis-updater.ts` sanitization with positive normalization controls, multiline `error.stack` redaction, all `downloadUpdate` paths (`L161-L314`) via `downloadFile`/`httpsClient` with valid SHA-512 fixtures and pre-aborted + mid-download `dispose()` tests, `mac-staged-update.json` hex-to-Base64 canonicalization + fail-closed `missing-cache-dir` & `write-failed` guards, legacy deferred `post-update.json` discard + valid-marker control, and the updated macOS manual-install contract (`L315-L475`).
- [x] `resolveRuntimeUpdateStrategy` returns `supportsInPlaceApply: false` for `'darwin'` and classifies `'linux'` as `artifactKind: 'linux-package'`, `channel: 'manual'`, `manualFallbackReason: 'manual-installer-required'`, `supportsUpdater: false`; `install-handoff.ts` exposes typed `InstallHandoffFs` (with required `lstat` and optional `stat?`/`rename?`) / `InstallHandoffServiceOptions` (with optional `maxLogBytes?: number`), delegates `writeLog` to `appendRotatingLogLine` (verified by first-write and `maxLogBytes - 1` vs `maxLogBytes` rotation tests in `src/main/install-handoff.test.ts`), resolves `targetPlatform` via `resolvePlatform` (verified by `'windows'` alias tests in `src/main/install-handoff.test.ts` including negative rootless-backslash, SMB/UNC, and device-namespace tests), validates `installerPath` with local drive-letter Windows guard (`/^[A-Za-z]:[\\/]/.test(installerPath) && p.isAbsolute(installerPath)`) / POSIX `p.isAbsolute` + trailing-separator + `normalized` root guard + `try/catch` `lstat` (`ENOENT`/`EACCES`/symlink/regular-file) before `unlink`, preserves POSIX path casing, logs both `code` and sanitized `error` message across `marker_read_miss`, `marker_delete_failed`, `cleanup_lstat_failed`, and `cleanup_retry` (verified in `src/main/install-handoff.test.ts`, including code-less error and `EACCES` on `deleteMarkerFiles()` while `ENOENT` stays silent), and redacts user paths via `sanitizeUserPaths` across `writeLog`, `unlink`/`lstat` returned errors (`L142,157,163`), and `console.log`/`console.warn`.
- [x] Execute automated verification command: `npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/install-handoff.test.ts src/main/app-updates/verified-downloader.test.ts src/main/core/http-download.test.ts && node --test tests/app-updates.test.js tests/app-updates-background.test.js tests/nsis-updater.test.js tests/macos-packaging.test.js tests/linux-packaging.test.js`.

## Verification Command
```bash
npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/install-handoff.test.ts src/main/app-updates/verified-downloader.test.ts src/main/core/http-download.test.ts && node --test tests/app-updates.test.js tests/app-updates-background.test.js tests/nsis-updater.test.js tests/macos-packaging.test.js tests/linux-packaging.test.js
```
