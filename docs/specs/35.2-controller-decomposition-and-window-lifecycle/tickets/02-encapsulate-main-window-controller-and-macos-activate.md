# 02 — Encapsulate Instance-Scoped `MainWindowController`, Async Config Hydration, and macOS `activate` Lifecycle

## Epic
PRD: IPC Controller Decomposition, Dead Ring-Buffer Removal, and Instance-Scoped Window Lifecycle (`35.2`)

## Status
planned

## Blocked by
- `01` — Split Save-Editor IPC Monolith, Streamline Add-on IPC Envelopes & Dispose, and Delete Orphan Ring Buffer

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Instance-Scoped `MainWindowController` Preserving Epic `41` Post-Update & Tray Semantics**:
  - **Target Area / Seam:** Main window/tray controller, main composition root, app IPC controller, and app lifecycle coordinator (TBD post-`!REC` after `35.1`)
  - Encapsulate `tray`, `minimizeToTray`, `isHiddenToTray`, `isQuitting`, `mainWindow`, and `cspInstalled` inside an instance-scoped `MainWindowController` (removing all module-global variables and `_resetMainWindowStateForTesting`).
  - Preserve 100% of Epic `41` runtime contracts: `--updated` silent taskbar-minimized relaunch (overriding `--minimized` and `minimizeToTray`), explicit `isHiddenToTray` tracking, `focusMainWindow()`, `isMainWindowFocused()`, and `SystemNotificationService` focus-suppression / click-activation integration.
  - Relocate `set-minimize-to-tray` registration out of module import scope in `main-window.ts` into `AppIpcController` (guarded by `35.1`'s `IpcRouter` sender-frame membrane), delegating to `mainWindowController.setMinimizeToTray(enabled)`.
- [ ] 2. **Eliminate Synchronous Raw `library_db.json` Reads & Convert Startup Probes to Async**:
  - **Target Area / Seam:** `MainWindowController` initialization, `AppIpcController.initStartupAutoLaunch()`, `startMainRuntime()`, and startup writability diagnostics (TBD post-`!REC`)
  - Hydrate both initial `minimizeToTray` (`MainWindowController`) and startup `autoLaunch` (`AppIpcController`) asynchronously from `libraryState.resolveLibraryConfig()` during `startMainRuntime()` instead of calling `fsSync.readFileSync(paths.dbFile)` directly.
  - Convert synchronous `probeWritableDir` / `logStartupDiagnostics` temp-file probes to async `node:fs/promises` non-blocking diagnostics.
- [ ] 3. **Session/Quit Listener Idempotence & macOS `activate` Window Recreation**:
  - **Target Area / Seam:** Main window CSP `onHeadersReceived` hook, window-scoped quit handlers, and `darwin` `app.on('activate')` handler (TBD post-`!REC`)
  - Register `session.defaultSession.webRequest.onHeadersReceived` at most once per session (not once per window creation).
  - Unsubscribe window-scoped `before-quit` handlers when a window closes so repeated window creation never leaks listeners.
  - Register `app.on('activate')` on `darwin` to recreate the main window via `MainWindowController` when `BrowserWindow.getAllWindows().length === 0`.
- [ ] 4. **Hermetic Window/Tray Lifecycle & Settings-Sync Tests**:
  - **Target Area / Seam:** Main window unit tests, app-lifecycle unit tests, and legacy `tests/settings-sync.test.js` (TBD post-`!REC`)
  - Test `MainWindowController` isolation (two independent instances share zero state), `--updated` / `isHiddenToTray` / tray minimize-close-restore transitions, CSP `onHeadersReceived` single-registration idempotence across window recreations, `before-quit` listener cleanup on window close, async startup probe diagnostics, and `darwin` `activate` window recreation without `vi.hoisted` global-reset workarounds.
  - Update `tests/settings-sync.test.js` to verify async `autoLaunch` hydration through injected `libraryState.resolveLibraryConfig()`.

## Acceptance Criteria
- [ ] Main window management has zero module-global mutable state, zero import-time `ipcMain` registrations, and zero synchronous raw `library_db.json` file reads across both `main-window.ts` and `app.controller.ts`.
- [ ] Epic `41` `--updated` taskbar-minimized relaunch, explicit `isHiddenToTray`, `focusMainWindow()`, `isMainWindowFocused()`, and OS notification activation behavior remain intact.
- [ ] Recreating the main window (including via macOS `activate`) never duplicates `onHeadersReceived` or `before-quit` listeners, and startup writability probes run asynchronously.
- [ ] Execute automated verification command: workspace builds, strict typecheck, and full unit/integration test suites pass.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit
```
