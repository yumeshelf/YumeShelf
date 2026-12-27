# 03 — Persist Startup Update-Mode Policies in Backend `LibraryConfig`, Auto-Download on `automatic`, and Wire One-Time Migration

## Epic
PRD: Typed IPC Membrane, Structured Wire Error Envelope, and Persisted Startup Update Modes (`35.1`)

## Status
planned

## Blocked by
- `01` — Reconcile Shared IPC/Game DTO Contracts, Prune Dead Channels, and Type Main Composition Root
- `02` — Centralize IPC Ingress Membrane, Sender-Frame Guard, and Renderer-Realm `IpcDomainError` Wire Envelope

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Add Validated `appUpdatesMode` & `languagePackUpdatesMode` to `@yumeshelf/library` `LibraryConfig`**:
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

- [x] 2. **Enforce Persisted Update Modes on Main Startup, Fix `deferredAppUpdateInstall` Gate, and Trigger `'automatic'` Background Download**:
  - **Files:**
    - **[MODIFY]** [`src/main/startup.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts)
    - **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/shared/types/ipc.d.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts)
  - Remove `appUpdatesMode` and `languagePackUpdatesMode` from `BootstrapAppOptions` (`src/shared/types/ipc.d.ts`) and `sanitizeBootstrapAppOptions` (`src/main/ipc/controllers/app.controller.ts`), retaining `{ readonly language?: string }` for Epic `41` post-update OS notification localization.
  - In `src/main/startup.ts`:
    - Add optional `startAppUpdateDownload?: () => Promise<AppUpdaterActionResult>` to `StartupServicesOptions` and wire `startAppUpdateDownload: () => appUpdateServices.startBackgroundDownload()` in `src/main.ts`.
    - In `bootstrapAppState`, move `resolveLibraryConfig()` **ahead** of the `if (deferredAppUpdateInstall?.pending)` check while preserving fail-fast error semantics on the non-deferred startup path:
      - Capture any error thrown by `resolveLibraryConfig()` into `let configError: unknown = null;` and `let config: LibraryConfig | null = null;`.
      - Derive `appUpdatesMode = config?.appUpdatesMode ?? 'notify'` and `languagePackUpdatesMode = config?.languagePackUpdatesMode ?? 'automatic'`.
      - If `deferredAppUpdateInstall?.pending` is true: log a sanitized warning if `configError !== null` and proceed with the deferred-install early return using the resolved (or `'notify'` / `'automatic'` fallback) `bootChecks` modes so a corrupt/unreadable `library_db.json` never blocks a pending deferred app update install.
      - Immediately **after** the `if (deferredAppUpdateInstall?.pending) { ... return ...; }` block, rethrow `configError` if `configError !== null` so non-deferred startup still rejects into `useBootstrapLibrary.ts` error/retry state instead of silently falling through to `if (!config?.libraryPath)` ("Library not configured yet").
      - Emit `boot_checking_library_config` **only** on the non-deferred path so the update-install screen status is not overwritten.
    - In `app.controller.ts` (`bootstrap-app`, `lines 113-117`), pass `{ deferredAppUpdateInstall: bootstrapData?.deferredAppUpdateInstall, appUpdatesMode: bootstrapData?.bootChecks?.appUpdatesMode, languagePackUpdatesMode: bootstrapData?.bootChecks?.languagePackUpdatesMode }` into `triggerBackgroundChecks(...)` so a pending deferred install strictly suppresses background update checks, AND wrap the fire-and-forget call inside `setImmediate` with `Promise.resolve().then(() => startupServices.triggerBackgroundChecks(...)).catch((error: unknown) => { const rawMsg = error instanceof Error ? error.message : String(error); console.warn('[IPC][bootstrap-app] triggerBackgroundChecks failed:', sanitizeUserPaths(redactSecrets(rawMsg))); })` (importing `redactSecrets` from `@yumeshelf/translator`) so neither async rejections nor synchronous throws become unhandled rejections or leak raw paths/secrets.
    - In `triggerBackgroundChecks`: fall back to `await resolveLibraryConfig()` if modes were omitted by direct callers; when `!isDeferredPending && appUpdatesMode !== 'off'`, await `checkResult = await checkForAppUpdate()`, and when `appUpdatesMode === 'automatic' && checkResult?.available && checkResult.downloadable && !checkResult.downloadReady && typeof startAppUpdateDownload === 'function'`, capture `const downloadResult = await startAppUpdateDownload();` and log both thrown exceptions AND non-OK results (`if (downloadResult && !downloadResult.ok && typeof logAppUpdateDebug === 'function') await logAppUpdateDebug(\`triggerBackgroundChecks app-update download-failed reason=\${sanitizeUserPaths(redactSecrets(String(downloadResult.reason ?? 'unknown')))}\`)`) without rejecting.
    - Keep `languagePackUpdatesMode` behavior (`'off'` skips manifest fetch; `'notify'` checks only; `'automatic'` applies updates when not offline). Apply `sanitizeAndRedactText(...)` / `extractRedactedSanitizedCauseChain(...)` (from `src/main/ipc/error-serializer.ts`) at `emitPostUpdateNotificationIfEligible` (`src/main/startup.ts:171-173`) and both `triggerBackgroundChecks` error-log call sites (`src/main/startup.ts:248, 271`) as defense-in-depth alongside `appendUpdateLog`.

- [x] 3. **Wire Pre-Bootstrap Idempotent Renderer Migration From Legacy `localStorage` and Switch Settings Updates Tab to Backend `LibraryConfig`**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.tsx)
  - In `useBootstrapLibrary.ts`, BEFORE calling `api.bootstrapApp({ language })`, execute the complete one-time migration state machine wrapped in `try/catch` with sanitized warning so a migration error never blocks app startup:
    - Read both `storage?.getItem('yumeshelf_app_updates_pref')` and `storage?.getItem('yumeshelf_language_pack_updates_pref')`.
    - If neither key is present (`null` / `undefined`), do nothing.
    - Normalize each present string with `.trim().toLowerCase()` before checking the allowlist `'automatic' | 'notify' | 'off'`, building `patch` from only valid normalized values.
    - If `patch` is **non-empty**: if `typeof api.updateLibraryConfig === 'function'`, `await api.updateLibraryConfig(patch)` and remove **both** legacy keys from `storage` ONLY after persistence resolves (retaining both keys on rejection, `STORAGE_DEGRADED`, or missing `updateLibraryConfig` method so the next launch retries cleanly).
    - If `patch` is **empty** (both present keys contain invalid/corrupt values): immediately remove **both** invalid legacy keys from `storage` without calling `updateLibraryConfig`.
    - After the migration `await` completes, check `if (isCancelled) return;` before calling `api.bootstrapApp({ language })`.
    - Because migration runs before `bootstrapApp`, a user migrating with `yumeshelf_app_updates_pref = 'off'` produces zero spurious startup network checks on the first upgraded launch.
  - In `SettingsModal.tsx`:
    - Hydrate `appUpdateMode` and `langPackUpdateMode` from `currentLibraryConfig?.appUpdatesMode ?? 'notify'` and `currentLibraryConfig?.languagePackUpdatesMode ?? 'automatic'`, removing direct `localStorage` reads/writes for these two keys. Add per-field sequence refs (`appUpdateSeqRef`, `langPackUpdateSeqRef`) and per-field pending-state refs (`appUpdateInFlightRef`, `langPackUpdateInFlightRef` — tracking in-flight sync suppression, NOT early-return mutex locks so rapid subsequent changes execute immediately and advance `seqRef`) mirroring `reorderSeqRef` (`SettingsModal.tsx:277, 688-698`) alongside `isMountedRef` (`SettingsModal.tsx:278`). In `useEffect` syncing from `currentLibraryConfig`, skip overwriting `appUpdateMode` while `appUpdateInFlightRef.current` is true (and same for `langPackUpdateMode` while `langPackUpdateInFlightRef.current` is true).
    - Update `handleAppUpdateModeChange` and `handleLangPackUpdateModeChange`: if `typeof api?.updateLibraryConfig !== 'function'`, surface a sanitized error toast (when `isMountedRef.current`) and return without mutating optimistic state. Otherwise capture `const seq = ++appUpdateSeqRef.current` (or `++langPackUpdateSeqRef.current`), set the field's `inFlightRef.current = true`, optimistically update local state, and `await api.updateLibraryConfig({ appUpdatesMode: nextMode })` (or `{ languagePackUpdatesMode: nextMode }`). If `seq !== seqRef.current` upon settlement, return immediately without mutating state or showing toasts. On success, update the global store even if unmounted mirroring `handleReorderPaths` (`SettingsModal.tsx:693-695`): `const latestConfig = store.getSnapshot().currentLibraryConfig; const resolvedConfig = updatedConfig ?? (latestConfig ? { ...latestConfig, appUpdatesMode: nextMode } : null); if (resolvedConfig) store.setCurrentLibraryConfig(resolvedConfig);` (and symmetrically for `languagePackUpdatesMode`). On catch (only when `seq === seqRef.current`), inside `if (isMountedRef.current)` revert local state to the latest acknowledged store value (`store.getSnapshot().currentLibraryConfig?.appUpdatesMode ?? 'notify'` or `store.getSnapshot().currentLibraryConfig?.languagePackUpdatesMode ?? 'automatic'`, avoiding stale `prevMode` closures) and surface a sanitized error toast. In `finally`, clear `inFlightRef.current = false` only when `seq === seqRef.current`. Preserve identical `SettingsUpdatesTab` DOM (`#app-updates-select`, `#lang-pack-updates-select`, labels, and copy).

- [x] 4. **Package, Main Startup, and Renderer Migration & Settings Integration Tests**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-library/tests/config.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/config.test.ts)
    - **[MODIFY]** [`src/main/startup.post-update.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.post-update.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts)
    - **[MODIFY]** [`src/renderer/hooks/useBootstrapLibrary.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useBootstrapLibrary.test.ts)
    - **[MODIFY]** [`src/renderer/components/modals/SettingsModal.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/SettingsModal.test.tsx)
    - **[MODIFY]** [`tests/app-updates-background.test.js`](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/app-updates-background.test.js)
  - Verify `normalizeLibraryConfigShape` and `updateLibraryConfig` accept/normalize/default `appUpdatesMode` and `languagePackUpdatesMode` and reject invalid values back to defaults.
  - Verify `startup.ts` + `app.controller.ts` (extending Ticket `02`'s `IpcWireResponse` test harness):
    - `'off'` suppresses `checkForAppUpdate` / `fetchLanguageManifest`.
    - `'notify'` calls `checkForAppUpdate` but NEVER calls `startAppUpdateDownload`.
    - `'automatic'` calls `checkForAppUpdate` AND calls `startAppUpdateDownload` when `available && downloadable && !downloadReady` (and skips `startAppUpdateDownload` when `downloadReady === true` or `downloadable === false`). Expose `logAppUpdateDebug` from `createHarness()` in `src/main/startup.post-update.test.ts` and assert that when `startAppUpdateDownload()` resolves to `{ ok: false, reason: 'disk-full' }`, `triggerBackgroundChecks` resolves cleanly and logs `'triggerBackgroundChecks app-update download-failed reason=disk-full'` (and emits no `download-failed` log when resolving to `{ ok: true }`).
    - `deferredAppUpdateInstall.pending === true` is forwarded from `bootstrapAppState` to `triggerBackgroundChecks` and strictly suppresses `checkForAppUpdate` and `startAppUpdateDownload`, and still succeeds with `'notify'` / `'automatic'` fallback `bootChecks` modes when `resolveLibraryConfig()` rejects.
    - Non-deferred startup **rethrows** when `resolveLibraryConfig()` rejects (never silently falling through to unconfigured-library setup).
    - In `app.controller.test.ts` (using Ticket `02`'s `createIpcRegistrar` + allowed `event.senderFrame.url` harness): a rejecting (or synchronously throwing) `triggerBackgroundChecks` containing a header-style secret and local user path does not emit an `unhandledRejection` (flushing `setImmediate` + microtasks and detaching any `process.on('unhandledRejection', ...)` listener in `finally`) and logs `[REDACTED]` and `<USER_DIR>` (without the raw secret or username) via `console.warn`.
  - Verify `useBootstrapLibrary.test.ts`:
    - Valid legacy keys (including mixed-case/whitespace) migrate via `updateLibraryConfig` strictly BEFORE `bootstrapApp`, remove both keys on success, and do not re-run on second boot.
    - Corrupt-only legacy keys are removed immediately without calling `updateLibraryConfig`, and `bootstrapApp` still succeeds.
    - Mixed valid + corrupt legacy keys send only the valid key in `patch` and remove both keys on resolve.
    - `STORAGE_DEGRADED` / missing `updateLibraryConfig` / rejected persistence retains both legacy keys for next-boot retry while `bootstrapApp` still succeeds.
  - Verify `SettingsModal.test.tsx`: `#app-updates-select` and `#lang-pack-updates-select` initialize from `currentLibraryConfig`, persist via `updateLibraryConfig`, and update store (using `await waitFor(...)` after `fireEvent.change(...)` since the handlers are now async). Add deferred-promise tests (mirroring `SettingsModal.test.tsx:1104-1131`, no fake timers) verifying: (a) rapid sequential changes (`notify -> automatic` deferred `#1`, then `-> off` deferred `#2` resolves first, then `#1` settles — testing **both** `#1 resolves` and `#1 rejects` inside `await act(async () => { settle1(...); await Promise.resolve(); })`) keep `'off'` selected with zero stale rollback or error toast; (b) single rejection reverts the select to `store.getSnapshot().currentLibraryConfig`'s persisted value, leaves `store.getSnapshot().currentLibraryConfig` unchanged, and displays a sanitized error toast; and (c) unavailable/`undefined` `api.updateLibraryConfig` handles cleanly without throwing.

## Acceptance Criteria
- [x] `appUpdatesMode` (`'automatic' | 'notify' | 'off'`, default `'notify'`) and `languagePackUpdatesMode` (`'automatic' | 'notify' | 'off'`, default `'automatic'`) are validated and persisted in `@yumeshelf/library` `LibraryConfig`.
- [x] Main startup enforces persisted modes on every launch, forwards `deferredAppUpdateInstall` to suppress checks during pending installs (falling back to `'notify'`/`'automatic'` if `resolveLibraryConfig()` rejects on deferred install while rethrowing on non-deferred boot), and auto-triggers `startBackgroundDownload()` when `appUpdatesMode === 'automatic'` detects a downloadable update.
- [x] Legacy `yumeshelf_app_updates_pref` and `yumeshelf_language_pack_updates_pref` values migrate idempotently (with `.trim().toLowerCase()`, corrupt-only cleanup, and cancellation guard) before `bootstrapApp` on first boot, and Settings -> Updates controls persist directly to backend `LibraryConfig` with unchanged UXUI.
- [x] Execute automated verification command: `npm run build:main && npm run build:preload && npm run build:vite && npm run typecheck && npm run test:library && npm run test:unit`.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run build:vite && npm run typecheck && npm run test:library && npm run test:unit
```
