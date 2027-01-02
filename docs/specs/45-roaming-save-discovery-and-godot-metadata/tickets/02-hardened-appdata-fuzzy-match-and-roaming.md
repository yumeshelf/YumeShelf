# 02 — Hardened `appDataFuzzyMatch` and Flat Roaming Discovery

## Epic
PRD: Roaming Save Discovery Hardening and Godot Metadata Reader

## Status
planned

## Blocked by
- `01` — Save Resolver Pipeline, Normalization, Containment, and Shared OS-Root Helpers

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Refactor `appDataFuzzyMatch` onto a single table-driven, containment-guarded, candidate-ranked pipeline and add flat OS Roaming discovery (`%APPDATA%\<GameName>\` and OS equivalents) with strict save-file evidence so games like `喫茶グリンド EN` (`KissaGrind`) are found without matching Electron/IDE/browser/credential/YumeShelf folders.

- [x] 1. **Replace duplicated Unity/Unreal loops in `appDataFuzzyMatch` with a unified table-driven matcher, `scoreBonus` tie-breaking, and explicit barrel exports**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/heuristics.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/heuristics.ts)
    - **[MODIFY]** [`packages/yume-engine/src/save-resolvers/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/index.ts)
  - Add optional `scoreBonus?: number` to `SaveCandidate` and include it in `rankSaveCandidates` (`heuristics.ts:118`):
    ```ts
    const score = baseScore + populatedBonus + fileBonus + (cand.scoreBonus ?? 0);
    ```
  - Consume `collectAppDataRoots(exeDir, fs)` from [`os-roots.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/os-roots.ts) (keeping default `includeUnscopedWineRoaming: false` so fuzzy Roaming never blindly enumerates unrelated Wine prefixes when `exeDir` is outside `/drive_c/`).
  - Import `isDeniedAppDataName` from [`./app-data-denylist.js`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/app-data-denylist.ts) (do **NOT** introduce a local `APP_DATA_DENYLIST` constant inside `heuristics.ts`). Skip any root entry where `isDeniedAppDataName(entryName)` is `true` or whose normalized name is in `GENERIC_STEMS`, and never match denied entries via bidirectional `.includes()`.
  - Compute `effectiveStem` and `unicodeExactStem` with **independent** `exeStem -> baseName(exeDir)` fallbacks so a pure-CJK `exeStem` (e.g., `喫茶グリンド.exe`) keeps its valid `unicodeExactStem` even when ASCII `effectiveStem` is empty, while generic/short `exeStem` (e.g., `/games/魔法少女/Game.exe` or `/games/MyGame/Game.exe`) falls back to `baseName(exeDir)` for BOTH stems; guard both `effectiveStem` and `unicodeExactStem` against `GENERIC_STEMS` and `isDeniedAppDataName`.
  - Keep `matchStemScore` and `hasRoamingSaveFileEvidence` **module-private** inside `heuristics.ts` AND replace `export * from './heuristics.js'` in `packages/yume-engine/src/save-resolvers/index.ts` with explicit named exports preserving all existing public exports (including `type SaveCandidate`, `hasRealSaveFiles` from Ticket `01`, `SAVE_DIR_NAMES`, `GENERIC_SAVE_EXTENSIONS`, `isDirectory`, `scanDirectoryForSaveFiles`, `deepenSaveFolder`, `rankSaveCandidates`, `heuristicSaveScan`, `appDataFuzzyMatch`) while omitting internal helpers (`matchStemScore`, `hasRoamingSaveFileEvidence`):
    - `matchStemScore(entryName, effectiveStem, unicodeExactStem): 'exact-unicode' | 'exact-ascii' | 'substring' | null`:
      - Return `null` immediately if `isDeniedAppDataName(entryName)` is `true`.
      - Check `normalizeUnicodeExact(entryName) === unicodeExactStem` (when `unicodeExactStem.length >= 2` and not in `GENERIC_STEMS`).
      - Check `normalizeForSearch(entryName) === effectiveStem` (when `effectiveStem.length >= 3` and not in `GENERIC_STEMS`).
      - Allow bidirectional `.includes()` substring match only when both normalized stems are `>= 5` chars and neither is in `GENERIC_STEMS` or denied by `isDeniedAppDataName`.
    - `hasRoamingSaveFileEvidence(files: string[]): boolean`:
      - Returns `true` if any file matches a strong save extension (`/\.(sav|save|es3|rpgsave|rmmvsave|rmmzsave|rvdata2|rvdata|rxdata|lsd|sol|ksd|asd|bytes)$/i`), OR matches `/\.(json|dat|bin)$/i` with a save-slot filename cue (`/(^|[-_.\s])(save|savedata|slot|auto[-_]?save|quick[-_]?save|progress|profile(?=$|[-_.\s0-9])|checkpoint|game[-_]?data|player[-_]?data)/i`, avoiding false positives on `autoupdate.json`, `autofill.json`, or `profiler.json`).
      - Rejects bare `config.json`, `settings.json`, `preferences.json`, `package.json`, `manifest.json`, `.log`, `.ini`, and `.cfg` files when no save-cue file is present.
  - Import `isStrictlyContained` and `normalizePath` from `./path-utils.js`. Validate every root and candidate directory with lexical + post-`realpath` containment and denylist enforcement:
    - When `if (fs.realpath)` is present: resolve `realRoot` once per root inside the per-root `try/catch` (skipping the root / failing closed on any error), and wrap every per-candidate `fs.realpath(matchedPath)` in `try/catch`, **failing closed** (skipping the candidate via `continue`) on **any** error (`EACCES`, `ELOOP`, `ENOENT`, etc., since `appDataFuzzyMatch` only inspects existing `readdir` entries). Use `effectiveRoot = realRoot` and `effectiveCandidate = realCandidate`.
    - When `fs.realpath` is **undefined** (optional on `FileSystemProvider`): fall back cleanly to lexical containment using `effectiveRoot = root.path` and `effectiveCandidate = matchedPath`.
    - Define `const excludedDirs = [fs.getMacApplicationSupportHome?.(), fs.getMacPreferencesHome?.()].filter((d): d is string => Boolean(d));` (matching Ticket `03`), then on `(effectiveRoot, effectiveCandidate)`, compute `normRoot = normalizePath(effectiveRoot)`, `caseSensitive = !/^[a-zA-Z]:\//.test(normRoot) && !normRoot.startsWith('//')`, and verify `isStrictlyContained(effectiveCandidate, effectiveRoot, excludedDirs, caseSensitive)`.
    - Compute `cmpRoot` / `cmpCandidate` using the same `caseSensitive` flag, build `cmpRootPrefix = cmpRoot.endsWith('/') ? cmpRoot : `${cmpRoot}/``, guard `if (!cmpCandidate.startsWith(cmpRootPrefix)) continue;`, and split `relSegments = cmpCandidate.slice(cmpRootPrefix.length).split('/').filter(Boolean)`.
    - Across **all** roots (flat Roaming, Unity, Unreal), reject if `relSegments.length === 0 || isDeniedAppDataName(relSegments[0])`; for Unity `depth: 2` roots (`<company>/<product>`), additionally require `relSegments.length >= 2 && !isDeniedAppDataName(relSegments[1])`.
  - Collect candidates across all three root groups instead of early-returning on the first `find()` match:
    - `unity` (`depth: 2`, `<company>/<product>`, `matchedStrategy: 'unity'`, `source: root.source`)
    - `unreal` (`depth: 1`, `<game>/Saved/SaveGames`, `matchedStrategy: 'unreal-sav'`, `source: root.source`)
    - `roaming` (`depth: 1`, `<game>`, `matchedStrategy: 'generic-appdata'`, `source: root.source`, **required:** `hasRoamingSaveFileEvidence(files)` must be `true`, otherwise discard candidate).
  - Pass the already-scanned `files` array from `appDataFuzzyMatch` directly into each `SaveCandidate` (`{ path: matchedPath, files, ... }`) so `rankSaveCandidates` reuses `cand.files` without a redundant second `readdir`/`stat` scan.
  - Assign deterministic match-quality `scoreBonus` values (`'exact-unicode': 30`, `'exact-ascii': 20`, `'substring': 0`) and rank all collected candidates via `rankSaveCandidates`.
  - Preserve `matchedStrategy: 'generic-appdata'` so [`engine-taxonomy.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-resolvers/engine-taxonomy.ts) maps unclassified games to `'unknown'` instead of triggering `isUnityEngine` sniffing.

- [ ] 2. **Add behavioral matrix tests (`[NEW] appdata-fuzzy-match.test.ts`), e2e regression (`headless-save-resolvers.test.ts`), and export privacy checks (`exports-smoke.test.ts`)**:
  - **Files:**
    - **[NEW]** [`packages/yume-engine/tests/appdata-fuzzy-match.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/appdata-fuzzy-match.test.ts)
    - **[MODIFY]** [`packages/yume-engine/tests/headless-save-resolvers.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/headless-save-resolvers.test.ts) *(strictly e2e `resolveSaveDirectory` case for `kissa_grind.exe`)*
    - **[MODIFY]** [`packages/yume-engine/tests/exports-smoke.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts)
  - Import runtime values exclusively from `../dist/index.js` and mock fixture from `./fixtures/mock-fs-provider.ts`, using table-driven arrays (`for (const tc of cases) { it(...); }`).
  - Cover in `appdata-fuzzy-match.test.ts` (testing `isDeniedAppDataName`, `matchStemScore`, and `hasRoamingSaveFileEvidence` behaviorally via `appDataFuzzyMatch`):
    - Godot game `kissa_grind.exe` resolves `C:/Users/Sayu/AppData/Roaming/KissaGrind` containing `save_slot_01.json`, `save_slot_02.json`, `pre_shop_save.json`, `settings_full.cfg`, returning `source: 'appdata'` and `matchedStrategy: 'generic-appdata'`.
    - `mapStrategyToEngineType('generic-appdata', null)` returns `'unknown'` (never `'unity'` or `'unreal'`).
    - Denied credential/browser/IDE/app Roaming folders (`YumeShelf`, `YumeShelf-Desktop`, `Code`, `VS Code`, `Discord`, `Google Chrome`, `Brave-Browser`, `Obsidian`, `Microsoft`, `Chrome` vs `Google Chrome`) are rejected even if they contain save-like filenames.
    - Non-denied real game titles (`Code Vein`, `SteamWorld`, `Edge of Eternity`, `Epic Battle Fantasy`, `Bravely Default`, `Signalis`, `GodotVenture`) ARE allowed and matched when populated with save files.
    - Unrelated Roaming folders containing only `config.json`, `settings.json`, `preferences.json`, `manifest.json`, or `state.bin` are rejected; empty Roaming folder matching `exeStem` is rejected.
    - Populated Roaming match outranks an empty Unity `LocalLow` directory matching the same stem.
    - Exact match outranks substring match when both have **equal** file counts and the substring directory name is seeded lexicographically **before** the exact directory name (proving `scoreBonus`, not `readdir` order, drives the winner).
    - Non-ASCII/CJK exact match in Roaming (`喫茶グリンド` matching `喫茶グリンド`) succeeds when containing a save file.
    - Linux `XDG_DATA_HOME` (`~/.local/share/KissaGrind`) and macOS `~/Library/Application Support/KissaGrind` resolve cleanly; Wine prefix match (with `exeDir` inside `<prefix>/drive_c/` using Ticket `01`'s prefix-scoped `MockFileSystemProvider.getWineAppDataPaths`) sets `source: 'wine'` at `appDataFuzzyMatch` / `resolveSaveDirectory`.
    - Symlink / `realpath` escape outside root AND symlink-to-denied-sibling inside the same root (`MyGame -> Discord`, `MyGame -> Code`, `MyGame -> YumeShelf`, case variant `DISCORD` on case-insensitive roots, plus Unity resolved company/product segment) are rejected (via `MockFileSystemProvider.setSymlink`).
    - `fs.realpath` throwing `EACCES`, `ELOOP`, or `ENOENT` (via `setRealpathError`) on either `root.path` or candidate `matchedPath` fails closed (skipped, never returned), with a sibling-survival test proving a valid sibling candidate still resolves and a positive-control test proving a valid non-denied in-root symlink still resolves.
    - Generic-exe parent-folder fallback (non-tautological): seed populated decoy folders (each with valid save-evidence files) at `AppData/Roaming/Game/` and `AppData/Roaming/games/` alongside populated `AppData/Roaming/魔法少女/` and `AppData/Roaming/MyGame/`; assert `/games/魔法少女/Game.exe` resolves strictly to `.../AppData/Roaming/魔法少女` and `/games/MyGame/Game.exe` resolves strictly to `.../AppData/Roaming/MyGame` (never `Game` or `games`). Also verify `Game.exe` inside `D:/Games/H Games/[Ryuugames] RY-RJ01739708_EN/MyNovel/` does not match `Roaming/games` or `Roaming/ryuugames`.
    - Minimal `FileSystemProvider` omitting `realpath` (`'realpath' in minimalFs === false`): assert lexical fallback succeeds cleanly and returns the expected resolved `path`.
    - Single-`readdir` spy test confirming `appDataFuzzyMatch` passes scanned `files` into `rankSaveCandidates` so each candidate directory is scanned at most once.
  - Cover in `exports-smoke.test.ts`: assert preserved public `heuristics.ts` exports (`SAVE_DIR_NAMES`, `GENERIC_SAVE_EXTENSIONS`, `isDirectory`, `scanDirectoryForSaveFiles`, `deepenSaveFolder`, `rankSaveCandidates`, `heuristicSaveScan`, `appDataFuzzyMatch`) remain defined on `esmEngine` and `cjsEngine`, AND assert `'matchStemScore' in esmEngine === false`, `'matchStemScore' in cjsEngine === false`, `'hasRoamingSaveFileEvidence' in esmEngine === false`, `'hasRoamingSaveFileEvidence' in cjsEngine === false`.

## Acceptance Criteria
- [ ] `kissa_grind.exe` resolves to `%APPDATA%\KissaGrind` when `save_slot_01.json` is present and `Godot/app_userdata` is absent.
- [ ] Flat Roaming folders containing only `config.json`, `settings.json`, `preferences.json`, `manifest.json`, `.log`, `.ini`, or `.cfg` are never returned.
- [ ] `heuristics.ts` imports `isDeniedAppDataName` from `./app-data-denylist.js` (no duplicate local `APP_DATA_DENYLIST`); denied folders (`YumeShelf`, `YumeShelf-Desktop`, `Discord`, `Google Chrome`, `Brave-Browser`, `VS Code`, `Code`, `Obsidian`, `Microsoft`) are never returned, while real game titles (`Code Vein`, `SteamWorld`, `Edge of Eternity`, `Epic Battle Fantasy`, `Bravely Default`, `Signalis`, `GodotVenture`) are allowed.
- [ ] `export * from './heuristics.js'` in `save-resolvers/index.ts` is replaced with explicit named exports omitting internal helpers, and `exports-smoke.test.ts` confirms `matchStemScore` and `hasRoamingSaveFileEvidence` are absent from both `esmEngine` and `cjsEngine`.
- [ ] Populated flat Roaming candidate outranks an empty `LocalLow` candidate, and `SaveCandidate.scoreBonus` (`30`/`20`/`0`) breaks exact-vs-substring ties at equal file counts regardless of directory order.
- [ ] Unclassified game hitting flat Roaming receives `matchedStrategy: 'generic-appdata'` and maps to `'unknown'` in `mapStrategyToEngineType`.
- [ ] Wine prefix matches (for `exeDir` inside `/drive_c/`) report `source: 'wine'` from `appDataFuzzyMatch` and `resolveSaveDirectory`.
- [ ] `effectiveStem` and `unicodeExactStem` independently fall back from generic/short `exeStem` to `baseName(exeDir)` while guarding `GENERIC_STEMS` and `isDeniedAppDataName`; candidate paths outside their root via traversal or `realpath` escape, symlinks aliasing into denied sibling directories inside the same root (Roaming, Unity company/product, Unreal), and any `fs.realpath` error (`EACCES`/`ELOOP`/`ENOENT`) on root or candidate fail closed (rejected/skipped), while providers omitting optional `fs.realpath` fall back cleanly to lexical containment + `relSegments` denylist checks.
- [ ] `appDataFuzzyMatch` passes scanned `files` into each `SaveCandidate` so `rankSaveCandidates` reuses them without a redundant second `readdir`.
- [ ] `[NEW] tests/appdata-fuzzy-match.test.ts` imports exclusively from `../dist/index.js` and `./fixtures/mock-fs-provider.ts`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck
```
