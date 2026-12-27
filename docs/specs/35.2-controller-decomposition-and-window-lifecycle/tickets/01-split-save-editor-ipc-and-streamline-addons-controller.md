# 01 — Split Save-Editor IPC Monolith, Streamline Add-on IPC Envelopes & Dispose, and Delete Orphan Ring Buffer

## Epic
PRD: IPC Controller Decomposition, Dead Ring-Buffer Removal, and Instance-Scoped Window Lifecycle (`35.2`)

## Status
planned

## Blocked by
None — can start immediately once upstream Epic `35.1` lands and `!REC` concretizes this spec

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Split Save-Editor IPC Monolith Into Three Focused Host Modules & Remove Unused `logBuffer`**:
  - **Target Area / Seam:** Main save-editor IPC controllers, save-editor window manager, and `IpcRouter` controller wiring (TBD post-`!REC` after `35.1`)
  - Split the multi-concern `SaveEditorIpcController` into three single-responsibility modules registered cleanly through `IpcRouter`:
    - Save-file & folder CRUD controller (save-folder resolution/override/open/select, JSON export, list/load/cancel-load/write/rename/delete save files, clear ES3 password; owns `activeLoads` map).
    - Save-translation IPC controller (batch translate/cancel, translation config get/update/test, cache stats/clear, load/save translations; owns `activeTranslations` map).
    - Save-editor window manager (`save-editor:open-window`, `openWindows` map, navigation guard attachment, `render-process-gone` crash recovery dialog).
  - Remove unexposed console `logBuffer` capture (`getLogBuffer`, `getLogEntries`) and `diagnosticBufferCapacity` option plumbing.
- [ ] 2. **Delete Orphan `CircularRingBuffer` Utility**:
  - **Target Area / Seam:** Shared ring-buffer utility and its unit test (`src/shared/ring-buffer.ts`, `src/shared/ring-buffer.test.ts` — verify zero callers remain post-`!REC`)
  - Delete `CircularRingBuffer<T>` and its test suite once `SaveEditorIpcController.logBuffer` is removed, confirming zero remaining imports across `src/`, `packages/`, and `tests/`.
- [ ] 3. **Streamline Add-on IPC Single-Envelope Handlers & Wire `dispose()` Teardown**:
  - **Target Area / Seam:** Main add-ons IPC controller, `IpcRouter` lifecycle disposal, and `before-quit` flush wiring (TBD post-`!REC` after `35.1`)
  - Remove unused dual positional-vs-object argument parsing branches across add-on IPC handlers so each channel accepts exclusively the single canonical wire shape emitted by `src/preload.ts` (matching `35.1`'s `IpcInvokeChannelMap`).
  - Expose `dispose()` on `AddonsIpcController` (calling `unsubscribeTaskEvents()` and clearing the reference) and aggregate controller teardown on `IpcRouter.dispose()`, wired into `createBeforeQuitFlushHandler`.
- [ ] 4. **Focused Controller & Teardown Test Parity**:
  - **Target Area / Seam:** Split save-file IPC, save-translation IPC, save-window manager, add-on IPC, and quit-teardown test suites (TBD post-`!REC`)
  - Carry forward 100% of existing behavioral, security, and redaction assertions across the split save-editor test suites, update add-on IPC tests to canonical single-envelope calls, and verify `dispose()` unsubscribes task event broadcasting cleanly on quit.

## Acceptance Criteria
- [ ] Save-file/folder CRUD, save-editor translation IPC, and save-editor `BrowserWindow` lifecycle live in separate single-responsibility modules with isolated test suites and zero behavioral regression.
- [ ] Unexposed console `logBuffer` capture and orphan `src/shared/ring-buffer.ts` (+ test) are deleted with zero dangling references.
- [ ] `AddonsIpcController` enforces single canonical wire envelopes per channel matching `src/preload.ts` and unsubscribes task event listeners deterministically via `dispose()` during app shutdown.
- [ ] Execute automated verification command: workspace builds, strict typecheck, and full unit/integration test suites pass.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit
```
