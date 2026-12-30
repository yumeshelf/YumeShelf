# 02 — Port `game-annotations.test.js` Parity & Fix Drifted `ElectronAPI` Mocks

## Epic
PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

## Status
planned

## Blocked by
- `None — can start immediately`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Port the final uncovered root-resolution assertions from the sole `.ts`-importing legacy JS test into Vitest, fix live phantom/stale `ElectronAPI` mock shapes, and strip unused copy-pasted `clearSaveEs3Password` stubs without introducing a monolithic shared mock.

- [ ] 1. **Port uncovered `annotateGamesForDisplay` cases and delete `tests/game-annotations.test.js`**:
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
  - Keep existing `buildDuplicateChipLabel`, `buildPathSubtitle`, `buildDuplicateSignature`, and Linux case-sensitive tests intact.
- [ ] 2. **Fix drifted phantom methods and stale `LanguageState` shapes in renderer mocks**:
  - **Files:**
    - **[MODIFY]** [entrypoint-cutover.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/entrypoint-cutover.test.tsx)
    - **[MODIFY]** [UpdatesReviewModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/UpdatesReviewModal.test.tsx)
  - In `entrypoint-cutover.test.tsx` (`createMockElectronAPI` around lines 55-90):
    - Remove phantom methods absent from `src/shared/types/ipc.d.ts` (`getLibraryConfig`, `onGameStarted`, `onPlaytimeUpdated`, `onLibraryUpdated`). Confirm zero production or test assertions in `entrypoint-cutover.test.tsx` depend on those removed phantom names; if a test reads/asserts any of them, update it to match the real `ElectronAPI` contract in `src/shared/types/ipc.d.ts` (`onAppUpdateStatus`, `onGameStopped`, `onGamePlaytimeUpdated`, etc.).
    - Update mocked `getLanguageState` payload to match `LanguageState` (`repoUrl`, `manifestUrl`, `appVersion`, `builtIn`, `installed`, `locales`) and `LanguagePackMeta` (`code`, `bcp47`, `englishName`, `nativeName`, `packVersion`, `source`) at [ipc.d.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts).
  - In `UpdatesReviewModal.test.tsx` (`createMockElectronAPI` lines 21-41):
    - Update mocked `getLanguageState` payload to match `LanguageState` (`repoUrl`, `manifestUrl`, `appVersion`, `builtIn`, `installed`, `locales`) instead of stale `activeLocale`/`fallbackLocale`.
    - Preserve the intentional `openExternalUrl: undefined` override test at line 164 covering the missing-handler fallback.
- [ ] 3. **Remove unused copy-pasted `clearSaveEs3Password` stubs from 12 unrelated renderer test files**:
  - **Files:**
    - **[MODIFY]** [AboutModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AboutModal.test.tsx)
    - **[MODIFY]** [LanguagePackModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/LanguagePackModal.test.tsx)
    - **[MODIFY]** [path-dnd.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/path-dnd.test.tsx)
    - **[MODIFY]** [SettingsModal.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.test.tsx)
    - **[MODIFY]** [LibraryGrid.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/LibraryGrid.test.tsx)
    - **[MODIFY]** [useBootstrapLibrary.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts)
    - **[MODIFY]** [useLibraryActions.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useLibraryActions.test.ts)
    - **[MODIFY]** [SaveEditorFooter.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorFooter.test.tsx)
    - **[MODIFY]** [SaveEditorSearchBar.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx)
    - **[MODIFY]** [save-editor-integration.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/__tests__/save-editor-integration.test.tsx)
    - **[MODIFY]** [App.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/App.test.tsx)
    - *(Note: `entrypoint-cutover.test.tsx` is the 12th file; remove its `clearSaveEs3Password` stub in Deliverable 2 above.)*
  - Do NOT touch [SaveEditorContent.test.tsx](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.test.tsx), which covers the sole renderer caller (`SaveEditorContent.tsx:621-622`).
  - Do NOT introduce a shared 137-member `createMockElectronAPI` helper. Keep minimal per-file stubs and existing `satisfies Partial<ElectronAPI>` / `Pick<ElectronAPI, ...>` conventions.

## Acceptance Criteria
- [ ] All 6 uncovered `annotateGamesForDisplay` scenarios from `tests/game-annotations.test.js` pass in `src/renderer/game-annotations.test.ts`, and `tests/game-annotations.test.js` is deleted.
- [ ] Zero occurrences of phantom IPC names (`getLibraryConfig`, `onGameStarted`, `onPlaytimeUpdated`, `onLibraryUpdated`) remain in `src/renderer/entrypoint-cutover.test.tsx`.
- [ ] Both `entrypoint-cutover.test.tsx` and `UpdatesReviewModal.test.tsx` return schema-valid `LanguageState` objects matching `src/shared/types/ipc.d.ts` (validated via `satisfies LanguageState`), and `UpdatesReviewModal.test.tsx` preserves its `openExternalUrl: undefined` fallback test.
- [ ] `clearSaveEs3Password` appears in renderer tests only inside `src/renderer/save-editor/components/SaveEditorContent.test.tsx`.
- [ ] Execute automated verification command and confirm zero failures in `typecheck`, `test:vitest`, and `test:node`.

## Verification Command
```bash
npm run typecheck && npm run test:vitest && npm run test:node
```
