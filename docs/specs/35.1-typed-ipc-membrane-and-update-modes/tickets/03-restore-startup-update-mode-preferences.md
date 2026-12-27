# 03 — Persist Startup Update-Mode Policies in Backend `LibraryConfig`, Auto-Download on `automatic`, and Wire One-Time Migration

## Epic
PRD: Typed IPC Membrane, Structured Wire Error Envelope, and Persisted Startup Update Modes (`35.1`)

## Status
planned

## Blocked by
- `01` — Reconcile Shared IPC/Game DTO Contracts, Prune Dead Channels, and Type Main Composition Root

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Add Validated `appUpdatesMode` & `languagePackUpdatesMode` to `@yumeshelf/library` `LibraryConfig`**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-library/src/schema/types.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/schema/types.ts)
    - **[MODIFY]** [`packages/yume-library/src/catalog/config-manager.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/catalog/config-manager.ts)
    - **[MODIFY]** [`packages/yume-library/src/index.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/index.ts)
    - **[MODIFY]** [`src/shared/types/game.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/game.ts)
  - Define and export `AppUpdatesMode = 'automatic' | 'notify' | 'off'` and `LanguagePackUpdatesMode = 'automatic' | 'notify' | 'off'` from `@yumeshelf/library` (re-exported as types in `src/shared/types/game.ts`).
  - Add `appUpdatesMode?: AppUpdatesMode` and `languagePackUpdatesMode?: LanguagePackUpdatesMode` to `LibraryConfig`, add both keys to `PERMISSIBLE_CONFIG_KEYS`, and normalize them in `normalizeLibraryConfigShape`:
    - `appUpdatesMode`: case-insensitive trimmed allowlist `'automatic' | 'notify' | 'off'`, default `'notify'`.
    - `languagePackUpdatesMode`: case-insensitive trimmed allowlist `'automatic' | 'notify' | 'off'`, default `'automatic'`.
  - Preserve existing non-destructive config merge and `areLibraryConfigsEqual` semantics in `updateLibraryConfig` and `resolveLibraryConfig`.

- [ ] 2. **Enforce Persisted Update Modes on Main Startup, Fix `deferredAppUpdateInstall` Gate, and Trigger `'automatic'` Background Download**:
  - **Files:**
    - **[MODIFY]** [`src/main/startup.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts)
    - **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/shared/types/ipc.d.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts)
  - Remove `appUpdatesMode` and `languagePackUpdatesMode` from `BootstrapAppOptions` (`src/shared/types/ipc.d.ts`) and `sanitizeBootstrapAppOptions` (`src/main/ipc/controllers/app.controller.ts`), retaining `{ readonly language?: string }` for Epic `41` post-update OS notification localization.
  - In `src/main/startup.ts`:
    - Add optional `startAppUpdateDownload?: () => Promise<AppUpdaterActionResult>` to `StartupServicesOptions` and wire `startAppUpdateDownload: () => appUpdateServices.startBackgroundDownload()` in `src/main.ts`.
    - In `bootstrapAppState`, resolve `config = await resolveLibraryConfig()` and derive `appUpdatesMode = config?.appUpdatesMode ?? 'notify'` and `languagePackUpdatesMode = config?.languagePackUpdatesMode ?? 'automatic'` from backend `LibraryConfig` (including on deferred-install and unconfigured-library paths, reporting resolved modes in `bootChecks`).
    - In `app.controller.ts` (`bootstrap-app`), pass `{ deferredAppUpdateInstall: bootstrapData?.deferredAppUpdateInstall, appUpdatesMode: bootstrapData?.bootChecks?.appUpdatesMode, languagePackUpdatesMode: bootstrapData?.bootChecks?.languagePackUpdatesMode }` into `triggerBackgroundChecks(...)` so a pending deferred install strictly suppresses background update checks.
    - In `triggerBackgroundChecks`: fall back to `await resolveLibraryConfig()` if modes were omitted by direct callers; when `!isDeferredPending && appUpdatesMode !== 'off'`, await `checkResult = await checkForAppUpdate()`, and when `appUpdatesMode === 'automatic' && checkResult?.available && checkResult.downloadable && !checkResult.downloadReady && typeof startAppUpdateDownload === 'function'`, await `startAppUpdateDownload()` (logging sanitized failures to `logAppUpdateDebug` without rejecting).
    - Keep `languagePackUpdatesMode` behavior (`'off'` skips manifest fetch; `'notify'` checks only; `'automatic'` applies updates when not offline).

- [ ] 3. **Wire Pre-Bootstrap Idempotent Renderer Migration From Legacy `localStorage` and Switch Settings Updates Tab to Backend `LibraryConfig`**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.tsx)
  - In `useBootstrapLibrary.ts`, BEFORE calling `api.bootstrapApp({ language })`:
    - Inspect `storage?.getItem('yumeshelf_app_updates_pref')` and `storage?.getItem('yumeshelf_language_pack_updates_pref')`.
    - If either key is present: parse valid `'automatic' | 'notify' | 'off'` values into a patch; if the patch is non-empty and `typeof api.updateLibraryConfig === 'function'`, `await api.updateLibraryConfig(patch)` and remove both legacy keys from `storage` ONLY after persistence succeeds (so degraded/transient write failures retry cleanly on next launch while invalid corrupt strings are cleaned up safely). Wrap migration in `try/catch` with sanitized warning so a migration error never blocks app startup.
    - Because migration runs before `bootstrapApp`, a user migrating with `yumeshelf_app_updates_pref = 'off'` produces zero spurious startup network checks on the first upgraded launch.
  - In `SettingsModal.tsx`:
    - Hydrate `appUpdateMode` and `langPackUpdateMode` from `currentLibraryConfig?.appUpdatesMode ?? 'notify'` and `currentLibraryConfig?.languagePackUpdatesMode ?? 'automatic'` (syncing when `currentLibraryConfig` updates), removing direct `localStorage` reads/writes for these two keys.
    - Update `handleAppUpdateModeChange` and `handleLangPackUpdateModeChange` to persist via `await api.updateLibraryConfig({ appUpdatesMode: nextMode })` / `await api.updateLibraryConfig({ languagePackUpdatesMode: nextMode })`, update `store.setCurrentLibraryConfig(updatedConfig)` on success, revert optimistic state and surface a sanitized error toast on failure, and preserve identical `SettingsUpdatesTab` DOM (`#app-updates-select`, `#lang-pack-updates-select`, labels, and copy).

- [ ] 4. **Package, Main Startup, and Renderer Migration & Settings Integration Tests**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-library/tests/config.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/config.test.ts)
    - **[MODIFY]** [`src/main/startup.post-update.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.post-update.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts)
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.test.tsx)
    - **[MODIFY]** [`tests/app-updates-background.test.js`](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/app-updates-background.test.js)
  - Verify `normalizeLibraryConfigShape` and `updateLibraryConfig` accept/normalize/default `appUpdatesMode` and `languagePackUpdatesMode` and reject invalid values back to defaults.
  - Verify `startup.ts` + `app.controller.ts`:
    - `'off'` suppresses `checkForAppUpdate` / `fetchLanguageManifest`.
    - `'notify'` calls `checkForAppUpdate` but NEVER calls `startAppUpdateDownload`.
    - `'automatic'` calls `checkForAppUpdate` AND calls `startAppUpdateDownload` when `available && downloadable && !downloadReady` (and skips `startAppUpdateDownload` when `downloadReady === true` or `downloadable === false`).
    - `deferredAppUpdateInstall.pending === true` is forwarded from `bootstrapAppState` to `triggerBackgroundChecks` and strictly suppresses `checkForAppUpdate` and `startAppUpdateDownload`.
  - Verify `useBootstrapLibrary.test.ts`: pre-bootstrap migration calls `updateLibraryConfig` strictly BEFORE `bootstrapApp`, removes legacy `localStorage` keys on success, retains keys on failure without blocking bootstrap, and does not re-run on second boot.
  - Verify `SettingsModal.test.tsx`: `#app-updates-select` and `#lang-pack-updates-select` initialize from `currentLibraryConfig`, persist via `updateLibraryConfig`, update store, and revert on rejection.

## Acceptance Criteria
- [ ] `appUpdatesMode` (`'automatic' | 'notify' | 'off'`, default `'notify'`) and `languagePackUpdatesMode` (`'automatic' | 'notify' | 'off'`, default `'automatic'`) are validated and persisted in `@yumeshelf/library` `LibraryConfig`.
- [ ] Main startup enforces persisted modes on every launch, forwards `deferredAppUpdateInstall` to suppress checks during pending installs, and auto-triggers `startBackgroundDownload()` when `appUpdatesMode === 'automatic'` detects a downloadable update.
- [ ] Legacy `yumeshelf_app_updates_pref` and `yumeshelf_language_pack_updates_pref` values migrate idempotently before `bootstrapApp` on first boot, and Settings -> Updates controls persist directly to backend `LibraryConfig` with unchanged UXUI.
- [ ] Execute automated verification command: `npm run build:main && npm run build:preload && npm run typecheck && npm run test:library && npm run test:unit`.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:library && npm run test:unit
```
