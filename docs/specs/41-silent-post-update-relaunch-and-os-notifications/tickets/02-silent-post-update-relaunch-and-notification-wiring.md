# 02 — Silent Post-Update Minimized Relaunch, IPC Ingress & Notification Wiring

## Epic
PRD: Silent Post-Update Minimized Relaunch & Host OS Notifications

## Status
planned

## Blocked by
- `01` — Headless Locale Lookup, System Notification Service, Windows AUMID & Locale Parity

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Post-Update `--updated` Detection & Explicit `isHiddenToTray` Window Lifecycle**:
  - **Files:** **[MODIFY]** [src/main/window/app-lifecycle.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts), **[MODIFY]** [src/main/window/main-window.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts), **[MODIFY]** [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - In [src/main/window/app-lifecycle.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts):
    - Export pure helper `isPostUpdateRelaunch(argv: readonly string[] = process.argv): boolean` checking `argv.includes('--updated')` (matching `electron-builder` NSIS `StartApp` macro in `common.nsh`), replacing the dead `process.argv.includes('--after-update')` check.
    - Add optional `readonly argv?: readonly string[]` to `MainRuntimeConfig` (defaulting to `process.argv`) and pass `launchedAfterUpdate: isPostUpdateRelaunch(argv)` into `createMainWindow`.
    - Add optional `readonly systemNotificationService?: { dispose(): void | Promise<unknown> }` to `BeforeQuitFlushDeps` and include it in `createBeforeQuitFlushHandler`'s teardown task list.
  - In [src/main/window/main-window.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts):
    - Export `revealAndFocusWindow(win: BrowserWindow | null | undefined): boolean` (`if (!win || win.isDestroyed()) return false; if (win.isMinimized()) win.restore(); win.show(); win.focus(); return true;`), `focusMainWindow(): boolean` (clears `isHiddenToTray = false`, calls `revealAndFocusWindow(mainWindow)` + `updateTrayState()`), and `isMainWindowFocused(): boolean` (`Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused())`).
    - Reuse `focusMainWindow()` / `revealAndFocusWindow(mainWindow)` in tray `"Show YumeShelf"` menu item, `tray.on('double-click')`, and [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)'s `second-instance` handler (instead of `BrowserWindow.getAllWindows()[0]`).
    - Replace the implicit `!mainWindow.isVisible()` check in `updateTrayState()` with explicit module-scoped `isHiddenToTray: boolean` state (reset to `false` inside `_resetMainWindowStateForTesting()`):
      - `updateTrayState()` creates the tray icon **only** when `minimizeToTray && isHiddenToTray && mainWindow && !mainWindow.isDestroyed()`; otherwise calls `destroyTrayIcon()`.
      - Add optional `startMinimized?: boolean` (defaulting to `process.argv.includes('--minimized')`) to `CreateMainWindowOptions`.
      - Compute startup mode explicitly with `--updated` taking precedence over `--minimized`:
        - `shouldStartHiddenToTray = !launchedAfterUpdate && resolvedStartMinimized && minimizeToTray`
        - `shouldStartMinimizedOnTaskbar = launchedAfterUpdate || (resolvedStartMinimized && !minimizeToTray)`
      - Construct `BrowserWindow` with `show: !shouldStartHiddenToTray && !shouldStartMinimizedOnTaskbar`.
      - Set `isHiddenToTray = shouldStartHiddenToTray`, then if `shouldStartMinimizedOnTaskbar` call `win.minimize()`, and run `updateTrayState()`.
      - **Hard Invariant:** When `launchedAfterUpdate === true`, NEVER hide to the system tray or instantiate `Tray` during startup even when `minimizeToTray === true` (or when `--minimized` is also present).
      - On `win.on('close')` when `!isQuitting && minimizeToTray`: `event.preventDefault(); isHiddenToTray = true; win.hide(); updateTrayState();`.
      - On `win.on('show')` and `win.on('restore')`: `isHiddenToTray = false; updateTrayState();`. (Non-tray hides such as `installer-handoff.ts` calling `w.hide()` leave `isHiddenToTray = false`, preventing ghost tray flashes.)
      - Delete the legacy `restoreUpdatedWindow` block (`win.once('ready-to-show', restoreUpdatedWindow)` and `setTimeout(restoreUpdatedWindow, 1200)` that forced `win.show()` + `win.focus()`).

- [ ] 2. **Typed & Validated Bootstrap Language Pass-Through + Post-Bootstrap OS Notification Wiring**:
  - **Files:** **[MODIFY]** [src/shared/types/ipc.d.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts), **[MODIFY]** [src/preload.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/preload.ts), **[MODIFY]** [src/main/ipc/controllers/app.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts), **[MODIFY]** [src/renderer/hooks/useBootstrapLibrary.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts), **[MODIFY]** [src/main/startup.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts), **[MODIFY]** [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Define a closed `BootstrapAppOptions` interface in [src/shared/types/ipc.d.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts) and type `bootstrapApp` in `ElectronAPI` and [src/preload.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/preload.ts):
    ```ts
    export interface BootstrapAppOptions {
      readonly appUpdatesMode?: string;
      readonly languagePackUpdatesMode?: string;
      readonly language?: string;
    }
    ```
  - In [src/renderer/hooks/useBootstrapLibrary.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts), read the active stored UI language via `getStoredLanguage(storage)` from [src/renderer/i18n/locale-strings.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.ts) and pass `{ language: getStoredLanguage(storage) }` into `api.bootstrapApp({ language })`.
  - In [src/main/ipc/controllers/app.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts), sanitize incoming `bootstrap-app` options at IPC ingress by constructing a fresh plain object containing **only** valid allowlisted keys (never spreading raw `options`):
    - If `!isPlainObject(options)`, pass `{}`.
    - `language`: if `typeof options.language === 'string' && options.language.length <= MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH`, normalize via `normalizeLanguageCode(options.language)` and include only when non-empty.
    - `appUpdatesMode`: if `typeof options.appUpdatesMode === 'string'`, lowercase/trim and include only if in the allowlist `['notify', 'automatic', 'off']` (otherwise omit so `startup.ts` uses its `'notify'` default).
    - `languagePackUpdatesMode`: if `typeof options.languagePackUpdatesMode === 'string'`, lowercase/trim and include only if in the allowlist `['automatic', 'notify', 'off']` (otherwise omit so `startup.ts` uses its `'automatic'` default).
    - Forward the sanitized plain object to both `startupServices.bootstrapAppState(event.sender, sanitizedOptions)` and `startupServices.triggerBackgroundChecks(sanitizedOptions)`.
  - In [src/main/startup.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts):
    - Accept optional `notifyPostUpdateComplete?: (payload: { readonly notice: PostUpdateNotice; readonly languageState: LocaleStateInput | null; readonly preferredLanguage?: string }) => void` in `StartupServicesOptions` (importing `LocaleStateInput` from `@yumeshelf/i18n`).
    - Inside `bootstrapAppState(webContents, options)`:
      - Guard non-plain `options` safely.
      - Do **not** invoke `notifyPostUpdateComplete` when `postUpdateNotice` is `null` or when `deferredAppUpdateInstall?.pending === true`.
      - Invoke `notifyPostUpdateComplete` exactly once right before returning the completed bootstrap result (both in the normal library-loaded path and in the unconfigured-library fallback path), wrapped in `try/catch` that logs a sanitized warning via `console.warn` + `extractSanitizedCauseChain` so notification errors are observable yet never break bootstrap return.
  - In [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts):
    - Instantiate `systemNotificationService = createSystemNotificationService({ NotificationImpl: Notification, isWindowFocused: () => BrowserWindow.getFocusedWindow() !== null || isMainWindowFocused(), onActivateFallback: () => { focusMainWindow(); } })` and pass it to `createBeforeQuitFlushHandler`.
    - Wire `notifyPostUpdateComplete` in `createStartupServices(...)` to resolve localized copy via `resolvePostUpdateNotificationCopy({ languageState, version: notice.version, preferredLanguage, osLocale: app.getLocale?.() })` from [src/main/app-updates/post-update.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/post-update.ts), and call `systemNotificationService.show({ title, body, iconPath: paths.mainWindowIconPath, suppressIfFocused: true, onClick: () => { focusMainWindow(); } })`.
  - Preserve the existing renderer `postUpdateNotice` payload and `App.tsx` toast behavior intact.

- [ ] 3. **Automated Tests & Release Changelog Fragment**:
  - **Files:** **[MODIFY]** [src/main/window/main-window.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.test.ts), **[MODIFY]** [src/main/window/app-lifecycle.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.test.ts), **[MODIFY]** [src/main/ipc/controllers/app.controller.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts), **[NEW]** [src/main/startup.post-update.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.post-update.test.ts), **[MODIFY]** [src/renderer/hooks/useBootstrapLibrary.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts), **[NEW]** [.changes/silent-post-update-relaunch-and-os-notifications.md](file:///d:/Projects/YumeShelf-Org/YumeShelf/.changes/silent-post-update-relaunch-and-os-notifications.md)
  - Add tests verifying:
    - `isPostUpdateRelaunch(['YumeShelf.exe', '--updated']) === true`, while `--after-update` and plain launches return `false`; `startMainRuntime` forwards `launchedAfterUpdate` using injected `argv`; `createBeforeQuitFlushHandler` invokes `systemNotificationService.dispose()`.
    - `createMainWindow({ ..., launchedAfterUpdate: true })` constructs `BrowserWindow` with `show: false`, calls `win.minimize()`, never calls `win.show()` or `win.focus()` (even after advancing fake timers past `1200ms`), and does **not** instantiate `Tray` even when persisted `library_db.json` has `minimizeToTray: true` (including when `startMinimized: true` is also set).
    - Closing the window after restoring still sets `isHiddenToTray` and hides to tray when `minimizeToTray: true`, non-tray `hide` does not instantiate `Tray`, and normal `startMinimized: true` + `minimizeToTray: true` (with `launchedAfterUpdate: false`) remains preserved.
    - `revealAndFocusWindow` and `focusMainWindow` restore minimized windows, clear `isHiddenToTray`, show, focus, and safely return `false` on `null` or destroyed windows.
    - `AppIpcController` `bootstrap-app` reconstructs an allowlisted object containing only valid `{ language, appUpdatesMode, languagePackUpdatesMode }` values and strips unknown/extra keys, prototype keys, invalid mode strings, non-object payloads, and overlong `language` inputs before calling `bootstrapAppState` and `triggerBackgroundChecks`.
    - `bootstrapAppState` invokes `notifyPostUpdateComplete` once after library load and on unconfigured-library fallback with `{ notice, languageState, preferredLanguage }`, skips when `deferredAppUpdateInstall.pending === true` or `postUpdateNotice === null`, and logs a sanitized warning without rejecting if `notifyPostUpdateComplete` throws.
    - `useBootstrapLibrary` forwards `{ language }` from storage to `api.bootstrapApp`.
  - Add [.changes/silent-post-update-relaunch-and-os-notifications.md](file:///d:/Projects/YumeShelf-Org/YumeShelf/.changes/silent-post-update-relaunch-and-os-notifications.md) with `bump: minor` summarizing silent minimized post-update relaunch and clickable OS update-complete notifications.

## Acceptance Criteria
- [ ] Launching with `--updated` starts `BrowserWindow` minimized on the taskbar (`show: false` + `win.minimize()`), never calls `win.show()` or `win.focus()` automatically, and never hides to the system tray or instantiates `Tray` even when `minimizeToTray === true` (or `--minimized` is also present).
- [ ] Legacy `--after-update` detection and `restoreUpdatedWindow` (`ready-to-show` + `1200ms` timer) are completely removed, and `main-window.ts` manages tray presence via explicit `isHiddenToTray` state.
- [ ] `AppIpcController` validates/bounds `bootstrap-app` options at IPC ingress, and `useBootstrapLibrary` passes `{ language: getStoredLanguage(storage) }`.
- [ ] Completing `bootstrapAppState()` with a valid `postUpdateNotice` triggers a localized OS notification (suppressed when any YumeShelf window is already focused, with non-fatal sanitized warning logging on throw); clicking the notification (live banner or Windows Notification Center via `Notification.handleActivation`) restores and focuses the main window via `focusMainWindow()`.
- [ ] Existing `--minimized`, tray-on-close, `second-instance`, `before-quit` disposal, and deferred-install behaviors remain intact.
- [ ] `npm run changes:check` passes cleanly with `bump: minor`.
- [ ] Execute automated verification command: `npm run build:main && npm run typecheck && npm run test:unit && npm run changes:check`.

## Verification Command
```bash
npm run build:main && npm run typecheck && npm run test:unit && npm run changes:check
```
