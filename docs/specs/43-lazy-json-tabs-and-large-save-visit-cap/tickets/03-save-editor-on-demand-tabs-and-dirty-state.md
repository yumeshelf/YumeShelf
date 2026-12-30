# 03 — Save Editor On-Demand Tab Loading, Cross-Tab Dirty State & Progressive Bulk Actions

## Epic
PRD: Lazy JSON Tab Extraction and Large-Save Node Visit Cap

## Status
planned

## Blocked by
- `02` — Lazy Per-Tab / Per-Slot Extraction, Main Cache & In-Place Delta Contract

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Connect the Save Editor renderer to `save-editor:load-tab` with explicit per-tab loading/error state management, immutable `setTabLoaded` transitions, stale-response guarding, `allowLargeSaves` session preservation, cross-tab dirty preservation on save, `NaN`-free tab count badges, and progressive loading of remaining unloaded tabs when the user explicitly triggers `All`, global `Search`, `Translate`, or `Export JSON` / `Copy JSON`.

- [ ] 1. **Per-Tab State Machine & Cross-Tab Dirty Tracking (`SaveEditorStore` & View Model)**:
  - **Files:** **[MODIFY]** [save-editor-store.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.ts), [save-view-model.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.ts)
  - Define discriminated unions for per-tab and bulk load state and add them symmetrically across **both** `SaveEditorStoreState` (`src/renderer/save-editor/store/save-editor-store.ts:42-58`, mutable `tabLoadStates: Map<string, SaveTabLoadState>; bulkLoadState: SaveBulkLoadState;` — using `Map`, not a plain object) and `SaveEditorStoreSnapshot` (`:60-76`, `readonly tabLoadStates: ReadonlyMap<string, SaveTabLoadState>; readonly bulkLoadState: SaveBulkLoadState;`), plus `buildSnapshot()` (`:226-244`):
    ```ts
    export type SaveTabLoadState =
      | { readonly status: 'idle' }
      | { readonly status: 'loading' }
      | { readonly status: 'loaded' }
      | { readonly status: 'error'; readonly errorMessage: string };

    export type SaveBulkLoadState =
      | { readonly status: 'idle' }
      | { readonly status: 'loading'; readonly loadedCount: number; readonly totalCount: number }
      | { readonly status: 'error'; readonly loadedCount: number; readonly totalCount: number; readonly errorMessage: string };
    ```
  - Add `setTabLoading(tabId: string, fileName: string): void`, `setTabLoaded(tabId: string, fields: SaveFieldDto[], fileName: string): void`, `setTabError(tabId: string, errorMessage: string, fileName: string): void`, and `setBulkLoadState(state: SaveBulkLoadState): void` symmetrically across `class SaveEditorStore`, `ObservableSaveEditorStore` (`:78-104`), `SaveEditorActionDispatchers` (`:106-130`), and `SaveEditorStoreProvider`'s `dispatchers` `useMemo` (`:727-758`).
  - Expose dedicated selector hooks in `save-editor-store.ts`: `useSaveTabLoadState(tabId: string): SaveTabLoadState` (returning a stable `IDLE_TAB_LOAD_STATE` sentinel so unrelated unloaded tabs retain referential equality and avoid $O(T)$ tab-bar re-renders) and `useSaveBulkLoadState(): SaveBulkLoadState`.
  - Reset `this.bulkLoadState = { status: 'idle' }` in `setFileLoading`, `setFileLoaded`, `setFileError`, and `setFileIdle`, and clear `this.tabLoadStates = new Map()` in `setFileLoading`, `setFileError`, `setFileIdle`, and eager `setFileLoaded` (`dto.lazyTabs !== true`, preventing stale tab state on direct lazy-to-eager switches).
  - When `setFileLoaded(dto)` receives `dto.lazyTabs === true`:
    - Explicitly reset `this.activeTabId = dto.tabs[0]?.id ?? ''` **before** evaluating `hasValidActiveTab` so switching from an eager save (where `activeTabId === 'all'`) to a lazy save does not remain on `'all'` and trigger an unintended full progressive load.
    - Initialize `tabLoadStates` from `dto.tabs` (`loaded === false` -> `{ status: 'idle' }`, otherwise `{ status: 'loaded' }`).
  - Preserve `...(this.fileStatus.allowLargeSaves ? { allowLargeSaves: true } : {})` when reconstructing `this.fileStatus` in `renameActiveFile`, `setSaved`, and `setTabLoaded`.
  - In `togglePin`, fall back to `dto.lazyTabs ? (dto.tabs[0]?.id ?? '') : 'all'` when unpinning the last pinned item while on `'pinned'`.
  - In `setTabLoading(tabId, fileName)`, `setTabLoaded(tabId, fields, fileName)`, and `setTabError(tabId, errorMessage, fileName)`:
    - Ignore stale updates when `this.fileStatus.state !== 'loaded' || this.fileStatus.dto.fileName !== fileName` without mutating state or calling `this.invalidateSnapshot()`.
    - Implement `setTabLoaded(tabId, fields, fileName)` as one exact immutable state transition:
      1. Guard against stale responses (`this.fileStatus.state !== 'loaded' || this.fileStatus.dto.fileName !== fileName`) — return early without calling `invalidateSnapshot()`.
      2. Normalize incoming `fields` (`label: (f.label || '').normalize('NFC')`).
      3. Clone `Map` instances (`const nextById = new Map(this.pristineFieldsById)`, `const nextByTab = new Map(this.pristineFieldsByTab)`, `const nextTabLoadStates = new Map(this.tabLoadStates)`) for `useSyncExternalStoreWithSelector` referential equality. Remove any previous `nextById` entries belonging to `tabId` (using `const prevTabFields = this.pristineFieldsByTab.get(tabId)` and matching `(f.tabId || 'general') === tabId` consistently with `setFileLoaded`), insert normalized entries into `nextById`, and set `nextByTab.set(tabId, normalizedFields)`.
      4. Rebuild `dto.fields` without duplicates: when `!prevTabFields || prevTabFields.length === 0` (initial load of an unloaded tab), append directly (`[...dto.fields, ...normalizedFields]`) without running `.filter(...)`; when `prevTabFields.length > 0` (retry/refresh of an already-loaded tab), filter out prior entries matching `(f.tabId || 'general') !== tabId` and append `normalizedFields`.
      5. Immutably update `dto.tabs`: `dto.tabs.map((tab) => tab.id === tabId ? { ...tab, loaded: true, count: normalizedFields.length } : tab)` (explicitly preserving `count: 0` for empty loaded tabs).
      6. Reconstruct `this.fileStatus` spreading `...(this.fileStatus.allowLargeSaves ? { allowLargeSaves: true } : {})`, set `nextTabLoadStates.set(tabId, { status: 'loaded' })`, assign cloned maps back onto `this` **without** clearing `modifiedFields` or `dirtyKeys`, and call `this.invalidateSnapshot()` once.
    - Keep `setSaved(committedUpdates, fileName)` updating only loaded pristine rows while preserving unloaded tabs' `{ status: 'idle' }` state.
  - In `buildVisibleTabs` (`save-view-model.ts`), preserve unloaded tabs and compute the `'all'` tab badge count without `NaN` or misleading partial totals: if any tab has `tab.loaded === false`, sum `tab.count` only when **every** tab has a finite numeric `count`, otherwise set `count: undefined` (omitting the badge rather than displaying partial `fields.length` or `NaN`); preserve `count: fields.length` when all tabs are loaded.

- [ ] 2. **On-Demand Tab Switching UI & Progressive Bulk-Load Triggers**:
  - **Files:** **[NEW]** [useProgressiveTabLoader.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/hooks/useProgressiveTabLoader.ts), **[MODIFY]** [SaveEditorTabs.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorTabs.tsx), [SaveEditorContent.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.tsx), [SaveEditorSearchBar.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.tsx), [useSaveTranslationJob.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/hooks/useSaveTranslationJob.ts), [SaveEditorFooter.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorFooter.tsx), [en.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/en.json), [ja.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/ja.json), [zh.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/zh.json), [vi.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/language-packs/packs/vi.json), [en.sample.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/language-packs/templates/en.sample.json)
  - Keep sidebar strictly 1-to-1 with physical save files; render slot/tab switches inside `SaveEditorTabs` (maintaining 100% key parity across all 5 packs — `en.json`, `ja.json`, `zh.json`, `language-packs/packs/vi.json`, and `language-packs/templates/en.sample.json` — and matching fallback strings verbatim).
  - Centralize single-tab and progressive bulk loading in the canonical `useProgressiveTabLoader` hook (`src/renderer/save-editor/hooks/useProgressiveTabLoader.ts`, shared across `SaveEditorTabs`, `SaveEditorSearchBar`, `useSaveTranslationJob`, and `SaveEditorContent`):
    - Fetches a single unloaded tab via `electronAPI.loadSaveTab`, tracking per-tab monotonic `requestId` so rapid tab switches or file changes discard out-of-order responses.
    - Renders an inline loading indicator and recoverable error state with retry button inside `SaveEditorContent` when the active tab is `'loading'` or `'error'`.
    - Progressively fetches remaining unloaded tabs sequentially via `dispatch.setBulkLoadState(...)`, binding `bulkLoadState.loadedCount / totalCount` to a visible progress indicator with a Cancel button and `aria-disabled` pending guards (aborting cleanly on file switch/unmount/cancel) when the user clicks `All`, initiates global `Search`, starts `Translate`, or triggers `Export JSON` / `Copy JSON`.
  - In `SaveEditorSearchBar.tsx`:
    - Forward `{ allowLargeSaves: true }` to **both** `currentApi.loadSaveData(...)` and `dispatch.setFileLoaded(reloaded, ...)` in the `handleReload` fallback path when `fileStatus.allowLargeSaves === true`.
    - Refactor `buildCurrentExportPayload` (`SaveEditorSearchBar.tsx:304-314`) to `(snapshot: SaveEditorStoreSnapshot = store.getSnapshot()): string | null` (preserving assignability to `SaveEditorAiDialog`'s `buildExportJson: () => string | null` prop at `:577`), checking `if (snapshot.fileStatus.state !== 'loaded') return null;` (never the pre-`await` closure `fileStatus.state`) and passing `dto: snapshot.fileStatus.dto`, `filters: snapshot.filters`, `translations: snapshot.translations`, and `modifiedFields: snapshot.modifiedFields`.
    - In `handleCopyJson` / `handleExportJson`: add `isCopyingJson` state and `aria-disabled={isJsonActionDisabled || isCopyingJson}` on `.copy-save-json-btn` (resetting `isCopyingJson` in **both** `finally` and the file-switch `useEffect`). After `await`ing `useProgressiveTabLoader`, read a fresh `const freshSnap = store.getSnapshot()`, abort/skip `setCopiedJson` and error banner updates if `freshSnap.fileStatus.state !== 'loaded' || freshSnap.fileStatus.dto.fileName !== targetFileName`, invoke `buildCurrentExportPayload(freshSnap)`, and pass `defaultFileName: \`${freshSnap.fileStatus.dto.fileName}.fields.json\`` in `handleExportJson` (never closure `fileStatus.dto.fileName`). Handle `isCancellationError(err)` silently without copying/exporting partial fields, and surface user-visible error feedback plus sanitized `console.warn` on non-cancellation failures without dropping focus.
  - Forward `allowLargeSaves: true` on `loadSaveTab` when `fileStatus.allowLargeSaves === true`, and keep `SaveEditorFooter` saving all accumulated `modifiedFields` across loaded tabs in one atomic `writeSaveData` call.

- [ ] 3. **Renderer Integration & Async Race Tests**:
  - **Files:** **[MODIFY]** [save-editor-store.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.test.tsx), [save-view-model.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.test.ts), [SaveEditorTabs.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorTabs.test.tsx), [SaveEditorContent.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.test.tsx), [SaveEditorSearchBar.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx), [SaveEditorFooter.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorFooter.test.tsx), [useSaveTranslationJob.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/hooks/useSaveTranslationJob.test.ts), [save-editor-integration.test.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/__tests__/save-editor-integration.test.tsx)
  - In `save-editor-store.test.tsx`, verify through the public `ObservableSaveEditorStore` / `useSaveEditorDispatch` / `useSaveEditorSelector` seam:
    - Lazy save resets `activeTabId` to `tabs[0].id` even when switching from an eager save on `'all'`, `togglePin` falls back to `tabs[0].id` on lazy saves, and `renameActiveFile`, `setSaved`, and `setTabLoaded` all preserve `allowLargeSaves: true`.
    - `setTabLoaded` updates the matching `dto.tabs` entry immutably to `{ loaded: true, count: normalizedFields.length }` (including `count: 0` for empty tabs), allocates fresh `Map` references for `pristineFieldsById`, `pristineFieldsByTab`, and `tabLoadStates`, normalizes NFD labels (`'Cafe\u0301'` -> `'Caf\u00e9'`), replaces `dto.fields` / `pristineFieldsById` with zero duplicates when called twice for the same `tabId` (dropping prior field IDs absent in the new payload), preserves snapshot referential identity (`expect(store.getSnapshot()).toBe(prevSnap)`) on stale `fileName` or non-`'loaded'` state, and leaves `modifiedFields` / `dirtyKeys` from other tabs intact.
    - Per-tab selector isolation: transitioning tab `B` (`setTabLoading`/`setTabLoaded`/`setTabError`) preserves strict referential equality (`toBe`) for `useSaveTabLoadState('A')` (including against `IDLE_TAB_LOAD_STATE` when `A` is idle), and `setFileLoading`, `setFileError`, and `setFileIdle` all reset `useSaveBulkLoadState()` to `{ status: 'idle' }` and clear `tabLoadStates`.
    - Switching to an unloaded tab calls `loadSaveTab` once, ignores stale out-of-order responses on rapid switches, and shows retry on error.
  - Verify `buildVisibleTabs` never produces `NaN` when unloaded tabs carry `count: undefined` (emitting `undefined` on `'all'` until all tabs have finite counts, and transitioning `'all'` to `fields.length` once the final unloaded tab finishes loading).
  - Verify dirty edits made in tab A survive switching to and loading tab B, and both dirty deltas flush together on save.
  - Verify selecting `All`, running global `Search`, starting `Translate`, and exporting/copying JSON progressively load all remaining unloaded tabs via `useProgressiveTabLoader`, render progress + Cancel button, guard double-click concurrency (`isCopyingJson`/`isExportingJson`), forward `allowLargeSaves: true` on `handleReload`, and abort/cancel cleanly on file switch without mutating the newly active file's UI state. In `SaveEditorSearchBar.test.tsx`, explicitly assert that triggering Copy JSON and Export JSON on a multi-tab lazy save outputs fields from **all** progressively loaded tabs (not just tab 0) using the post-`await` `freshSnap` `dto` and `defaultFileName`.
  - Combinatorial visit-cap, opaque-blob, and root-key collision matrices remain scoped to Ticket `01`/`02` unit tests.

## Acceptance Criteria
- [ ] Sidebar continues mapping 1-to-1 with physical save files on disk.
- [ ] Lazy saves reset `activeTabId` to the first content tab (`tabs[0].id`), preserve `allowLargeSaves: true` across save, rename, reload, and `setTabLoaded`, and fetch only the requested tab via `save-editor:load-tab` when switching tabs.
- [ ] `SaveEditorStore` updates `SaveEditorStoreState`, `SaveEditorStoreSnapshot`, `buildSnapshot()`, `ObservableSaveEditorStore`, `SaveEditorActionDispatchers`, `SaveEditorStoreProvider`, and `useSaveTabLoadState`/`useSaveBulkLoadState` symmetrically; `setTabLoaded` immutably updates `dto.tabs` (`loaded: true`, exact `count` including `0`), deduplicates `dto.fields` on reload/retry without scanning on first load, clones exposed `Map`s, normalizes labels to NFC, discards stale responses without invalidating snapshots, and preserves cross-tab `modifiedFields`/`dirtyKeys`.
- [ ] Rapid tab switches and file switches discard stale/out-of-order `loadSaveTab` responses, and failed tab loads show a recoverable error with retry.
- [ ] `buildVisibleTabs` renders `NaN`-free tab badges (`count: undefined` on `'all'` while any tab is unloaded without finite count; `fields.length` when all tabs are loaded).
- [ ] Dirty edits across multiple loaded tabs are preserved across tab switches and persisted together in one `writeSaveData` call on save.
- [ ] Selecting `All`, global `Search`, `Translate`, or `Export JSON` / `Copy JSON` progressively loads remaining unloaded tabs via `useProgressiveTabLoader` with visible progress + Cancel control, guards concurrent clicks, aborts cleanly if the user switches files or cancels, and builds Copy/Export JSON payloads from the post-`await` `freshSnap.fileStatus.dto` (including fields from all progressively loaded tabs).
- [ ] Full-stack terminal cutover compilation (`typecheck`, `build:preload`, `build:main`, `copy:assets`, `build:vite`) and renderer Vitest suites pass with zero failures (verifying `dist/` artifact parity across preload, main, locale assets, and Vite renderer; if an Electron runtime smoke harness is available, verify opening a multi-slot JSON save cleanly).

## Verification Command
```bash
npm run typecheck && npm run build:preload && npm run build:main && npm run copy:assets && npm run build:vite && npm run test:vitest -- src/renderer/save-editor/ src/renderer/i18n/locale-strings.test.ts
```
