# PRD: XUnity.AutoTranslator Wrapper v2 (Managed Items & Persistent Shim Integration)

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `REVIEWED`
- **Reviewed-At-Commit:** `a539934`
- **Upstream Prerequisite:** `docs/specs/37-addon-managed-items-and-persistent-lifecycle` *(Implemented: YumeShelf `4cc88a5`, addon-registry `cf5e147`)*

## Problem Statement
`yumeshelf/addon-xunity-autotranslator` (`v1.0.2`, `strategy: "shim"`) currently deploys 50+ BepInEx / XUnity.AutoTranslator files on every Unity game launch and removes them on exit, while leaving generated translation caches (`BepInEx/Translation/`) and runtime logs/cache (`BepInEx/LogOutput.log`, `BepInEx/cache`) invisible to YumeShelf's UI. In addition, its release workflow ([release.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/release.yml#L42)) hard-checks `m.strategy !== 'shim'`. With Epic 37's persistent desired-state deployment (`Clean on Exit = OFF` by default) and author-defined `itemsSchema` categories landed in `@yumeshelf/addons`, `xunity-autotranslator` needs to migrate to a strategy-free capability manifest so users can inspect and delete cached translations, logs/cache, and deployed BepInEx shim files directly from YumeShelf's **Items** tab without manually browsing the game folder or launching/exiting the game.

## Solution
Upgrade `yumeshelf/addon-xunity-autotranslator` to `v2.0.0` (`minAppVersion: "3.2.0"`) adopting Epic 37's strategy-free `CapabilityAddonManifest` and Managed Items contract:
1. **Strategy-Free Capability Manifest & Author-Defined `itemsSchema`:** Update [build-bundle.mjs](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/scripts/build-bundle.mjs) (and regenerated [manifest.json](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/manifest.json)) to omit deprecated `strategy`, bump `version` to `2.0.0` in [upstream-versions.json](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/upstream-versions.json), declare `minAppVersion: "3.2.0"` and `cleanOnExitDefault: false`, and expose three non-overlapping `itemsSchema` categories: `translations` (`BepInEx/Translation`), `logs-and-cache` (`BepInEx/LogOutput.log`, `BepInEx/cache`), and `deployed-shims`.
2. **Shared Manifest Verification & CI Workflow Hardening (`release.yml` + `sync-upstream.yml` + `build-bundle.mjs`):** Add zero-dependency [verify-manifest.mjs](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/scripts/verify-manifest.mjs) enforcing strategy-free capability fields, `version` parity, exact official `downloadUrl` equality, lowercase 64-hex `variant.sha256` format, exact `itemsSchema` path allowlists, zero NFC/case-folded overlap with `shimFiles`/`shimTemplates` (and their `.yumeshelf-bak` backups), and `--require-dist` fail-closed verification of byte-equality with `dist/xunity-autotranslator.json` plus `dist/SHA256SUMS.txt` digest parity. Invoke `node scripts/verify-manifest.mjs --require-dist` (after `cd ..` from repo root) in both [release.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/release.yml#L33-L46) and [sync-upstream.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/sync-upstream.yml#L63-L70), while validating `addonVersion` and upstream tags in both `build-bundle.mjs` and `sync-upstream.yml` (tightened 4-segment `TAG_RE` rejecting `..` and leading/trailing `.` or `-`, plus stable `current.addonVersion` guard) and passing `VERSION` via `env:` instead of inline `${{ ... }}` shell interpolation.
3. **Cross-Repo Lifecycle & Items Verification, Release & Registry Update:** Extend [xunity-shim-parity.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/xunity-shim-parity.test.ts) to cover persistent deploy, `0ms` repeat launch, `AutoTranslatorConfig.ini` config-change reconciliation, and independent `ManagedItemsService` deletion while preserving legacy `strategy: "shim"` crash-recovery parity. Publish `v2.0.0` and update [xunity-autotranslator.json](file:///D:/Projects/YumeShelf-Org/addon-registry/addons/xunity-autotranslator.json).

## User Stories
1. As a player using XUnity.AutoTranslator on Unity games, I want BepInEx and XUnity to stay deployed between sessions (zero 50-file copy/delete overhead per launch) while still being able to inspect the disk size of `BepInEx/Translation`, runtime logs/cache, or deployed shim files and delete them independently in the **Items** tab.

## Implementation Decisions
- **Landed Epic 37 Manifest Contract ([types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/types.ts#L202-L287), [items-manifest-parser.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/items-manifest-parser.ts#L304-L513), [manifest-parser.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/manifest-parser.ts#L1058-L1354)):**
  - Omit `strategy` (`CapabilityAddonManifest`). `resolveAddonCapabilities` ([capabilities.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/capabilities.ts#L54-L81)) derives `hasFileDeployment: true`, `hasLaunchBehavior: true`, and `hasItems: true` directly from `variants[].shimFiles`, `variants[].shimTemplates`, and `itemsSchema`.
  - Set `minAppVersion: "3.2.0"` and `cleanOnExitDefault: false`.
  - Pin version to `2.0.0` in `upstream-versions.json` (dropping `strategy` and requiring `minAppVersion: "3.2.0"` is breaking for YumeShelf `< 3.2.0`).
  - Preserve all four existing variants (`mono-x64`, `mono-x86`, `il2cpp-x64`, `il2cpp-x86`), `shimFiles`, `shimTemplates` (`AutoTranslatorConfig.ini.template`), and `configSchema` (`endpoint`, `targetLanguage`, `fromLanguage`) verbatim.
- **Disjoint `itemsSchema` Declaration:**
  ```json
  "itemsSchema": [
    {
      "id": "translations",
      "label": "Cached Translations",
      "description": "Auto-generated and manually edited XUnity translation dictionaries.",
      "kind": "path",
      "root": "gameDir",
      "paths": ["BepInEx/Translation"]
    },
    {
      "id": "logs-and-cache",
      "label": "Logs & Cache",
      "description": "BepInEx runtime log output and disk cache.",
      "kind": "path",
      "root": "gameDir",
      "paths": ["BepInEx/LogOutput.log", "BepInEx/cache"]
    },
    {
      "id": "deployed-shims",
      "label": "Deployed BepInEx Files",
      "description": "BepInEx and XUnity.AutoTranslator shim files deployed into the game directory.",
      "kind": "deployed-shims",
      "root": "gameDir"
    }
  ]
  ```
  - Verified disjoint from all `shimFiles` / `shimTemplates` targets (`BepInEx/config/*`, `BepInEx/core/*`, `BepInEx/plugins/*`, root files).
  - `kind: "deployed-shims"` MUST NOT specify `patterns`, `paths`, `descriptorFile`, or `selectableAs` (rejected by `parseItemsSchema`).
  - `ManagedItemsService.scanCategoryItems` ([managed-items.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/managed-items.ts#L912-L920)) skips missing `kind: "path"` entries on `ENOENT`/`ENOTDIR`, so optional runtime logs/cache are safe when absent.
- **Automated Upstream Sync & Build-Input Validation:** [sync-upstream.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/sync-upstream.yml) calls `node scripts/build-bundle.mjs` and copies `dist/xunity-autotranslator.json` to `yumeshelf/addon-registry/addons/xunity-autotranslator.json`. Both `build-bundle.mjs` and `sync-upstream.yml` validate upstream tags against `/^v[0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/`, `build-bundle.mjs` validates `addonVersion` against `/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/` before constructing URLs or archive paths, `sync-upstream.yml` guards `current.addonVersion` against `/^[0-9]+\.[0-9]+\.[0-9]+$/` before incrementing the patch version, runs `node scripts/verify-manifest.mjs --require-dist` (after `cd ..` from repo root) before pushing tags/creating releases/opening auto-merged registry PRs, and passes `VERSION` via `env:` across its shell steps.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing Unity Mono/IL2CPP (`x86`/`x64`) variants, `shimFiles`, `doorstop_config.*.ini`, `AutoTranslatorConfig.ini.template`, and `configSchema` fields default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**: Manifest migrates from `strategy: "shim"` (`v1.0.2`) to Epic 37's strategy-free `CapabilityAddonManifest` (`v2.0.0`, omitting `strategy`), adding `minAppVersion: "3.2.0"`, `cleanOnExitDefault: false`, and `itemsSchema` categories (`translations`, `logs-and-cache`, `deployed-shims`).
- **`INTENTIONALLY_CHANGED`**: `scripts/verify-manifest.mjs` is added as a shared validator (`--require-dist` in CI) for both `release.yml` (replacing `m.strategy !== 'shim'`) and `sync-upstream.yml` (adding manifest validation, tightened 4-segment upstream tag allowlist regex, `current.addonVersion` guard, and `env:` version passing before automated release/registry PR creation), paired with ingress version/tag validation in `scripts/build-bundle.mjs`.

## Testing Decisions
- Verify generated `manifest.json` passes `@yumeshelf/addons` `parseAddonManifest` (both default/`local` and `{ source: 'registry' }`) with zero validation errors, that `scripts/verify-manifest.mjs --require-dist` passes on valid output and rejects wrong `version`, legacy `strategy: 'shim'`, wrong `minAppVersion`, `cleanOnExitDefault: true`, missing `deployed-shims`, forbidden fields on `deployed-shims`, mutated or normalization-overlapping `kind: 'path'` entries (case, backslash, dot segment, NFD), spoofed `downloadUrl` host/owner, invalid `sha256`, and missing/mismatched `dist/` artifacts, that `build-bundle.mjs --version` rejects malformed versions offline before network download, and that `.github/workflows/release.yml` and `.github/workflows/sync-upstream.yml` (read directly from disk) wire `verify-manifest.mjs --require-dist`, `env:` version passing, and the tightened `TAG_RE`.
- Extend [xunity-shim-parity.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/xunity-shim-parity.test.ts) (keeping existing legacy `strategy: "shim"` crash-recovery coverage) to verify persistent deploy -> `0ms` repeat launch -> `AutoTranslatorConfig.ini` config-change reconciliation -> `ManagedItemsService` listing & independent deletion of `BepInEx/Translation`, `logs-and-cache`, and `deployed-shims`.
- Verify `yumeshelf/addon-registry` CI checks (`node scripts/build-registry.mjs --check`, `node --test scripts/verify-hashes.test.mjs`, and live `node scripts/verify-hashes.mjs --files addons/xunity-autotranslator.json`).

## Out of Scope
- Upgrading upstream BepInEx or XUnity.AutoTranslator binary payloads (`upstream-versions.json` keeps existing tags).
- Changes to YumeShelf core platform (`packages/yume-addons/src/**`) or `addon-registry` validator scripts (owned by Epic 37).
- Adding `output_log.txt` (generated by `redirect_output_log=true` in `doorstop_config.*.ini`) unless explicitly requested.

## Tickets
- `01` — Update `xunity-autotranslator` Manifest Generator, CI Verification & README (`tickets/01-manifest-items-and-clean-default.md`) — *Blocked by: None*
- `02.1` — Cross-Repo `@yumeshelf/addons` Lifecycle & Items Parity Tests (`tickets/02.1-xunity-v2-parity-tests.md`) — *Blocked by: `01`*
- `02.2` — Publish `v2.0.0` Release & Open `addon-registry` PR (`tickets/02.2-release-v2-and-registry-pr.md`) — *Blocked by: `02.1`*

**Critical Path:** `01 -> 02.1 -> 02.2`
