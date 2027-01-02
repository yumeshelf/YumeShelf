# 01 — Save Resolver Pipeline, Normalization, Containment, and Shared OS-Root Helpers

## Epic
PRD: Roaming Save Discovery Hardening and Godot Metadata Reader

## Status
planned

## Blocked by
- `None — can start immediately`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Fix the shared helper, containment, and pipeline defects that block or corrupt roaming save discovery, introduce the package-private `app-data-denylist.ts` and pure cross-platform `os-roots.ts` foundations, and upgrade `MockFileSystemProvider` for Tickets `02` and `03`.

- [x] 1. **Fix `path-utils.ts` name normalization, underscore version stripping, and dot-collapse containment**:
  - **Files:** **[MODIFY]** [`packages/yume-engine/src/save-resolvers/path-utils.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/path-utils.ts)
  - Update `normalizeForSearch(text)` to remove the standalone `'v'` from `/[v.\s_-]+/g` (use `/[.\s_-]+/g`), preserving words like `novel`, `seven`, and `love` without mangling.
  - Add exported `normalizeUnicodeExact(text: unknown): string` returning `String(text).normalize('NFC').toLowerCase().replace(/[\s._-]+/g, '').trim()` so CJK/non-ASCII names remain intact for exact comparisons (empty string for nullish/empty input; covered by existing `export * from './path-utils.js'` in `save-resolvers/index.ts`).
  - Update `getExeStem(exePath, bundleRoot)` so version tokens delimited by `_`, `-`, `.`, or whitespace are stripped (e.g., `kissa_grind_1.0.2.exe` -> `kissa_grind`, `MyGame_v2.1.exe` -> `MyGame`) while excluding standalone/leading un-delimited numeric game names so `getExeStem('C:/Games/2048.exe') === '2048'`.
  - Harden `sanitizePathComponent(component)`: preserve `%00` alongside ASCII control chars `[\x00-\x1f]`, strip path separators (`/`, `\`) and `:` **before** loop-stripping `..`, trim whitespace, and return `''` if `sanitized.length === 0 || /^\.+$/.test(sanitized)`. Document the `:` Windows NTFS Alternate Data Stream (ADS) / drive-prefix safety trade-off in JSDoc:
    ```ts
    /**
     * Sanitize a single path component (company, product, stem, bundle identifier, Godot user dir).
     * Strips ASCII control characters (0x00-0x1F), literal `%00`, path separators (`/`, `\`),
     * and `:` (blocks Windows NTFS ADS / drive-letter injection — colons in game titles are
     * removed as a deliberate cross-platform safety trade-off), then removes `..` tokens and
     * rejects empty or dot-only (`.`, `..`, `...`) results.
     */
    export function sanitizePathComponent(component: string | null | undefined): string {
      if (!component) return '';
      let sanitized = String(component)
        .replace(/[\x00-\x1f]|%00/g, '')
        .replace(/[/\\:]/g, '');
      while (sanitized.includes('..')) {
        sanitized = sanitized.replace(/\.\./g, '');
      }
      sanitized = sanitized.trim();
      if (sanitized.length === 0 || /^\.+$/.test(sanitized)) return '';
      return sanitized;
    }
    ```
  - Preserve leading UNC `//` prefix in `normalizePath`, `joinPaths`, `dirName`, and `isStrictlyContained`: when a path starts with `//` or `\\`, preserve the leading `//` and collapse repeated slashes only in the remainder (e.g., `normalizePath('\\\\server\\share\\AppData') === '//server/share/AppData'`), guard degenerate UNC roots (`dirName('\\\\server')`, `joinPaths('//', ...)`), and ensure Windows device namespace prefixes (`//./`, `//?/`) are rejected by `isStrictlyContained`.
  - Harden `isStrictlyContained`: reject `.` and `..` path segments on **both** `normResolved` and `normBase` (splitting by `'/'` after preserving any leading UNC `//` prefix) and reject Windows device namespace prefixes (`//./`, `//?/`) before prefix comparison so single-dot (`.`), un-normalized base paths, and UNC-to-POSIX collisions (`/server/share` vs `//server/share`) fail closed.

- [x] 2. **Create package-private shared denylist module (`app-data-denylist.ts`)**:
  - **Files:** **[NEW]** [`packages/yume-engine/src/save-resolvers/app-data-denylist.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/app-data-denylist.ts)
  - Import **only** `normalizeForSearch` and `normalizeUnicodeExact` from `./path-utils.js` (pure string operations; zero Node `fs`/`path` imports).
  - Do **NOT** re-export `app-data-denylist.ts` from `packages/yume-engine/src/save-resolvers/index.ts` or `packages/yume-engine/src/index.ts` (remains strictly package-private, preventing `export *` public API leakage while preserving the parallel `01 -> {02, 03}` Ticket DAG).
  - Keep `APP_DATA_DENYLIST: ReadonlySet<string>` and `DENIED_BRAND_PREFIXES` module-private, and export **only** `isDeniedAppDataName(name: string): boolean`:
    ```ts
    import { normalizeForSearch, normalizeUnicodeExact } from './path-utils.js';

    const APP_DATA_DENYLIST: ReadonlySet<string> = new Set([
      'microsoft', 'microsoftedge', 'adobe', 'google', 'googlechrome', 'chromecanary',
      'chrome', 'chromium', 'mozilla', 'mozillafirefox', 'firefox',
      'discord', 'discordcanary', 'discordptb', 'code', 'vscode', 'visualstudiocode',
      'obsidian', 'spotify', 'steam', 'epic', 'godot', 'unity', 'electron',
      'brave', 'bravebrowser', 'opera', 'operagx', 'nvidia', 'valve', 'macromedia',
      'yumeshelf', 'yumeshelfdesktop', 'windows', 'apple', 'npm', 'pnpm', 'yarn',
      'edge', 'safari', 'slack', 'telegram', 'signal', 'thunderbird', 'outlook',
      '1password', 'bitwarden', 'keepass', 'gnupg', 'ssh', 'aws', 'azure',
      'gcloud', 'docker', 'kubernetes', 'jetbrains', 'notion',
    ]);

    const DENIED_BRAND_PREFIXES = [
      'yumeshelf',
      'googlechrome',
      'bravebrowser',
      'visualstudiocode',
      'vscode',
      'chromium',
    ] as const;

    export function isDeniedAppDataName(name: string): boolean {
      const asciiNorm = normalizeForSearch(name);
      const unicodeNorm = normalizeUnicodeExact(name);
      if (!asciiNorm && !unicodeNorm) return false;
      if (asciiNorm && APP_DATA_DENYLIST.has(asciiNorm)) return true;
      if (unicodeNorm && APP_DATA_DENYLIST.has(unicodeNorm)) return true;
      if (asciiNorm && DENIED_BRAND_PREFIXES.some((prefix) => asciiNorm.startsWith(prefix))) {
        return true;
      }
      return false;
    }
    ```
  - **Never** perform generic prefix or delimiter-token matching on common/game words (`code`, `steam`, `edge`, `epic`, `brave`, `unity`, `opera`, `apple`, `windows`, `chrome`, `signal`, `godot`).

- [x] 3. **Create shared pure OS-root collector (`os-roots.ts`) and re-export from `save-resolvers/index.ts`**:
  - **Files:**
    - **[NEW]** [`packages/yume-engine/src/save-resolvers/os-roots.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/os-roots.ts)
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts)
  - Export explicit origin-tagged contracts from `os-roots.ts` (and add explicit named re-exports `export { collectAppDataRoots, type OsRootKind, type OsRootEntry, type CollectAppDataRootsOptions } from './os-roots.js'` in `save-resolvers/index.ts` so tests import from `../dist/index.js`):
    ```ts
    export type OsRootKind = 'windows' | 'macos' | 'linux-xdg' | 'wine';

    export interface OsRootEntry {
      readonly path: string;
      readonly source: 'appdata' | 'wine';
      readonly kind: OsRootKind;
    }

    export interface CollectAppDataRootsOptions {
      readonly includeUnscopedWineRoaming?: boolean;
    }

    export async function collectAppDataRoots(
      exeDir: string,
      fs: FileSystemProvider,
      options?: CollectAppDataRootsOptions
    ): Promise<{ unity: OsRootEntry[]; unreal: OsRootEntry[]; roaming: OsRootEntry[] }>;
    ```
  - Handle `FileSystemProvider` lacking a `platform` discriminator:
    - **Platform-aware deduplication & in-place `kind` upgrade**: normalize every path with `normalizePath`. Compute the deduplication key as lowercase for Windows/UNC paths (`/^[a-zA-Z]:\//` or `/^\/\//`) and exact normalized path for POSIX paths. Preserve insertion order (`macApplicationSupportHome` / `appData` / `localAppData` before `linux-xdg` and `wine`); when a later candidate collides on the same deduplication key in `roaming` or `unreal`, keep the existing entry's position and **upgrade `kind` in place** so `'macos'` and `'linux-xdg'` override `'windows'` (leaving `'wine'` entries distinct with `source: 'wine'`).
    - Compute `const cachesDir = normalizePath(fs.getCachesDir?.() ?? '');` and **only when `cachesDir !== ''`**, exclude any candidate root equal to `cachesDir` (case-insensitive) from both `roaming` and `unreal`.
    - `unity`: Windows `%USERPROFILE%/AppData/LocalLow` (`kind: 'windows'`), Linux `XDG_CONFIG_HOME/unity3d` and `~/.config/unity3d` (`kind: 'linux-xdg'`), Wine `LocalLow` (`source: 'wine'`, `kind: 'wine'`).
    - `unreal`: macOS `macApplicationSupportHome/Epic` (`kind: 'macos'`), Windows `LOCALAPPDATA` (`kind: 'windows'`, skipping `cachesDir`), Linux `XDG_CONFIG_HOME/Epic` and `XDG_DATA_HOME` (`kind: 'linux-xdg'`, upgrading colliding `windows` entry in place), Wine `Local` (`source: 'wine'`, `kind: 'wine'`).
    - `roaming`: macOS `fs.getMacApplicationSupportHome?.()` (`kind: 'macos'`), Windows `fs.getAppDataPath()` (`kind: 'windows'`), Linux `fs.getXdgDataHome?.()`, `fs.getXdgConfigHome?.()`, and `joinPaths(userProfile, '.local', 'share')` when `fs.getUserProfilePath()` is non-empty (`kind: 'linux-xdg'`, upgrading colliding `windows` entry in place), and Wine `Roaming` (`source: 'wine'`, `kind: 'wine'`).
    - Wine prefix scoping: normalize both `prefix` and `exeDir` with `normalizePath`, strip any trailing `/drive_c` segment (case-insensitive) to obtain `cleanPrefix`, reject `cleanPrefix === '' || cleanPrefix === '/'` or `cleanPrefix` containing `.` or `..` segments, and match Wine ancestors **solely** via `isStrictlyContained(normExeDir, `${cleanPrefix}/drive_c`, [], false)`.
    - When `exeDir` contains `/drive_c/` (case-insensitive), filter Wine prefixes to the matching ancestor prefix(es) across `unity`, `unreal`, and `roaming`. When `exeDir` is outside `/drive_c/`, keep all returned Wine prefixes for `unity`/`unreal`, and **omit** Wine `Roaming` unless `options?.includeUnscopedWineRoaming === true` (`false` default).
    - Pure string operations only (zero Node `fs` or `path` imports).

- [x] 4. **Harden `heuristics.ts` (`hasRealSaveFiles`, `scanDirectoryForSaveFiles`, `deepenSaveFolder`, `checkSaveCandidateDir`, `rankSaveCandidates`, and `baseName` fallback)**:
  - **Files:** **[MODIFY]** [`packages/yume-engine/src/save-resolvers/heuristics.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/heuristics.ts)
  - Export shared pure helper (cohesive with `heuristics.ts` save-file classification and re-exported publicly from `save-resolvers/index.ts`):
    ```ts
    /** Strictly for deterministic/heuristic non-empty checks; do not replace `hasRoamingSaveFileEvidence` in flat-Roaming discovery. */
    export function hasRealSaveFiles(files?: readonly string[]): boolean {
      return Boolean(files?.some((f) => !/\.(log|ini)$/i.test(f)));
    }
    ```
  - In `rankSaveCandidates`: reuse pre-populated `cand.files` when `Array.isArray(cand.files)` (`const hasPrePopulatedFiles = Array.isArray(cand.files);`), skipping `fs.exists`/`isDirectory` only when `hasPrePopulatedFiles && cand.files.length > 0` and using `const files = hasPrePopulatedFiles ? cand.files : await scanDirectoryForSaveFiles(cand.path, fs, candidatePattern);` (never mutating `cand.files`, while still rescanning if `deepenSaveFolder` descends into a subfolder). Replace the inline check at line `115` with `const populated = hasRealSaveFiles(files);` (renaming the local variable to avoid shadowing), and update line `139` to call `deepenSaveFolder(best.path, fs, best.saveFilePattern ?? saveFilePattern)`.
  - In `scanDirectoryForSaveFiles(dirPath, fs, pattern)`: evaluate a stateless regex pre-filter (stripping `g`/`y` flags if present so `lastIndex` is never mutated) and guard `entry === sanitizePathComponent(entry)` **BEFORE** calling `fs.stat(joinPaths(dirPath, entry))` (never stat'ing non-matching entries). Filter matched entries to regular files (`stat.isFile() === true`, skipping subdirectories named `*.json`/`*.bin`/`*.dat`) using bounded concurrency (max `8`–`16` workers writing boolean flags by index `matched.filter((_, i) => isRegularFile[i])` to preserve deterministic `readdir` order, or sequential iteration after regex pre-filtering; **forbid** unbounded `Promise.all`) with per-entry `try/catch` tolerating `stat` failures without aborting.
  - In `deepenSaveFolder(foundPath, fs, saveFilePattern?)`:
    - Guard candidate subdirectories with `isStrictlyContained(candidate, foundPath)` (and when `fs.realpath` is present, wrap in `try/catch` and fail closed on any error, keeping parent `foundPath` only if it already passed validation).
    - Check `await isDirectory(naniPath, fs)` (replacing `fs.exists(naniPath)` at `heuristics.ts:56`) for `NaninovelData/NaniSaves` under the same `isStrictlyContained` + `if (fs.realpath)` + populated-root guard so a regular file named `NaninovelData/NaniSaves` is never returned as a save directory.
    - Only descend into `NaninovelData/NaniSaves` or a subfolder in `['Save', 'Saves', 'SaveGames', 'SaveData', 'savedata', 'saves', 'game_save']` when the subfolder is a real directory that actually contains at least one matching save file OR when `foundPath` itself has zero matching save files. Never replace a populated root folder with an empty subfolder.
  - In `checkSaveCandidateDir` (`heuristics.ts:155-182`): invoke `deepenSaveFolder(fullPath, fs, GENERIC_SAVE_EXTENSIONS)` once when a candidate directory matches `SAVE_DIR_NAMES`. Only when `deepenedPath !== fullPath`, rescan `files` with `GENERIC_SAVE_EXTENSIONS` and recompute `confidence: files.length > 0 ? 'high' : match.confidence`.
  - In `appDataFuzzyMatch` (minimal bug fix here; full overhaul in Ticket `02`): change `const parentFolder = dirName(exeDir)` to `const parentFolder = baseName(exeDir)` and import `baseName` from `./path-utils.js`.

- [ ] 5. **Update `resolveSaveDirectory` empty-folder fallback and remove duplicate Step `6` deepening in `save-resolvers/index.ts`**:
  - **Files:** **[MODIFY]** [`packages/yume-engine/src/save-resolvers/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts)
  - Track `emptyFallback: ResolvedSaveLocation | null`: if Step `2` (deterministic), Step `3` (`resolveUserProfileSave`), or Step `4` (`heuristicSaveScan`) returns a location where `!hasRealSaveFiles(result.files)`, store the first such result in `emptyFallback` and continue running subsequent steps so Step `5` (`appDataFuzzyMatch`) can discover a populated roaming save directory.
  - Prefer any populated result over `emptyFallback`; if no step finds a populated folder, return `emptyFallback` (preserving existing predicted/empty deterministic behavior for unlaunched games).
  - Remove Step `6` (`deepenSaveFolder`, lines `135-143`) and remove the unused `deepenSaveFolder` import at line `14`, preserving `if (result?.path) return result;`.

- [ ] 6. **Upgrade `MockFileSystemProvider` shared seams (anchored in Ticket `01` for `01 -> {02, 03}` parallel safety)**:
  - **Files:** **[MODIFY]** [`packages/yume-engine/tests/fixtures/mock-fs-provider.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/fixtures/mock-fs-provider.ts)
  - Align default `winePrefixRoots` at line `57` from `['/home/mockuser/.wine/drive_c']` to canonical `['/home/mockuser/.wine']`.
  - Update `getWineAppDataPaths(prefix?, type = 'Roaming')` (lines `269-277`) to `async` with boundary-safe trailing-slash prefix matching (`${normalizeLookupKey(normPrefix, this.caseSensitive)}/drive_c/`) so `/home/mockuser/.wine` never matches `/home/mockuser/.wine2` or `/home/mockuser/.wine-alt` (falling back to scanning `${normPrefix}/drive_c/users` when no pre-configured `wineAppDataPaths` entry matches `prefix`).
  - Add `cachesDir?: string` and `symlinks?: Record<string, string>` to `MockFileSystemOptions`:
    - Initialize `this.cachesDir = options.cachesDir ?? (this.userProfilePath ? `${this.userProfilePath}/Library/Caches` : '');` using nullish coalescing (`??`) and `if (this.cachesDir) this.ensureDirectory(this.cachesDir);` so explicit `cachesDir: ''` is preserved; add `setCachesDir(p: string)` and return `this.cachesDir` from `getCachesDir()`.
    - Add `setSymlink(linkPath, targetPath)` and `setRealpathError(p, err)` (both keyed via `normalizeLookupKey(p, this.caseSensitive)`) and `async realpath(p: string): Promise<string>` throwing the injected error if registered, returning the symlink target when present, throwing `ENOENT` (`Object.assign(new Error(...), { code: 'ENOENT' })`) when `p` is absent from `files`/`directories`/`symlinks`, or returning `cleanPath(p)` when present.
  - Preserve a leading UNC `//` prefix in `normalizeLookupKey`, `cleanPath`, and `ensureDirectory` so UNC-backed tests in `MockFileSystemProvider` never silently collapse `//server/share` into `/server/share`.
  - Handle `length <= 0` explicitly in `open().read()` (`if (offset < 0 || length <= 0 || offset >= buf.length) return Buffer.alloc(0);`).

- [ ] 7. **Add unit tests (`[NEW] save-resolver-roots.test.ts`), e2e regression (`headless-save-resolvers.test.ts`), and export parity (`exports-smoke.test.ts`)**:
  - **Files:**
    - **[NEW]** [`packages/yume-engine/tests/save-resolver-roots.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/save-resolver-roots.test.ts)
    - **[MODIFY]** [`packages/yume-engine/tests/headless-save-resolvers.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/headless-save-resolvers.test.ts) *(strictly e2e `resolveSaveDirectory` empty-folder fallback regressions)*
    - **[MODIFY]** [`packages/yume-engine/tests/exports-smoke.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts)
  - Import runtime values exclusively from `../dist/index.js` and mock fixture from `./fixtures/mock-fs-provider.ts`, using table-driven arrays (`for (const tc of cases) { it(...); }`).
  - Cover in `save-resolver-roots.test.ts`:
    - `normalizeForSearch` preserves `'v'` (`Novel` -> `novel`, `Seven` -> `seven`, `Love` -> `love`); `normalizeUnicodeExact` preserves CJK (`喫茶グリンド EN` -> `喫茶グリンドen`).
    - `getExeStem` strips underscore-delimited versions (`kissa_grind_1.0.2.exe` -> `kissa_grind`) while preserving standalone numeric names (`2048.exe` -> `2048`).
    - Exact literal UNC `normalizePath`, `dirName`, `joinPaths`, and `isStrictlyContained` tests: `normalizePath('\\\\server\\share\\AppData') === '//server/share/AppData'`, negative collision `isStrictlyContained('/server/share/AppData/Game', '//server/share/AppData') === false`, positive `isStrictlyContained('\\\\server\\share\\AppData\\Game', '//server/share/AppData') === true`, self-equality `false`, device namespace `//./` / `//?/` rejection, and UNC deduplication in `collectAppDataRoots`.
    - Adversarial `sanitizePathComponent` (`'.'`, `'...'`, `'../.'`, `'./'`, `'.:.'`, `'\x01foo'`, `'%00bar'`, `'foo:bar'`) and `isStrictlyContained` (`isStrictlyContained('C:/Users/alice/AppData/Roaming/.', 'C:/Users/alice/AppData/Roaming') === false`, `'..././'` -> `false`, `isStrictlyContained('/tmp/a/b', '/tmp/x/../a') === false`).
    - `collectAppDataRoots`: Windows case-insensitive dedup vs distinct-case POSIX preservation; in-place `OsRootEntry.kind` upgrade (`appDataPath === xdgConfigHome` -> `'linux-xdg'`, `appDataPath === macApplicationSupportHome` -> `'macos'`, `localAppDataPath === xdgDataHome` -> `'linux-xdg'`); `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `userProfile/.local/share`, `macApplicationSupportHome/Epic`, `cachesDir` exclusion, `includeUnscopedWineRoaming: false` vs `true`, and multi-prefix Wine scoping asserting `.wine`, `.wine2`, and `.wine-alt` return disjoint paths and reject `..` traversal.
    - `scanDirectoryForSaveFiles` excludes subdirectories named `cache.bin` or `meta.json`, preserves `readdir` order, and (via a `stat()` spy) never invokes `fs.stat()` on non-matching filenames.
    - `deepenSaveFolder` keeps a populated root folder instead of descending into an empty `saves/` subfolder, returns `foundPath` unchanged when an empty `foundPath` contains a regular file at `NaninovelData/NaniSaves`, and rejects traversal/escaped realpaths (via `MockFileSystemProvider.setSymlink`).
    - `heuristicSaveScan` deepens once inside `checkSaveCandidateDir` (updating `confidence` to `'high'`), `rankSaveCandidates` preserves `best.saveFilePattern ?? saveFilePattern` and skips redundant `readdir` when `cand.files` is pre-populated (verified with a `readdir` spy), and `appDataFuzzyMatch` uses `baseName(exeDir)` for `Game.exe`.
  - Cover in `headless-save-resolvers.test.ts`: e2e `resolveSaveDirectory` empty `exeDir/save` and empty `heuristicSaveScan` fallback to populated match, plus first-wins `emptyFallback` preservation when multiple earlier steps return empty folders and no populated match exists.
  - Cover in `exports-smoke.test.ts`: assert `normalizeUnicodeExact`, `collectAppDataRoots`, and `hasRealSaveFiles` exist identically on `esmEngine` and `cjsEngine` (plus compile-time type checks for `OsRootKind`, `OsRootEntry`, `CollectAppDataRootsOptions`), AND assert `'APP_DATA_DENYLIST' in esmEngine === false`, `'APP_DATA_DENYLIST' in cjsEngine === false`, `'DENIED_BRAND_PREFIXES' in esmEngine === false`, `'DENIED_BRAND_PREFIXES' in cjsEngine === false`, `'isDeniedAppDataName' in esmEngine === false`, `'isDeniedAppDataName' in cjsEngine === false`.

## Acceptance Criteria
- [x] `normalizeForSearch('Novel') === 'novel'`, `normalizeForSearch('Seven') === 'seven'`, and `normalizeUnicodeExact('喫茶グリンド EN') === '喫茶グリンドen'`.
- [x] `getExeStem('C:/Games/kissa_grind_1.0.2.exe') === 'kissa_grind'` and `getExeStem('C:/Games/2048.exe') === '2048'`.
- [x] `normalizePath` preserves leading UNC `//` (`normalizePath('\\\\server\\share\\AppData') === '//server/share/AppData'`); `sanitizePathComponent` strips `[\x00-\x1f]|%00`, `/`, `\`, `:` before `..` collapse and returns `''` for `.` / `...` / `../.` / `./`; `isStrictlyContained` rejects `.` and `..` segments on both `normResolved` and `normBase` as well as `//./` / `//?/` device prefixes and POSIX-vs-UNC collisions.
- [x] `[NEW] app-data-denylist.ts` imports only `./path-utils.js`, uses exact normalized matching (`APP_DATA_DENYLIST`) + unambiguous brand-only prefixes (`DENIED_BRAND_PREFIXES`), and `APP_DATA_DENYLIST`, `DENIED_BRAND_PREFIXES`, and `isDeniedAppDataName` are verified absent from both `esmEngine` and `cjsEngine` in `exports-smoke.test.ts`.
- [x] `os-roots.ts` contains zero direct Node `fs`/`path` imports, exports `OsRootKind`, `OsRootEntry`, `CollectAppDataRootsOptions`, and `collectAppDataRoots` (re-exported by name from `save-resolvers/index.ts`), excludes non-empty `fs.getCachesDir()` from `roaming` and `unreal`, includes `macApplicationSupportHome/Epic` in `unreal`, deduplicates Windows/UNC paths case-insensitively while preserving distinct-case POSIX paths, upgrades colliding `OsRootEntry.kind` in place, scopes Wine prefixes solely via `isStrictlyContained`, and gates unscoped Wine `Roaming` behind `includeUnscopedWineRoaming === true`.
- [x] `scanDirectoryForSaveFiles` evaluates stateless regex pre-filtering and `sanitizePathComponent` BEFORE calling `fs.stat()`, uses bounded concurrency (max `8`–`16` preserving `readdir` order, or sequential; never unbounded `Promise.all`), skips directories matching save extensions, and only returns regular files.
- [ ] `deepenSaveFolder` validates `NaninovelData/NaniSaves` with `isDirectory` (never returning a regular file), never replaces a directory containing matching save files with an empty subdirectory, enforces containment (`isStrictlyContained` + optional `realpath`), runs once per candidate (`checkSaveCandidateDir` / `rankSaveCandidates` with `saveFilePattern` preserved and pre-populated `cand.files` reused without double `readdir`), and Step `6` duplicate deepening is removed from `resolveSaveDirectory`.
- [ ] An empty `exeDir/save` folder does not prevent Step `5` from returning a populated save directory; when Step `5` finds nothing, the empty deterministic/predicted folder is still returned.
- [x] `appDataFuzzyMatch` derives fallback stem from `baseName(exeDir)`, never `dirName(exeDir)`.
- [ ] `MockFileSystemProvider` defaults `winePrefixRoots` to `['/home/mockuser/.wine']`, scopes `async getWineAppDataPaths(prefix, type)` cleanly to `prefix`, and provides `realpath()`/`setSymlink()` and `cachesDir` (`??`); `[NEW] tests/save-resolver-roots.test.ts` imports exclusively from `../dist/index.js`, and `exports-smoke.test.ts` verifies ESM/CJS parity for `normalizeUnicodeExact`, `collectAppDataRoots`, and `hasRealSaveFiles`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck
```
