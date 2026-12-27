# 02 — Encapsulate `createMainWindowController`, Read-Only Startup Config, `get-icon` Registrar Reuse, and macOS `activate`

## Epic
PRD: IPC Controller Decomposition, Dead Ring-Buffer Removal, and Instance-Scoped Window Lifecycle (`35.2`)

## Status
planned

## Blocked by
- `01` — Extract Shared Ingress Guards, Split Save-Editor IPC, Streamline Add-on IPC & Dispose, and Delete Orphan Ring Buffer

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Add Pure Read-Only Startup Config Helper**:
  - **Files:**
    - **[NEW]** [`src/main/core/startup-config.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/startup-config.ts) *(Replaces synchronous `fsSync.readFileSync(paths.dbFile)` in [app.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts) and [main-window.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts))*
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/main/ipc/types.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/types.ts)
  - Make `src/main/core/startup-config.ts` the single owning leaf module exporting:
    ```ts
    export type DevAutoLaunchState = 'off' | 'on' | 'minimized';

    export function parseAutoLaunchSetting(configVal: unknown): {
      openAtLogin: boolean;
      args: string[];
      value: DevAutoLaunchState;
    };

    export function readInitialStartupConfig(
      dbFilePath?: string,
    ): Promise<{ minimizeToTray: boolean; autoLaunch: DevAutoLaunchState }>;
    ```
  - Implement `readInitialStartupConfig(dbFilePath?: string)` using `node:fs/promises`:
    - Pure read-only (never calls `saveDB`, never returns `null` when `--welcome` / `-w` is set; note this reads raw boot flags only and does not replace `libraryState.loadDB()`'s `schemaVersion` validation/migration path).
    - Guard parsed JSON with `isPlainObject` (`src/shared/object-guards.ts`): `const root = isPlainObject(data) ? data : {}; const config = isPlainObject(root.config) ? root.config : {};`.
    - Reads `config.minimizeToTray === true` for `minimizeToTray`, and `config.autoLaunch ?? root.autoLaunch` (preserving legacy top-level fallback from `app.controller.ts:91`) parsed via `parseAutoLaunchSetting`.
    - On missing file (`ENOENT`) or omitted `dbFilePath`, return `{ minimizeToTray: false, autoLaunch: 'off' }` silently (normal fresh-install boot); on malformed JSON or non-`ENOENT` read errors, log a sanitized warning (using `sanitizeAndRedactText` / `extractRedactedSanitizedCauseChain`) and return `{ minimizeToTray: false, autoLaunch: 'off' }`.
  - In `src/main/ipc/controllers/app.controller.ts`: remove `private parseAutoLaunchSetting` (`app.controller.ts:72-82`) and `fsSync.readFileSync(paths.dbFile)` from `initStartupAutoLaunch()`, import `parseAutoLaunchSetting` and `type DevAutoLaunchState` directly from `../../core/startup-config`, and reuse `parseAutoLaunchSetting` in the `set-auto-launch` handler (`app.controller.ts:195`).
  - In `src/main/ipc/types.ts`: import `type { DevAutoLaunchState } from '../core/startup-config'` (keeping `ipc/types.ts` free of imports from `ipc/controllers/*`) and accept optional `initialAutoLaunch?: DevAutoLaunchState` and `onSetMinimizeToTray?: (enabled: boolean) => void` on `RegisterIpcOptions`.
  - Sync `autoLaunch` inside `AppIpcController.initStartupAutoLaunch()` (called from `registerHandlers()`), distinguishing omitted `initialAutoLaunch === undefined` from explicit `'off' | 'on' | 'minimized'`:
    - When `this.options.initialAutoLaunch === undefined`, set `this.devAutoLaunchState = 'off'` and `return` early from `initStartupAutoLaunch()` **without** calling `app.setLoginItemSettings(...)` (preserving brownfield non-mutating behavior for direct `registerMainIpc` / `AppIpcController` callers and `app.controller.test.ts:287-327`, while `startMainRuntime()` always passes the resolved `initialStartupConfig.autoLaunch`).
    - When `this.options.initialAutoLaunch !== undefined`, parse via `parseAutoLaunchSetting(this.options.initialAutoLaunch)`:
      - In dev mode (`!app.isPackaged`), set `this.devAutoLaunchState = value`.
      - In packaged mode (`app.isPackaged`), retain the `if (typeof app?.setLoginItemSettings === 'function')` guard and **`try/catch` containment** around `app.setLoginItemSettings({ openAtLogin, args })`, logging `console.error('[AUTO-LAUNCH][STARTUP] Failed to sync autoLaunch settings:', { errorChain: extractRedactedSanitizedCauseChain(error) })` on failure so an OS autostart error never aborts registration of subsequent IPC handlers.
  - Register `ipcRegistrar.on('set-minimize-to-tray', (_event, enabled) => { onSetMinimizeToTray?.(Boolean(enabled)); })` inside `AppIpcController.registerHandlers()` (routed through `IpcRouter`'s sender-frame guard).
- [ ] 2. **Encapsulate `createMainWindowController` & Async Startup Diagnostics**:
  - **Files:**
    - **[MODIFY]** [`src/main/window/main-window.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts)
  - Replace all module-global mutable state (`tray`, `minimizeToTray`, `isHiddenToTray`, `isQuitting`, `mainWindow`, `pathsConfig`, `electronApp`, `senderGuardOptions`), `_resetMainWindowStateForTesting`, and import-time `ipcMain.on('set-minimize-to-tray', ...)` with factory `createMainWindowController(deps?: MainWindowControllerDeps)` (using import-aliased Electron defaults to avoid shadowing and preserve zero explicit `any`; preserve the exported `revealAndFocusWindow` helper):
    ```ts
    export interface MainWindowControllerDeps {
      BrowserWindow?: typeof ElectronBrowserWindow;
      Tray?: typeof ElectronTray;
      Menu?: typeof ElectronMenu;
      session?: Pick<typeof electronSession, 'defaultSession'>;
      shell?: typeof electronShell;
      dialog?: typeof electronDialog;
    }

    export interface MainWindowController {
      createMainWindow(options: CreateMainWindowOptions): BrowserWindow;
      focusMainWindow(): boolean;
      isMainWindowFocused(): boolean;
      setMinimizeToTray(enabled: boolean): void;
      isHiddenToTray(): boolean;
      isQuitting(): boolean;
      getMainWindow(): BrowserWindow | null;
    }
    ```
  - Add `initialMinimizeToTray?: boolean` to `CreateMainWindowOptions`, remove `fsSync.readFileSync(paths.dbFile)` and the now-unused `import * as fsSync from 'node:fs'` from `main-window.ts`, initialize `let isQuitting = false;` once inside `createMainWindowController(deps?)` (monotonic per controller instance — remove the `isQuitting = false;` reset from inside `createMainWindow`), and **remove** the unconditional `minimizeToTray = false;` reset (`main-window.ts:186`) inside `createMainWindow`, replacing it with `if (options.initialMinimizeToTray !== undefined) { minimizeToTray = Boolean(options.initialMinimizeToTray); }` (leaving `isHiddenToTray = false` and `tray = null` scoped to the new window lifecycle) so live `setMinimizeToTray` state persists across window close and recreation cycles.
  - Preserve **100%** of shipped contracts:
    - Epic `41`: `--updated` silent taskbar-minimized relaunch (`shouldStartHiddenToTray = !launchedAfterUpdate && resolvedStartMinimized && minimizeToTray`, `shouldStartMinimizedOnTaskbar = launchedAfterUpdate || (resolvedStartMinimized && !minimizeToTray)`), explicit `isHiddenToTray`, `focusMainWindow()`, `isMainWindowFocused()`.
    - PR `#583`: `pathsConfig?.trayIconPath || pathsConfig?.mainWindowIconPath` in `createTrayIcon()`.
  - Guard `targetSession.webRequest.onHeadersReceived` with a module-level `const cspInstalledSessions = new WeakSet<Session>()` keyed explicitly on `const targetSession = (deps?.session ?? electronSession).defaultSession` (never the outer wrapper object), so multiple controller instances sharing a `Session` attach at most once while distinct injected `Session` objects stay isolated.
  - Bind `before-quit` **once per controller instance per `app`** using a closure-scoped `const boundApps = new WeakSet<App>()` inside `createMainWindowController(deps?)` (keeping `isQuitting = true` and `destroyTrayIcon()` **synchronous** at `before-quit` entry, and **never** removing the listener on `win.once('closed', ...)` or `render-process-gone` so zero-window macOS `Cmd+Q` still transitions `isQuitting()` to `true` before async `beforeQuitFlush` teardown):
    ```ts
    const boundApps = new WeakSet<App>();
    const onBeforeQuit = () => {
      isQuitting = true;
      destroyTrayIcon();
    };
    // Inside createMainWindow({ app, ... }):
    if (!boundApps.has(app)) {
      app.on?.('before-quit', onBeforeQuit);
      boundApps.add(app);
    }
    win.once('closed', () => {
      if (mainWindow === win) {
        mainWindow = null;
        isHiddenToTray = false;
      }
    });
    ```
    Narrow the two `(event as any)` casts in the `console-message` handler (`main-window.ts:245-246`) so `main-window.ts` has zero explicit `any`, and align `console-message` sanitization at `main-window.ts:247` to `sanitizeAndRedactText(message)`.
  - Convert `probeWritableDir` and `logStartupDiagnostics` to async `node:fs/promises` (returning `Promise<void>`), preserving exact sanitized log format:
    - Append a module-scoped monotonic filename disambiguator (`let probeSequence = 0; const stamp = `${process.pid}-${Date.now()}-${++probeSequence}`;`) to `src` and `dst` temp filenames so parallel probes never collide even when two Electron directory paths alias to the same directory in the same millisecond.
    - Standardize directory existence check on `const exists = await fs.access(dirPath).then(() => true, () => false);` and run the 3 independent directory probes (`userData`, `sessionData`, `cache`) in parallel via `Promise.all`.
    - Keep `probeWritableDir` catching errors internally and returning `{ ok: false, error: sanitizeAndRedactText(err instanceof Error ? (err.stack || err.message) : String(err)) }`, with best-effort `await fs.unlink(src).catch(() => {})` and `await fs.unlink(dst).catch(() => {})` on failure so failed renames or post-rename errors leave no orphaned probe temp files.
- [ ] 3. **Wire Single Config Read, `get-icon` Registrar Reuse & macOS `activate` in Composition Root**:
  - **Files:**
    - **[MODIFY]** [`src/main/window/app-lifecycle.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts)
    - **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - In `src/main/window/app-lifecycle.ts`:
    - Update `MainRuntimeConfig` with `logStartupDiagnostics: (app: App) => Promise<void> | void` and `onSetMinimizeToTray?: (enabled: boolean) => void`.
    - Export `attachMacActivateHandler(options: AttachMacActivateHandlerOptions): void` with explicit zero-`any` interface (type-only import of `MainWindowController` from `./main-window`, keeping zero circular imports):
      ```ts
      export interface AttachMacActivateHandlerOptions {
        app: App;
        browserWindow: Pick<typeof BrowserWindow, 'getAllWindows'>;
        mainWindowController: Pick<
          MainWindowController,
          'isQuitting' | 'isHiddenToTray' | 'focusMainWindow' | 'createMainWindow'
        >;
        paths: AppPathsInstance;
        platform?: NodeJS.Platform;
      }
      ```
      Behavior when `(options.platform ?? process.platform) === 'darwin'`: registers `app.on('activate', ...)`:
      - Bail immediately if `mainWindowController.isQuitting()`.
      - If `mainWindowController.isHiddenToTray()` (note `browserWindow.getAllWindows().length > 0` while hidden!), call `mainWindowController.focusMainWindow()`.
      - Else if `browserWindow.getAllWindows().length === 0`, call `mainWindowController.createMainWindow({ app, paths, launchedAfterUpdate: false, startMinimized: false })` — omitting `initialMinimizeToTray` so `MainWindowController` preserves its live `minimizeToTray` state.
      - Else (visible window already open), no-op.
    - Inside `startMainRuntime()`:
      - `await logStartupDiagnostics(app)` (awaiting async probes so temp-file I/O does not race early window bootstrap).
      - `const initialStartupConfig = await readInitialStartupConfig(paths.dbFile);` (once per boot).
      - Pass `initialAutoLaunch: initialStartupConfig.autoLaunch` and `onSetMinimizeToTray` into `registerMainIpc(...)`.
      - Pass `initialMinimizeToTray: initialStartupConfig.minimizeToTray` into `createMainWindow(...)`.
      - Import `createIpcRegistrar` from `../ipc/router`, construct `const iconRegistrar = createIpcRegistrar(ipcMain, iconSenderGuardOptions)`, and call `iconPipeline.registerIpcHandler({ registerInvoke: iconRegistrar.handle })` — **omitting `senderGuardOptions`** to satisfy the mutually-exclusive `IconPipelineRegisterIpcOptions` discriminated union (`src/main/icon-pipeline/service.ts:137-139`), while keeping the `senderGuardOptions` fallback branch in `src/main/icon-pipeline/service.ts:662-677` intact for direct test callers.
  - In `src/main.ts`:
    - Instantiate `mainWindowController = createMainWindowController()` **before** `app.whenReady()` so `second-instance`, `systemNotificationService`, and `startupServices` bind cleanly to `mainWindowController.focusMainWindow` / `mainWindowController.isMainWindowFocused`, and pass `onSetMinimizeToTray: (enabled) => mainWindowController.setMinimizeToTray(enabled)` into `startMainRuntime(...)`.
    - Call `attachMacActivateHandler({ app, browserWindow: BrowserWindow, mainWindowController, paths })` inside `app.whenReady().then(...)` **after** `await startMainRuntime(...)` resolves (guarding against pre-bootstrap `darwin` `activate` events racing `runStartupProfileMigrationGate` / `readInitialStartupConfig` or spawning a duplicate window).
- [ ] 4. **Update Startup-Config, Window, Lifecycle, App-Controller, Parity & Settings-Sync Tests**:
  - **Files:**
    - **[NEW]** [`src/main/core/startup-config.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/startup-config.test.ts)
    - **[MODIFY]** [`src/main/window/main-window.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.test.ts)
    - **[MODIFY]** [`src/main/window/app-lifecycle.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/channel-parity.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/channel-parity.test.ts)
    - **[MODIFY]** [`tests/settings-sync.test.js`](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/settings-sync.test.js)
  - In `src/main/core/startup-config.test.ts`: add boundary-matrix unit tests for `parseAutoLaunchSetting` (`'minimized'`, `'on'`, `'true'`, `true`, `'off'`, `false`, `null`, `undefined`, unknown/whitespace strings) and `readInitialStartupConfig` (valid config, legacy top-level `autoLaunch`, missing file returning defaults silently without warning, malformed JSON / non-`ENOENT` errors like `EISDIR` logging sanitized warning, JSON `"null"` / `"[]"`, zero disk mutation).
  - In `main-window.test.ts`:
    - Remove `_resetMainWindowStateForTesting` / module-global resets; upgrade `createMockApp()` listener storage to `Map<string, Array<(...args: unknown[]) => void>>` (emitting all registered callbacks) and wire `mockWin.once` to record and invoke one-shot `'closed'` callbacks; migrate the `set-minimize-to-tray` sender-guard test (`main-window.test.ts:466`) to `app.controller.test.ts`.
    - Inject fresh `{ session: { defaultSession: mockSession } }` via `MainWindowControllerDeps` per independent test; update `main-window.test.ts:252-286` so `devApp` and `prodApp` each construct their own `createMainWindowController({ session: { defaultSession: mockSession } })` with distinct mock `Session` objects, adding `expect(prodCspHeader).not.toContain("script-src 'self' 'unsafe-inline'")` on `prodApp`; in the dedicated `WeakSet<Session>` idempotence test, pass the same `mockSession` reference to two controller instances and assert `expect(sharedSession.webRequest.onHeadersReceived).toHaveBeenCalledTimes(1)`.
    - Migrate `main-window.test.ts:107-128` from `node:fs` sync mock overrides to `vi.mock('node:fs/promises', ...)` (`mkdir`, `writeFile`, `rename`, `unlink`, `access`), clear `node:fs/promises` mock call history in `beforeEach`, and remove `existsSyncOverride` / `readFileSyncOverride` in `main-window.test.ts:356-429` (passing `initialMinimizeToTray: true` directly).
    - Update `main-window.test.ts:198-209` to `await logStartupDiagnostics(mockApp)` and filter `logSpy.mock.calls` to `'[MAIN][STARTUP] dir probe'` lines: assert `ok: false` sanitized `EACCES` (`'"ok":false'`, `'EACCES'`, `'<USER_DIR>'`, omitting `'alice'`), `ok: true` happy path (`'"ok":true'`), and both `exists=true` (`access` resolves) and `exists=false` (`access` rejects).
    - Add a same-tick parallel probe uniqueness test: pin `Date.now()` (`vi.spyOn(Date, 'now').mockReturnValue(1700000000000)`), invoke `await logStartupDiagnostics(mockApp)` with at least two Electron directory paths aliasing to the same directory (e.g., `userData === sessionData`), and assert pairwise uniqueness across all 3 `writeFile` `src` paths (`new Set(srcPaths).size === 3`) and `rename` `dst` paths (`new Set(dstPaths).size === 3`) without hardcoding literal `probeSequence` values, with each `rename(src, dst)` paired to `unlink(dst)`.
    - Verify `before-quit` controller-scoped `WeakSet<App>` behavior:
      - Calling `createMainWindow({ app: mockApp, ... })` multiple times on the same controller registers **at most 1** `before-quit` listener (`expect(mockApp.on.mock.calls.filter(([event]) => event === 'before-quit')).toHaveLength(1)`).
      - Two independent `createMainWindowController()` instances share zero mutable state and each binds its own `before-quit` listener on a shared `mockApp` (`toHaveLength(2)`), transitioning both controllers' `isQuitting()` to `true` on `before-quit`.
      - After emitting `'closed'` (0 windows open), assert `expect(controller.isQuitting()).toBe(false)` before and after `'closed'`, then emit `'before-quit'` on `mockApp` and assert `expect(controller.isQuitting()).toBe(true)` (proving zero-window macOS `Cmd+Q` prevents `attachMacActivateHandler` from recreating a window during shutdown) and sync `destroyTrayIcon()` on `before-quit`.
    - Verify `setMinimizeToTray(true)` persistence across window close + recreation when `initialMinimizeToTray` is omitted (using fresh per-call `winListeners` maps and asserting `close` calls `event.preventDefault()`, `hide()`, and instantiates `Tray`) plus explicit `initialMinimizeToTray: false` override, PR `#583` `trayIconPath`, and Epic `41` `--updated` / `isHiddenToTray` / `focusMainWindow`.
  - In `app-lifecycle.test.ts`:
    - Mock `../core/startup-config` (`vi.mock('../core/startup-config', ...)`) so `startMainRuntime()` tests remain hermetic and verify single `readInitialStartupConfig` call feeding both `registerMainIpc` and `createMainWindow`, exact `onSetMinimizeToTray` callback reference forwarding (`expect.objectContaining({ onSetMinimizeToTray })`), a deferred-promise barrier proving async `logStartupDiagnostics` resolves before `readInitialStartupConfig` / `registerMainIpc` / `createMainWindow`, and `iconPipeline.registerIpcHandler` receiving `{ registerInvoke: expect.any(Function) }` with no `senderGuardOptions` property (plus with stubbed `ipcMain: { handle: vi.fn(), on: vi.fn() }`, invoking the captured `registerInvoke('get-icon', async () => null)` to verify the registered `ipcMain.handle` listener rejects an untrusted `senderFrame.url` with `{ __yumeshelfIpc: 'err', error: expect.objectContaining({ code: 'IPC_DISALLOWED_SENDER_FRAME' }) }`).
    - Unit-test all 5 branches of `attachMacActivateHandler`: (1) `platform !== 'darwin'` (no listener registered), (2) `isQuitting() === true` (bails), (3) `isHiddenToTray() === true` (calls `focusMainWindow()`), (4) `getAllWindows().length === 0` (calls `createMainWindow({ app, paths, launchedAfterUpdate: false, startMinimized: false })` omitting `initialMinimizeToTray`), and (5) `getAllWindows().length > 0 && !isHiddenToTray()` (no-op: calls neither `focusMainWindow` nor `createMainWindow`).
  - In `app.controller.test.ts`:
    - Extend `createAppHarness` to record `ipcMain.on` registrations in an `onHandlers` `Map` and accept optional `initialAutoLaunch` / `onSetMinimizeToTray`.
    - Cover `initialAutoLaunch` hydration: (a) omitting `initialAutoLaunch` leaves `devAutoLaunchState === 'off'` (verified via `get-auto-launch` in dev mode) and does **not** invoke `app.setLoginItemSettings` in packaged mode (preserving `app.controller.test.ts:287-327` intact), and (b) explicit `initialAutoLaunch` (`'off' | 'on' | 'minimized'`) syncs `devAutoLaunchState` in dev mode and invokes `app.setLoginItemSettings({ openAtLogin, args })` in packaged mode; also cover `set-minimize-to-tray` callback invocation with boolean coercion and the migrated sender-frame guard test.
    - Add a packaged-mode startup error-containment test: pass an explicit `initialAutoLaunch` (e.g., `'on'`) and configure `app.setLoginItemSettings` to throw an `Error` containing a synthetic user path, secret, and nested `cause`, assert `registerHandlers()` does not throw, `console.error` logs `'[AUTO-LAUNCH][STARTUP] Failed to sync autoLaunch settings:'` with `'<USER_DIR>'` and `'[REDACTED]'` (omitting raw usernames/secrets), and all downstream handlers (`'get-app-version'`, `'set-auto-launch'`, `'get-auto-launch'`, `'open-external-url'`, `'bootstrap-app'` on `handlers`, and `'set-minimize-to-tray'` on `onHandlers`) are still registered.
  - In `channel-parity.test.ts`: remove dead `import '../window/main-window'`, the `importTimeOnChannels` copy loop, and the import-time `set-minimize-to-tray` capture assertion; verify `set-minimize-to-tray` is registered by `IpcRouter` (`AppIpcController`); add `src/main/core/startup-config.ts` and `src/main/window/main-window.ts` to `ZERO_ANY_FILES`.
  - In `tests/settings-sync.test.js`: read `initialAutoLaunch` via `readInitialStartupConfig(dbFile)` (confirming zero disk mutation and `--welcome` independence), pass it into `registerMainIpc`, and clean up temp dirs in `t.after(...)` / `finally`.

## Acceptance Criteria
- [ ] `src/main/window/main-window.ts` has zero module-global mutable window/tray state, zero import-time `ipcMain` registrations, zero explicit `any`, and zero `node:fs` (`fsSync`) calls; `createMainWindowController(deps?: MainWindowControllerDeps)` exposes clean Electron DI seams, and parallel `probeWritableDir` calls generate unique temp filenames (`++probeSequence`) even for aliased directories within the same millisecond.
- [ ] `src/main/ipc/controllers/app.controller.ts` registers `set-minimize-to-tray` via `IpcRouter` (guarded by sender-frame check) and hydrates `autoLaunch` from `initialAutoLaunch` inside `initStartupAutoLaunch()` without reading `paths.dbFile` directly (setting `devAutoLaunchState = 'off'` and skipping `app.setLoginItemSettings` when `initialAutoLaunch` is omitted, while syncing explicit `'off' | 'on' | 'minimized'` with `try/catch` containment and redacted cause-chain logging in packaged mode), reusing `parseAutoLaunchSetting` and `DevAutoLaunchState` from `src/main/core/startup-config.ts`.
- [ ] `src/main/core/startup-config.ts` owns `DevAutoLaunchState`, `parseAutoLaunchSetting`, and `readInitialStartupConfig` (one async read-only boot read with `isPlainObject` guards, no `saveDB`, unaffected by `--welcome` / `-w`, preserving legacy top-level `data.autoLaunch` fallback, silent on `ENOENT` vs sanitized warning on corrupt JSON).
- [ ] `iconPipeline.registerIpcHandler` receives `{ registerInvoke: iconRegistrar.handle }` (omitting `senderGuardOptions`, satisfying `IconPipelineRegisterIpcOptions`) backed by `createIpcRegistrar`, avoiding the duplicate `ipcMain.handle('get-icon', ...)` wrapper in `src/main/icon-pipeline/service.ts`.
- [ ] Epic `41` (`--updated`, `isHiddenToTray`, `focusMainWindow()`, `isMainWindowFocused()`, `SystemNotificationService`) and PR `#583` (`trayIconPath`) contracts remain intact.
- [ ] Recreating windows across single or multiple controller instances never duplicates `onHeadersReceived` (`WeakSet<Session>` keyed on resolved `targetSession`) or `before-quit` listeners (closure-scoped `boundApps = new WeakSet<App>()` per controller instance, keeping `isQuitting()` accurate after `closed` -> `before-quit` on `darwin`), preserves live `minimizeToTray` state when `initialMinimizeToTray` is omitted, and `attachMacActivateHandler` (wired post-`startMainRuntime()` inside `app.whenReady()`) handles all 5 `darwin` `activate` branches cleanly.
- [ ] Execute automated verification command: workspace builds, strict typecheck, and unit tests (including `tests/settings-sync.test.js` via `npm run test:node`) pass.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit
```
