# 02 — Migrate to Capability-Based Manifest (`directorySwap` + `itemsSchema` + `pinnedActions`) & Retire Redundant Backup/Restore/Clear-Cache Actions

## Epic
PRD: RPG Maker MV/MZ Pre-Translator v2 (Non-Destructive Managed Translations & Directory Swap)

## Status
planned

## Blocked by
- `01` — Non-Destructive Sidecar Translation Output, Nested Layouts, Item Descriptor & Optional `--source-lang` *(parallelizable with `01.5` after `01` completes; coordinate the disjoint `src/actions.ts` and `tests/cli-actions.test.ts` touchpoints with `01.5` to avoid merge conflicts)*

## What to Build
> **Scope Guard:** Implement only the manifest migration to Epic 37's strategy-free `CapabilityAddonManifest` (`pinnedActions: ["actions_tab"]`, `directorySwap`, `itemsSchema`), retirement of redundant v1 in-place backup/restore/clear-cache CLI commands, local registry schema parity, and documentation updates in `yumeshelf/addon-rpgm-pretranslator`; preserve `scripts/build.mjs` `createDeterministicZip` untouched and preserve `translate` CLI safety invariants.

Migrate `addon-rpgm-pretranslator` to Epic 37's capability-based manifest contract so YumeShelf's host manages language activation/revert (`directorySwap`), pinned **Actions** tab navigation (`pinnedActions: ["actions_tab"]`), and item/cache cleanup (**Items** tab), removing redundant v1 backup/restore/clear-cache boilerplate.

- [x] 1. **Retire Redundant In-Place Backup/Restore/Clear-Cache Plumbing & Update Dependent Tests**:
  - **Files:**
    - **[NEW]** [`tests/atomic-fs.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/atomic-fs.test.ts)
    - **[DELETE]** [`src/storage/backup-store.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/backup-store.ts)
    - **[DELETE]** [`tests/backup-store.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/backup-store.test.ts)
    - **[MODIFY]** [`src/cli.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli.ts)
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
    - **[MODIFY]** [`tests/cli-actions.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-actions.test.ts)
    - **[MODIFY]** [`tests/cli-e2e.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-e2e.test.ts)
  - Relocate `export type ReadFileBufferFn` out of `src/storage/backup-store.ts` directly into `src/actions.ts` **before** deleting `src/storage/backup-store.ts`, and simplify the now-redundant `if (command.gameDir !== undefined)` check in `src/cli.ts:177` to `mergedPaths.push(command.gameDir)`.
  - Relocate 100% of `describe('cancellableSleep', ...)` (`tests/backup-store.test.ts:32-95`, 5 tests) and `describe('writeFileAtomic', ...)` (`tests/backup-store.test.ts:97-167`, 2 tests) into `[NEW] tests/atomic-fs.test.ts` **before** deleting `tests/backup-store.test.ts` (deleting only `describe('ensureBackup, restoreBackup, and parseBackupManifestV1', ...)` at `lines 186-513`).
  - Remove `backup-store.ts`, `tests/backup-store.test.ts`, `restore` subcommand, and `clear-cache` subcommand once host-managed `directorySwap` and **Items** tab deletion replace them (also removing `'--scope'` from `VALUE_FLAGS` at `src/cli-args.ts:82` and narrowing missing/unknown command error messages at `src/cli-args.ts:302,308` to `'expected "translate"'`), preserving `src/storage/translation-cache.ts` (intentionally retaining `clearCache` exported in `src/storage/translation-cache.ts` as an internal/unit-tested helper covered by `tests/translation-cache.test.ts`) and `src/storage/atomic-fs.ts`.
  - In `tests/cli-actions.test.ts`: remove `lines 1026-1118` (`describe('runRestoreAction & runClearCacheAction in-process tests', ...)`) along with the remaining `runRestoreAction`, `runClearCacheAction`, `RestoreCommand`, `ClearCacheCommand`, and `ensureBackup` imports (`BackupIntegrityError` was already removed in Ticket `01` Step 3); in `lines 198-243`, remove only the `restore`/`clear-cache` calls while **porting** the two `--addon-data-dir` validation assertions (`lines 226-236`: explicit empty/whitespace/NUL/root `--addon-data-dir` must not fall back to `YUMESHELF_ADDON_DATA_DIR`, and missing both throws `CliUsageError`) onto the `translate` subcommand.
  - In `tests/cli-e2e.test.ts`: add `shell: false, windowsHide: true` to `spawn` in `runCliSubprocess` (`line 68`), migrate **Test #1** (`lines 187-358`), and retire `clear-cache` (`lines 443-512`) to match the v2 sidecar `translate`-only CLI while explicitly preserving all non-retired checks (leaving expanded `v2` MV/MZ/nested + `01.5` plugin-command E2E coverage for Ticket `03`):
    - Update Test #1's `it(...)` title (`line 187`) to reflect the v2 sidecar flow (removing `restore`).
    - Read `mapRaw` (`line 242`) from the promoted sidecar (`path.join(gameDir, `${layout}.yumeshelf-lang-en`, 'Map001.json')`) so BOM+CRLF preservation (`lines 243-248`), translated `displayName` (`line 256`), and untouched fields (`lines 257-262`: `note`, `events[1].note`, `402`, `355`) verify the patched sidecar rather than untouched `dataDir`; assert separately that every file in `dataDir` still matches `originalHashes`.
    - Keep `lines 264-288` (100%-cached resume run with monotonic progress and disjoint `"0 translated, N cached"`) and `lines 290-317` (Run 2 receiving pristine input, asserting `path.join(gameDir, `${layout}.yumeshelf-lang-fr`, 'Map001.json')` contains the `-FR2` output, and leaving `Map099.json` in `dataDir` untouched; update the stale `// 3. Post-backup drift:` comment at `line 290` to clarify that `Map099.json` in `dataDir` stays untouched because v2 writes exclusively to `${layout}.yumeshelf-lang-fr/`).
    - Update Run 3 (`changed: false`, `lines 320-338`) comment/description to reflect separate `fr` and `de` sidecar directories (rather than overwriting Run 2), read `path.join(gameDir, `${layout}.yumeshelf-lang-de`, 'Map001.json')`, and assert its SHA-256 equals `originalHashes.get('Map001.json')` while `dataDir` remains unchanged.
    - Retire Step 5 (`lines 340-358`, `restore` subcommand), update Test #3's `it(...)` title (`line 409`) and drop orphaned `gameB`/`resB`/`cacheA`/`cacheB` setup (`lines 411, 415, 443-512`) so Test #3 focuses cleanly on `--addon-data-dir` precedence over `YUMESHELF_ADDON_DATA_DIR`, and explicitly preserve Test #2 (`lines 361-407`: bounded `stderr` warning + `--quiet`), **Test #4** (`lines 515-610`: exit codes `2`/`1`, stderr redaction, tail-safe length, verbose stack ordering), and Test #5 (`lines 612-695`: POSIX `SIGTERM`/`SIGINT` cache flush).

- [x] 2. **Upgrade `manifest.json`, `registry/rpgm-pretranslator.json`, `package.json` (`2.0.0`) & Documentation**:
  - **Files:**
    - **[MODIFY]** [`manifest.json`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/manifest.json)
    - **[MODIFY]** [`registry/rpgm-pretranslator.json`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/registry/rpgm-pretranslator.json)
    - **[MODIFY]** [`package.json`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/package.json)
    - **[MODIFY]** [`README.md`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/README.md)
  - Update `manifest.json` to `version: "2.0.0"`, `minAppVersion: "3.2.0"`, **omitting deprecated `strategy`**, matching landed [`packages/yume-addons/src/types.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/types.ts#L202-L287):
    ```json
    {
      "manifestVersion": 1,
      "id": "rpgm-pretranslator",
      "version": "2.0.0",
      "minAppVersion": "3.2.0",
      "cleanOnExitDefault": false,
      "pinnedActions": ["actions_tab"],
      "directorySwap": {
        "itemCategoryId": "translations",
        "selectionSettingKey": "activeTranslation",
        "targetCandidates": ["data", "www/data", "bin/data", "bin/www/data"]
      },
      "itemsSchema": [
        {
          "id": "translations",
          "label": "Translations",
          "kind": "directory-pattern",
          "root": "gameDir",
          "patterns": [
            "data.yumeshelf-lang-*",
            "www/data.yumeshelf-lang-*",
            "bin/data.yumeshelf-lang-*",
            "bin/www/data.yumeshelf-lang-*"
          ],
          "descriptorFile": ".yumeshelf-item.json",
          "selectableAs": "activeTranslation"
        },
        {
          "id": "cache",
          "label": "Translation Cache",
          "kind": "path",
          "root": "addonDataDir",
          "paths": ["cache/{{gameHash}}"]
        }
      ],
      "configSchema": [
        {
          "key": "activeTranslation",
          "type": "select",
          "label": "Active Translation",
          "required": false
        }
      ]
    }
    ```
  - Preserve existing `name`, `author`, `repositoryUrl`, `category`, `engineCompatibility`, `variants`, and `credentialsSchema` entries in `manifest.json` (and keep `scripts/build.mjs` `createDeterministicZip` untouched).
  - Update **both** top-level `description` and `actions[0].description` in **both** `manifest.json` and `registry/rpgm-pretranslator.json` to remove stale `"immutable backup"` / `"immutable SHA-256 backups"` wording, and keep `registry/rpgm-pretranslator.json` in schema parity with `manifest.json`.
  - In `manifest.json`:
    - Add `--source-lang` and `{{sourceLang}}` to `actions[0].argsTemplate` and declare `sourceLang` in `actions[0].inputSchema` with `required: false` and **no** `default` so YumeShelf's `interpolateTaskArgs` prunes `--source-lang` + `{{sourceLang}}` when unset.
    - Declare `activeTranslation` in `configSchema` as shown above, intentionally omitting static `options` because `itemsSchema[0].selectableAs === "activeTranslation"`.
  - Document v1 -> v2 upgrade guidance in `README.md`: (a) exact manual restore procedure for users with a legacy v1 backup at `<addonDataDir>/backups/<gameHash>/` — confirm `layout` (`"data"` or `"www/data"`) in `manifest.json` matches the target game directory, copy only regular JSON files under `files/` (no symlinks) back over `<gameDir>/<layout>/` (optionally verifying SHA-256 digests against `manifest.json`), and remove `<addonDataDir>/backups/<gameHash>/` before running v2 `translate`; (b) note that bumping `OPENAI_PROMPT_VERSION` (`v1 -> v2`) leaves older v1 OpenAI cache files orphaned under `cache/<gameHash>/` until cleared in the **Items** tab; and (c) document manual crash-recovery cleanup in case of `SIGKILL` or power loss, explicitly distinguishing `<layout>.tmp-yumeshelf-<rand>` (incomplete staging directory, safe to delete) from `<layout>.tmp-yumeshelf-old-<rand>` (previous valid translation pack — rename back to `<layout>.yumeshelf-lang-<safeTargetLang>` if the target is missing; otherwise safe to delete).

- [x] 3. **Manifest & Contract Tests**:
  - **Files:**
    - **[MODIFY]** [`tests/manifest-contract.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/manifest-contract.test.ts)
  - Update `ManifestDoc` (`lines 39-58`) to make `strategy?: string` optional and add optional `readonly` fields for `cleanOnExitDefault`, `pinnedActions`, `directorySwap`, `itemsSchema`, and `configSchema` (avoiding `as any` casts under `strict: true`), assert `expect(localManifest.strategy).toBeUndefined()`, update `expect(localManifest.minAppVersion).toBe('3.1.0')` (`line 102`) to `'3.2.0'`, update `expect(localManifest.actions.map((a) => a.id))` (`line 128`) from `['translate', 'restore', 'clear-cache']` to `['translate']`, and remove retired `restoreAction`/`clearCacheAction` `argsTemplate` assertions (`lines 144-145` and `lines 190-212`).
  - Verify `manifest.json` conforms to Epic 37's `CapabilityAddonManifest` (`directorySwap`, `itemsSchema`, `actions`, `pinnedActions: ["actions_tab"]`), explicitly pass `sourceLang: 'ja'` and `sourceLang: undefined` in `interpolateTemplate` (`lines 148-188`) to verify `--source-lang` pruning when `undefined` and `parsedFull.sourceLang === 'ja'` when provided, and preserve the `VERIFY_RELEASE_ZIP=1` guard on `lines 224-227` (established in Ticket `01` Step 3) while keeping static registry format checks (`lines 216-222`) and `createDeterministicZip` wire-format tests unconditional on every `pnpm test` run.

## Acceptance Criteria
- [x] `ReadFileBufferFn` is relocated directly into `src/actions.ts` before deleting `src/storage/backup-store.ts`, `cancellableSleep` and `writeFileAtomic` unit tests are relocated into `[NEW] tests/atomic-fs.test.ts` before deleting `tests/backup-store.test.ts`, `restore` and `clear-cache` CLI paths (plus dead `'--scope'` in `VALUE_FLAGS` and stale subcommand hints in `src/cli-args.ts:302,308`) are removed with zero dead exports or orphaned tests, `--addon-data-dir` validation assertions (`tests/cli-actions.test.ts:226-236`) are ported onto `translate`, `tests/cli-e2e.test.ts` sets `shell: false, windowsHide: true` on `runCliSubprocess`, Test #1's non-retired BOM+CRLF, untouched-field, cached-resume, Run 2 pristine/`Map099.json`, and `changed: false` assertions read from promoted sidecar directories (with `dataDir` verified untouched) alongside preserved Tests `#2`, `#3` (`--addon-data-dir` precedence, trimmed of orphaned `gameB`/`clear-cache` setup), `#4`, and `#5`, and `clearCache` in `src/storage/translation-cache.ts` remains exported and tested.
- [x] `manifest.json` omits deprecated `strategy`, preserves `name`/`author`/`repositoryUrl`/`category`/`engineCompatibility`/`variants`/`credentialsSchema`, updates both top-level `description` and `actions[0].description`, declares `minAppVersion: "3.2.0"`, `directorySwap` (all 4 `targetCandidates`), `itemsSchema` (`translations` with non-overlapping `*.yumeshelf-lang-*` patterns and `selectableAs: "activeTranslation"`, and `cache` with `{{gameHash}}`), `configSchema.activeTranslation` (`{ key: "activeTranslation", type: "select", label: "Active Translation", required: false }` without static `options`), `actions: [translate]` with `sourceLang` (`required: false`, no `default`), and `pinnedActions: ["actions_tab"]`, with `registry/rpgm-pretranslator.json` updated in schema/description parity.
- [x] `tests/manifest-contract.test.ts` updates `ManifestDoc` with optional v2 fields, asserts `expect(localManifest.strategy).toBeUndefined()`, `expect(localManifest.minAppVersion).toBe('3.2.0')`, `itemsSchema[0].patterns` (`*.yumeshelf-lang-*`), and optional `sourceLang` (`'ja'` vs `undefined`) `interpolateTemplate` parity, keeps format and `createDeterministicZip` checks unconditional, and preserves the `VERIFY_RELEASE_ZIP=1` gate on lines `224-227` established in Ticket `01`.
- [x] `README.md` documents exact v1 -> v2 manual restore steps for `<addonDataDir>/backups/<gameHash>/`, orphaned v1 OpenAI cache files, and crash-recovery cleanup distinguishing `.tmp-yumeshelf-<rand>` from `.tmp-yumeshelf-old-<rand>`.
- [x] Execute standalone verification command: `pnpm run build && pnpm test && pnpm run typecheck`.

## Verification Command
```bash
pnpm run build && pnpm test && pnpm run typecheck
```
