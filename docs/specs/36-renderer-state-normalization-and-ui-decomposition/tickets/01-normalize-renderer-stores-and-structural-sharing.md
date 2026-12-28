# 01 — Expose `UiRuntimeState` Index Lookup, Fix `SaveEditorStore` Structural Sharing, and Share Pure Semver

## Epic
PRD: Renderer State Cleanup, Client Storage Consolidation, and Focused UI Decomposition

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Expose `getGameByKey` From Existing `allGamesIndexMap` & Remove External Linear Scans**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/state/ui-runtime-state.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/ui-runtime-state.ts)
    - **[MODIFY]** [`src/renderer/library-stacks.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/library-stacks.ts)
    - **[MODIFY]** [`src/renderer/components/modals/DuplicateStackModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/DuplicateStackModal.tsx)
    - **[MODIFY]** [`src/renderer/hooks/useLibraryActions.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useLibraryActions.ts)
    - **[MODIFY]** [`src/renderer/components/modals/AddonsManagerModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonsManagerModal.tsx)
  - Expose `getGameByKey(key: string): GameEntry | undefined` on `ObservableUiRuntimeStore` backed by the existing `allGamesIndexMap` (preserving `gameKey`, `gameId`, `instanceId`, `'game:' + gameKey`, `'game:' + gameId`, and child instance aliases, plus running-state carryover on `setAllGames`, `primaryInstance` sync, and aggregate playtime recomputation). Do NOT rewrite storage into `byId` / `instancesById` tables.
  - Route store-backed `allGames` linear `.find()` lookups (including `useLibraryActions.ts:263, 462`) through `store.getGameByKey(key)`. Keep pure-array signatures where no store instance is passed: retain `recalculateAfterGameDeletion` (`useLibraryActions.ts:77`) receiving `allGames: readonly GameEntry[]` and `findGameEntryByKey(games, targetKey)` (`library-stacks.ts:61`) as the pure-array fallback. Preserve `resolveFavoriteLockKey` for downstream Epic `03`.
  - **`AddonsManagerModal.tsx:155-168` two-step child-instance unwrapping (required because `rebuildAllGamesIndexMap` at `ui-runtime-state.ts:174-195` maps child aliases to the parent entry's array index `idx`, whereas `AddonsManagerModal.tsx:162-165` returns the child `inst` object)**:
    - When `store` is defined, resolve `const entry = store.getGameByKey(gameKey); if (!entry) return null;`. Check parent match first (`entry.gameKey === gameKey || entry.gameId === gameKey || \`game:${entry.gameId}\` === gameKey`); if matched, return `entry`. Otherwise return `entry.instances?.find((i) => i.gameKey === gameKey || i.gameId === gameKey || i.instanceId === gameKey) ?? null`. Keep the existing `allGames` linear fallback when `store` is undefined.
    - Preserve downstream consumers unchanged: `gameDisplayName` (`AddonsManagerModal.tsx:170`), `detectedGameEngine` (`:171`), `isGameRunning` (`:1160`), and `gameAddonConfig` (`:1165`).
  - **`DuplicateStackModal.tsx:114-127` lookup**: obtain `store` via the existing `useLibraryStore()` hook (`src/renderer/hooks/useLibraryState.ts:20`) — without adding a `store` prop to `DuplicateStackModalProps` — iterate `knownInstanceKeysRef.current` with `store.getGameByKey(k)`, and pass `getGameKey(survivingGame)` directly to `onClose(targetKey)` (top-level entry only; child unwrapping is NOT needed here).
- [ ] 2. **Fix `SaveEditorStore` Reference Structural Sharing & $O(P)$ Pinned Field Lookups**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/save-editor/store/save-editor-store.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.ts)
    - **[MODIFY]** [`src/renderer/save-editor/domain/save-view-model.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.ts)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorContent.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.tsx)
  - Remove `readonly` from `private readonly dirtyKeys = new Set<string>();` (`src/renderer/save-editor/store/save-editor-store.ts:206`) and return `this.dirtyKeys` and `this.modifiedFields` directly in `buildSnapshot()` (`:226-244`) without copying so references stay stable across non-edit transitions (`setSearchQuery`, `setActiveTab`, `setFilter`, `toggleSection`, `setFileProgress`, `setTranslations`).
  - Replace all 7 in-place mutation sites on `dirtyKeys` / `modifiedFields` with immutable copy-on-write reassignment:
    - `setFileLoading` (`:266`), `setFileLoaded` (`:300-301`), `setFileIdle` (`:346-347`), and `clearDirty` (`:542-546`): only allocate `new Set()` / `{}` when `this.dirtyKeys.size > 0` (reusing existing empty references on clean-to-clean resets; in `clearDirty()`, return early before `invalidateSnapshot()` when `this.dirtyKeys.size === 0`).
    - `updateField` (`:521-527`): track `dirtyChanged` and `statusChanged`; return early without cloning or calling `invalidateSnapshot()` on no-op writes (clean field set to pristine value, or already-dirty field set to `Object.is`-equal current dirty value). Leave `dirtyKeys` uncloned when updating an already-dirty field to a different non-pristine value, and clone on add/revert.
    - `resetField` (`:536-540`): return early when the field is not dirty; otherwise clone and remove.
    - `setSaved` (`:561-575`): lazily clone `nextDirtyKeys` / `nextModifiedFields` on the first actual mutation inside the `committedUpdates` loop and assign back once after the loop (zero cloning on zero-change commits).
  - Extend `BuildVirtualRowsParams` (`src/renderer/save-editor/domain/save-view-model.ts:54-66`) with required `readonly pristineFieldsById: ReadonlyMap<string, SaveFieldDto>;` (matching `pristineFieldsByTab`).
  - In `buildVirtualRows` (`src/renderer/save-editor/domain/save-view-model.ts:325-326`), replace `(dto.fields || []).filter((f) => pinnedIds.has(f.id))` with iteration over `pinnedIds` resolving each entry via `pristineFieldsById.get(id)` (explicitly using `Set` insertion order).
  - In `src/renderer/save-editor/components/SaveEditorContent.tsx:69, 151-175`, select `const pristineFieldsById = useSaveEditorSelector((s) => s.pristineFieldsById);`, pass `pristineFieldsById` into `buildVirtualRows({ ..., pristineFieldsById })`, and include `pristineFieldsById` in the `useMemo` dependency array.
  - Switch `SaveEditorStore.setFileLoaded` (`save-editor-store.ts:310-311`, where `this.pristineFieldsById` is already populated at line 291) and `SaveEditorStore.togglePin` (`save-editor-store.ts:434-436`) from `normalizedFields.some(...)` / `dto.fields.some(...)` to $O(P)$ `this.pristineFieldsById.has(id)` lookups.
- [ ] 3. **Share Pure Prerelease-Aware Semver Comparator & Remove 5 Renderer `any`/Cast Sites**:
  - **Files:**
    - **[MODIFY]** [`src/shared/version-utils.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/version-utils.ts)
    - **[MODIFY]** [`src/renderer/hooks/useAddonsManager.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useAddonsManager.ts)
    - **[MODIFY]** [`src/renderer/events/ipc-events.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/events/ipc-events.ts)
    - **[MODIFY]** [`src/renderer/save-editor/components/sidebar/SaveFileActions.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/sidebar/SaveFileActions.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/sidebar/SaveFileList.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/sidebar/SaveFileList.tsx)
    - **[MODIFY]** [`src/renderer/components/ShelfTabs.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/ShelfTabs.tsx)
  - Add pure, Node-free prerelease-aware SemVer 2.0.0 comparator (`compareSemver(a, b)`) in `src/shared/version-utils.ts` (preserving `compareNumericVersions`) and replace `compareSemverLite` in `useAddonsManager.ts` with it. Do NOT import `@yumeshelf/addons` at runtime in renderer files (preserves `vite.config.ts` `ban-engine-runtime-in-renderer`). Specify the full contract:
    - Trim whitespace and strip a single leading `v`/`V` (matching `useAddonsManager.ts:88-118`).
    - Strip `+build` metadata via `indexOf('+')` **before** splitting `-prerelease` via `indexOf('-')` (so build metadata containing hyphens like `1.0.0+sha-1` is not misparsed as prerelease).
    - Accept 2-part (`patch = 0`) and 3-part numeric core versions where every segment matches the linear-time anchored regex `/^\d+$/` (rejecting empty segments like `1..2` or `1.2.`).
    - Apply SemVer 2.0.0 §11.4 prerelease precedence: no prerelease > prerelease; numeric identifiers (`/^\d+$/`) < alphanumeric; two numeric identifiers compared numerically (`1.0.0-2 < 1.0.0-10`); two alphanumeric identifiers compared in ASCII code-unit order (`ai < bi ? -1 : 1`); and larger identifier set ranks higher when preceding identifiers match (`1.0.0-alpha < 1.0.0-alpha.1`).
    - For malformed inputs that fail parsing, fall back non-throwingly to `a.localeCompare(b)` (matching `useAddonsManager.ts:109-111`).
  - Remove explicit `any` / `as unknown as number` casts at `ipc-events.ts` (optional `electronAPI?: ElectronAPI` parameter), `SaveFileActions.tsx`, `SaveFileList.tsx` (`catch (err: unknown)`), and `ShelfTabs.tsx`.
- [ ] 4. **Unit Tests for Store Lookup, Child-Instance Unwrap, Reference Stability, Pinned Map Lookups & Semver Ordering**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/state/ui-runtime-state.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/ui-runtime-state.test.ts)
    - **[MODIFY]** [`src/renderer/components/modals/AddonsManagerModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonsManagerModal.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/store/save-editor-store.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/domain/save-view-model.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.test.ts)
    - **[NEW]** [`src/shared/version-utils.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/version-utils.test.ts)
  - In `src/renderer/state/ui-runtime-state.test.ts`: assert `getGameByKey` resolves `gameKey`, `gameId`, `instanceId`, `'game:'` prefixed keys, and that `store.getGameByKey('stack-inst-2')` returns the **parent** stack entry (`gameKey === 'stack-root'`), confirming the flat index-map contract.
  - In `src/renderer/components/modals/AddonsManagerModal.test.tsx`: add a two-step child-instance unwrapping component test wrapped in `<LibraryStateProvider store={store}>` (following the existing multi-instance stack fixture pattern at `AddonsManagerModal.test.tsx:180-213` without mutating the shared baseline `createStoreWithGames()` expectations used by existing tests). Override or construct a child instance with distinct `name`/`title`, `engine` (e.g., `'RPGM'` vs. parent `'Unity'`), `isRunning: true` (vs. parent `false`/omitted), and distinct `addons` config so opening `AddonsManagerModal` with a child `gameKey`/`instanceId` non-tautologically proves resolution of the child's `gameDisplayName`, `detectedGameEngine`, `isGameRunning`, and `gameAddonConfig` rather than the parent stack's fields.
  - In `save-editor-store.test.tsx`: assert `Object.is(prev.dirtyKeys, next.dirtyKeys)` and `Object.is(prev.modifiedFields, next.modifiedFields)` hold across non-edit transitions (`setSearchQuery`, `setActiveTab`, `setFilter`, `toggleSection`, `setFileProgress`, `setTranslations`), clean-to-pristine writes, same-dirty-value writes, `resetField` on clean fields, and `clearDirty` when clean; AND assert prior snapshot non-mutation (`snapBefore.dirtyKeys.has(...)`, `snapBefore.dirtyKeys.size`, `snapBefore.modifiedFields[...]`) after real mutations across all 7 sites (`updateField`, `resetField`, `clearDirty`, `setSaved`, `setFileLoading`, `setFileLoaded`, `setFileIdle`).
  - In `save-view-model.test.ts`: pass `pristineFieldsById` at all 3 `buildVirtualRows` call sites (`save-view-model.test.ts:396, 418, 438`) and add a multi-pin ordering / anti-tautology test proving `pristineFieldsById.get(id)` is exercised rather than `dto.fields`.
  - In `src/shared/version-utils.test.ts`: use an `it.each` matrix with literal expected `-1`/`0`/`1` results covering the 5 baseline `packages/yume-addons/tests/manifest-parser.test.ts:119-123` cases, `'1.0.0-2' < '1.0.0-10'`, `'1.0.0-alpha' < '1.0.0-alpha.1'`, `'1.0.0+build.1' === '1.0.0+build.2'`, `'1.0.0+sha-1' === '1.0.0'`, leading `v`/`V` and 2-part versions (`'1.2'` vs `'1.10'`), malformed non-throwing `localeCompare` fallback (`'invalid-a'` vs `'invalid-b'`, `'1..2'`, `'1.2.'`), and a regression `it.each` block for preserved `compareNumericVersions`.

## Acceptance Criteria
- [x] `ObservableUiRuntimeStore` exposes `getGameByKey` backed by `allGamesIndexMap`, store-backed lookup sites (including `DuplicateStackModal.tsx` via `useLibraryStore()`) reuse it while pure-array helpers (`findGameEntryByKey`, `recalculateAfterGameDeletion`) keep their array signatures, and `AddonsManagerModal.tsx` performs two-step child-instance unwrapping verified by a distinct-child component test in `AddonsManagerModal.test.tsx`.
- [ ] `SaveEditorStore` removes `readonly` from `dirtyKeys`, returns `dirtyKeys` and `modifiedFields` directly from `buildSnapshot()` with copy-on-write reassignment at all 7 mutation sites (lazy clone in `setSaved`, early return on clean `clearDirty`/`resetField` and no-op `updateField`, clean-to-clean reference reuse on resets), verifies both `Object.is` stability and prior-snapshot immutability in `save-editor-store.test.tsx`, and uses `pristineFieldsById.has(id)` in `setFileLoaded` and `togglePin`.
- [ ] `BuildVirtualRowsParams` requires `pristineFieldsById`, `SaveEditorContent.tsx` selects and passes it (included in `useMemo` deps), `buildVirtualRows` iterates `pinnedIds` via `pristineFieldsById.get(id)`, and all 3 call sites plus a multi-pin anti-tautology test in `save-view-model.test.ts` pass.
- [ ] `useAddonsManager.ts` imports prerelease-aware `compareSemver` from `src/shared/version-utils.ts` with zero runtime imports from `@yumeshelf/addons` in `src/renderer/**`.
- [ ] Zero explicit `any` annotations or `as unknown as number` casts remain at the 5 targeted renderer sites.
- [ ] Execute automated verification command: `npm run typecheck && npm run build:vite && npm run test:vitest`.

## Verification Command
```bash
npm run typecheck && npm run build:vite && npm run test:vitest
```
