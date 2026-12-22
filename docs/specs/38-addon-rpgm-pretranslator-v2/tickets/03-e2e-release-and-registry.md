# 03 — Subprocess E2E, Cross-Repo `@yumeshelf/addons` Lifecycle Verification, Release `v2.0.0` & `addon-registry` PR

## Epic
PRD: RPG Maker MV/MZ Pre-Translator v2 (Non-Destructive Managed Translations & Directory Swap)

## Status
planned

## Blocked by
- `01.5` — Expanded Safe `data/*.json` Extraction (`MPP_ChoiceEX`, Plugin Text Commands & Pure-Literal `$gameMessage.add`)
- `02` — Migrate to Capability-Based Manifest (`directorySwap` + `itemsSchema` + `pinnedActions`) & Retire Redundant Backup/Restore/Clear-Cache Actions

## What to Build
> **Scope Guard:** Implement only subprocess E2E tests, external/temp cross-repo YumeShelf `@yumeshelf/addons` verification, GitHub Release `v2.0.0` publishing, and `yumeshelf/addon-registry` manifest updates; do NOT add or modify any files inside `YumeShelf/`.

Verify the `v2.0.0` single-file bundle end-to-end across MV (`www/data`), MZ (`data`), and nested (`bin/www/data`) fixtures together with YumeShelf's `AddonLifecycleEngine` and `ManagedItemsService`, publish `v2.0.0`, and update both registry manifest copies.

- [x] 1. **Subprocess CLI E2E Suite (`v2` Sidecar Workflow & `01.5` Extraction Coverage)**:
  - **Files:**
    - **[MODIFY]** [`tests/cli-e2e.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-e2e.test.ts)
  - Exercise bundled `dist/cli.mjs` on MV (`www/data`), MZ (`data`), and nested (`bin/www/data`) temp fixtures (including `MPP_ChoiceEX` `108/408`, allowlisted `357`/`356` text commands, pure-literal `$gameMessage.add`, and unlisted plugin commands that must stay untouched): translate to `en` and `vi` with optional `--source-lang`, verify generated sidecar directories use `<layout>.yumeshelf-lang-<safeTargetLang>` (e.g., `data.yumeshelf-lang-en`, `data.yumeshelf-lang-vi`), verify original data dirs and `js/plugins.js` stay untouched, verify `.yumeshelf-item.json` descriptors and cached resume progress, verify `stderr` redaction and POSIX exit codes.

- [x] 2. **Cross-Repo `@yumeshelf/addons` Lifecycle & Items Verification Gate**:
  - **Files:**
    - **External/temp verification harness** (executed outside `YumeShelf/` in an ephemeral temp directory importing [`packages/yume-addons`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/index.ts): `parseAddonManifest`, `ManagedItemsService`, `AddonLifecycleEngine`, `ZipExtractor`; zero files added inside `YumeShelf/`).
  - Prove full loop: `parseAddonManifest` (`local` & `registry`) -> `ZipExtractor` -> `ManagedItemsService.listItemsForGameAddon` discovers `en` and `vi` -> `AddonLifecycleEngine.prepareLaunch` swaps `en` active in `O(1)` -> assert active swap's `<layout>.yumeshelf-orig` backup is never surfaced by `ManagedItemsService.listItemsForGameAddon` -> `reconcileOnExit` preserves active swap under `Clean on Exit = OFF` -> **active-swap re-translation**: with `en` active via `directorySwap`, invoke the host pre-task auto-revert (`revertAddonDeployment`), re-run bundled `dist/cli.mjs translate --target-lang en` against pristine source, assert zero `rename` collisions, updated sidecar contents, byte-identical original `data/`, and re-activate `en` via `prepareLaunch` -> switching to `vi` swaps cleanly -> `ManagedItemsService.deleteItem` on active `vi` auto-reverts original data dir and removes `vi`.

- [x] 3. **Release `v2.0.0`, Pin Final ZIP SHA-256 & Update `yumeshelf/addon-registry`**:
  - **Files:**
    - **[MODIFY]** [`registry/rpgm-pretranslator.json`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/registry/rpgm-pretranslator.json)
    - **[MODIFY]** [`addons/rpgm-pretranslator.json`](file:///D:/Projects/YumeShelf-Org/addon-registry/addons/rpgm-pretranslator.json)
  - Execute release sequence in strict order:
    1. Run `pnpm run build` in `addon-rpgm-pretranslator` to generate the final deterministic `dist/rpgm-pretranslator-v2.0.0.zip`.
    2. Update both `addon-rpgm-pretranslator/registry/rpgm-pretranslator.json` and `addon-registry/addons/rpgm-pretranslator.json` in exact schema parity (including the `*.yumeshelf-lang-*` `itemsSchema` patterns) with the final `v2.0.0` `downloadUrl` and deterministic ZIP SHA-256.
    3. Run `VERIFY_RELEASE_ZIP=1 pnpm test && pnpm run typecheck` in `addon-rpgm-pretranslator` to verify live ZIP SHA-256 parity (note: `.github/workflows/release.yml:36-48` also independently verifies `dist/rpgm-pretranslator-v2.0.0.zip` SHA-256 against `registry/rpgm-pretranslator.json` in CI).
    4. Tag and publish GitHub Release `v2.0.0` on `yumeshelf/addon-rpgm-pretranslator` and open/validate the PR updating `addons/rpgm-pretranslator.json` in `yumeshelf/addon-registry`.

## Acceptance Criteria
- [x] Subprocess E2E tests pass for MV (`www/data`), MZ (`data`), and nested (`bin/www/data`) sidecar translation flows (`<layout>.yumeshelf-lang-<safeTargetLang>` for `en` + `vi`, optional `--source-lang`, `01.5` extraction allowlists, and pristine source preservation).
- [x] External/temp cross-repo `@yumeshelf/addons` verification proves `parseAddonManifest`, `ZipExtractor`, `ManagedItemsService` scan (excluding `<layout>.yumeshelf-orig`) / active-delete, active-swap re-translation (pre-task revert -> re-run `translate` -> zero rename collisions -> re-activate), and `AddonLifecycleEngine` `directorySwap` activate/switch/persist/revert end-to-end with zero files added inside `YumeShelf/`.
- [x] Both `addon-rpgm-pretranslator/registry/rpgm-pretranslator.json` and `addon-registry/addons/rpgm-pretranslator.json` are updated in exact schema parity (`*.yumeshelf-lang-*` patterns) with final `v2.0.0` `downloadUrl` and SHA-256, passing `VERIFY_RELEASE_ZIP=1 pnpm test && pnpm run typecheck` and `yumeshelf/addon-registry` CI (`node scripts/build-registry.mjs --check` and `node scripts/verify-hashes.mjs`).

## Verification Command
```bash
pnpm run build && VERIFY_RELEASE_ZIP=1 pnpm test && pnpm run typecheck
```
