# PRD: IPC Controller Decomposition, Dead Ring-Buffer Removal, and Instance-Scoped Window Lifecycle

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `HORIZON`
- **Review Status:** `TO_BE_REVIEWED`
- **Reviewed-At-Commit:** `cbdb78b4e4700ad42ded51edeec4941b2206afe5`
- **Upstream Prerequisite:** `docs/specs/35.1-typed-ipc-membrane-and-update-modes/`

## Problem Statement
After Epic `35.1` establishes canonical typed IPC DTOs, centralized `IpcRouter` sender-frame/error-wire enforcement, and persisted startup update modes, two remaining Electron host monoliths and module-global lifecycle patterns still impede maintainability, test isolation, and macOS window behavior:

1. **Multi-Concern IPC Controller Monoliths & Orphan Ring Buffer:**
   - `SaveEditorIpcController` (`~1,292` lines, with a `~2,774`-line test file) bundles four disjoint concerns and mutable state maps inside one class: save-folder/save-file CRUD and load cancellation, save-editor batch translation/provider configuration/cache endpoints, multi-window `BrowserWindow` creation and crash recovery, and an unexposed console `logBuffer` (`CircularRingBuffer<string>`) with zero production callers.
   - Once `SaveEditorIpcController.logBuffer` is removed, `src/shared/ring-buffer.ts` (`CircularRingBuffer<T>`) has zero production callers anywhere in the repository.
   - `AddonsIpcController` (`~1,239` lines) carries unused dual positional-vs-object argument branching across handlers whose preload callers always send one deterministic wire shape, and subscribes to `addonHostService.onTaskEvent(...)` without exposing or wiring a `dispose()` teardown hook during `before-quit`.
2. **Module-Global Window State, Import-Time IPC Side Effects, Raw DB Reads & Missing macOS `activate`:**
   - Main window and tray management (`src/main/window/main-window.ts`) relies on module-scoped mutable singletons (`tray`, `minimizeToTray`, `isHiddenToTray`, `isQuitting`, `mainWindow`, `pathsConfig`, `electronApp`, plus `_resetMainWindowStateForTesting`), registers `ipcMain.on('set-minimize-to-tray', ...)` at module import time outside `IpcRouter`, reads raw `paths.dbFile` synchronously via `fsSync.readFileSync`, attaches `session.defaultSession.webRequest.onHeadersReceived` and `app.on('before-quit')` on every window creation (leaking duplicate listeners across recreations), runs synchronous temp-file writability probes during startup, and omits `app.on('activate')` window recreation on macOS.
   - `AppIpcController.initStartupAutoLaunch()` similarly bypasses `libraryState.resolveLibraryConfig()` by reading `paths.dbFile` synchronously via `fsSync.readFileSync`.

## Solution
Decompose monolithic host IPC controllers, remove orphan dead utilities, and encapsulate main-window/tray lifecycle inside a hermetic, instance-scoped controller:

1. **Decompose Save-Editor IPC, Streamline Add-on IPC & Delete Orphan Ring Buffer (`Ticket 01`):**
   - Split `SaveEditorIpcController` into three single-responsibility host modules: save-file/folder CRUD & load cancellation controller, save-translation batch/config/cache controller, and save-editor `BrowserWindow` lifecycle/crash-recovery manager.
   - Remove the unexposed `logBuffer` / `getLogBuffer` / `getLogEntries` capture from save-editor window management and delete `src/shared/ring-buffer.ts` and `src/shared/ring-buffer.test.ts` (zero remaining production callers).
   - Remove unused dual positional-vs-object argument branches across `AddonsIpcController` to match `src/preload.ts` wire shapes 1-to-1, and expose `dispose()` on `AddonsIpcController` / `IpcRouter` wired into `createBeforeQuitFlushHandler` so task event subscriptions tear down cleanly on quit.
2. **Encapsulate Instance-Scoped `MainWindowController`, Eliminate Raw DB Reads & Add macOS `activate` (`Ticket 02`):**
   - Replace module-global state and `_resetMainWindowStateForTesting` in `main-window.ts` with an instance-scoped `MainWindowController`, preserving 100% of Epic `41` post-update silent taskbar-minimized relaunch (`--updated`), explicit `isHiddenToTray`, `focusMainWindow()`, `isMainWindowFocused()`, and `SystemNotificationService` integration.
   - Move `set-minimize-to-tray` registration out of module import scope into `AppIpcController` (routed through `35.1`'s `IpcRouter` sender-frame guard).
   - Replace synchronous raw `fsSync.readFileSync(paths.dbFile)` calls in both `MainWindowController` (`minimizeToTray`) and `AppIpcController` (`autoLaunch`) with async `libraryState.resolveLibraryConfig()` hydration during `startMainRuntime`.
   - Attach `session.defaultSession.webRequest.onHeadersReceived` once per session, unsubscribe window-scoped `before-quit` handlers when windows close, convert synchronous startup writability probes to async non-blocking diagnostics, and register `app.on('activate')` to recreate the main window on `darwin` when zero windows are open.

## User Stories
1. As a YumeShelf maintainer working on save-file CRUD, save translation, or save-editor crash recovery, I want isolated single-responsibility controllers and test suites without navigating 1,292-line multi-concern files.
2. As a macOS or multi-window desktop user, I want clicking the dock icon when all windows are closed to recreate the main window cleanly without leaking session CSP hooks or quit listeners, and without synchronous disk stalls during boot.

## Implementation Decisions
- **Single-Secret Controller Boundaries:** Each split save-editor module owns exactly one mutable state cluster and axis of change (`activeLoads` for save-file CRUD, `activeTranslations` for save-translation IPC, `openWindows` for save-editor window lifecycle).
- **Deterministic Listener Ownership:** `IpcRouter.dispose()` aggregates controller teardown (including `AddonsIpcController.dispose()` and active download/translation abort cleanup) and integrates into `createBeforeQuitFlushHandler`.
- **Instance-Scoped Window Controller:** `MainWindowController` owns `mainWindow`, `tray`, `minimizeToTray`, `isHiddenToTray`, `isQuitting`, and `cspInstalled` as instance fields, receiving initial `minimizeToTray` from `libraryState.resolveLibraryConfig()` at startup.

## Upstream Assumptions
> *(Required under `!FUT` / `Spec Depth: HORIZON`; run `!REC docs/specs/35.2-controller-decomposition-and-window-lifecycle` after Epic `35.1` lands before deep review or implementation)*
- Epic `35.1` (`docs/specs/35.1-typed-ipc-membrane-and-update-modes/`) has landed with canonical `IpcInvokeChannelMap` / `IpcSendChannelMap`, centralized `IpcRouter` sender-frame guard and wire error envelope, typed `RegisterIpcOptions` / `MainRuntimeConfig`, and dead-channel cleanup.
- Epic `41` (`v3.7.0`) `--updated` taskbar-minimized relaunch, explicit `isHiddenToTray`, `focusMainWindow()`, `isMainWindowFocused()`, and `SystemNotificationService` contracts remain active on `main`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - Remove unexposed `SaveEditorIpcController` console `logBuffer` capture (`getLogBuffer` / `getLogEntries`) and delete orphan `src/shared/ring-buffer.ts` + `src/shared/ring-buffer.test.ts` (zero production callers).
  - Remove unused dual positional-vs-object IPC argument branches from `AddonsIpcController` in favor of the single canonical wire shapes emitted by `src/preload.ts`.
  - Relocate `set-minimize-to-tray` into `AppIpcController` (guarded by `IpcRouter`) and hydrate `minimizeToTray` / `autoLaunch` via async `libraryState.resolveLibraryConfig()` instead of raw synchronous `library_db.json` reads.
  - Recreate the main window on macOS `activate` when `BrowserWindow.getAllWindows().length === 0`.

## Testing Decisions
- **Isolated Controller & Hermetic Window Tests:** Verify 100% behavioral parity across split save-editor modules, `AddonsIpcController.dispose()` listener cleanup, `MainWindowController` tray/close/`--updated` transitions, CSP `onHeadersReceived` idempotence across window recreations, `darwin` `activate` recreation without `vi.hoisted` module-global resets, and async `autoLaunch` hydration parity (including updating `tests/settings-sync.test.js`).

## Out of Scope
- Typed IPC DTO reconciliation, centralized `IpcRouter` ingress membrane / `IpcDomainError` wire envelope, and backend startup update-mode persistence (covered by upstream `35.1`).
- Renderer state normalization and React UI decomposition (covered by downstream `36`).

## Tickets
- `01` — Split Save-Editor IPC Monolith, Streamline Add-on IPC Envelopes & Dispose, and Delete Orphan Ring Buffer (`tickets/01-split-save-editor-ipc-and-streamline-addons-controller.md`)
- `02` — Encapsulate Instance-Scoped `MainWindowController`, Async Config Hydration, and macOS `activate` Lifecycle (`tickets/02-encapsulate-main-window-controller-and-macos-activate.md`)
