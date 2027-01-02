# 03 — Pure Godot Metadata Reader and Deterministic Resolution

## Epic
PRD: Roaming Save Discovery Hardening and Godot Metadata Reader

## Status
planned

## Blocked by
- `01` — Save Resolver Pipeline, Normalization, Containment, and Shared OS-Root Helpers

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Add a pure, fail-closed Godot project metadata reader (`project.godot` and unencrypted Godot 3/4 `GDPC` `.pck` / embedded executable packs) and wire it into `resolveGodotSave` with denylist and `realpath` symlink-escape protection so unencrypted Godot games using `use_custom_user_dir`, custom directory names, or CJK project names resolve deterministically (including before first launch).

- [x] 1. **Create transitively pure, hardened `godot-metadata.ts` reader and re-export from `save-resolvers/index.ts`**:
  - **Files:**
    - **[NEW]** [`packages/yume-engine/src/save-resolvers/godot-metadata.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/godot-metadata.ts)
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts)
  - Include a module header comment documenting Known Limitations:
    - Encrypted PCK directories (`PACK_DIR_ENCRYPTED`, `1 << 0`) are intentionally skipped (fail closed to `null`); no key extraction or decryption is performed.
    - Sparse bundle packs (`PACK_SPARSE_BUNDLE`, `1 << 2`) and unknown `formatVersion >= 2` pack flags are unsupported and fail closed to `null`.
    - Runtime GDScript redirection of `user://` or custom `OS.get_user_data_dir()` overrides cannot be inferred statically.
  - Export from `godot-metadata.ts` (and add explicit named re-exports in `save-resolvers/index.ts`: `export { MAX_GODOT_CONFIG_BYTES, MAX_PCK_FILE_COUNT, MAX_PCK_PATH_BYTES, MAX_PCK_DIR_BYTES, PCK_DIR_CHUNK_BYTES, parseProjectGodotText, parseGodotProjectBinary, readGodotProjectMetadata, type GodotProjectMetadata } from './godot-metadata.js'`):
    - `GodotProjectMetadata`: `{ readonly useCustomUserDir: boolean; readonly customUserDirName?: string; readonly projectName?: string; readonly source: 'project.godot' | 'pck' }`
    - `MAX_GODOT_CONFIG_BYTES = 2 * 1024 * 1024`
    - `MAX_PCK_FILE_COUNT = 200_000`
    - `MAX_PCK_PATH_BYTES = 4096`
    - `MAX_PCK_DIR_BYTES = 16 * 1024 * 1024`
    - `PCK_DIR_CHUNK_BYTES = 64 * 1024`
    - `parseProjectGodotText(text: string, maxBytes: number = MAX_GODOT_CONFIG_BYTES): GodotProjectMetadata | null`:
      - Fail closed to `null` if `text.length > maxBytes` or `Buffer.byteLength(text, 'utf8') > maxBytes`.
      - Strip optional leading UTF-8 BOM (`\uFEFF`) and perform linear-time line-by-line parsing splitting on `/\r?\n/` (CRLF-safe; no nested-quantifier regexes), tracking `inApplicationSection` (`line.trim() === '[application]'`, cleared on any other `[section]`) and matching keys `config/use_custom_user_dir`, `config/custom_user_dir_name`, and `config/name` **only** while `inApplicationSection === true` via direct equality/`switch` (never inserting untrusted keys into `{}`).
      - Single-pass regex-callback INI string unescaping (canonicalizing before sanitize), failing closed (`undefined` for that field) on malformed or truncated escape sequences.
    - `parseGodotProjectBinary(buffer: Buffer, maxBytes: number = MAX_GODOT_CONFIG_BYTES): GodotProjectMetadata | null`:
      - Fail closed to `null` if `buffer.length > maxBytes` or `ECFG` header/count is invalid (`count > MAX_PCK_FILE_COUNT`; **never** pre-allocate arrays/maps sized by `count`).
      - Inside each entry iteration, validate bounds strictly in order (returning `null` on any truncation/corruption — never emitting partial metadata):
        1. Use unsigned `readUInt32LE` for all 32-bit length/count/header reads: `offset + 4 <= buffer.length` for `keyLen`; `keyLen <= buffer.length - (offset + 4)`.
        2. `keyEnd + 4 <= buffer.length` for `valLen`; `valLen >= 4 && valLen <= buffer.length - (keyEnd + 4)`.
        3. Mask Variant type with `const variantType = header & 0xFF;` (Godot stores encoding flags in upper bits).
        4. For `BOOL` (`variantType === 1`), require `valLen >= 8`.
        5. For `STRING` (`variantType === 4`), require `valLen >= 8`, validate `strLen <= valLen - 8` **before** computing `const pad = (4 - (strLen % 4)) % 4`, and assert `pad <= valLen - 8 - strLen` (avoiding signed 32-bit overflow from `(strLen + 3) & ~3`).
        6. Extract **only** the 3 literal target keys (`application/config/use_custom_user_dir`, `application/config/custom_user_dir_name`, `application/config/name`) via direct equality/`switch` (no dynamic `{}` property insertion).
        7. Advance the outer cursor strictly by `offset = valStart + valLen` (O(1) frame skip — **zero** recursive decoding of nested Arrays/Dictionaries).
    - `readGodotProjectMetadata(exePath: string, exeDir: string, fs: FileSystemProvider): Promise<GodotProjectMetadata | null>`:
      1. Build probe directories: `[exeDir]`, plus `joinPaths(exeDir, 'Contents', 'Resources')` when `normalizePath(exeDir).toLowerCase().endsWith('.app')` (pure string check; do **NOT** import `resolveBundleRoot` from `app-bundle-inspector.ts`).
      2. For each probe directory, check plain `joinPaths(probeDir, 'project.godot')`: verify `isStrictlyContained(candidate, probeDir)`, optional `fs.realpath` containment, and `stat.isFile() && Number.isSafeInteger(stat.size) && stat.size > 0 && stat.size <= MAX_GODOT_CONFIG_BYTES`, then read via bounded `fs.open()` inside `try/finally { await handle.close(); }` (reading `length = Math.min(stat.size, MAX_GODOT_CONFIG_BYTES)` and rejecting truncated `buf.length !== length` reads; never calling unbounded `fs.readFile`).
      3. For each probe directory, check standalone `.pck` files (preferring `<exeStem>.pck`, then others sorted lexicographically, each verified with `isStrictlyContained(candidate, probeDir)`, `stat.isFile() === true`, and optional `fs.realpath` containment), opening every handle inside `try/finally { await handle?.close(); }`.
      4. Check embedded `GDPC` tail at end of `exePath`: verify `stat.isFile() && Number.isSafeInteger(stat.size) && stat.size >= 28` (16-byte minimum header + 12-byte trailer, plus optional `fs.realpath` check) and open inside `try/finally { await handle?.close(); }`.
      5. **64-bit `BigInt`, Pre-`read()` Bounds & 64 KiB Chunked Read-Ahead for `GDPC` v1–v4**:
         - Use `BigInt` (`readBigUInt64LE`) for `pckSize`, `dirOff`, `fileBase`, `fileOffset`, `entrySize`. Compute `containerEnd = fileSizeBig - 12n` (embedded) or `fileSizeBig` (standalone) and `containerStart = containerEnd - pckSizeBig` in `BigInt`, requiring `pckSizeBig >= 16n && pckSizeBig <= containerEnd && fileSizeBig <= BigInt(Number.MAX_SAFE_INTEGER)`.
         - Support `GDPC` format versions `1` (Godot 3.x), `2` (Godot 4.0–4.4), and `3`/`4` (Godot 4.5–4.7+ with `dirOff` validated in `[headerSize, pckSizeBig]`).
         - Gate unknown-flag rejection to `formatVersion >= 2`: `if (formatVersion >= 2 && (packFlags & ~PACK_REL_FILEBASE) !== 0) return null;` (rejecting `PACK_DIR_ENCRYPTED`, `PACK_SPARSE_BUNDLE`, and any unknown flag bits).
         - Compute `dataBaseOffset = (formatVersion >= 3 || (formatVersion >= 2 && (packFlags & PACK_REL_FILEBASE) !== 0)) ? containerStart + fileBase : fileBase` in `BigInt`.
         - Before **every** `handle.read(offset, length)` call (because `NodeFileSystemProvider.open().read` allocates `Buffer.alloc(length)`), validate `Number.isSafeInteger(offset) && Number.isSafeInteger(length)`, `BigInt(offset) >= containerStart`, `length >= 0`, `BigInt(offset) + BigInt(length) <= containerEnd`, and verify `buf.length === length` on return.
         - Scan the `.pck` directory using a shared **64 KiB chunked read-ahead helper `ensureBytes(needed)`** (`PCK_DIR_CHUNK_BYTES = 64 * 1024`, shared across standalone `.pck` and embedded `GDPC` inside `try/finally`) instead of per-entry positional `handle.read()` calls: while `buffered < needed`, compact consumed prefix bytes (`buf = buf.subarray(cursor); cursor = 0`), clamp the fetch strictly to the remaining budget **before** calling `handle.read()` with safe `BigInt`-to-`number` narrowing (`const remainingBudget = MAX_PCK_DIR_BYTES - totalDirBytesRead; if (needed - buffered > remainingBudget) return null; const remainingToFetch = containerEnd - nextReadOffset; const maxFetch = remainingToFetch < BigInt(remainingBudget) ? Number(remainingToFetch) : remainingBudget; const toRead = Math.min(maxFetch, Math.max(PCK_DIR_CHUNK_BYTES, needed - buffered)); if (toRead <= 0) return null;`), validate safe-integer/container-end bounds before `handle.read(Number(nextReadOffset), toRead)`, fail closed (`null`) on `chunk.length === 0` (short-read EOF), and advance `nextReadOffset += BigInt(chunk.length)` and `totalDirBytesRead += chunk.length` (preventing false rejection of valid packs within one 64 KiB chunk of `MAX_PCK_DIR_BYTES`).
         - In the entry loop, enforce `fileCount <= MAX_PCK_FILE_COUNT`, `pathLen > 0 && pathLen <= MAX_PCK_PATH_BYTES`, and cumulative consumed `totalDirBytes <= MAX_PCK_DIR_BYTES` across sequential `v1`/`v2`/`v3`/`v4` directory entries; strip trailing `\0` padding bytes and optional leading `res://` from decoded entry paths, then match strictly (`=== 'project.binary'` or `=== 'project.godot'`, never `.endsWith()`).
         - Enforce `entrySize > 0n && entrySize <= BigInt(MAX_GODOT_CONFIG_BYTES)` and full-read bounds (`entryBuf.length === length`) **before** reading the matched config entry; dispatch `normalizedEntryPath === 'project.godot'` to `parseProjectGodotText(entryBuf.toString('utf8'), MAX_GODOT_CONFIG_BYTES)` returning `{ ...parsed, source: 'pck' }` when non-null (failing closed to `null` if invalid UTF-8 replacement expansion exceeds `MAX_GODOT_CONFIG_BYTES`), and dispatch `'project.binary'` to `parseGodotProjectBinary(entryBuf, MAX_GODOT_CONFIG_BYTES)`.
  - Pure `FileSystemProvider` / `IFileHandle` + `Buffer` operations only (zero direct or transitive Node `fs`/`path` imports; always `close()` handles in `finally`).

- [ ] 2. **Wire parsed metadata, `collectAppDataRoots`, `isDeniedAppDataName`, and `fs.realpath` containment into `resolveGodotSave`**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/engine-save-resolvers.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/engine-save-resolvers.ts)
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts)
  - Update `resolveGodotSave(exeDir, exeStem, fs, exePath?)` (optional 4th parameter keeps existing callers/tests backward-compatible) and pass `exePath` from [`save-resolvers/index.ts:106`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts).
  - Replace the early `if (!sanitizedStem || sanitizedStem.length === 0) return null;` guard at `engine-save-resolvers.ts:885-888` so metadata is read before bailing out on an empty/dot-only `exeStem`:
    ```ts
    const sanitizedStem = sanitizePathComponent(exeStem);
    const metadata = exePath ? await readGodotProjectMetadata(exePath, exeDir, fs) : null;
    const sanitizedProjectName = metadata?.projectName ? sanitizePathComponent(metadata.projectName) : '';
    const effectiveCustomDir = metadata?.useCustomUserDir
      ? sanitizePathComponent(metadata.customUserDirName || metadata.projectName || '')
      : '';
    if (!sanitizedStem && !effectiveCustomDir && !sanitizedProjectName) {
      return null;
    }
    ```
    Only push `<root>/<godot|Godot>/app_userdata/<sanitizedStem>` candidates when `sanitizedStem.length > 0 && !isDeniedAppDataName(sanitizedStem)`.
  - Import `isDeniedAppDataName` from [`./app-data-denylist.js`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/app-data-denylist.ts) (preserving the parallel `01 -> {02, 03}` Ticket DAG).
  - Replace the duplicate Windows/macOS/Linux/Wine root collection loop (`engine-save-resolvers.ts:898-960`) with `const { roaming } = await collectAppDataRoots(exeDir, fs, { includeUnscopedWineRoaming: true });` from `os-roots.ts`, preserving:
    - **Subdir casing by `OsRootEntry.kind`**: lowercase `godot/app_userdata/<name>` for `kind === 'linux-xdg'` and capitalized `Godot/app_userdata/<name>` for `kind === 'windows' | 'macos' | 'wine'`.
    - **`source` derivation**: directly from `root.source` (`'appdata' | 'wine'`).
    - **`matchedStrategy` & macOS guard**: emit `matchedStrategy: 'godot-appsupport-user'` for candidates strictly contained under `fs.getMacApplicationSupportHome?.()` and `'godot'` for all others; preserve `[macAppSupport, macPreferences]` exclusion guard.
  - When `readGodotProjectMetadata` returns metadata:
    - If `useCustomUserDir` is `true`, compute `const customDir = sanitizePathComponent(metadata.customUserDirName || metadata.projectName || '')`; when non-empty and `!isDeniedAppDataName(customDir)`, add `joinPaths(root.path, customDir)`.
    - When `sanitizePathComponent(projectName)` is non-empty and `!isDeniedAppDataName(sanitizedProjectName)`, add `<root>/<godot|Godot>/app_userdata/<sanitizedProjectName>` candidates (in addition to existing `exeStem` candidates).
  - **Lexical + `fs.realpath` containment & resolved-name denylist guard on EVERY candidate (both `useCustomUserDir` AND standard `Godot/app_userdata/<name>`)**:
    - First require lexical `isStrictlyContained(candidate, root.path, [macAppSupport, macPreferences])`.
    - Then, when `if (fs.realpath)` is present, resolve `realRoot` inside a per-root `try/catch` (preserving lexical `root.path` ONLY on `code === 'ENOENT'` for unlaunched predicted roots; skipping the root on any other error) and wrap per-candidate `fs.realpath(candidate)` in `try/catch`:
      - If `await fs.exists(candidate)` is `false` and `realpath` throws `(err as { code?: unknown })?.code === 'ENOENT'`, preserve the lexically validated candidate as an unlaunched predicted path. *(Note: `IFileSystem` has no `lstat()` and `NodeFileSystemProvider.exists()` uses `fs.access()`, which follows symlinks and returns `false` for both absent paths and dangling symlinks; downstream `rankSaveCandidates` (`heuristics.ts:83-84`) skips any candidate where `!(await fs.exists(cand.path))`, ensuring dangling symlinks are never returned as existing save directories. Non-Node providers whose `exists()` uses `lstat` and returns `true` for a dangling symlink hit the fail-closed branch below.)*
      - On any other `realpath` error (`EACCES`, `ELOOP`, `ENOTDIR`, or `ENOENT` when `await fs.exists(candidate)` is `true`), **fail closed** (skip the candidate).
      - On `realpath` success, compute `caseSensitiveReal = !/^[a-zA-Z]:\//.test(normRealRoot) && !normRealRoot.startsWith('//')` and require `isStrictlyContained(realCandidate, realRoot, [macAppSupport, macPreferences], caseSensitiveReal)`.
      - Compute `cmpRealRoot` / `cmpRealCandidate` using the same `caseSensitiveReal` flag, build `cmpRootPrefix = cmpRealRoot.endsWith('/') ? cmpRealRoot : `${cmpRealRoot}/``, guard `if (!cmpRealCandidate.startsWith(cmpRootPrefix)) continue;`, and split `relSegments = cmpRealCandidate.slice(cmpRootPrefix.length).split('/').filter(Boolean)`.
      - Apply the resolved-path denylist check to **ALL** resolved candidates under `realRoot`, scoping the `'Godot'` parent-segment exemption strictly to the **resolved** path:
        ```ts
        const firstRealSegment = relSegments[0] ?? '';
        const isResolvedStandardGodotUserDir =
          relSegments.length >= 3 &&
          firstRealSegment.toLowerCase() === 'godot' &&
          relSegments[1].toLowerCase() === 'app_userdata' &&
          !isDeniedAppDataName(relSegments[2]);
        if (!firstRealSegment || (!isResolvedStandardGodotUserDir && isDeniedAppDataName(firstRealSegment))) {
          continue;
        }
        ```
        This catches both custom-dir nested symlink escapes (`%APPDATA%\CustomGame -> %APPDATA%\Google\Chrome\User Data`) AND standard-path sibling symlink bypasses (`<roaming>/Godot/app_userdata/MyGame -> <roaming>/Discord` or `<roaming>/YumeShelf`).
  - When metadata is `null` (absent, encrypted, or unsupported), keep existing `exeStem` deterministic candidates so `resolveSaveDirectory` falls through cleanly to Ticket `01`/`02`.

- [ ] 3. **Add unit, adversarial, boundary, and integration tests (`[NEW] godot-metadata.test.ts`, `headless-save-resolvers.test.ts`, `exports-smoke.test.ts`)**:
  - **Files:**
    - **[NEW]** [`packages/yume-engine/tests/godot-metadata.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/godot-metadata.test.ts)
    - **[MODIFY]** [`packages/yume-engine/tests/headless-save-resolvers.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/headless-save-resolvers.test.ts) *(strictly e2e `resolveSaveDirectory` Godot custom-dir & `GodotWine` parity)*
    - **[MODIFY]** [`packages/yume-engine/tests/exports-smoke.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts)
  - Import runtime values exclusively from `../dist/index.js` and mock fixture from `./fixtures/mock-fs-provider.ts` (never deep-importing `../src/...`, and do **NOT** reopen `mock-fs-provider.ts` in Ticket `03`).
  - Use a **local handle-tracking wrapper** around `MockFileSystemProvider` inside `godot-metadata.test.ts` (incrementing `openCount` in `open()`, `closeCount` in `handle.close()`, and failing if `fs.readFile()` is invoked on `.pck`/embedded `GDPC` or plain `project.godot`) asserting `openCount === closeCount` on **every** exit path (success, encrypted, sparse, corrupt, thrown read error).
  - Construct compact synthetic in-memory fixtures covering:
    - Plain `project.godot` (LF, CRLF, and leading UTF-8 BOM `\uFEFF`) with `config/use_custom_user_dir=true`, `config/custom_user_dir_name="Custom Cafe"`, CJK `config/name="喫茶グリンド"`, non-`[application]` section keys ignored, exact `MAX_GODOT_CONFIG_BYTES` (accepted) vs `MAX_GODOT_CONFIG_BYTES + 1` (rejected), malformed/truncated INI escape sequences (`"foo\\"`, `"foo\\x"`), and escaped traversal (`"..\\..\\YumeShelf"`).
    - `ECFG` `project.binary` parser: bool + string entries, upper flag bits in `variantType`, exact `MAX_GODOT_CONFIG_BYTES` vs `+1`, `count = 200_000` on truncated buffer (no pre-alloc OOM), `valLen < 4`, OOB `valLen`, `strLen = 0xFFFFFFFE` (padding overflow), deeply nested Variant skipped via `valStart + valLen`, truncated mid-entry EOF returning `null` (never partial metadata), and `__proto__` key ignored.
    - Unencrypted standalone `.pck` format `1` (Godot 3), `2` (Godot 4.0–4.4, both with and without `PACK_REL_FILEBASE`), and `4` (Godot 4.7 with `PACK_REL_FILEBASE = 2`, `dirOff`, and trailing `\0` padding on `res://project.binary\0\0`), plus table-driven `.pck` rows containing plain `res://project.godot` asserting parsed metadata with `source: 'pck'`, 0-byte and `> MAX_GODOT_CONFIG_BYTES` `res://project.godot` entries failing closed to `null`, and an invalid-UTF-8 expansion boundary row (`Buffer.alloc(Math.floor(MAX_GODOT_CONFIG_BYTES / 2) + 1, 0xff)`) failing closed to `null` with `openCount === closeCount`.
    - Adversarial `GDPC` bounds (table-driven): embedded `fileSize < 28`, `pckSize = 0n`, `pckSize = 15n` (`< 16n`), `pckSize = containerEnd + 1n`, `pckSize = 0xFFFFFFFFFFFFFFFFn`, `pckSize = 2^53 + 1`, OOB `dirOff`, `pathLen = 0xFFFFFFFF`, `pathLen = MAX_PCK_PATH_BYTES` vs `+1`, cumulative directory bytes `> MAX_PCK_DIR_BYTES`, `entrySize > MAX_GODOT_CONFIG_BYTES`, unknown `packFlags` (`1 << 3`) on `formatVersion >= 2`, truncated/short reads, and 0-byte empty `game.pck` Brownfield row returning `null` and falling back to `exeStem`.
    - Chunked `.pck` directory read-ahead & ceiling clamping tests: (a) synthetic 1,000+ entry `.pck` asserting `handle.read()` call count `<= Math.ceil(totalDirBytesScanned / PCK_DIR_CHUNK_BYTES) + 4` (proving buffered read-ahead rather than per-entry syscalls); (b) lightweight boundary `.pck` whose directory size is within `< PCK_DIR_CHUNK_BYTES` of `MAX_PCK_DIR_BYTES` (using minimal padded entries) asserting valid metadata is NOT falsely rejected by chunk over-fetching and cumulative requested directory bytes never exceed `MAX_PCK_DIR_BYTES` (`totalRequestedDirBytes <= MAX_PCK_DIR_BYTES`).
    - macOS `.app/Contents/Resources/` `project.godot` and standalone `.pck` discovery (and graceful `null` when `exePath` is a `.app` directory).
    - Embedded `GDPC` tail inside synthetic executable file; encrypted `.pck` format `4` (`flags: 3`) and `PACK_SPARSE_BUNDLE` (`flags: 4`) returning `null` cleanly.
    - `resolveGodotSave` `useCustomUserDir: false` with stale `customUserDirName`: seed populated save folders (matching `GODOT_PATTERNS`) at **both** `%APPDATA%/<staleCustomUserDirName>` and `%APPDATA%/Godot/app_userdata/<projectName>`, and assert exact resolution to `.../Godot/app_userdata/<projectName>`.
    - `resolveGodotSave` deferred empty-`sanitizedStem` guard (table-driven `exeStem` in `['', '.', '...']`): verify valid `exePath` metadata resolves deterministically for both `useCustomUserDir: true` (`customUserDirName`) and `useCustomUserDir: false` (`projectName`), confirm via a lightweight `exists`/`realpath` path-tracking wrapper that `<root>/Godot/app_userdata` (empty segment) is never probed, and verify the negative boundary row (`exeStem` empty/dot-only + `metadata === null` -> returns `null`).
    - `resolveGodotSave` security & denylist tests: path-traversal (`"../../Windows"`, `"."`, `"..."`), denied custom dirs (`"YumeShelf"`, `"Discord"`, `"Google Chrome"`, `"Brave-Browser"`, `"Code"`), allowed real games (`"GodotVenture"`, `"Code Vein"`), and `MockFileSystemProvider.setSymlink` / `setRealpathError` / `realpath` matrix: `<root>/MyGame -> /etc` (rejected), `<root>/MyGame -> <root>/YumeShelf` (rejected), `<root>/CustomGame -> <root>/Google/Chrome/User Data` (rejected), `<root>/Godot/app_userdata/MyGame -> <root>/Discord` and `-> <root>/YumeShelf` (rejected via resolved-path `isResolvedStandardGodotUserDir` check), exemption boundaries (`Godot/app_userdata`, `Godot/shader_cache/MyGame`, `Godot/app_userdata/YumeShelf` all rejected), positive controls (Windows `Godot/app_userdata/MyGame` & Linux `godot/app_userdata/MyGame`), Windows case-variant `realRoot`/`realCandidate`, `EACCES`/`ELOOP` on existing path (fail closed), and `ENOENT` on unlaunched valid predicted path (preserved).
    - Isolated case-sensitive Linux `XDG_CONFIG_HOME` collision test:
      ```ts
      new MockFileSystemProvider({
        caseSensitive: true,
        appDataPath: '/home/gamer/.config',
        xdgConfigHome: '/home/gamer/.config',
        xdgDataHome: '/home/gamer/.local/share',
        userProfilePath: '/home/gamer',
        macApplicationSupportHome: '',
        macPreferencesHome: '',
        cachesDir: '',
      })
      ```
      write the save file **exclusively** under `/home/gamer/.config/godot/app_userdata/<name>/save.dat`, and assert `result.path === '/home/gamer/.config/godot/app_userdata/<name>'` and `result.source === 'appdata'`.
    - End-to-end `resolveSaveDirectory` (in `headless-save-resolvers.test.ts`) resolving an unencrypted Godot custom user dir unrelated to `exeStem` (e.g., `launcher.exe` -> `%APPDATA%\UnrelatedCustomDir`) and verifying unscoped Wine `GodotWine` parity (`exeDir` outside `/drive_c/`).
  - Cover in `exports-smoke.test.ts`: assert `parseProjectGodotText`, `parseGodotProjectBinary`, `readGodotProjectMetadata` (functions) and `MAX_GODOT_CONFIG_BYTES`, `MAX_PCK_FILE_COUNT`, `MAX_PCK_PATH_BYTES`, `MAX_PCK_DIR_BYTES`, `PCK_DIR_CHUNK_BYTES` (numbers) exist identically on `esmEngine` and `cjsEngine` (plus compile-time type check for `GodotProjectMetadata`).

## Acceptance Criteria
- [ ] `godot-metadata.ts` contains zero direct or transitive Node `fs`/`path` imports, includes the Known Limitations module header comment, exports `MAX_GODOT_CONFIG_BYTES`, `MAX_PCK_FILE_COUNT`, `MAX_PCK_PATH_BYTES`, `MAX_PCK_DIR_BYTES`, `PCK_DIR_CHUNK_BYTES`, `parseProjectGodotText`, `parseGodotProjectBinary`, `readGodotProjectMetadata`, and `GodotProjectMetadata` (re-exported by name from `save-resolvers/index.ts`), and `exports-smoke.test.ts` confirms ESM/CJS parity.
- [ ] `readGodotProjectMetadata` extracts `useCustomUserDir`, `customUserDirName`, and `projectName` from plain `project.godot` (LF/CRLF/UTF-8 BOM, strictly inside `[application]`, via bounded `fs.open()` after `stat.isFile()` + `stat.size <= MAX_GODOT_CONFIG_BYTES`, including macOS `.app/Contents/Resources/`) and unencrypted `GDPC` v1, v2, and v4 (standalone and embedded) packs (dispatching both `res://project.binary` via `parseGodotProjectBinary` and `res://project.godot` via `parseProjectGodotText` with `source: 'pck'`) using `BigInt` offset/size validation (`fileSize >= 28`, `pckSizeBig >= 16n && pckSizeBig <= containerEnd`), pre-`read()` bounds, shared `try/finally { await handle?.close(); }`, and 64 KiB chunked read-ahead (`PCK_DIR_CHUNK_BYTES`, verified by 1,000+ entry `read()` call-count test); fails closed on `exePath` directories, 0-byte `.pck`, `formatVersion >= 2` unknown/encrypted/sparse flags, or any overflow/truncation.
- [ ] `parseProjectGodotText` and `parseGodotProjectBinary` enforce self-contained `maxBytes` (`MAX_GODOT_CONFIG_BYTES`) ceilings, single-pass fail-closed INI unescaping, O(1) `valStart + valLen` frame skipping, overflow-safe string padding, and 3-key `switch` extraction (immune to `__proto__` pollution and truncated mid-entry partial metadata).
- [ ] `godot-metadata.test.ts` verifies exact `limit` vs `limit + 1` boundaries, confirms `fs.readFile()` is never invoked on `.pck`/embedded `GDPC` or `project.godot`, and confirms `openCount === closeCount` on every exit path via a local handle-tracking wrapper.
- [ ] `resolveGodotSave` reads `readGodotProjectMetadata` before bailing on empty/dot-only `sanitizedStem` (only adding `app_userdata/<sanitizedStem>` when `sanitizedStem.length > 0 && !isDeniedAppDataName(sanitizedStem)`), reuses `collectAppDataRoots(exeDir, fs, { includeUnscopedWineRoaming: true }).roaming`, imports `isDeniedAppDataName` from `./app-data-denylist.js`, preserves lowercase `godot/` on Linux/XDG (verified with `macPreferencesHome: ''` and `cachesDir: ''`) vs `Godot/` on Windows/macOS/Wine, preserves `godot-appsupport-user` strategy + `[macAppSupport, macPreferences]` exclusion, enforces lexical + `if (fs.realpath)` containment (`ENOENT` preserved for unlaunched non-existent paths; `EACCES`/`ELOOP` fail closed) + resolved-path `firstRelativeSegment` / `isResolvedStandardGodotUserDir` denylist across ALL Godot candidates (both custom user dirs and standard `Godot/app_userdata/<name>`), and receives `exePath` from `save-resolvers/index.ts`.
- [ ] Existing Godot Brownfield tests (`GodotVenture`, `Brotato` in `headless-save-resolvers.test.ts`, `GodotGame` / macOS `GodotGame` in `save-folder-discovery.test.ts`, and `GodotGame` / `GodotWine` / `GodotMacGame` in root `tests/save-folder-resolver-cross-platform.test.js`) continue passing unchanged, and `godot-metadata.test.ts` imports exclusively from `../dist/index.js`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck
```
