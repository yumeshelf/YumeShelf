# 01 — Headless Locale Lookup, System Notification Service, Windows AUMID & Locale Parity

## Epic
PRD: Silent Post-Update Minimized Relaunch & Host OS Notifications

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Domain-Agnostic Core Electron System Notification Adapter (`SystemNotificationService`)**:
  - **Files:** **[NEW]** [src/main/core/system-notifications.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/system-notifications.ts)
  - Implement a reusable, dependency-injected host notification service at common ancestor scope (`src/main/core/`) with **zero** `@yumeshelf/i18n` or `app-updates` imports:
    ```ts
    import type { ActivationArguments, NativeImage, NotificationConstructorOptions } from 'electron';

    export interface SystemNotificationRequest {
      readonly title: string;
      readonly body: string;
      readonly iconPath?: string;
      readonly silent?: boolean;
      readonly suppressIfFocused?: boolean;
      readonly onClick?: () => void;
    }

    export type SystemNotificationOutcome =
      | { readonly shown: true }
      | {
          readonly shown: false;
          readonly reason: 'unsupported' | 'suppressed-focused' | 'empty-content' | 'show-failed' | 'disposed';
        };

    export interface SystemNotificationService {
      show(request: SystemNotificationRequest): SystemNotificationOutcome;
      getActiveCount(): number;
      dispose(): void;
    }
    ```
  - Guard with `disposed` check (`reason: 'disposed'`), `NotificationImpl.isSupported()` (`reason: 'unsupported'`), focus suppression (`request.suppressIfFocused !== false && isWindowFocused?.()` -> `reason: 'suppressed-focused'`), and non-blank trimmed `title` & `body` (`reason: 'empty-content'`).
  - Retain every created `Notification` instance in an internal `Set` and remove it on `click`, `close`, and `failed` events (plus clear the set in `dispose()`) so V8 garbage collection cannot drop live toast listeners and active references stay bounded.
  - **Windows Action Center Survival (`Notification.handleActivation`):** On `platform === 'win32'`, when `typeof NotificationImpl.handleActivation === 'function'` and `onActivateFallback` is provided, register `NotificationImpl.handleActivation((details: ActivationArguments) => ...)` once during service construction. When `details?.type === 'click'` and `!disposed`:
    - Guard with a **bidirectional** shared monotonic timestamp (`lastActivationAt: number | null`, checked and updated via injectable `now()` with a default window of `1500ms`) in **both** the live instance `'click'` handler and the `Notification.handleActivation` callback so either delivery order (`click` -> `handleActivation` or `handleActivation` -> `click`) invokes only one callback, while a click from Windows Notification Center after banner timeout / Do Not Disturb (after `'close'` cleared the instance from the `Set`) invokes `onActivateFallback(details)` cleanly.
    - Ignore late activation callbacks once `dispose()` has been called.
  - **Packaged `.asar`-Safe Icon Resolution Seam:** Accept an optional injectable `resolveIcon?: (iconPath: string) => NativeImage | string | undefined` (defaulting to a helper that returns `undefined` on `darwin`, otherwise calls `nativeImage.createFromPath(iconPath)`, checks `!img.isEmpty()`, and returns `img.resize({ width: 128, height: 128 })` inside `try/catch` so packaged `app.asar` paths work cleanly without 64 MB RGBA decodes). Omit `icon` from `NotificationConstructorOptions` when `resolveIcon` returns `undefined`.
  - Wrap `onClick`, `onActivateFallback`, `resolveIcon`, and `.show()` in `try/catch`, deleting the instance from the active `Set` inside the `.show()` `catch` block before returning `{ shown: false, reason: 'show-failed' }` and logging sanitized warnings via injected `logger` (default `console.warn`) using `sanitizeUserPaths` / `extractSanitizedCauseChain` so notification failures are strictly non-fatal and never leak references.

- [x] 2. **Headless Locale Lookup in `@yumeshelf/i18n` & Thin Post-Update Copy Formatter**:
  - **Files:** **[MODIFY]** [packages/yume-i18n/src/locale-code.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/locale-code.ts), **[MODIFY]** [packages/yume-i18n/src/index.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/src/index.ts), **[MODIFY]** [src/main/app-updates/post-update.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/post-update.ts)
  - Export structural input types and pure, browser-safe `resolveLocaleStringsFromState` from `@yumeshelf/i18n`:
    ```ts
    export interface LocaleCandidateInput {
      readonly code: string;
      readonly aliases?: readonly string[];
      readonly strings?: LocaleStringsRecord;
    }

    export interface LocaleStateInput {
      readonly builtIn?: readonly LocaleCandidateInput[];
      readonly installed?: readonly LocaleCandidateInput[];
      readonly locales?: Readonly<Record<string, unknown>>;
    }

    export function resolveLocaleStringsFromState(
      state: LocaleStateInput | null | undefined,
      requestedLanguage: string | null | undefined,
      baseFallbackStrings?: LocaleStringsRecord
    ): Record<string, unknown>;
    ```
    - Collects candidates from `state.builtIn`, `state.installed`, and prototype-safe keys (`isSafeRecordKey`) of `state.locales`.
    - Matches `requestedLanguage` via `matchLocaleCandidate` (exact code, alias, or base subtag such as `ja-JP` -> `ja`), resolves the pack's `LocaleStringsRecord` safely (`Object.hasOwn` + `isPlainObject`), and merges per-key via `mergeLocaleStrings(baseFallbackStrings ?? {}, enFromState, packStrings)` so partial community packs fall back per-key to English cleanly.
  - Export thin `resolvePostUpdateNotificationCopy({ languageState, version, preferredLanguage, osLocale }): { title: string; body: string }` from [src/main/app-updates/post-update.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/post-update.ts) typing `languageState: LocaleStateInput | null | undefined` (imported from `@yumeshelf/i18n`):
    - Selects requested locale strictly as: non-empty `preferredLanguage` -> non-empty `osLocale` (only when `preferredLanguage` is omitted/blank) -> `'en'`.
    - Calls `resolveLocaleStringsFromState(languageState, requestedLocale, DEFAULT_POST_UPDATE_NOTIFICATION_STRINGS)` where the built-in English defaults are `post_update_notification_title: 'YumeShelf Updated to v{version}'` and `post_update_os_notification_body: 'Update complete. Click to open YumeShelf.'`.
    - Reads string values safely (`Object.hasOwn` + non-empty trimmed string fallback to default) and substitutes `{version}` via callback replacement `.replace('{version}', () => safeVersion)` (or `.replaceAll('{version}', safeVersion)`) so replacement metacharacters (`$&`, `$$`) cannot corrupt output.

- [x] 3. **Windows AppUserModelID Bootstrap Helper**:
  - **Files:** **[MODIFY]** [src/main/core/runtime-bootstrap.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/runtime-bootstrap.ts), **[MODIFY]** [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Export `APP_USER_MODEL_ID = 'com.loerei.yumeshelf'` (matching `build.appId` in [package.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/package.json)) and `configureAppUserModelId(app, options?: { appId?: string; platform?: NodeJS.Platform }): boolean` in `runtime-bootstrap.ts`.
  - On `platform === 'win32'`, when `typeof app.setAppUserModelId === 'function'` and `appId.trim().length > 0`, invoke `app.setAppUserModelId(appId.trim())` inside `try/catch` (logging a sanitized warning via `extractSanitizedCauseChain` and returning `false` on error) and return `true`; otherwise return `false` without throwing.
  - Call `configureAppUserModelId(app)` early in [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts) alongside `applyVersionOverride(app)` / `registerPrivilegedSchemes(protocol)` (after `requestSingleInstanceLock`, before `app.whenReady()`).

- [x] 4. **5-File Locale Parity for `post_update_os_notification_body` & Manifest Checksum Sync**:
  - **Files:** **[MODIFY]** [src/locales/builtins/en.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/en.json), **[MODIFY]** [src/locales/builtins/ja.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/ja.json), **[MODIFY]** [src/locales/builtins/zh.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/locales/builtins/zh.json), **[MODIFY]** [language-packs/packs/vi.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/language-packs/packs/vi.json), **[MODIFY]** [language-packs/templates/en.sample.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/language-packs/templates/en.sample.json), **[MODIFY]** [language-packs/manifest.json](file:///d:/Projects/YumeShelf-Org/YumeShelf/language-packs/manifest.json)
  - Preserve existing `post_update_notification_title` keys in all 5 files and add `post_update_os_notification_body` directly adjacent (maintaining 100% key parity checked by [locale-strings.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/i18n/locale-strings.test.ts)):
    - `src/locales/builtins/en.json` & `language-packs/templates/en.sample.json`: `"Update complete. Click to open YumeShelf."`
    - `src/locales/builtins/ja.json`: `"アップデートが完了しました。クリックして YumeShelf を開きます。"`
    - `src/locales/builtins/zh.json`: `"更新已完成。点击打开 YumeShelf。"`
    - `language-packs/packs/vi.json`: `"Cập nhật hoàn tất. Nhấn để mở YumeShelf."`
  - Sync `language-packs/manifest.json`'s `sha256` for `vi.json` (run `npm run sync:release-metadata` with no version argument so `package.json` version stays unchanged while `sha256` updates accurately).

- [x] 5. **Unit & Contract Tests for `@yumeshelf/i18n`, System Notification Service, AUMID & Post-Update Copy**:
  - **Files:** **[MODIFY]** [packages/yume-i18n/tests/locale-code-and-vfs.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/locale-code-and-vfs.test.ts), **[MODIFY]** [packages/yume-i18n/tests/exports-smoke.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-i18n/tests/exports-smoke.test.ts), **[NEW]** [src/main/core/system-notifications.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/system-notifications.test.ts), **[NEW]** [src/main/app-updates/post-update.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/post-update.test.ts), **[MODIFY]** [src/main/core/runtime-bootstrap.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/runtime-bootstrap.test.ts)
  - Cover:
    - `@yumeshelf/i18n`: `resolveLocaleStringsFromState` across built-in packs, installed packs, regional subtags (`ja-JP` -> `ja`), per-key English fallback when an installed pack omits keys, prototype-pollution keys (`__proto__`), `null` state, and ESM/CJS root export smoke parity (zero `node:*` imports).
    - `SystemNotificationService`: `Notification.isSupported() === false`, `isWindowFocused() === true` suppression (and `suppressIfFocused: false` bypass), blank title/body rejection, active reference retention until `click`/`close`/`failed` and `dispose()`, post-`dispose()` rejection (`reason: 'disposed'`), `win32` `Notification.handleActivation` Action Center click after `close` removes the instance, bidirectional deduplication asserting single invocation for both `click` -> `handleActivation` and `handleActivation` -> `click` orderings, suppression of `handleActivation` after `dispose()`, `resolveIcon` resize / empty / `darwin` omit / throw fallback, click callback exception isolation, and synchronous `.show()` throw isolation verifying `getActiveCount() === 0` and path-sanitized cause chain warning.
    - `configureAppUserModelId`: `win32` call with `com.loerei.yumeshelf`, `darwin`/`linux` no-op, missing method / blank `appId` no-op, and thrown error isolation with sanitized warning.
    - `resolvePostUpdateNotificationCopy`: `en`/`ja`/`zh`/`vi`, partial installed pack inheriting English body while keeping localized title, `preferredLanguage` omitted -> `osLocale` (`ja-JP` -> `ja`), `version` containing `$&` / `$$`, and `null` language state.

## Acceptance Criteria
- [x] `@yumeshelf/i18n` exports browser-safe `resolveLocaleStringsFromState` (typed with structural `LocaleStateInput` / `LocaleCandidateInput`) in both ESM and CJS with per-key English fallback and prototype-pollution safety.
- [x] `createSystemNotificationService` has zero domain/i18n coupling, retains active `Notification` wrappers in a `Set` until `click`/`close`/`failed` or `dispose()`, deletes failed instances on synchronous `.show()` throw (`getActiveCount() === 0`), registers `Notification.handleActivation` on `win32` with bidirectional monotonic deduplication (`click` -> `handleActivation` and `handleActivation` -> `click` each invoke once) and post-`dispose()` suppression, resolves icons via the `128x128` `NativeImage` seam (omitting on `darwin` or empty/error), suppresses when `isWindowFocused()` is `true`, and isolates all errors non-fatally with path-sanitized warnings.
- [x] `configureAppUserModelId(app)` sets `com.loerei.yumeshelf` on `win32` before `app.whenReady()`, catches and logs failures safely, and is a clean no-op on non-Windows platforms.
- [x] All 5 locale files (`en.json`, `ja.json`, `zh.json`, `vi.json`, `en.sample.json`) define `post_update_os_notification_body`, `language-packs/manifest.json` matches `vi.json`'s SHA-256, and `resolvePostUpdateNotificationCopy` in `src/main/app-updates/post-update.ts` interpolates `{version}` safely with deterministic precedence (`preferredLanguage -> osLocale (when omitted/blank) -> en`).
- [x] Execute automated verification command: `npm run build:main && npm run typecheck && npm run test:i18n && npm run test:unit`.

## Verification Command
```bash
npm run build:main && npm run typecheck && npm run test:i18n && npm run test:unit
```
