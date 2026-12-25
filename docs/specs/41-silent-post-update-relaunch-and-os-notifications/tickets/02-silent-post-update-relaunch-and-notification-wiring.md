# 02 — Silent Post-Update Minimized Relaunch & Notification Wiring

## Epic
PRD: Silent Post-Update Minimized Relaunch & Host OS Notifications

## Status
planned

## Blocked by
- `01` — Reusable System Notification Service, Windows AUMID & Localized Copy

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Post-Update `--updated` Detection & Minimized-on-Taskbar Window Lifecycle**:
  - **Files:** **[MODIFY]** [`src/main/window/app-lifecycle.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts), **[MODIFY]** [`src/main/window/main-window.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts), **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Export pure helper `isPostUpdateRelaunch(argv: readonly string[] = process.argv): boolean` in `app-lifecycle.ts` checking `argv.includes('--updated')` (matching `electron-builder` NSIS `StartApp` macro in `common.nsh`), replacing the dead `process.argv.includes('--after-update')` check.
  - Export `revealAndFocusWindow(win: BrowserWindow | null | undefined): boolean` from `main-window.ts` (`if (!win || win.isDestroyed()) return false; if (win.isMinimized()) win.restore(); win.show(); win.focus(); return true;`), and reuse it in [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)'s `second-instance` handler as well as the OS notification click handler.
  - Update `createMainWindow({ app, paths, launchedAfterUpdate, platform })` in `main-window.ts`:
    - When `launchedAfterUpdate === true`:
      - Construct `BrowserWindow` with `show: false`.
      - Call `win.minimize()` so the window opens minimized on the taskbar without stealing focus or appearing over active windows/games.
      - **Hard Invariant:** NEVER hide to the system tray or create the tray icon during post-update startup, even when `minimizeToTray === true` (distinguish minimized-on-taskbar launch state from explicit user hide-to-tray so `updateTrayState()` only creates the tray icon when the window is actually hidden to tray, e.g., via `close` event or `--minimized` + `minimizeToTray`).
      - Delete the legacy `restoreUpdatedWindow` block (`win.once('ready-to-show', restoreUpdatedWindow)` and `setTimeout(restoreUpdatedWindow, 1200)` that forced `win.show()` + `win.focus()`).
    - Preserve normal launch (`show: true`) and `--minimized` launch (`minimizeToTray ? hidden-in-tray : win.minimize()`) behaviors identically.
  - Expose `isMainWindowFocused(): boolean` and `focusMainWindow(): boolean` (or resolve via `BrowserWindow.getAllWindows()[0]` + `revealAndFocusWindow`) and wire `systemNotificationService.dispose()` into `createBeforeQuitFlushHandler` in `app-lifecycle.ts` / `main.ts`.

- [ ] 2. **Post-Bootstrap OS Notification Trigger & Renderer Language Pass-Through**:
  - **Files:** **[MODIFY]** [`src/main/startup.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts), **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts), **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts)
  - In [`src/renderer/hooks/useBootstrapLibrary.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts), read the user's persisted UI language via `getStoredLanguage(storage)` from [`src/renderer/i18n/locale-strings.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.ts) and pass `{ language: getStoredLanguage(storage) }` into `api.bootstrapApp({ language })`.
  - In [`src/main/startup.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts), accept an optional `notifyPostUpdateComplete?: (payload: { notice: PostUpdateNotice; languageState: LanguageState | null; preferredLanguage?: string }) => void` callback in `StartupServicesOptions`.
  - Inside `bootstrapAppState(webContents, options)`:
    - Do **not** invoke `notifyPostUpdateComplete` when `postUpdateNotice` is `null` or when `deferredAppUpdateInstall?.pending === true`.
    - Invoke `notifyPostUpdateComplete` exactly once right before returning the completed bootstrap result (both in the normal library-loaded path and in the unconfigured-library fallback path), wrapped in `try/catch` so notification errors never break bootstrap return.
  - Wire `notifyPostUpdateComplete` in [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts) to resolve localized title/body via `resolvePostUpdateNotificationCopy` (passing `preferredLanguage`, `app.getLocale?.()`), and call `systemNotificationService.show({ title, body, icon: paths.mainWindowIconPath, suppressIfFocused: true, onClick: () => revealAndFocusWindow(BrowserWindow.getAllWindows()[0]) })`.
  - Preserve the existing renderer `postUpdateNotice` payload and `App.tsx` toast behavior intact.

- [ ] 3. **Automated Tests & Release Changelog Fragment**:
  - **Files:** **[MODIFY]** [`src/main/window/main-window.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.test.ts), **[MODIFY]** [`src/main/window/app-lifecycle.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.test.ts), **[NEW]** [`src/main/startup.post-update.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.post-update.test.ts), **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts) (if present, else verify existing bootstrap test), **[NEW]** [`.changes/silent-post-update-relaunch-and-os-notifications.md`](file:///d:/Projects/YumeShelf-Org/YumeShelf/.changes/silent-post-update-relaunch-and-os-notifications.md)
  - Add tests verifying:
    - `isPostUpdateRelaunch(['YumeShelf.exe', '--updated']) === true`, while `--after-update` and plain launches return `false`.
    - `createMainWindow({ ..., launchedAfterUpdate: true })` constructs `BrowserWindow` with `show: false`, calls `win.minimize()`, never calls `win.show()` or `win.focus()` (even after advancing timers past `1200ms`), and does **not** instantiate `Tray` even when persisted `library_db.json` has `minimizeToTray: true`.
    - Closing the window after restoring still hides to tray when `minimizeToTray: true`, and normal `--minimized` + `minimizeToTray: true` behavior remains preserved.
    - `revealAndFocusWindow` restores minimized windows, shows, focuses, and safely returns `false` on `null` or destroyed windows.
    - `bootstrapAppState` invokes `notifyPostUpdateComplete` once after library load with `{ notice, languageState, preferredLanguage }`, skips when `deferredAppUpdateInstall.pending === true` or `postUpdateNotice === null`, and does not reject if `notifyPostUpdateComplete` throws.
    - `useBootstrapLibrary` forwards `{ language }` from storage to `api.bootstrapApp`.
  - Add a valid `.changes/` changelog fragment (`minor` or `patch` bump per repo `npm run changes:check` schema) summarizing silent minimized post-update relaunch and clickable OS update-complete notifications.

## Acceptance Criteria
- [ ] Launching with `--updated` starts `BrowserWindow` minimized on the taskbar (`show: false` + `win.minimize()`), never calls `win.show()` or `win.focus()` automatically, and never hides to the system tray even when `minimizeToTray === true`.
- [ ] Legacy `--after-update` detection and `restoreUpdatedWindow` (`ready-to-show` + `1200ms` timer) are completely removed.
- [ ] Completing `bootstrapAppState()` with a valid `postUpdateNotice` triggers a localized OS notification (suppressed when the main window is already focused); clicking the notification restores and focuses the main window via `revealAndFocusWindow`.
- [ ] Existing `--minimized`, tray-on-close, `second-instance`, and deferred-install behaviors remain intact.
- [ ] `npm run changes:check` passes cleanly.
- [ ] Execute automated verification command: `npm run build:main && npm run typecheck && npm run test:unit && npm run changes:check`.

## Verification Command
```bash
npm run build:main && npm run typecheck && npm run test:unit && npm run changes:check
```
