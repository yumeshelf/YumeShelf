# PRD: Renderer State Cleanup, Client Storage Consolidation, and Focused UI Decomposition

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `REVIEWED`
- **Reviewed-At-Commit:** `d62f4f080136af8569cad12c29f5dc3f29997ab8`

## Intent
Keep the YumeShelf React 19 renderer (`src/renderer/**`, `src/save-editor.tsx`) responsive on large libraries and saves, free of dead/duplicated client logic, cleanly decoupled from Electron globals where leaves lack injection seams, and maintainable at its real orchestration bottlenecks, without altering existing user-facing behavior or visual design.

## Hard Constraints
- **`BROWNFIELD` Default Preserve:** All existing observable behavior, persisted user preferences, keyboard navigation, scroll-spy focus recovery, FLIP animations, and initial intended UXUI remain preserved unless listed under `## Intentional Deltas`.
- **Renderer Bundle Boundary:** `vite.config.ts` (`ban-engine-runtime-in-renderer`) MUST remain intact. Renderer code MUST NOT add runtime imports from `@yumeshelf/addons` (except `capabilities.ts`), `@yumeshelf/translator` (except manifest subpaths), `@yumeshelf/engine` (except `save-patch`, `update-key`, `sanitize`), `@yumeshelf/library` (except `identity`), or `@yumeshelf/i18n/node`.
- **Upstream Ownership (`35.1` / `35.2`):** Do NOT pull backend-owned `LibraryConfig` update-mode preferences (`yumeshelf_app_updates_pref`, `yumeshelf_language_pack_updates_pref`) back into client-only storage migrations. Preserve the `SettingsModal` dual-write calls (`setAutoLaunch`, `setMinimizeToTray`) until main-process `update-library-config` owns those side effects.
- **Downstream Compatibility (Deferred Epic `03`):** Preserve `UiRuntimeState`'s $O(1)$ multi-alias game lookup seam and `LibraryGrid` / `useLibraryActions`'s optimistic favorite toggle contract (`resolveFavoriteLockKey` + per-key in-flight concurrency lock + delta-based rollback + `activeToggledKeyRef` FLIP tracking).
- **Multi-Window Isolation:** Standalone `src/save-editor.tsx` MUST NOT depend on `MascotProvider` and MUST remain safe to boot concurrently with the main window against shared origin `localStorage`.

## Problem Framing
Reconciling the `ed07a80` draft against live `HEAD` (`d62f4f08`) showed that several proposed rewrites targeted already-existing seams or non-existent bugs (`allGamesIndexMap`, `pristineFieldsById`, singleton `locale-strings` listeners, open-gated `useSubmenuDirection` resize listeners, and already-injectable `watchdogTimeoutMs`/`rescanInactivityTimeoutMs`), and that importing `compareSemver` from `@yumeshelf/addons` violates `ban-engine-runtime-in-renderer` (because `manifest-parser.ts` imports `node:path`).

The verified structural issues worth fixing on `d62f4f08` are:
1. **Unexposed Indexes, Broken `SaveEditorStore` Structural Sharing & Type/Semver Duplication:** `ui-runtime-state.ts` keeps `allGamesIndexMap` private, leaving external modules to run linear scans over `allGames`. `save-editor-store.ts` allocates `new Set(this.dirtyKeys)` and `{ ...this.modifiedFields }` on every snapshot (even search/tab/filter updates) and `save-view-model.ts` scans `dto.fields` for pinned checks instead of using `pristineFieldsById`. Four renderer files contain 5 explicit `any` / `as unknown as number` casts, and `useAddonsManager.ts` uses a numeric-only `compareSemverLite` rather than a shared Node-free prerelease-aware comparator.
2. **Duplicated Envelope/Quarantine Code, Unmigrated Standalone Boot & Entangled Mascot Media:** Versioned `localStorage` envelope parsing and `*_corrupt_*` quarantine logic are duplicated across `ui-storage-migrations.ts`, `library-order.ts`, and `FolderAccordion.tsx`. `CURRENT_UI_STORAGE_VERSION = 1` is already stamped, and `src/save-editor.tsx` skips `migrateUiPreferences` (while retaining dead `controllerFactory`). `mascot-domain.ts` mixes pure state transitions with static `.mp3` imports and WebAudio playback.
3. **Unbounded Icon Cache, Missing Leaf IPC Seams & Minor Boundary Gaps:** `GameIcon.tsx` stores base64 data URLs in an unbounded module-level `Map` with no LRU eviction or rescan clear; `HiddenItemsModal.tsx`, `GameCard.tsx`, and `GameIcon.tsx` access `window.electronAPI` directly with no optional prop seam; `GameCard.tsx` carries an unused `LibraryStoreContext` subscription and `isBetaExposed` prop; `UpdatesReviewModal.tsx` calls fallback `window.open` without `http:`/`https:` scheme validation; and `LanguagePackModal.tsx` / `SettingsModal.tsx` construct `new CustomEvent` manually instead of calling `dispatchLanguageChanged`.
4. **Dead View Code, Monolithic Orchestrators & Boolean Flag Soup:** `SettingsLibraryTab.tsx` retains dead `DefaultLibraryPathsList` (~93 lines) and takes 55 props from `SettingsModal.tsx` (`1,674` lines); `SaveEditorSearchBar.tsx` (`893` lines) embeds a batch-translation job/watchdog controller (with hardcoded `60_000` rate-limit clamp) and a stripped-down reload path separate from `SaveFileList.tsx`; `LibraryGrid.tsx` duplicates optimistic favorite rollback logic across 3 handlers; and several async workflows still model mutually exclusive states with disconnected booleans/errors.

## Solution
Apply a minimal, high-ROI cleanup that reuses existing seams instead of adding unnecessary providers or full store rewrites:
1. Expose `getGameByKey()` from the existing `allGamesIndexMap` and route external linear scans through it; fix `SaveEditorStore` `dirtyKeys`/`modifiedFields` reference stability and pass `pristineFieldsById` to `buildVirtualRows` for pinned lookups; add prerelease-aware semver comparison in `src/shared/version-utils.ts` and reuse it in `useAddonsManager.ts`; remove the 5 renderer `any`/cast sites.
2. Extract one shared `readVersionedStringList` / `writeVersionedStringList` helper (with quarantine, future-schema write protection, `payloadField: 'order' | 'collapsed'`, `allowLegacyArray`, and optional `logPrefix`) reused by `ui-storage-migrations.ts`, `library-order.ts`, and `FolderAccordion.tsx`. Keep `CURRENT_UI_STORAGE_VERSION = 1` because this is a pure helper extraction preserving the existing `{ schemaVersion: 1, ... }` envelope format with zero on-disk schema change. Run `migrateUiPreferences(localStorage)` during `src/save-editor.tsx` boot and remove dead `controllerFactory`. Split `.mp3` imports and `createMascotAudioPlayer()` from `mascot-domain.ts` into `mascot-audio.ts` (keeping `export interface MascotAudioPlayer` in `mascot-domain.ts`), updating `src/renderer/providers/MascotProvider.tsx` and moving audio tests to `src/renderer/mascot/mascot-audio.test.ts`.
3. Bound `iconUrlCache` in-place as an LRU `Map` (`MAX_ICON_CACHE_ENTRIES = 250`, touching LRU inside `useEffect` only) and export `clearIconUrlCache()` called on library refresh (`GameIcon.tsx`); add optional `electronAPI?: ElectronAPI` props to `HiddenItemsModal.tsx`, `GameCard.tsx` (forwarding to `GameIcon`), and `GameIcon.tsx` (removing dead `LibraryStoreContext` and `isBetaExposed` in `GameCard.tsx`); validate `http:`/`https:` before fallback `window.open` in `UpdatesReviewModal.tsx`; reuse `dispatchLanguageChanged` in `LanguagePackModal.tsx` and `SettingsModal.tsx`. Skip creating `ViewportProvider`, `LocaleProvider`, `IconCacheProvider`, and `ElectronApiProvider`.
4. Delete dead `DefaultLibraryPathsList` (`SettingsLibraryTab.tsx`); extract `useSettingsLibraryController.ts` out of `SettingsModal.tsx` while preserving scroll-spy refs, 6 post-CRUD focus refs, and `35.2` dual-write calls; extract `useSaveTranslationJob` (injecting `retryAfterMaxMs`) out of `SaveEditorSearchBar.tsx` and lift disk reload to `SaveEditorApp.tsx`'s existing `handleRetryLoad` / `retryRequest` seam (preserving `currentLoadTokenRef` / `abortInFlightLoad`); share favorite rollback orchestration between `LibraryGrid.tsx` and `useLibraryActions.ts` while preserving `activeToggledKeyRef` and `storeTargetKey`/`ipcTargetKey`; replace remaining async boolean flag soup with Discriminated Unions in a dedicated follow-up ticket (`04.2`) ending with a bootable `!NC` cutover smoke check.

## User Stories
1. As a player browsing a large library or editing a large RPG Maker save, I want $O(1)$ game/pinned-field lookups, bounded base64 icon memory, and no redundant dirty-state re-renders on search, tab, or filter updates.
2. As a player opening the standalone Save Editor window, I want persisted client preferences migrated consistently on startup without breaking concurrent main-window storage.
3. As a maintainer changing Settings tabs, Save Editor translation jobs, or add-on version checks, I want focused modules and a single shared Node-free semver comparator without violating the Vite renderer bundle boundary.

## Implementation Decisions
- **Reuse `allGamesIndexMap` (`ui-runtime-state.ts`):** Expose `getGameByKey(key: string): GameEntry | undefined` directly from `ObservableUiRuntimeStore`, preserving alias keys (`gameKey`, `gameId`, `instanceId`, `'game:' + gameKey`, `'game:' + gameId`, and child instance keys), running-state carryover on `setAllGames`, and `primaryInstance` / aggregate playtime recomputation. Do NOT rewrite storage into `byId` / `instancesById` tables in this epic.
- **Structural Sharing (`save-editor-store.ts`):** Keep `dirtyKeys` and `modifiedFields` immutable references across non-edit transitions (`setSearchQuery`, `setActiveTab`, `setFilter`, `toggleSection`, `setFileProgress`, `setTranslations`); clone only when dirty state actually changes.
- **Shared Pure Semver (`src/shared/version-utils.ts`):** Add Node-free prerelease-aware semver parsing/comparison alongside `compareNumericVersions` so main, packages (if desired later), and renderer share one implementation with zero `ban-engine-runtime-in-renderer` violations.
- **Minimal Storage Helper:** Extract `readVersionedStringList` / `writeVersionedStringList` (with `schemaVersion: 1` checking, forward-version write protection, `*_corrupt_*` quarantine, `payloadField`, `allowLegacyArray`, and `logPrefix`) while keeping `CURRENT_UI_STORAGE_VERSION = 1` and without introducing a monolithic `UiPreferencesStore` class.
- **No Unneeded Root Providers:** Keep singleton guarded listeners in `locale-strings.ts` (max 2 listeners total), open-gated `useSubmenuDirection` resize listener (0 listeners at rest), and in-place LRU `Map` in `GameIcon.tsx`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - Bounded LRU eviction on cached base64 game icons in `GameIcon.tsx` (`MAX_ICON_CACHE_ENTRIES = 250`, cleared on library refresh).
  - `http:`/`https:` scheme validation on the fallback `window.open` branch in `UpdatesReviewModal.tsx`.
  - Prerelease-aware semver ordering in `useAddonsManager.ts` via `src/shared/version-utils.ts` (e.g., `1.0.0-alpha.1 < 1.0.0`).
  - Pinned-tab display ordering in `save-view-model.ts` iterates `pinnedIds` (`Set` insertion order) via `pristineFieldsById.get(id)` instead of scanning `dto.fields`.
  - Toolbar reload in `SaveEditorSearchBar` routes through `SaveEditorApp.handleRetryLoad` -> `SaveFileList`, prompting the existing Unsaved Changes confirmation modal (`pendingSwitchSlot`) when `dirtyKeys.size > 0`.
  - Removal of verified dead code (`DefaultLibraryPathsList`, `StandaloneMountOptions.controllerFactory`, unused `LibraryStoreContext` read and `isBetaExposed` prop in `GameCard.tsx`).

## Testing Decisions
- Test store contracts directly (`Object.is` snapshot ref stability on non-edit transitions, `getGameByKey` multi-alias resolution, `pristineFieldsById` pinned-field resolution & multi-pin ordering, prerelease semver ordering).
- Test `readVersionedStringList`/`writeVersionedStringList` quarantine, legacy raw-array opt-in/opt-out, future `schemaVersion > 1` write preservation, idempotent `migrateUiPreferences` execution at `CURRENT_UI_STORAGE_VERSION = 1`, standalone `save-editor.tsx` running `migrateUiPreferences` before `applyTheme`, pure `mascot-domain.ts` transitions without WebAudio globals/mocks, and extracted audio tests in `src/renderer/mascot/mascot-audio.test.ts`.
- Test `GameIcon` LRU eviction and `clearIconUrlCache()`, `HiddenItemsModal`/`GameCard`/`GameIcon` with injected `electronAPI` props, and `UpdatesReviewModal` rejecting non-`http:`/`https:` fallback URLs.
- Test `useSaveTranslationJob` watchdog and `retryAfterMaxMs` transitions with millisecond thresholds, unified reload via `SaveEditorApp.handleRetryLoad` (`onRetryLoad` called, `mockApi.loadSaveData` not called, stale-response cancellation & dirty-state reload prompt in `save-editor-integration.test.tsx`), `LibraryGrid` favorite rollback preserving FLIP/stack keys, and `SettingsModal` post-CRUD focus recovery.
- **Terminal `!NC` Cutover Smoke Check (`Ticket 04.2`):** Run full build (`npm run typecheck && npm run build:preload && npm run build:main && npm run build:vite && npm run copy:assets && npm run verify:deps && npm run test:vitest`) and boot built Electron (`electron dist/main.js` with `VITE_DEV_SERVER_URL` unset so production CSP applies), verifying: (a) main window (`src/index.html`) and standalone Save Editor window (`src/save-editor.html`) boot with zero console/CSP errors and no `MascotProvider` dependency, (b) `mascot-audio.ts` `.mp3` assets resolve as same-origin `'self'` URLs (not blocked `data:` URIs) on warmup/playback, and (c) `SettingsModal` scroll containment (`overflow-y`/bounded height) and `LibraryGrid` layout have no horizontal overflow or clipped card controls.

## Out of Scope
- Rewriting `@yumeshelf/library` `LogicalGame` to remove embedded `instances[]` / `primaryInstance`.
- Replacing all 34 renderer `window.electronAPI` fallback expressions with a new root `ElectronApiProvider`.
- Decomposing `AddonsManagerModal.tsx` (`1,268` lines) and `useAddonsManager.ts` (`1,009` lines) — track separately if needed.
- Removing `SettingsModal` dual writes (`setAutoLaunch` / `setMinimizeToTray`) — owned by a future main-process `update-library-config` change.
- Virtual Nested Folders & Dual Workspace UI (`PRD 03`).

## Tickets
Critical path is `01 → 03 → 04.1 → 04.2` (with `02` running in parallel with `01`/`03` and joining before `04.1`).

- `01` — Expose `UiRuntimeState` Index Lookup, Fix `SaveEditorStore` Structural Sharing, and Share Pure Semver (`tickets/01-normalize-renderer-stores-and-structural-sharing.md`)
- `02` — Extract Shared Versioned-List Storage Helper, Migrate Standalone `save-editor.tsx`, and Split Mascot Audio (`tickets/02-unify-client-preferences-and-mascot-separation.md`)
- `03` — Bound `GameIcon` LRU Cache, Add Missing Leaf `electronAPI` Props, and Harden Minor Boundary Seams (`tickets/03-isolate-root-locale-viewport-and-icon-providers.md`)
- `04.1` — Decompose `SettingsModal`, `SaveEditorSearchBar`, and `LibraryGrid` Favorite Rollback (`tickets/04.1-decompose-settings-searchbar-and-grid.md`)
- `04.2` — Replace Remaining Async Multi-Boolean Flag Soup With Discriminated Unions & Terminal Cutover Smoke Check (`tickets/04.2-discriminated-unions-and-cutover-smoke-check.md`)
