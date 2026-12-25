# 01 — Extract Platform-Aware Directory Scanner and Engine Title Resolvers to `@yumeshelf/engine`

## Epic
PRD: Headless Library Catalog & Category Tree Package (`@yumeshelf/library`)

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Platform-Aware Executable Tree Scanner, Shared Concurrency/Abort Utilities, Single-Pass Directory Size & Unified Engine Title Resolvers in `@yumeshelf/engine`**:
  - **Files:** **[NEW]** [packages/yume-engine/src/utils/abort.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/utils/abort.ts), **[NEW]** [packages/yume-engine/src/utils/concurrency-limiter.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/utils/concurrency-limiter.ts), **[MODIFY]** [packages/yume-engine/src/save-codecs/unity-string-extractor.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/unity-string-extractor.ts), **[MODIFY]** [packages/yume-engine/src/fs/directory-size.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/fs/directory-size.ts), **[NEW]** [packages/yume-engine/src/scanner/executable-scanner.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/scanner/executable-scanner.ts) (Replaces: executable scanning logic in [src/main/library-state/scanner.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/scanner.ts)), **[NEW]** [packages/yume-engine/src/scanner/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/scanner/index.ts), **[NEW]** [packages/yume-engine/src/title-resolver/blocklist.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/blocklist.ts) (Replaces: [src/main/library-state/title-resolver/blocklist.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/blocklist.ts)), **[NEW]** [packages/yume-engine/src/title-resolver/directory-explorer.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/directory-explorer.ts) (Replaces: [src/main/library-state/title-resolver/directory-explorer.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/directory-explorer.ts)), **[NEW]** [packages/yume-engine/src/title-resolver/rpg-maker-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/rpg-maker-resolver.ts) (Replaces: [src/main/library-state/title-resolver/rpg-maker-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/rpg-maker-resolver.ts)), **[NEW]** [packages/yume-engine/src/title-resolver/unity-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/unity-resolver.ts) (Replaces: [src/main/library-state/title-resolver/unity-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/unity-resolver.ts)), **[NEW]** [packages/yume-engine/src/title-resolver/title-cleaning.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/title-cleaning.ts) (Replaces: [src/main/library-state/title-pipeline/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-pipeline/index.ts)), **[NEW]** [packages/yume-engine/src/title-resolver/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/title-resolver/index.ts) (Replaces: [src/main/library-state/title-resolver/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/index.ts)), **[MODIFY]** [packages/yume-engine/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/index.ts)
  - Hoist the existing `isAbortError` helper from `packages/yume-engine/src/save-codecs/unity-string-extractor.ts:34-36` into `packages/yume-engine/src/utils/abort.ts`:
    ```ts
    export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
      return Boolean(signal?.aborted || (err instanceof Error && err.name === 'AbortError'));
    }
    ```
    Update `packages/yume-engine/src/save-codecs/unity-string-extractor.ts` to **import** `isAbortError` from `../utils/abort.js` **without** keeping a duplicate definition or re-exporting it (preventing `TS2308` collisions across `save-codecs/index.ts` and `utils/index.ts`), and export `isAbortError` via explicit named export directly from `packages/yume-engine/src/index.ts` (do **not** add `export *` to `packages/yume-engine/src/utils/index.ts`).
  - Add a shared, hardened `createConcurrencyLimiter(limit)` utility in `packages/yume-engine/src/utils/concurrency-limiter.ts` exported via explicit named export directly from `packages/yume-engine/src/index.ts` (`export { createConcurrencyLimiter, type ConcurrencyLimiter } from './utils/concurrency-limiter.js';`, without adding `export *` to `packages/yume-engine/src/utils/index.ts`):
    - Clamp `const effectiveLimit = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 16;`.
    - If `signal?.aborted` at call time, reject immediately with `signal.reason ?? new DOMException('This operation was aborted', 'AbortError')` without touching `active`.
    - If a queued waiter is aborted before dequeue, remove/mark it cancelled, call `removeEventListener('abort', onAbort)`, and reject immediately with `signal.reason ?? new DOMException('This operation was aborted', 'AbortError')` without touching `active`.
    - Register `{ once: true }` `abort` listener on `signal` and always call `removeEventListener('abort', onAbort)` inside `finally`.
    - Release permits strictly inside the acquired task's `finally` block: loop past any cancelled waiters in the FIFO queue, hand the permit directly to the next live waiter (leaving `active` unchanged), or decrement `active` when no live waiters remain.
  - Optimize `walkCustom` in `packages/yume-engine/src/fs/directory-size.ts` (`lines 114-154`) to eliminate the second `stat()` pass and parallelize single-pass classification/size accumulation inside `runWithConcurrencyLimit(entries, STAT_CONCURRENCY_LIMIT, ...)`:
    ```ts
    await runWithConcurrencyLimit(entries, STAT_CONCURRENCY_LIMIT, async (name) => {
      const fullPath = path.join(currentDir, name).replace(/\\/g, '/');
      try {
        const s = await effectiveFs.stat(fullPath);
        if (s.isDirectory()) {
          subdirs.push(fullPath);
        } else if (s.isFile()) {
          totalSize += s.size;
          fileCount++;
        }
      } catch {
        // Ignore per-entry stat errors
      }
    });
    ```
  - Unify `WRAPPER_DIRECTORY_NAMES` (`app`, `bin`, `binaries`, `build`, `data`, `game`, `games`, `linux`, `linux64`, `release`, `runtime`, `win32`, `win64`, `windows`, `www`, `x64`, `x86`, `x86_64`) into a single canonical exported `ReadonlySet<string>` shared by directory scanning, wrapper promotion, and title folder-climbing.
  - Extract and preserve all live scanner capabilities from [src/main/library-state/scanner.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/scanner.ts): `CandidateGame` (including optional `engineExePath` for wrapped games), `DetailedScanResult`, `ExecutableCandidate`, `isBlacklistedExecutableName`, `isAutoHiddenExecutable`, `resolveEffectiveEngineExePath`, `isRecognizedExecutable`, `pickPreferredExecutable`, `shouldPromoteWrapperDirectory`, `isDescendantPath`, `collectGameCandidatesDetailed`, `collectGameCandidates`, `dedupeCandidates`, and one unified `resolveAppBundleExecutable(bundlePath, fs, targetPlatform, signal?)` helper over `AppBundleInspector` (deduplicating the 3 `.app` fallback resolvers).
  - Harden `isDescendantPath` in `packages/yume-engine/src/scanner/executable-scanner.ts` to reject non-strings, empty inputs, and `/\0|\r|\n/` control characters before path operations (preventing `process.cwd()` leakage and null-byte/CR/LF injection), normalize case and NFC on `'darwin'` (matching `src/shared/path-subsumption.ts:45-99`), and check segment boundaries (so sibling names starting with `..` such as `..foo` are not falsely treated as escapes):
    ```ts
    export function isDescendantPath(
      parentPath: string,
      childPath: string,
      targetPlatform: NodeJS.Platform = process.platform
    ): boolean {
      if (
        typeof parentPath !== 'string' ||
        typeof childPath !== 'string' ||
        !parentPath.trim() ||
        !childPath.trim() ||
        /\0|\r|\n/.test(parentPath) ||
        /\0|\r|\n/.test(childPath)
      ) {
        return false;
      }
      const pathImpl = targetPlatform === 'win32' ? path.win32 : path.posix;
      const normParent = targetPlatform === 'darwin' ? parentPath.normalize('NFC').toLowerCase() : parentPath;
      const normChild = targetPlatform === 'darwin' ? childPath.normalize('NFC').toLowerCase() : childPath;
      const relative = pathImpl.relative(normParent, normChild);
      return (
        Boolean(relative) &&
        relative !== '..' &&
        !relative.startsWith(`..${pathImpl.sep}`) &&
        !pathImpl.isAbsolute(relative)
      );
    }
    ```
  - Harden `collectGameCandidatesDetailed`, `isRecognizedExecutable`, and `resolveAppBundleExecutable` in `packages/yume-engine/src/scanner/executable-scanner.ts`:
    - **Symlink, Entry-Name Hygiene, and `isDescendantPath` Containment**:
      - In `collectGameCandidatesDetailed`, filter child entries consistently with `unity-resolver.ts` and `directory-explorer.ts`:
        ```ts
        const isSymlink = typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink();
        if (isSymlink) {
          logger?.debug?.('skipped_scan_dir_entry', { reason: 'symlink' });
          continue;
        }
        const name = typeof entry.name === 'string' ? entry.name : '';
        if (!name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
          logger?.debug?.('skipped_scan_dir_entry', { reason: 'invalid-entry-name' });
          continue;
        }
        const childPath = pathImpl.join(currentPath, name);
        if (!isDescendantPath(currentPath, childPath, targetPlatform)) {
          logger?.debug?.('skipped_scan_dir_entry', { reason: 'outside-current-dir' });
          continue;
        }
        ```
      - In `isRecognizedExecutable`, reject `.app` bundle entries when `entry.isSymbolicLink?.() === true`, reject invalid names (`'.'`, `'..'`, `/[\\/\0\r\n]/`), and verify `isDescendantPath(folderPath, bundlePath, targetPlatform)` before calling `resolveAppBundleExecutable` / `AppBundleInspector.fromPath`.
      - In `resolveAppBundleExecutable(bundlePath, fs, targetPlatform, signal?)`, route all `join`/`basename` calls through `targetPlatform`-aware `pathImpl` (`path.win32` / `path.posix`) and verify `isDescendantPath(bundlePath, resolvedExePath, targetPlatform)` before returning `resolvedExePath` (dropping/ignoring any `Info.plist` `CFBundleExecutable` or fallback path that escapes `bundlePath`).
    - **Non-Reentrant Concurrency Limiter & `AbortSignal` Propagation**:
      - Accept an optional shared `limiter?: ConcurrencyLimiter` (or create one `createConcurrencyLimiter(maxScanConcurrency)` at the top-level entry of `collectGameCandidatesDetailed`) and acquire/release a permit **strictly around individual non-recursive I/O calls** (`fs.readdir`, `AppBundleInspector.fromPath`, `isRecognizedExecutable`) — **never** holding a permit while awaiting recursive child `collectGameCandidatesDetailed` calls (preventing self-deadlock when `depth > maxScanConcurrency` and preventing multiplicative $16^d$ fan-out).
      - Call `signal?.throwIfAborted()` on entry, before each child directory dispatch, and before `isRecognizedExecutable`; inside every `catch (err)` block (`readdir`, `AppBundleInspector.fromPath`, fallback `exists`, `stat`, `inspectMachOFile`), rethrow immediately when `isAbortError(err, signal)` instead of returning `{ candidates: [], hadRootError: isRoot, unreadableDirs: [currentPath] }` or `null`/`false`.
  - Define a minimal `TitleResolverFileSystem` interface in `packages/yume-engine/src/title-resolver/` (re-exported from `packages/yume-engine/src/index.ts`) supporting both bare strings and `withFileTypes` Dirent objects (do **not** require `realpath`, `readlink`, `lstat`, `open`, `stat`, or `exists`):
    ```ts
    export type TitleResolverDirEntry =
      | string
      | {
          readonly name: string;
          isDirectory(): boolean;
          isSymbolicLink?(): boolean;
        };

    export interface TitleResolverFileSystem {
      readdir(
        dirPath: string,
        options?: { withFileTypes?: boolean }
      ): Promise<readonly TitleResolverDirEntry[]>;
      readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer>;
    }
    ```
    Accept `fs?: TitleResolverFileSystem | IFileSystem` on `resolveGameTitle`, `collectCandidateDirectories`, `resolveRpgMakerTitle`, and `resolveUnityTitle`. Optionally emit `logger?.debug?.('title_resolver_probe_failed', { resolver: 'rpg-maker' | 'unity', error })` in `packages/yume-engine/src/title-resolver/index.ts` around fallback probes without altering fallback behavior.
  - Harden `preferredLocale` and manifest parsing in `packages/yume-engine/src/title-resolver/rpg-maker-resolver.ts`: validate `preferredLocale` with an upper length bound (`trimmedLocale.length <= 35`) and a strict safe locale allowlist regex **before** joining it into any filesystem path (rejecting `/`, `\`, `..`, null bytes, and control chars), verify each constructed `candidatePath` stays contained within `dir` via `isDescendantPath(dir, candidatePath, targetPlatform)`, and narrow `safeParseJson` output with `typeof data === 'object' && data !== null && !Array.isArray(data)` while reading `gameTitle`, `window`, `title`, and `name` via `Object.hasOwn` (avoiding inherited property reads on malformed JSON objects):
    ```ts
    const SAFE_LOCALE_SEGMENT_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
    const trimmedLocale = typeof preferredLocale === 'string' ? preferredLocale.trim() : '';
    const normLocale =
      trimmedLocale.length > 0 && trimmedLocale.length <= 35 && SAFE_LOCALE_SEGMENT_RE.test(trimmedLocale)
        ? trimmedLocale.toUpperCase()
        : null;
    ```
    Optionally emit a guarded `logger.debug?.('invalid_preferred_locale', { reason: 'rejected-locale-segment' })` (omitting raw untrusted input/paths) via injected `EngineLogger` when a non-empty `preferredLocale` is rejected.
  - Harden `resolveUnityTitle` in `packages/yume-engine/src/title-resolver/unity-resolver.ts`: thread `targetPlatform?: NodeJS.Platform` and optional `logger?: EngineLogger` (forwarded by `resolveGameTitle` alongside `resolvedPlatform`), pass `{ withFileTypes: true }` to `fs.readdir` (so real `node:fs/promises` returns `Dirent` objects exposing `isSymbolicLink()`/`isDirectory()` rather than bare strings), enforce entry hygiene and `isDescendantPath` containment, and emit static reason codes via optional `logger?.debug?.(...)`:
    ```ts
    const entries = await fs.readdir(targetDir, { withFileTypes: true });
    if (!Array.isArray(entries)) continue;
    const dataDirEntry = entries.find((entry) => {
      const isObj = typeof entry === 'object' && entry !== null;
      if (isObj && typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) {
        logger?.debug?.('skipped_unity_dir_entry', { reason: 'symlink' });
        return false;
      }
      if (isObj && typeof entry.isDirectory === 'function' && !entry.isDirectory()) {
        return false;
      }
      const name = typeof entry === 'string' ? entry : isObj ? entry.name : '';
      if (!name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
        logger?.debug?.('skipped_unity_dir_entry', { reason: 'invalid-entry-name' });
        return false;
      }
      const lower = name.toLowerCase();
      return lower.endsWith('_data') && lower !== 'data';
    });
    if (!dataDirEntry) continue;
    const dirNameStr = typeof dataDirEntry === 'string' ? dataDirEntry : dataDirEntry.name;
    const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
    const appInfoPath = pathImpl.join(targetDir, dirNameStr, 'app.info');
    if (!isDescendantPath(targetDir, appInfoPath, resolvedPlatform)) {
      logger?.debug?.('skipped_unity_dir_entry', { reason: 'outside-target-dir' });
      continue;
    }
    ```
  - Harden `collectCandidateDirectories` in `packages/yume-engine/src/title-resolver/directory-explorer.ts`:
    - Only perform the upward ancestor climb from `pathImpl.dirname(exePath)` to `folderPath` when `folderPath` is non-empty **and** `exePath` is actually contained within `folderPath` (using target-platform `isDescendantPath(folderPath, exePath, resolvedPlatform)` or platform-aware equality); otherwise add only `normalize(pathImpl.dirname(exePath))` (no unbounded climbing to `/` or `C:/`). Break the climb loop using platform-aware containment so mixed-case `'win32'` / `'darwin'` paths terminate at `folderPath`:
      ```ts
      if (exePath) {
        const exeDir = pathImpl.dirname(exePath);
        const normExeDir = normalize(exeDir);
        const normRoot = folderPath ? normalize(folderPath) : null;
        if (!normRoot || (!isDescendantPath(folderPath, exePath, resolvedPlatform) && normExeDir !== normRoot)) {
          dirs.add(normExeDir);
        } else {
          let current = exeDir;
          while (current) {
            dirs.add(normalize(current));
            if (!isDescendantPath(folderPath, current, resolvedPlatform)) break;
            const parent = pathImpl.dirname(current);
            if (parent === current) break;
            current = parent;
          }
        }
      }
      ```
    - In the child-directory loop (`folderPath`):
      - Reject child entry names using exact dot-segment matching and `/[\\/\0\r\n]/` control-char rejection (uniform with `isDescendantPath` and `unity-resolver.ts`; never `name.includes('.')`, which breaks `.app` bundles and versioned subdirectories like `v1.0.11`, `Build_1.2.3`, or `nw.js`):
        ```ts
        if (!name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
          continue;
        }
        ```
      - Skip entries where `entry.isSymbolicLink?.() === true`: only add `entry.isDirectory() && !entry.isSymbolicLink?.()` (or, only if an optional `realpath` method is present on `fs`, resolve `realFolderPath = await fs.realpath(folderPath)` once with fallback to `folderPath` on failure, and wrap each entry's `fs.realpath(entryPath)` in a per-entry `try/catch` that skips only the failing symlink entry on `ELOOP`/`ENOENT`/`EACCES`, verifying `isDescendantPath(realFolderPath, resolvedTarget, resolvedPlatform)` before adding).
      - For non-symlink directory entries (and bare-string entries), verify `isDescendantPath(folderPath, candidateDir, resolvedPlatform)` before adding `normalize(candidateDir)` to `dirs`.
      - Optionally emit a guarded `logger.debug?.(...)` with a structured reason code (omitting raw untrusted paths) via injected `EngineLogger` when candidate dirs or symlinks are skipped.
  - Fix MultiOS path handling: route every `join`/`dirname`/`basename`/`extname`/`resolve`/`relative` call through `targetPlatform`-aware `path.win32` / `path.posix` (zero host-OS drive-letter leakage on POSIX VFS paths), preserve POSIX case on `'linux'` while case-folding `'win32'` and NFC + case-folding `'darwin'` in path comparisons (`dedupeCandidates`, `shouldPromoteWrapperDirectory`), and thread optional `targetPlatform?: NodeJS.Platform` into `resolveGameTitle`, `collectCandidateDirectories`, `resolveRpgMakerTitle`, and `resolveUnityTitle` (inferring `'win32'` when given Windows drive-letter paths if `targetPlatform` is omitted so existing cross-platform tests pass on Linux and Windows alike).
  - Remove dead `getSmartName` / `TitleCleaningPipeline.buildSmartName` and unused `fsSync` fields; introduce a shared internal `NOOP_LOGGER: EngineLogger` helper in `packages/yume-engine/src/` (since `packages/yume-engine/src/types.ts` defines `EngineLogger` without exporting a no-op constant) and route all diagnostics through injected `EngineLogger` (`NOOP_LOGGER` default, zero `console.*`); use explicit named exports (`0` `export *` in new modules and new re-exports in `packages/yume-engine/src/index.ts`, `0` `any`).
- [x] 2. **Delete Legacy `title-resolver` / `title-pipeline` Directories & Rewire `library-state` Callers**:
  - **Files:** **[DELETE]** [src/main/library-state/title-pipeline/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-pipeline/index.ts), **[DELETE]** [src/main/library-state/title-resolver/blocklist.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/blocklist.ts), **[DELETE]** [src/main/library-state/title-resolver/directory-explorer.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/directory-explorer.ts), **[DELETE]** [src/main/library-state/title-resolver/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/index.ts), **[DELETE]** [src/main/library-state/title-resolver/rpg-maker-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/rpg-maker-resolver.ts), **[DELETE]** [src/main/library-state/title-resolver/unity-resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/title-resolver/unity-resolver.ts), **[MODIFY]** [src/main/library-state/scanner.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/scanner.ts), **[MODIFY]** [src/main/library-state/loader.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/loader.ts), **[MODIFY]** [src/main/library-state/loader.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/loader.test.ts), **[MODIFY]** [src/main/library-state/actions.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/actions.ts)
  - Rewire `scanner.ts`, `loader.ts`, and `actions.ts` to consume `@yumeshelf/engine`'s scanner, `resolveAppBundleExecutable`, and title-resolution exports (keeping `scanner.ts` re-exporting `resolveEffectiveEngineExePath`, `isAutoHiddenExecutable`, and scanner helpers for downstream callers until Ticket `04.2` completes cutover).
  - In `src/main/library-state/loader.test.ts`, remove line 8 (`import * as titleResolver from './title-resolver';`), update line 9 to `import { YumeEngine, resolveGameTitle } from '@yumeshelf/engine';`, add a hoisted partial ESM-safe mock preserving `YumeEngine` spies (`inspectExecutable` / `calculateDirectorySize`):
    ```ts
    vi.mock('@yumeshelf/engine', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@yumeshelf/engine')>();
      return { ...actual, resolveGameTitle: vi.fn(actual.resolveGameTitle) };
    });
    ```
    and update line 1291 to reject once via `vi.mocked(resolveGameTitle).mockRejectedValueOnce(new Error('title fail C:/Users/Charlie/Games/MyGame'))` (instead of `vi.spyOn` on a read-only ESM namespace binding).
- [x] 3. **Cross-Platform VFS Scanner, Concurrency/Abort, Directory-Size & Title-Resolution Package Tests**:
  - **Files:** **[NEW]** [packages/yume-engine/tests/executable-scanner-and-titles.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/executable-scanner-and-titles.test.ts), **[MODIFY]** [packages/yume-engine/tests/directory-size.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/directory-size.test.ts), **[MODIFY]** [tests/scanner-cross-platform.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/scanner-cross-platform.test.js), **[MODIFY]** [tests/title-resolution-engine.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/title-resolution-engine.test.js)
  - Match the existing `packages/yume-engine/tests/` convention: import runtime symbols from `'../dist/index.js'` using `import { describe, it } from 'node:test'` and `import assert from 'node:assert/strict'` (because `packages/yume-engine/package.json` runs `npm run build && node --experimental-strip-types --test tests/**/*.test.ts`).
  - In `packages/yume-engine/tests/directory-size.test.ts`, wrap `mockFs.stat` in the existing nested-tree test (`C:/Games/TestGame`: 1 root + `data`, `save`, `Game.exe` + `assets`, `config.json` + `bg.png`) and assert exact **`statCalls === 7`** (down from `10`).
  - Test `collectGameCandidatesDetailed` (including `engineExePath`, `isAutoHiddenExecutable`, Linux case-sensitive `/Games/MyGame` vs `/Games/mygame` non-collision, and deterministic deferred-promise-barrier tests — `let active = 0; let maxActive = 0;` without `setTimeout` delays — for `maxScanConcurrency` and `AbortSignal` cancellation), `resolveGameTitle` + sub-resolvers (`collectCandidateDirectories`, `resolveRpgMakerTitle`, `resolveUnityTitle`) in-memory across `targetPlatform: 'win32'`, `'linux'`, and `'darwin'` on a single host, and a compile-time type check verifying both a minimal `{ readdir, readFile }` mock (`TitleResolverFileSystem`) and a full `IFileSystem` instance are accepted without casts.
  - Add concurrency, cancellation, and adversarial path-security assertions in `packages/yume-engine/tests/executable-scanner-and-titles.test.ts`:
    - Deadlock-regression test with `maxScanConcurrency: 1` on a 3-level nested directory tree (depth `> maxScanConcurrency`) with `{ timeout: 2000 }` verifying completion with `maxActive <= 1` and zero hang.
    - Queued-waiter abort unit test on `createConcurrencyLimiter(1)` verifying firing `AbortSignal` on a queued task rejects it immediately without leaking a permit and a subsequent queued task still completes cleanly.
    - Cancellation test asserting that an `AbortError` thrown mid-`readdir`/`stat`/`.app` probe rejects with `AbortError` instead of being swallowed into `unreadableDirs` or `null`/`false`.
    - Scanner symlink & containment test verifying symlinked directories reporting `isDirectory() === true` (including cycles), traversal/control-char entry names (`'../escape'`, `'a/b'`, `'bad\0dir'`), and escaping `.app` `CFBundleExecutable` entries are skipped with zero `readdir`/`AppBundleInspector` calls outside `libraryPath`/`bundlePath`.
    - Plant a decoy `System.json` at traversal targets and record all `readFile` paths, verifying `preferredLocale: '../../etc'`, `'..\\..\\windows'`, `'EN/../../secret'`, `'en\0'`, and an over-length locale string (`> 35` chars) are rejected/dropped with zero `fs.readFile` calls outside `dir`.
    - In `resolveUnityTitle`, verify that a symlinked `evil_Data` (`isSymbolicLink: () => true`) and traversal/separator/control-char entries (`'../other_data'`, `'a/b_data'`, `'bad\0_data'`, `'bad\r_data'`, `'bad\n_data'`) trigger zero `fs.readFile` calls outside `targetDir`.
    - When `exePath` lies outside `folderPath` (e.g., `folderPath: '/games/AppA'`, `exePath: '/other/bin/game'`), `collectCandidateDirectories` never climbs to `/other` or `/`.
    - Mixed-case `win32` paths (`folderPath: 'C:\\Games\\MyGame'`, `exePath: 'c:\\games\\mygame\\bin\\game.exe'`) stop climbing at `folderPath` and never climb to `C:\Games` or `C:\`.
    - `isDescendantPath` returns `false` for empty `parentPath` or `childPath`, for null-byte / CR / LF inputs (`isDescendantPath('/games/a', '/games/a/b\0c', 'linux') === false`, plus `\r` and `\n`), and returns `true` for `darwin` mixed-case + NFC/NFD descendant pairs while keeping sibling escapes `false`.
    - Under a minimal `{ readdir, readFile }` mock (`TitleResolverFileSystem`), a symlink entry (`isSymbolicLink: () => true`) is excluded from `dirs`.
    - A legitimate child directory containing a dot (`v1.0`, `MyGame.app`) is retained, while `'.'`, `'..'`, `'../escape'`, `'a\\b'`, `'bad\0dir'`, `'bad\rdir'`, and `'bad\ndir'` are rejected.
  - Update `tests/title-resolution-engine.test.js` to import `resolveGameTitle` and `collectCandidateDirectories` from `@yumeshelf/engine`.

## Acceptance Criteria
- [x] `executable-scanner`, `title-resolver`, `utils/abort.ts` (`isAbortError` imported without re-export in `unity-string-extractor.ts` to prevent `TS2308`), `utils/concurrency-limiter.ts` (`createConcurrencyLimiter` with clamped limit, cancelled-waiter removal without touching `active`, `finally` permit handoff/`active--`, `{ once: true }` + `removeEventListener`, explicitly exported from `packages/yume-engine/src/index.ts` without adding `export *` to `utils/index.ts`), and single-pass `walkCustom` in `fs/directory-size.ts` reside in `@yumeshelf/engine` with `TitleResolverFileSystem` / `TitleResolverDirEntry` exported, `NOOP_LOGGER` defined in `packages/yume-engine/src/`, `targetPlatform` threaded through `isDescendantPath` (rejecting non-strings, empty inputs, and `/\0|\r|\n/`, with `darwin` NFC/case folding), `resolveAppBundleExecutable`, and all title sub-resolvers, symlink/entry-name/`isDescendantPath` containment across `collectGameCandidatesDetailed`, `isRecognizedExecutable`, `resolveAppBundleExecutable`, `unity-resolver.ts`, and `collectCandidateDirectories`, `preferredLocale` traversal validation (`<= 35` chars + `SAFE_LOCALE_SEGMENT_RE` + `isDescendantPath`) and own-property `Object.hasOwn` checks in `rpg-maker-resolver.ts`, non-reentrant shared limiter + `isAbortError` / `signal?.throwIfAborted()` cancellation rethrows, zero `any`, zero `export *` in new modules/re-exports, zero `console.*`, zero synchronous `fsSync` calls, zero host `node:path` leakage when `targetPlatform !== process.platform`, Linux case-preserving path comparisons, and one unified `WRAPPER_DIRECTORY_NAMES` set.
- [x] `packages/yume-engine/tests/directory-size.test.ts` asserts exact `statCalls === 7`, and `packages/yume-engine/tests/executable-scanner-and-titles.test.ts` imports compiled `'../dist/index.js'` with `node:test` + `node:assert/strict` and covers cross-platform VFS scanning, deterministic barrier-based concurrency (`maxScanConcurrency: 1` 3-level deadlock regression with `{ timeout: 2000 }` + queued-waiter abort) & `AbortError` rethrow, scanner symlink/traversal/`.app` containment, `preferredLocale` decoy traversal tests, `unity-resolver.ts` symlink/traversal/control-char containment, `isDescendantPath` null/CR/LF and `darwin` NFC/case-folding assertions, and `collectCandidateDirectories` climb/symlink/dot-segment bounds.
- [x] `src/main/library-state/title-resolver/` and `src/main/library-state/title-pipeline/` are deleted, `src/main/library-state/loader.test.ts` is rewired with the hoisted partial `@yumeshelf/engine` mock, and all callers + Vitest + legacy Node tests pass.
- [x] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/library-state/scanner.test.ts src/main/library-state/loader.test.ts && node --test tests/scanner-cross-platform.test.js tests/title-resolution-engine.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && pnpm exec vitest run src/main/library-state/scanner.test.ts src/main/library-state/loader.test.ts && node --test tests/scanner-cross-platform.test.js tests/title-resolution-engine.test.js
```
