# 03 — Bound `GameIcon` LRU Cache, Add Missing Leaf `electronAPI` Props, and Harden Minor Boundary Seams

## Epic
PRD: Renderer State Cleanup, Client Storage Consolidation, and Focused UI Decomposition

## Status
planned

## Blocked by
- `01` — Expose `UiRuntimeState` Index Lookup, Fix `SaveEditorStore` Structural Sharing, and Share Pure Semver

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **In-Place Bounded LRU `iconUrlCache` & Library-Refresh Invalidation (No New Context Provider)**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/components/GameIcon.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameIcon.tsx)
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.tsx)
  - Convert module-level `iconUrlCache` `Map` in `GameIcon.tsx` into a bounded insertion-order LRU cache (`MAX_ICON_CACHE_ENTRIES = 250`) backed by a module-level `iconCacheGeneration` counter (incremented inside exported `clearIconUrlCache()`) and a unified `setCachedIconEntry(key, entry)` helper:
    - `setCachedIconEntry` performs `iconUrlCache.delete(key); iconUrlCache.set(key, entry);` (guaranteeing true LRU rather than FIFO ordering on overwrite) followed by `while (iconUrlCache.size > MAX_ICON_CACHE_ENTRIES)` evicting `iconUrlCache.keys().next().value`.
    - Route the direct-URL cache write (`GameIcon.tsx:75`), the async `api.getIcon` cache write (`:112`), and the cache-hit touch inside `useEffect` (`:85-91`, never render-phase `:47`) through `setCachedIconEntry`.
    - Capture `const requestGeneration = iconCacheGeneration;` before invoking `api.getIcon(game.exePath)`; guard **both** `.then` (`:107-117`) and `.catch` (`:118-122`) with `if (cancelled || requestGeneration !== iconCacheGeneration) return;` at the top so stale post-clear resolutions/rejections neither repopulate `iconUrlCache` nor trigger stale React state updates. Import `{ sanitizeUserPaths } from '../../shared/path-sanitizer'` in `GameIcon.tsx` and update `.catch((err: unknown) => ...)` at `:118-122` to emit `console.warn('[GameIcon] Failed to load game icon:', { exePath: sanitizeUserPaths(game.exePath), error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)), stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined })` before `setHasError(true)` (skipping both log and state update when cancelled or stale).
  - Call `clearIconUrlCache()` immediately **before** updating the store on library refresh/rescan completion so synchronous subscriber renders see an already-cleared cache:
    - `src/renderer/hooks/useBootstrapLibrary.ts` — immediately before `resolvedStore.setAllGames(annotatedGames)` inside `refresh()` (line 181).
    - `src/renderer/components/modals/SettingsModal.tsx` — immediately before `store.setAllGames(...)` on library rescan completion (line 587), path removal (line 639), and path change (line 674). Omit full-cache clearing from single-game `handleAddManualGame` (line 737) so adding one new game does not evict up to 249 unrelated cached icons (and do NOT wire `clearIconUrlCache()` to `useLibraryActions.ts` hide/delete calls).
  - Do NOT add a root `IconCacheProvider`.
- [ ] 2. **Add Optional `electronAPI?: ElectronAPI` Props to Missing Leaf Views & Clean Unused `GameCard` Seams**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/HiddenItemsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/HiddenItemsModal.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsLibraryTab.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsLibraryTab.tsx)
    - **[MODIFY]** [`src/renderer/components/GameCard.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameCard.tsx)
    - **[MODIFY]** [`src/renderer/components/GameIcon.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameIcon.tsx)
  - Add `import type { ElectronAPI } from '../../../shared/types/ipc';` and optional `electronAPI?: ElectronAPI` prop (falling back to `typeof window !== 'undefined' ? window.electronAPI : undefined`, matching the existing repo pattern) to `HiddenItemsModal`, `SettingsLibraryTab`, `GameCard`, and `GameIcon` (forwarding `electronAPI={electronAPI}` from `GameCard.tsx:658` to `<GameIcon game={game} electronAPI={electronAPI} />`). Pass `electronAPI={api}` from `SettingsModal.tsx:1449` into `<SettingsLibraryTab />` (matching `<SettingsSaveEditorTab electronAPI={api} />` at `:1549` and `<AboutContent electronAPI={api} />` at `:1667`), and forward `electronAPI={electronAPI}` from `SettingsLibraryTab.tsx:450` to `<HiddenItemsModal />` so `SettingsModal` tests can inject mocks end-to-end. In `HiddenItemsModal.tsx:26-42, 49-76`, replace direct `const api = window.electronAPI;` reads at `:27` and `:51` with `const api = electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);` and include `electronAPI` in both `loadItems` and `handleRemove` `useCallback` dependency arrays. In `HiddenItemsModal.tsx`, import `{ sanitizeUserPaths } from '../../../shared/path-sanitizer'` and on all 3 error paths (`:38` `loadItems` catch, `:58` `handleRemove` `!res?.ok`, `:70` `handleRemove` catch) compute `const safeError = sanitizeUserPaths(...)` once per branch, pass `safeError` to `setErrorMessage(safeError)`, and emit structured `console.error`/`console.warn` including `gameKey: sanitizeUserPaths(item.gameKey)` (on `:58`/`:70`) and sanitized `stack` (on `:38`/`:70`). Do NOT create a new root `ElectronApiProvider`, `LocaleProvider`, or `ViewportProvider` (`useSubmenuDirection` already gates resize listeners on `isOpen`, and `locale-strings.ts` already guards singleton listeners).
  - Delete the unused `store = useContext(LibraryStoreContext)` read and unused `isBetaExposed` prop in `GameCard.tsx` (updating callers if any pass `isBetaExposed`).
- [ ] 3. **Validate Fallback `window.open` Scheme & Reuse `dispatchLanguageChanged`**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/components/modals/UpdatesReviewModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/UpdatesReviewModal.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/LanguagePackModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/LanguagePackModal.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.tsx)
  - Validate that parsed URL protocol is strictly `http:` or `https:` before calling fallback `window.open(url, '_blank', 'noopener,noreferrer')` in `UpdatesReviewModal.tsx:96`.
  - Replace manual `new CustomEvent('yumeshelf:language-changed', ...)` construction in `LanguagePackModal.tsx` and `SettingsModal.tsx` with the existing `dispatchLanguageChanged` export from `src/renderer/i18n/locale-strings.ts`.
- [ ] 4. **LRU Eviction, Prop-Injection & URL-Guard Tests**:
  - **Files:**
    - **[NEW]** [`src/renderer/components/GameIcon.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameIcon.test.tsx)
    - **[MODIFY]** [`src/renderer/components/GameCard.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameCard.test.tsx)
    - **[NEW]** [`src/renderer/components/modals/HiddenItemsModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/HiddenItemsModal.test.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/UpdatesReviewModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/UpdatesReviewModal.test.tsx)
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.test.tsx)
  - In `GameIcon.test.tsx`, assert `iconUrlCache` evicts least-recently-used entries past capacity (`MAX_ICON_CACHE_ENTRIES = 250`) across both direct-URL and async `api.getIcon` writes, clears via `clearIconUrlCache()`, emits a sanitized `console.warn` (`<USER_DIR>` present, raw username absent) on active `api.getIcon` rejections, and ignores stale in-flight `api.getIcon` resolutions/rejections after `clearIconUrlCache()` (neither repopulating the cache, logging `console.warn`, nor calling `setHasError(true)`).
  - In `useBootstrapLibrary.test.ts`, assert call order (`clearIconUrlCacheSpy.mock.invocationCallOrder[0] < setAllGamesSpy.mock.invocationCallOrder[0]`) so a reversed call order fails immediately.
  - Assert `HiddenItemsModal`, `GameCard`, and `GameIcon` operate cleanly with injected `electronAPI` props without mutating `window.electronAPI`. In `SettingsModal.test.tsx`, temporarily clear/restore `window.electronAPI` to `undefined`, supply `listHiddenGames` and `unhideGame` overrides via `createMockElectronAPI({ ... })`, and assert `<SettingsModal isOpen electronAPI={mockApi} />` drives `HiddenItemsModal` (`btn-hidden-items` click → `mockApi.listHiddenGames` called) with zero dependency on `window.electronAPI`. In `HiddenItemsModal.test.tsx`, assert all 3 error paths emit structured `console.error`/`console.warn` and sanitize path-bearing fixtures (asserting `<USER_DIR>` is present and raw username segments are absent in both logs and rendered error alert text).
  - In `UpdatesReviewModal.test.tsx`, exercise the `window.open` fallback branch directly (with `electronAPI.openExternalUrl` undefined) so the guard at `UpdatesReviewModal.tsx:96` blocking `javascript:` / `file:` while allowing `https:` is verified directly rather than shadowed by `MarkdownLite`.

## Acceptance Criteria
- [ ] `GameIcon` bounds `iconUrlCache` via insertion-order LRU eviction (`MAX_ICON_CACHE_ENTRIES = 250`, unified `setCachedIconEntry` with `delete`+`set` and `while` eviction, touched inside `useEffect` only), guards async `.then`/`.catch` with `iconCacheGeneration`, logs sanitized `console.warn` (`exePath`, `error`, `stack`) on active `api.getIcon` rejections, and exports `clearIconUrlCache()` invoked immediately before `setAllGames` in `useBootstrapLibrary.refresh()` and `SettingsModal.tsx` rescan/path-removal/path-change handlers.
- [ ] `SettingsModal.tsx:1449` passes `electronAPI={api}` into `<SettingsLibraryTab />` (forwarded to `<HiddenItemsModal />` with `electronAPI` in both `useCallback` dep arrays), `GameCard` (forwarding to `GameIcon`) and `GameIcon` accept optional `electronAPI?: ElectronAPI` props, and dead `LibraryStoreContext` subscription and `isBetaExposed` prop are removed from `GameCard.tsx`.
- [ ] `UpdatesReviewModal` validates `http:`/`https:` before fallback `window.open`, and `LanguagePackModal` / `SettingsModal` reuse `dispatchLanguageChanged`.
- [ ] No unnecessary `ViewportProvider`, `LocaleProvider`, `IconCacheProvider`, or `ElectronApiProvider` is added.
- [ ] Execute automated verification command: `npm run typecheck && npm run build:vite && npm run test:vitest`.

## Verification Command
```bash
npm run typecheck && npm run build:vite && npm run test:vitest
```
