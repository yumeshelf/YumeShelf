# 01 — Reconcile Shared IPC/Game DTO Contracts, Prune Dead Channels, and Type Main Composition Root

## Epic
PRD: Typed IPC Membrane, Structured Wire Error Envelope, and Persisted Startup Update Modes (`35.1`)

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Reconcile Shared Game & IPC DTO Contracts and Define Canonical Channel Maps**:
  - **Files:**
    - **[MODIFY]** [`src/shared/types/game.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/game.ts)
    - **[MODIFY]** [`src/shared/types/ipc.d.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts)
    - **[MODIFY]** [`src/renderer/components/GameCard.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameCard.tsx)
    - **[MODIFY]** [`src/renderer/components/StackCard.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/StackCard.tsx)
    - **[MODIFY]** [`src/renderer/components/GameIcon.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/GameIcon.tsx)
    - **[MODIFY]** [`src/renderer/providers/NotificationProvider.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/providers/NotificationProvider.tsx)
  - Re-export `type LibraryConfig` (and `type GamePlatform`, `type GameRunnerConfig`) directly from `@yumeshelf/library` in `src/shared/types/game.ts` instead of maintaining a duplicated interface copy (type-only imports are erased before Vite bundling and stay compliant with `vite-renderer-guard.test.ts`).
  - Add missing runtime fields to `GameEntry` (`sizeBytes?: number`, `sizeMtime?: number`, `iconFit?: 'contain' | 'cover'`, `iconSource?: string`, `manual?: boolean`, `platform?: GamePlatform`, `runnerConfig?: GameRunnerConfig`) and remove downstream type-sniffing casts in `GameCard.tsx`, `StackCard.tsx`, and `GameIcon.tsx`.
  - Remove all four open `[key: string]: unknown` index bags from `src/shared/types/ipc.d.ts` (`IpcAppUpdateResult`, `IpcAppUpdateCheckResult`, `BootStatusPayload`, `AppUpdateStatusPayload`) and reconcile every DTO field with actual main-process producers:
    - `IpcIconPayload`: `{ readonly dataUrl: string; readonly fit: 'cover' | 'contain'; readonly source: string; readonly debug: unknown }` (matching `IconPayload` in `src/main/icon-pipeline/service.ts`). Tighten `getIcon` return type from `Promise<IpcIconPayload | string | null>` to `Promise<IpcIconPayload | null>` (removing the dead `| string` union branch).
    - `AppUpdateStatusPayload`: strict discriminated union matching all phases emitted by `check-service.ts`, `nsis-updater.ts`, and `mac-strategy.ts` (`'update-available' | 'download-started' | 'download-progress' | 'download-ready' | 'download-failed' | 'install-preparing' | 'install-deferred' | 'install-handoff'`), with optional `scope: 'app-update'`, `timestamp?: number`, `update?: AppUpdateSummary`, `progress?: number`, `downloaded?: number`, `total?: number`, `bytesPerSecond?: number`, `error?: string`, `reason?: string`. Share this type with `NotificationProvider.tsx` instead of duplicating `RawAppUpdatePayload`.
    - `BootStatusPayload`: `{ readonly scope?: 'startup'; readonly timestamp?: number; readonly key: string; readonly fallbackText: string; readonly mode?: 'update'; readonly showProgress?: boolean; readonly titleKey?: string; readonly titleText?: string }` matching `emitBootStatus` in `src/main/startup.ts`.
    - `IpcAppUpdateResult` & `IpcAppUpdateCheckResult`: align strictly with `AppUpdaterActionResult`, `DeferredInstallRunResult`, `{ ok: boolean; releaseUrl: string }`, and `AppUpdateCheckResult` from `src/main/app-updates/`.
  - Define compile-time canonical channel maps (`IpcInvokeChannelMap`, `IpcSendChannelMap`, `IpcEventChannelMap`) plus `IpcBridgeAPI` and global `interface Window { __yumeshelfBridge?: IpcBridgeAPI }` in `src/shared/types/ipc.d.ts` mapping every live IPC channel name to its exact `{ args: readonly [...]; result: ... }` or event payload signature, with `ElectronAPI` method signatures aligned 1-to-1 to those maps so `src/preload.ts`, `src/renderer/ipc/electron-api.ts`, and entrypoints share one declaration without drift. Note that for the 14 preload invoke methods that pack positional arguments into a single payload object before calling `ipcRenderer.invoke` (e.g., `translateBatch(texts, targetLang, options)` -> `invoke('save-editor:translate-batch', { texts, targetLang, options })`, `setFolderAlias`, `saveTranslations`, and the `addons:*` / `sent-requests:*` methods), `IpcInvokeChannelMap[K]['args']` models the canonical **wire** tuple (single packed object), while `ElectronAPI` / `IpcBridgeAPI` retain the existing ergonomic multi-arg method signatures.

  ```ts
  // Canonical contract excerpt in src/shared/types/ipc.d.ts
  export interface IpcIconPayload {
    readonly dataUrl: string;
    readonly fit: 'cover' | 'contain';
    readonly source: string;
    readonly debug: unknown;
  }

  export interface IpcInvokeChannelMap {
    'bootstrap-app': { readonly args: readonly [options?: BootstrapAppOptions]; readonly result: IpcBootstrapResult };
    'get-icon': { readonly args: readonly [targetPath: string]; readonly result: IpcIconPayload | null };
    'update:check': { readonly args: readonly []; readonly result: IpcAppUpdateCheckResult };
    // ... all live ipcMain.handle channels (1-to-1 with src/preload.ts)
  }

  export interface IpcSendChannelMap {
    'launch-yume': readonly [data: { readonly gameKey: string; readonly exePath?: string }];
    'reveal-game': readonly [path: string];
    'open-path': readonly [path: string];
    'open-folder': readonly [];
    'save-editor:open-window': readonly [gameKey: string];
    'set-minimize-to-tray': readonly [enabled: boolean];
  }
  ```

- [x] 2. **Prune Dead Unexposed IPC Handlers and Eliminate `any` Across Main Composition Root & Shared Utilities**:
  - **Files:**
    - **[MODIFY]** [`src/main/library-state/index.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/library-state/index.ts) *(export `type LibraryStateService = ReturnType<typeof createLibraryState>`)*
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.ts)
    - **[MODIFY]** [`src/main/ipc/types.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/types.ts)
    - **[MODIFY]** [`src/main/startup.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/startup.ts)
    - **[MODIFY]** [`src/main/playtime-session-manager.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/playtime-session-manager.ts)
    - **[MODIFY]** [`src/main/window/app-lifecycle.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts)
    - **[MODIFY]** [`src/main/window/main-window.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts) *(only if touched for `CreateMainWindowOptions` / `startupPathSummary` / `logStartupDiagnostics` parameter typing; module-global lifecycle refactor deferred to `35.2`)*
    - **[MODIFY]** [`src/main/window/broadcast-status.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/broadcast-status.ts)
    - **[MODIFY]** [`src/main.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
    - **[MODIFY]** [`src/shared/path-sanitizer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/path-sanitizer.ts)
  - Remove the 7 dead unexposed IPC handlers with zero preload/renderer callers:
    - From `src/main/ipc/controllers/app.controller.ts`: `update:download`, `update:quit-and-install`, `app:get-full-config`, `app:relaunch-yumeshelf`, `exit-app`, and `app:read-backup-history`.
    - From `src/main/ipc/controllers/save-editor.controller.ts`: legacy alias `set-save-folder-override` (keeping `save-editor:set-save-folder-override`).
  - Remove redundant pass-through methods `resolveLibraryConfig` and `loadGamesForConfig` from `createStartupServices`'s return object in `src/main/startup.ts`, and update `LibraryIpcController` (`check-config`, `get-games`) to invoke `libraryState.resolveLibraryConfig()` and `libraryState.loadGamesForConfig(...)` directly.
  - Export concrete service interfaces where missing (`export type LibraryStateService = ReturnType<typeof createLibraryState>;` in `src/main/library-state/index.ts` and `export type StartupServices = ReturnType<typeof createStartupServices>;` in `src/main/startup.ts`) and replace every explicit `any` across `src/main.ts`, `src/main/ipc/types.ts`, `src/main/startup.ts`, `src/main/playtime-session-manager.ts`, `src/main/window/app-lifecycle.ts`, `src/main/window/broadcast-status.ts`, `src/main/ipc/controllers/{app,library,save-editor}.controller.ts`, and `src/shared/path-sanitizer.ts` with strict concrete types (`AppPathsInstance`, `AppUpdateServices`, `CategoryStateService`, `LanguagePackServices`, `LibraryStateService`, `PlaytimeSessionManager`, `SaveEditorFolderResolver`, `SaveEditorService`, `StartupServices`, `IconPipeline`, `unknown`, `ErrorEvent`, `PromiseRejectionEvent`). *(Note: `src/main/window/main-window.ts` retains its module-global lifecycle until `35.2`; only type its `CreateMainWindowOptions` / `startupPathSummary` / `logStartupDiagnostics` parameters cleanly if touched by `app-lifecycle.ts` so `src/main.ts` and `app-lifecycle.ts` have zero `any`.)*
  - Type `broadcastRendererEvent<K extends keyof IpcEventChannelMap>(channel: K, payload: IpcEventChannelMap[K])` and `createStatusBroadcaster<K extends keyof IpcEventChannelMap>(channel: K)` generically in `src/main/window/broadcast-status.ts`.

- [x] 3. **Compile-Time & Runtime Channel Parity and Zero-`any` Tests**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/channel-parity.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/channel-parity.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.test.ts)
  - Add `channel-parity.test.ts` registering `IpcRouter` (plus `iconPipeline.registerIpcHandler()` and `set-minimize-to-tray` channel expectation—noting `ipcMain.on('set-minimize-to-tray', ...)` is registered at module import time in `src/main/window/main-window.ts:101`, so capture it by importing `main-window.ts` after installing the mock `ipcMain` or recording its import-time registration explicitly) against a recording mock `ipcMain`. Keep `channel-parity.test.ts` strictly asserting registered channel names on the recording mock `ipcMain` against every `ipcRenderer.invoke` / `ipcRenderer.send` channel referenced in `src/preload.ts` (decoupled from `IpcRouter` internal implementation details so Ticket `02`'s router wrapper introduces zero rewrite churn), and assert that none of the 7 deleted dead channels are registered.
  - Update `save-editor.controller.test.ts` to assert `set-save-folder-override` is no longer registered while `save-editor:set-save-folder-override` preserves all existing validation/normalization tests.
  - Update `library.controller.test.ts` where `check-config` / `get-games` previously mocked `startupServices.resolveLibraryConfig` / `loadGamesForConfig` to use `libraryState` directly.

## Acceptance Criteria
- [x] Zero explicit `any` types (`:\s*any\b`, `as\s+any\b`, `<any>`) remain in `src/main.ts`, `src/main/ipc/types.ts`, `src/main/ipc/controllers/*.ts`, `src/main/startup.ts`, `src/main/playtime-session-manager.ts`, `src/main/window/app-lifecycle.ts`, `src/main/window/broadcast-status.ts`, `src/shared/path-sanitizer.ts`, and `src/preload.ts`, and zero `[key: string]: unknown` index bags remain in `src/shared/types/ipc.d.ts`.
- [x] All 7 dead unexposed IPC handlers (`update:download`, `update:quit-and-install`, `app:get-full-config`, `app:relaunch-yumeshelf`, `exit-app`, `app:read-backup-history`, `set-save-folder-override`) are removed and verified absent in `channel-parity.test.ts`.
- [x] `IpcIconPayload` (with `getIcon(): Promise<IpcIconPayload | null>`), `AppUpdateStatusPayload`, `BootStatusPayload`, `IpcAppUpdateResult`, `IpcAppUpdateCheckResult`, `IpcBridgeAPI`, `Window.__yumeshelfBridge`, `GameEntry`, and `LibraryConfig` match their runtime producers with zero downstream cast workarounds in `GameCard.tsx`, `StackCard.tsx`, `GameIcon.tsx`, and `NotificationProvider.tsx`.
- [x] `channel-parity.test.ts` passes with 1-to-1 channel parity between main registrations and `src/preload.ts`.
- [x] Execute automated verification command: `npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit && npm run verify:no-ts-nocheck`.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit && npm run verify:no-ts-nocheck
```
