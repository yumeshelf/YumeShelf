# 01 — Capability-Based Manifest Schema (`strategy` Optional/Deprecated, `itemsSchema`, `directorySwap`, `pinnedActions`, `cleanOnExitDefault`) & Capability/Policy Helpers

## Epic
PRD: Add-on Managed Items, Capability-Based Manifests, Actions Tab & Persistent Lifecycle

## Status
planned

## Blocked by
- None — can start immediately

## What to Build
> **Scope Guard:** Implement only manifest/config TypeScript contracts, `parseAddonManifest` validation, `resolveEffectiveCleanOnExit`, and `computeGameDirHash` inside `packages/yume-addons/`; preserve all existing `manifestVersion: 1` manifest behavior and do NOT modify `src/main/` or `src/renderer/`.

Extend `@yumeshelf/addons` contracts and ingress parsing to a pure capability-based model (`strategy` becomes optional/deprecated for backward compatibility with installed v1 add-ons) so `manifestVersion: 1` add-ons can freely combine execution capabilities (`launchArgs`, `shim`/`shimTemplates`, `companion`, `directorySwap`, `actions` with `runtime: 'node' | 'native'`), declare author-defined managed `itemsSchema` categories (including `selectableAs` bindings), `pinnedActions` (action IDs + `"actions_tab"`), and `cleanOnExitDefault`, plus export `resolveAddonCapabilities`, `resolvePinnedMenuEntries`, `resolveEffectiveCleanOnExit`, and `computeGameDirHash`.

- [ ] 1a. **Domain Types (Discriminated Unions), Browser-Safe `capabilities.ts`, `SWAP_STATE_CORRUPT` Error Code & `computeGameDirHash`**:
  - **Files:** **[NEW]** [capabilities.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/capabilities.ts), **[MODIFY]** [types.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/types.ts), **[MODIFY]** [errors.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/errors.ts), **[MODIFY]** [path-utils.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/path-utils.ts), **[MODIFY]** [index.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/index.ts)
  - Add `'SWAP_STATE_CORRUPT'` to `AddonErrorCode` in `errors.ts`.
  - Add exported Discriminated Union types in `types.ts` so illegal category/field combinations are unrepresentable at compile time:
    ```ts
    export type AddonCleanOnExitGlobalMode = 'default' | 'always' | 'never';
    export type GameAddonCleanOnExitOverride = 'inherit' | boolean;

    export type AddonItemRoot = 'gameDir' | 'addonDataDir';
    export type AddonItemKind = 'directory-pattern' | 'path' | 'deployed-shims';

    export interface AddonItemCategoryBase {
      readonly id: string;
      readonly label: string;
      readonly description?: string;
    }

    export interface DirectoryPatternItemCategorySpec extends AddonItemCategoryBase {
      readonly kind: 'directory-pattern';
      readonly root: AddonItemRoot;
      readonly patterns: readonly string[];
      readonly descriptorFile?: string;
      readonly selectableAs?: string;
    }

    export interface PathItemCategorySpec extends AddonItemCategoryBase {
      readonly kind: 'path';
      readonly root: AddonItemRoot;
      readonly paths: readonly string[];
    }

    export interface DeployedShimsItemCategorySpec extends AddonItemCategoryBase {
      readonly kind: 'deployed-shims';
      readonly root: 'gameDir';
    }

    export type AddonItemCategorySpec =
      | DirectoryPatternItemCategorySpec
      | PathItemCategorySpec
      | DeployedShimsItemCategorySpec;

    export interface DirectorySwapSpec {
      readonly itemCategoryId: string;
      readonly selectionSettingKey: string;
      readonly targetCandidates: readonly string[];
      readonly backupSuffix?: string;
    }
    export type PinnedActionToken = 'actions_tab' | (string & {});

    export interface AddonCapabilities {
      readonly hasLaunchBehavior: boolean;
      readonly hasCompanion: boolean;
      readonly hasActions: boolean;
      readonly hasItems: boolean;
      readonly hasFileDeployment: boolean;
    }

    export type PinnedMenuEntry =
      | { readonly kind: 'toggle' }
      | { readonly kind: 'action'; readonly action: AddonActionSpec }
      | { readonly kind: 'open-actions-tab' };
    ```
  - Keep asset-level fields (`shimRoot?`, `shimFiles?`, `shimTemplates?`, `entryPoint?`, `companionArgs?`, `runtime?: AddonTaskRuntime`) on `AddonVariantAsset` (matching `manifest-parser.ts:1080-1142` normalization of top-level local asset fields into `variants[0]`). Lift optional shared capability fields (`cleanOnExitDefault?: boolean`, `itemsSchema?: readonly AddonItemCategorySpec[]`, `directorySwap?: DirectorySwapSpec`, `pinnedActions?: readonly PinnedActionToken[]`, `launchArgs?: readonly string[]`, `launchEnv?: Readonly<Record<string, string>>`, `actions?: readonly AddonActionSpec[]`, and `variants?: readonly AddonVariantAsset[]`) onto `AddonManifestBase` (`types.ts:194-241`). Export `CapabilityAddonManifest = AddonManifestBase & { readonly strategy?: undefined; }` (strategy-free, re-exported via `src/index.ts` so `manifest.strategy` remains discriminated across union checks) alongside `@deprecated` legacy union member `TaskAddonManifest` (`strategy: 'task'` keeping `readonly actions: readonly AddonActionSpec[]` non-optional!) inside `AddonManifest` so existing consumers (`session-coordinator.ts:552-560`, `manifest-parser.test.ts:302-310`, `GameCardAddonsSubmenu.tsx:125-127`, `AddonsGameTab.tsx:341-342`) continue to typecheck with zero edits to `src/main/` or `src/renderer/` during Tickets `01`–`04`. Preserve `ShimVariantAsset`, `CompanionVariantAsset`, `CompositeVariantAsset`, and `TaskVariantAsset` as `@deprecated` aliases.
  - Extend `GameAddonConfig` with optional `cleanOnExit?: GameAddonCleanOnExitOverride`.
  - Export `computeGameDirHash(gameDir: string, targetPlatform: NodeJS.Platform = process.platform): string` in `path-utils.ts` implementing the exact normalization pipeline from `addon-rpgm-pretranslator/src/utils/path-safety.ts:88-115` (`platform === 'win32' ? path.win32 : path.posix`, separator normalization, `pathImpl.resolve`, strip trailing separators while `stripped.length > root.length`, `.normalize('NFC')`, `.toLowerCase()` when `targetPlatform === 'win32' || targetPlatform === 'darwin'`, then lowercase SHA-256 hex of UTF-8 bytes) — do NOT wrap the existing `normalizeGameDirPath()` as-is.
  - Keep `capabilities.ts` as a pure, zero-Node-import module (using strictly `import type` from `./types.js` and zero `node:*` imports so Vite can bundle it for `src/renderer/` without triggering `browser-external` shims); Step `1b` wires its subpath export/aliases and Step `2` implements the four helper bodies (`resolveEffectiveCleanOnExit`, `isCompanionVariantEligible`, `resolveAddonCapabilities`, `resolvePinnedMenuEntries`).
  - Re-export all new types (including `type CapabilityAddonManifest`) and public helpers via explicit named exports in `packages/yume-addons/src/index.ts` (never `export *` for new modules).

- [ ] 1b. **Subpath Export & Bundler/TS Alias Wiring ($S$)**:
  - **Files:** **[MODIFY]** [package.json](file:///d:/Projects/YumeShelf/packages/yume-addons/package.json), **[MODIFY]** [tsup.config.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/tsup.config.ts), **[MODIFY]** [tsconfig.json](file:///d:/Projects/YumeShelf/tsconfig.json), **[MODIFY]** [tsconfig.main.json](file:///d:/Projects/YumeShelf/tsconfig.main.json), **[MODIFY]** [vite.config.ts](file:///d:/Projects/YumeShelf/vite.config.ts), **[MODIFY]** [vitest.config.ts](file:///d:/Projects/YumeShelf/vitest.config.ts)
  - Confirm `./capabilities` export (`types`, `import`, `require`, `default`) in `packages/yume-addons/package.json`, `capabilities: 'src/capabilities.ts'` in the existing `defineConfig` entry of `packages/yume-addons/tsup.config.ts`, `@yumeshelf/addons/capabilities` placed **before** `@yumeshelf/addons` in all 4 alias maps (`tsconfig.json:25`, `tsconfig.main.json:18`, `vite.config.ts:50`, `vitest.config.ts:45`), and `/packages/yume-addons/src/capabilities.ts` allowlisted in `ban-engine-runtime-in-renderer` (`vite.config.ts:24-32`). Run `pnpm --filter @yumeshelf/addons build` before `npm run compile:main` so `dist/capabilities.d.ts` exists.

- [ ] 2. **Dedicated `items-manifest-parser.ts`, Capability Helpers, Thin `manifest-parser.ts` Delegation & `task-parser.ts` Compatibility**:
  - **Files:** **[NEW]** [items-manifest-parser.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/items-manifest-parser.ts), **[MODIFY]** [capabilities.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/capabilities.ts), **[MODIFY]** [path-utils.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/path-utils.ts), **[MODIFY]** [manifest-parser.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/manifest-parser.ts), **[MODIFY]** [task-parser.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/src/task-parser.ts)
  - Isolate all new manifest-item, directory-swap, pinned-actions, and clean-on-exit parsing logic in `[NEW]` `items-manifest-parser.ts` (avoiding further accretion into `manifest-parser.ts`), exporting `parseCleanOnExitDefault`, `parseItemsSchema`, `parseDirectorySwap`, and `parsePinnedActions` (and re-exporting `resolveEffectiveCleanOnExit`, `isCompanionVariantEligible`, `resolveAddonCapabilities`, `resolvePinnedMenuEntries` from `./capabilities.js`).
  - Implement `isCompanionVariantEligible(manifest, variant)` and `resolveAddonCapabilities(manifest)` in `capabilities.ts` with zero `manifest.strategy` branching:
    - `isCompanionVariantEligible(manifest, variant)`: returns `Boolean((manifest.externalExecutable !== undefined || Boolean(variant?.entryPoint)) && (!hasActions || variant?.companionArgs !== undefined))` where `hasActions = Boolean(manifest.actions && manifest.actions.length > 0)` (so actions-only add-ons with `entryPoint` or `externalExecutable` and no `companionArgs` are never auto-spawned as background companions, legacy v1 `companion`/`composite` manifests without `actions` remain eligible, and strategy-free hybrids declaring `actions` + `companionArgs` remain eligible).
    - `hasCompanion`: `manifest.variants && manifest.variants.length > 0 ? manifest.variants.some((v) => isCompanionVariantEligible(manifest, v)) : isCompanionVariantEligible(manifest, undefined)`.
    - `hasLaunchBehavior`: `true` iff the manifest (or any declared variant) provides at least one launch-time capability: `Boolean(manifest.launchArgs?.length) || (manifest.launchEnv !== undefined && Object.keys(manifest.launchEnv).length > 0) || hasCompanion || hasFileDeployment` (matching `manifest-parser.ts:1259-1261` non-empty `launchEnv` semantics).
    - `hasActions`: `Boolean(manifest.actions && manifest.actions.length > 0)`.
    - `hasItems`: `Boolean(manifest.itemsSchema && manifest.itemsSchema.length > 0)`.
    - `hasFileDeployment`: `Boolean(manifest.directorySwap || manifest.variants?.some((v) => (v.shimFiles?.length ?? 0) > 0 || (v.shimTemplates?.length ?? 0) > 0))`.
  - Implement `resolvePinnedMenuEntries(manifest)` with zero `manifest.strategy` branching:
    1. If `hasLaunchBehavior` -> push `{ kind: 'toggle' }`.
    2. For each token in `manifest.pinnedActions ?? []` -> push `{ kind: 'open-actions-tab' }` for `'actions_tab'`, else `{ kind: 'action', action }` for the matching `action.id`.
    3. **Anti-ghost-pin invariant:** If the resulting list is empty (i.e. `!hasLaunchBehavior` and `pinnedActions` omitted/empty) -> push `{ kind: 'open-actions-tab' }`.
  - Parse optional `pinnedActions` via `parsePinnedActions`:
    - Only allowed when `actions` is present (reject with `MANIFEST_INVALID` if `pinnedActions` is declared without `actions`).
    - Must be an array of non-empty strings with **no hardcoded length cap** (maintainers review PR manifests).
    - Reject duplicate tokens; every token MUST equal `'actions_tab'` or match a declared `action.id` in `manifest.actions`.
    - Reserve `'actions_tab'` explicitly in `parseTaskActions` (defense-in-depth on top of `ACTION_ID_PATTERN` at `manifest-parser.ts:29`, which already disallows `_`) so any future pattern change cannot allow `action.id === 'actions_tab'`.
  - Parse optional `cleanOnExitDefault` (must be boolean if present).
  - Parse optional `itemsSchema` (non-empty array up to `MAX_ITEM_CATEGORIES = 16`):
    - Reject duplicate `id`, enforce `id` `/^[a-z0-9][a-z0-9-]{0,63}$/`, non-empty trimmed `label` (author-defined, free-form), optional non-empty `description`.
    - Validate `root` (`'gameDir' | 'addonDataDir'`) and `kind` (`'directory-pattern' | 'path' | 'deployed-shims'`), returning the strictly narrowed Discriminated Union variant.
    - Validate every `/`-delimited segment across `directory-pattern`, `path`, and `directorySwap.targetCandidates` to reject backslashes (`\`), colons (`:`), NUL bytes (`\0`), control chars, leading `/`, empty segments, `.` / `..`, trailing dots/spaces, and Windows reserved device stems (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`).
    - Export a shared pure predicate `isReservedHostArtifact(relPath, options?: { backupSuffix?: string; descriptorFile?: string; allowDefaultDescriptorFile?: boolean })` in `path-utils.ts` (NFC case-folded POSIX matching, zero external deps, default `allowDefaultDescriptorFile: false`): rejects exact `.yumeshelf-session.json`, prefix `.yumeshelf-session.json.corrupt.`, exact `.yumeshelf-item.json` (unless `allowDefaultDescriptorFile === true`, plus optional category-scoped `descriptorFile` basename), any segment ending with `.yumeshelf-bak`, and any segment ending with `backupSuffix` (default `.yumeshelf-orig`).
    - For `kind === 'directory-pattern'`: require non-empty `patterns[]` (max 16); forbid `paths`; each pattern must be a safe relative POSIX path with at most one `*` wildcard restricted to a non-empty prefix `P` in the final path segment (e.g. `data.item-*`, `www/data.item-*`; reject bare `*` or `**`). Under `root === 'gameDir'`, apply exact NFC case-folded parse-time rejection: (a) reject if `isReservedHostArtifact(P, { backupSuffix: parsedBackupSuffix, descriptorFile })` is already `true`; (b) at root (`parentDir === ''`) only, reject if `P` overlaps the quarantine prefix `Q = '.yumeshelf-session.json.corrupt.'` (`P.startsWith(Q) || Q.startsWith(P)`); and (c) as a step-5 cross-field validation pass across **all** directories, normalize `parentDir` (`''` for root, POSIX without leading/trailing slash otherwise), apply POSIX + NFC case-folding to `parentDir`, `P`, and every statically known root reserved filename (`.yumeshelf-session.json`, `.yumeshelf-item.json`, category `descriptorFile` — excluding a runtime item directory's own child descriptor) plus declared `shimFiles`, `shimTemplates[].target`, `${shimTarget}.yumeshelf-bak`, `directorySwap.targetCandidates`, and `${candidate}${parsedBackupSuffix}` path `T`; split into `parentSegs = parentDir === '' ? [] : parentDir.split('/')` and `tSegs`, and reject if `tSegs.length > parentSegs.length && parentSegs.every((s, i) => tSegs[i] === s) && tSegs[parentSegs.length].startsWith(P)` (preventing recursive `fs.rm(..., { recursive: true })` on a matched item directory from deleting any same-directory or descendant shim, backup, or swap target, while valid patterns like `data.item-*` remain allowed and runtime scan/delete skips any contrived `*.yumeshelf-bak` entry via `isReservedHostArtifact`).
    - For `kind === 'path'`: require non-empty `paths[]` (max 16); forbid `patterns`, `descriptorFile`, `selectableAs`; each path must be a safe relative path (allowing `{{gameHash}}` placeholder). Reject `kind === 'path'` entries under `root === 'gameDir'` where `isReservedHostArtifact(p, { backupSuffix: parsedBackupSuffix })` is `true` OR that have **bidirectional, boundary-aware ancestor/descendant containment** (`a === b || a.startsWith(b + '/') || b.startsWith(a + '/')` using NFC case-folded POSIX paths, matching Ticket 02's `normalizeCollisionKey` rule) with any declared `shimFiles`, `shimTemplates[].target`, `${shimTarget}.yumeshelf-bak`, `directorySwap.targetCandidates`, or `${candidate}${parsedBackupSuffix}` path.
    - For `kind === 'deployed-shims'`: require `root === 'gameDir'`; forbid `patterns`, `paths`, `descriptorFile`, `selectableAs`.
    - For `descriptorFile`: enforce full 1-segment safe filename rules (reject `/`, `\`, `:`, `.`, `..`, NUL, control chars, trailing dots/spaces, Windows reserved device stems `CON`/`PRN`/`AUX`/`NUL`/`COM1`-`COM9`/`LPT1`-`LPT9`) AND reject whenever `isReservedHostArtifact(descriptorFile, { backupSuffix: parsedBackupSuffix, allowDefaultDescriptorFile: true })` is `true` (explicitly allowing `.yumeshelf-item.json` while rejecting `.yumeshelf-session.json`, `.yumeshelf-session.json.corrupt.*`, `*.yumeshelf-bak`, and `*${parsedBackupSuffix}`).
    - For `selectableAs`: must reference an existing `configSchema` entry of `type === 'select'` (and allow `configSchema` `select` entries backed by a `selectableAs` item category to omit static `options`!). Reject duplicate `selectableAs` bindings targeting the same `configSchema` key.
  - Refactor `manifest-parser.ts` to pure capability-based validation with deterministic 5-step cross-field ordering and hardened ingress guards:
    - **Hardened prototype & symbol guards (`manifest-parser.ts:227-252`):** Update `assertNoPrototypePollution` to reject `Object.getOwnPropertySymbols(value).length > 0` **before** the `Array.isArray(value)` early return and inspect `Object.getOwnPropertyNames(value)` for forbidden keys (`__proto__`, `constructor`, `prototype`); update `assertPlainObject` to verify `Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null` (matching `sent-requests-store.ts:56-62`).
    - **Explicit 5-step parse order:** (1) guard `obj.directorySwap` is `undefined` or a plain object (rejecting `null`/arrays/primitives cleanly as `MANIFEST_INVALID`) and pre-extract/validate `parsedBackupSuffix` from `obj.directorySwap?.backupSuffix` (default `'.yumeshelf-orig'`); (2) call `parseItemsSchema(obj.itemsSchema, { backupSuffix: parsedBackupSuffix })` (validating `descriptorFile` with `allowDefaultDescriptorFile: true` and collecting the validated `selectableAs` key set); (3) call `parseConfigSchema(obj.configSchema, selectableAsKeys)` so unbound `type === 'select'` fields require non-empty `options`, while `selectableAs`-bound `select` fields may omit `options`, AND immediately after parsing `configSchema` (unconditionally, even when `obj.configSchema` is `undefined` or `obj.directorySwap` is omitted) assert that every key in `selectableAsKeys` exists in the parsed `configSchema` with `type === 'select'`, throwing `MANIFEST_INVALID` otherwise; (4) run full `parseDirectorySwap` cross-field validation against `itemsSchema` + `configSchema`; and (5) execute the cross-field `directory-pattern` descendant overlap pass (clause (c) above) after `normalizedVariants`, `itemsSchema`, and `directorySwap` are all parsed.
    - **Capability-preserving return builder (`manifest-parser.ts:1158-1282`):** Collapse the per-strategy return branches into a single capability-preserving return builder so legacy manifests that still carry `strategy` (e.g., `strategy: 'shim'` with `actions`, `itemsSchema`, `directorySwap`, `pinnedActions`, `cleanOnExitDefault`, `launchArgs`, or `launchEnv`) retain **all** validated capability fields instead of silently dropping cross-strategy fields.
    - Accept `strategy` as an optional deprecated field (if present, verify it is a known legacy strategy string; do NOT reject manifests omitting `strategy`).
    - Require at least one execution capability across the manifest/variants (`launchArgs?.length > 0`, non-empty `launchEnv` with `Object.keys(launchEnv).length > 0`, `shimFiles`, `shimTemplates`, `entryPoint`, `externalExecutable`, `actions`, or `directorySwap`).
    - Validate `actions` via `parseTaskActions` and enforce `runtime: 'node'` `.mjs`/`.cjs`/`.js` `entryPoint` checks (or native `.bat`/`.cmd` bans) whenever `actions` is declared regardless of `strategy`.
    - Validate `directorySwap` via `parseDirectorySwap`: verify `itemCategoryId` matches a `DirectoryPatternItemCategorySpec` with `root === 'gameDir'`, verify `selectionSettingKey` matches that category's `selectableAs` key (and a `configSchema` `select` field), validate non-empty `targetCandidates` (safe relative directory names, no `..`, no wildcards, no `.`; reject any candidate where `isReservedHostArtifact(candidate, { backupSuffix: parsedBackupSuffix })` is `true`, overlaps with any declared `shimFiles`/`shimTemplates[].target`, and pairwise duplicate or ancestor/descendant `targetCandidates` using `.normalize('NFC').toLowerCase()`), and validate optional `backupSuffix` (`/^\.[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/`, default `'.yumeshelf-orig'`).
    - Enforce local cross-field invariants (`shimTemplates` requires `shimFiles` or `shim` capability; `pinnedActions` requires `actions`).
  - Ensure `interpolateTaskArgs` in `task-parser.ts` continues to interpolate `configSchema` values (including dynamic `selectableAs` settings) and `builtIns` cleanly without rejecting empty static `options` on dynamic `select` fields.

- [ ] 3. **Unit & Contract Tests**:
  - **Files:** **[MODIFY]** [manifest-parser.test.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/tests/manifest-parser.test.ts), **[MODIFY]** [exports-smoke.test.ts](file:///d:/Projects/YumeShelf/packages/yume-addons/tests/exports-smoke.test.ts)
  - Reconcile existing brownfield assertions in `packages/yume-addons/tests/manifest-parser.test.ts:1129-1164` (`INTENTIONALLY_CHANGED` under Epic 37): allow `runtime: 'node' | 'native'` on non-`task` manifests when `actions` is declared, and reject `runtime` only when no `actions` capability exists.
  - Extend the compile-time type-contract block in `manifest-parser.test.ts:229-253` (`tsc --noEmit -p tsconfig.test.json`) with `@ts-expect-error` assertions verifying: `DirectoryPatternItemCategorySpec` rejects `paths`, `PathItemCategorySpec` rejects `patterns`/`descriptorFile`/`selectableAs`, `DeployedShimsItemCategorySpec` rejects `root: 'addonDataDir'`/`patterns`/`paths`/`descriptorFile`/`selectableAs`, `CapabilityAddonManifest` enforces `readonly` immutability, and `TaskAddonManifest` keeps `actions` non-optional.
  - Cover strategy-free capability manifests AND legacy `strategy`-bearing v1 manifests (zero regressions), hardened `assertNoPrototypePollution`/`assertPlainObject` rejections (non-plain prototypes, symbol keys on objects and arrays, non-enumerable `__proto__`/`constructor`/`prototype`), malformed non-object `directorySwap` rejection, all valid/invalid `itemsSchema` kinds (including `isReservedHostArtifact` rejecting `.yumeshelf-session.json`, `.yumeshelf-session.json.corrupt.*`, `.yumeshelf-item.json` by default, `*.yumeshelf-bak`, `data.yumeshelf-*` vs `.yumeshelf-orig`, `winhttp.dll.yumeshelf-*` vs `${shimTarget}.yumeshelf-bak` while accepting `data.item-*`, `\`, `:`, cross-directory `directory-pattern` descendant overlap such as `mods-*` vs `mods-core/winhttp.dll` and `targetCandidates` overlaps with `shimFiles`/`shimTemplates[].target`, pairwise duplicate/ancestor `targetCandidates`, and hardened 1-segment `descriptorFile` validation accepting `.yumeshelf-item.json` while rejecting `.yumeshelf-session.json.corrupt.*`, `*.yumeshelf-bak`, and `*${backupSuffix}`), `selectableAs` <-> `configSchema` (including rejecting dangling/missing or non-`select` `selectableAs` keys when `configSchema` or `directorySwap` is omitted), `actions` + `runtime: 'node'` + `directorySwap`, `pinnedActions`, `isCompanionVariantEligible` + `resolveAddonCapabilities` (including `hasCompanion`, `hasFileDeployment`, action-only CLI with `entryPoint` or `externalExecutable` and no `companionArgs` -> `hasCompanion === false`, hybrid `actions` + `companionArgs` -> `hasCompanion === true`, empty `launchEnv: {}` without `launchArgs` -> `hasLaunchBehavior === false`, `launchArgs: ['--flag']` + `launchEnv: {}` -> `hasLaunchBehavior === true`) + `resolvePinnedMenuEntries` (anti-ghost-pin fallback), `cleanOnExitDefault`, all 12 truth-table combinations of `resolveEffectiveCleanOnExit`, and `computeGameDirHash` across `win32`/`darwin`/`linux`.
  - Verify ESM/CJS exports in `exports-smoke.test.ts` (`typeof === 'function'`) for `computeGameDirHash`, `resolveEffectiveCleanOnExit`, `isCompanionVariantEligible`, `resolveAddonCapabilities`, `resolvePinnedMenuEntries`, plus the `./capabilities` subpath export.

## Acceptance Criteria
- [ ] `parseAddonManifest` accepts strategy-free capability manifests combining any of `launchArgs`/`shim`/`companion`/`directorySwap`/`actions`/`itemsSchema`/`pinnedActions`/`cleanOnExitDefault` AND remains 100% backward-compatible with legacy v1 manifests carrying `strategy`, while rejecting manifests with zero execution capabilities, traversal paths, bare `*`/`**` patterns, dangling `selectableAs`/`itemCategoryId`/`pinnedActions` references, reserved `action.id === 'actions_tab'`, duplicate IDs, and invalid `backupSuffix` values with `MANIFEST_INVALID`.
- [ ] `resolveAddonCapabilities` and `resolvePinnedMenuEntries` derive UI/pin behavior purely from capabilities (zero `strategy` branching) and uphold the anti-ghost-pin invariant (`[{ kind: 'open-actions-tab' }]` when `!hasLaunchBehavior` and `pinnedActions` is empty/omitted).
- [ ] `configSchema` `select` fields bound by `itemsSchema[].selectableAs` parse cleanly with omitted static `options`, while unbound `select` fields continue requiring non-empty `options`.
- [ ] `resolveEffectiveCleanOnExit` passes exhaustive truth-table unit tests across `perGameOverride` (`undefined`, `'inherit'`, `true`, `false`), `globalMode` (`undefined`, `'default'`, `'always'`, `'never'`), and `manifestDefault` (`undefined`, `false`, `true`).
- [ ] Execute automated verification command: `npm run test:addons && pnpm --filter @yumeshelf/addons run typecheck`.

## Verification Command
```bash
npm run test:addons && pnpm --filter @yumeshelf/addons run typecheck
```
