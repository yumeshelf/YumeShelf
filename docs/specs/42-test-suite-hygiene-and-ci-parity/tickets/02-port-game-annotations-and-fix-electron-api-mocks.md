# 02 — Port `game-annotations.test.js` Parity & Fix Drifted `ElectronAPI` Mocks

## Epic
PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

## Status
planned

## Blocked by
- `None — can start immediately`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Port the final uncovered root-resolution assertions from the sole `.ts`-importing legacy JS test into Vitest, fix live phantom/stale `ElectronAPI` mock shapes across all drifted renderer test sites, and strip unused copy-pasted `clearSaveEs3Password` stubs without introducing a monolithic shared mock.

- [x] 1. **Port uncovered `annotateGamesForDisplay` cases and delete `tests/game-annotations.test.js`**:
  - **Files:**
    - **[MODIFY]** [game-annotations.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/game-annotations.test.ts)
    - **[DELETE]** [game-annotations.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/game-annotations.test.js)
  - Port every assertion not already covered in `src/renderer/game-annotations.test.ts` (use `it.each` where input rows share the same flow):
    1. Multi-library root ownership resolution (`D:\Games\H Games` + `D:\Games\Wuthering Waves Game`).
    2. Sibling prefix false-collision avoidance (`D:\Games\Lib` vs `D:\Games\Lib2`).
    3. Nested library longest-prefix matching (`D:\Games` vs `D:\Games\SubFolder\SpecialLib`).
    4. Root segment deduplication when game `relativePath` equals root folder name.
    5. Case-insensitive matching preserving original configured root casing (`D:\Games\MyLibrary` vs `d:\games\mylibrary\sub\game`).
    6. Defensive `null` / `undefined` inputs returning `[]`, `null` elements preserved, and recursive annotation propagation to `primaryInstance` and `instances[]`.
  - Also add `parentLocationLabel` (`'H Games/Action'`) and `relativePathFullDisplay` (`'/H Games/Action/Game1'`) assertions to the existing single-library case in `src/renderer/game-annotations.test.ts` for 100% assertion parity with `tests/game-annotations.test.js:21-22`.
  - Keep existing `buildDuplicateChipLabel`, `buildPathSubtitle`, `buildDuplicateSignature`, and Linux case-sensitive tests intact.
- [x] 2. **Fix drifted phantom methods and stale `LanguageState` shapes across all 7 renderer mock sites**:
  - **Files:**
    - **[MODIFY]** [entrypoint-cutover.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/entrypoint-cutover.test.tsx)
    - **[MODIFY]** [UpdatesReviewModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/UpdatesReviewModal.test.tsx)
    - **[MODIFY]** [useLibraryActions.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useLibraryActions.test.ts)
    - **[MODIFY]** [path-dnd.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/path-dnd.test.tsx)
    - **[MODIFY]** [save-editor-integration.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/__tests__/save-editor-integration.test.tsx)
    - **[MODIFY]** [WelcomeScreen.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/WelcomeScreen.test.tsx)
    - **[MODIFY]** [SearchBar.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/SearchBar.test.tsx)
  - **Canonical Type Import Guard:** Every updated `getLanguageState` mock fixture MUST validate against `LanguageState` (`src/shared/types/ipc.d.ts:52-59`: `repoUrl`, `manifestUrl`, `appVersion`, `builtIn`, `installed`, `locales`) and `LanguagePackMeta` (`src/shared/types/ipc.d.ts:39-50`: `code`, `bcp47`, `englishName`, `nativeName`, `packVersion`, `source`) using `satisfies LanguageState` (and `satisfies LanguagePackMeta` for pack entries). Import `LanguageState` and `LanguagePackMeta` **strictly from `src/shared/types/ipc`** (matching `src/renderer/components/modals/LanguagePackModal.test.tsx:6-12`) — do **NOT** import the shadowed, looser `LanguagePackMeta` (which allows `readonly strings?: Record<string, unknown>`) or `LanguageStatePayload` (all fields optional) from `src/renderer/i18n/locale-strings.ts:23-39`.
  - In `entrypoint-cutover.test.tsx` (`createMockElectronAPI` around lines 55-90):
    - Remove phantom methods absent from `src/shared/types/ipc.d.ts` (`getLibraryConfig`, `onGameStarted`, `onPlaytimeUpdated`, `onLibraryUpdated`). Confirm zero production or test assertions in `entrypoint-cutover.test.tsx` depend on those removed phantom names; if a test reads/asserts any of them, update it to match the real `ElectronAPI` contract in `src/shared/types/ipc.d.ts` (`onAppUpdateStatus`, `onGameStopped`, `onGamePlaytimeUpdated`, etc.).
    - Update mocked `getLanguageState` payload to satisfy `LanguageState` and `LanguagePackMeta` imported from `src/shared/types/ipc`.
    - Also remove its unused `clearSaveEs3Password` stub in this edit (counted among the 12 files in Deliverable 3).
  - In `UpdatesReviewModal.test.tsx` (`createMockElectronAPI` lines 21-41):
    - Update mocked `getLanguageState` payload to satisfy `LanguageState` imported from `src/shared/types/ipc` instead of stale `activeLocale`/`fallbackLocale`.
    - Preserve the intentional `openExternalUrl: undefined` override test at line 164 covering the missing-handler fallback.
  - In `useLibraryActions.test.ts` (lines 65-68):
    - Replace stale `{ builtIn: [{ code: 'en', name: 'English' }], installed: [{ code: 'ja', name: 'Japanese' }] }` with a full `satisfies LanguageState` payload using valid `LanguagePackMeta` fields (`bcp47`, `englishName`, `nativeName`, `packVersion`, `source`), and remove its unused `clearSaveEs3Password` stub in the same edit.
  - In `path-dnd.test.tsx` (line 87):
    - Replace incomplete `{ builtIn: [{ code: 'en', nativeName: 'English' }], installed: [] }` with a full `satisfies LanguageState` payload using valid `LanguagePackMeta` fields, and remove its unused `clearSaveEs3Password` stub in the same edit.
  - In `save-editor-integration.test.tsx` (lines 918-921):
    - Replace `{ builtIn: [], installed: [{ code: 'vi', strings: viPack.strings }] }` with a full `satisfies LanguageState` payload by placing `viPack.strings` under `locales: { vi: viPack.strings }` and populating valid `LanguagePackMeta` fields on `installed[0]` (preserving exact runtime behavior because `src/renderer/i18n/locale-strings.ts:148-195` checks `state.locales[matched.code]` before falling back). Remove its unused `clearSaveEs3Password` stub (line 101) in the same edit.
  - In `WelcomeScreen.test.tsx` (lines 24-43):
    - Complete the `getLanguageState` payload (`repoUrl`, `manifestUrl`, `appVersion`, and `LanguagePackMeta` fields `bcp47`, `packVersion`, `source`) and validate via `satisfies LanguageState`.
  - In `SearchBar.test.tsx` (lines 412-423):
    - Keep the existing inline `(window as unknown as { electronAPI?: unknown }).electronAPI` assignment (no helper rewrite) and update `.mockResolvedValue({ ... } satisfies LanguageState)` with required `repoUrl`, `manifestUrl`, `appVersion`, `builtIn`, `installed` (using valid `LanguagePackMeta` fields), and `locales`.
- [x] 3. **Remove unused copy-pasted `clearSaveEs3Password` stubs from 12 unrelated renderer test files**:
  - **Files (8 remaining files; the other 4 are updated alongside Deliverable 2 above):**
    - **[MODIFY]** [AboutModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AboutModal.test.tsx)
    - **[MODIFY]** [LanguagePackModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/LanguagePackModal.test.tsx)
    - **[MODIFY]** [SettingsModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.test.tsx)
    - **[MODIFY]** [LibraryGrid.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/LibraryGrid.test.tsx)
    - **[MODIFY]** [useBootstrapLibrary.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts)
    - **[MODIFY]** [SaveEditorFooter.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorFooter.test.tsx)
    - **[MODIFY]** [SaveEditorSearchBar.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx)
    - **[MODIFY]** [App.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/App.test.tsx)
    - *(Note: `entrypoint-cutover.test.tsx`, `useLibraryActions.test.ts`, `path-dnd.test.tsx`, and `save-editor-integration.test.tsx` are files 9–12; remove their `clearSaveEs3Password` stubs in the same edit as their Deliverable 2 updates above.)*
  - Do NOT touch [SaveEditorContent.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.test.tsx), which covers the sole renderer caller (`SaveEditorContent.tsx:621-622`).
  - Do NOT introduce a shared 137-member `createMockElectronAPI` helper. Keep minimal per-file stubs and existing `satisfies Partial<ElectronAPI>` / `Pick<ElectronAPI, ...>` conventions.

## Acceptance Criteria
- [x] All 6 uncovered `annotateGamesForDisplay` scenarios (plus `parentLocationLabel` and `relativePathFullDisplay` assertions on the existing single-library case) from `tests/game-annotations.test.js` pass in `src/renderer/game-annotations.test.ts`, and `tests/game-annotations.test.js` is deleted.
- [x] Zero occurrences of phantom IPC names (`getLibraryConfig`, `onGameStarted`, `onPlaytimeUpdated`, `onLibraryUpdated`) remain in `src/renderer/entrypoint-cutover.test.tsx`.
- [x] All 7 renderer `getLanguageState` mock sites (`entrypoint-cutover.test.tsx`, `UpdatesReviewModal.test.tsx`, `useLibraryActions.test.ts`, `path-dnd.test.tsx`, `save-editor-integration.test.tsx`, `WelcomeScreen.test.tsx`, `SearchBar.test.tsx`) return schema-valid `LanguageState` objects validated via `satisfies LanguageState` (and `satisfies LanguagePackMeta` for pack entries) imported strictly from `src/shared/types/ipc` (with `save-editor-integration.test.tsx` placing `viPack.strings` under `locales: { vi: viPack.strings }` and `UpdatesReviewModal.test.tsx` preserving its `openExternalUrl: undefined` fallback test).
- [x] `clearSaveEs3Password` appears in renderer tests only inside `src/renderer/save-editor/components/SaveEditorContent.test.tsx`.
- [x] Execute automated verification command and confirm zero failures in `typecheck`, `test:vitest`, and `test:node`.

## Verification Command
```bash
npm run typecheck && npm run test:vitest && npm run test:node
```
