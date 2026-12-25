# 01 — Reusable System Notification Service, Windows AUMID & Localized Copy

## Epic
PRD: Silent Post-Update Minimized Relaunch & Host OS Notifications

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Core Electron System Notification Adapter (`SystemNotificationService`)**:
  - **Files:** **[NEW]** [`src/main/core/system-notifications.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/system-notifications.ts)
  - Implement a reusable, dependency-injected host notification service at common ancestor scope (`src/main/core/`):
    ```ts
    export interface SystemNotificationRequest {
      readonly title: string;
      readonly body: string;
      readonly icon?: string;
      readonly silent?: boolean;
      readonly suppressIfFocused?: boolean;
      readonly onClick?: () => void;
    }

    export type SystemNotificationOutcome =
      | { readonly shown: true }
      | { readonly shown: false; readonly reason: 'unsupported' | 'suppressed-focused' | 'empty-content' | 'show-failed' };

    export interface SystemNotificationService {
      show(request: SystemNotificationRequest): SystemNotificationOutcome;
      getActiveCount(): number;
      dispose(): void;
    }
    ```
  - Guard with `NotificationImpl.isSupported()` (returning `{ shown: false, reason: 'unsupported' }` when unavailable).
  - When `request.suppressIfFocused !== false` and the injected `isWindowFocused?.()` returns `true`, return `{ shown: false, reason: 'suppressed-focused' }` without constructing a native `Notification`.
  - Reject blank `title` or `body` (`.trim().length === 0`) with `{ shown: false, reason: 'empty-content' }`.
  - Retain every created `Notification` instance in an internal `Set` and remove it on `click`, `close`, and `failed` events (plus clear the set in `dispose()`) so V8 garbage collection cannot drop the click handler before user interaction.
  - Wrap `onClick` and `.show()` in `try/catch`, sanitizing logged error details via `sanitizeUserPaths` / `extractSanitizedCauseChain` so notification failures are strictly non-fatal.
  - Export pure localized copy resolver `resolvePostUpdateNotificationCopy({ languageState, version, preferredLanguage, osLocale })` using `@yumeshelf/i18n` (`matchLocaleCandidate`, `normalizeLanguageCode`) and `isSafeRecordKey` to look up `post_update_notification_title` and `post_update_os_notification_body`, interpolating `{version}` cleanly and falling back `preferredLanguage -> osLocale -> 'en' -> built-in English defaults`.

- [ ] 2. **Windows AppUserModelID Bootstrap Helper**:
  - **Files:** **[MODIFY]** [`src/main/core/runtime-bootstrap.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/runtime-bootstrap.ts), **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Export `APP_USER_MODEL_ID = 'com.loerei.yumeshelf'` (matching `build.appId` in [`package.json`](file:///d:/Projects/YumeShelf-Org/YumeShelf/package.json)) and `configureAppUserModelId(app, options?: { appId?: string; platform?: NodeJS.Platform }): boolean` in `runtime-bootstrap.ts`.
  - On `platform === 'win32'`, when `typeof app.setAppUserModelId === 'function'`, invoke `app.setAppUserModelId(appId)` and return `true`; otherwise return `false` without throwing.
  - Call `configureAppUserModelId(app)` early in [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts) (alongside `applyVersionOverride(app)` / `registerPrivilegedSchemes(protocol)` before `app.whenReady()`).

- [ ] 3. **Built-in Locale Keys for Post-Update OS Notification Body**:
  - **Files:** **[MODIFY]** [`src/locales/builtins/en.json`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/en.json), **[MODIFY]** [`src/locales/builtins/ja.json`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/ja.json), **[MODIFY]** [`src/locales/builtins/zh.json`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/zh.json)
  - Preserve existing `post_update_notification_title` keys in all three built-in locale files and add `post_update_os_notification_body` directly adjacent:
    - `en.json`: `"Update complete. Click to open YumeShelf."`
    - `ja.json`: `"アップデートが完了しました。クリックして YumeShelf を開きます。"`
    - `zh.json`: `"更新已完成。点击打开 YumeShelf。"`

- [ ] 4. **Unit Tests for System Notification Service, AUMID & Copy Resolution**:
  - **Files:** **[NEW]** [`src/main/core/system-notifications.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/system-notifications.test.ts), **[MODIFY]** [`src/main/core/runtime-bootstrap.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/runtime-bootstrap.test.ts) (or create if absent)
  - Cover: `Notification.isSupported() === false`, `isWindowFocused() === true` suppression (and `suppressIfFocused: false` bypass), active reference retention until `click`/`close`/`failed` and `dispose()`, click callback dispatch and exception isolation, `.show()` throw isolation with path-sanitized warning log, `configureAppUserModelId` on `win32` vs `darwin`/`linux`, and `resolvePostUpdateNotificationCopy` across `en`/`ja`/`zh`, installed packs, regional locale tags (`ja-JP` -> `ja`), missing keys, and `null` language state.

## Acceptance Criteria
- [ ] `createSystemNotificationService` retains active `Notification` wrappers in a `Set` until `click`/`close`/`failed` or `dispose()`, suppresses when `isWindowFocused()` returns `true`, returns `{ shown: false, reason: 'unsupported' }` when `Notification.isSupported()` is `false`, and isolates all errors non-fatally.
- [ ] `configureAppUserModelId(app)` sets `com.loerei.yumeshelf` on `win32` before `app.whenReady()` and is a clean no-op on non-Windows platforms.
- [ ] `en.json`, `ja.json`, and `zh.json` each define `post_update_os_notification_body`, and `resolvePostUpdateNotificationCopy` interpolates `{version}` using `post_update_notification_title` and `post_update_os_notification_body` with deterministic fallback (`preferredLanguage -> osLocale -> en`).
- [ ] Execute automated verification command: `npm run build:main && npm run typecheck && npm run test:unit`.

## Verification Command
```bash
npm run build:main && npm run typecheck && npm run test:unit
```
