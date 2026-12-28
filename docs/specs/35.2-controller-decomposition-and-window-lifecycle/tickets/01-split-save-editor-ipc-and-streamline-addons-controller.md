# 01 — Extract Shared Ingress Guards, Split Save-Editor IPC, Streamline Add-on IPC & Dispose, and Delete Orphan Ring Buffer

## Epic
PRD: IPC Controller Decomposition, Dead Ring-Buffer Removal, and Instance-Scoped Window Lifecycle (`35.2`)

## Status
planned

## Blocked by
None — can start immediately (upstream Epic `35.1` shipped in `v3.9.0`, `99e564b3`)

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Extract Shared IPC Ingress Guards**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/ingress-guards.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/ingress-guards.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.ts)
  - Re-export/wrap `DANGEROUS_RECORD_KEYS`, `isSafeRecordKey`, and `isPlainObject` from `src/shared/object-guards.ts` and provide `isStrictPlainObject` (rejecting non-null/non-Array objects whose prototype is neither `Object.prototype` nor `null`), `isValidSafeNonEmptyKey`, `isValidGameKey`, and `isValidFileName` (preserving exact regex/length/Windows-reserved-name/traversal checks currently in `save-editor.controller.ts` and `addons.controller.ts`, with JSDoc documenting the intentional strictness gap between `isValidGameKey` and `isValidSafeNonEmptyKey`).
  - Switch duplicate guard checks in `library.controller.ts` (e.g., `launch-yume` plain-object / `isSafeRecordKey` checks) to reuse `ingress-guards.ts` without changing rejection behavior.
- [x] 2. **Split `SaveEditorIpcController` Into Three Single-Responsibility Modules, Hoist `activeLoads`, Remove Dual `translate-batch` Branch & Remove `logBuffer`**:
  - **Files:**
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)
    - **[NEW]** [`src/main/ipc/controllers/save-translation.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-translation.controller.ts) *(Replaces translation section of [save-editor.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts))*
    - **[NEW]** [`src/main/window/save-editor-window-manager.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/save-editor-window-manager.ts) *(Replaces `openSaveEditorWindow` section of [save-editor.controller.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts))*
    - **[MODIFY]** [`src/main/ipc/router.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/router.ts)
    - **[MODIFY]** [`src/main/ipc/types.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/types.ts)
  - **`SaveEditorIpcController`** (save-file & folder CRUD): handles `get-save-folder`, `save-editor:select-directory`, `save-editor:export-json`, `save-folder:open`, `save-editor:set-save-folder-override`, `save-editor:list-files`, `save-editor:load-data`, `save-editor:cancel-load`, `save-editor:write-data`, `save-editor:clear-es3-password`, `save-editor:rename-file`, `save-editor:delete-file`.
    - Hoist `activeLoads = new Map<string, Set<() => void>>()` from the `registerHandlers()` closure onto the class and abort + clear all active loads inside a single self-bound `before-quit` listener (`beforeQuitBound`).
    - Accept an optional narrow `getWindow?: (gameKey: string) => BrowserWindow | undefined` callback on a narrow local `SaveEditorControllerOptions` type extending `ControllerIpcOptions` (matching `SaveEditorIpcController`'s existing constructor contract without widening `RegisterIpcOptions`), wired by `IpcRouter` to `saveEditorWindowManager.getWindow` so `save-editor:export-json` preserves native save-dialog parenting identically.
  - **`SaveTranslationIpcController`**: handles `save-editor:translate-batch`, `save-editor:cancel-translate`, `save-editor:get-translation-config`, `save-editor:update-translation-config`, `save-editor:test-translation-provider`, `save-editor:get-translation-cache-stats`, `save-editor:clear-translation-cache`, `save-editor:load-translations`, `save-editor:save-translations`.
    - Owns `activeTranslations = new Map<string, AbortController>()` with a single self-bound `before-quit` listener (`beforeQuitBound`).
    - Remove the unused dual positional-vs-object argument branch in `save-editor:translate-batch`; accept exclusively the canonical object payload `{ texts, targetLang, options? }` defined in `src/shared/types/ipc.d.ts` and sent by `src/preload.ts` (rejecting non-plain-object payloads with `'invalid-payload'`), keeping `sanitizeAndRedactText` on error logs/messages.
  - **`createSaveEditorWindowManager(options): SaveEditorWindowManager`** in `src/main/window/save-editor-window-manager.ts` (exporting interface `SaveEditorWindowManager { registerHandlers(): void; getWindow(gameKey: string): BrowserWindow | undefined }`): owns `openWindows = new Map<string, BrowserWindow>()`, registers `save-editor:open-window`, attaches `attachWindowNavigationGuard`, handles `render-process-gone` crash recovery (respecting `isQuitting` set via single self-bound `before-quit` listener and keeping `sanitizeAndRedactText` on crash logs), exposes `getWindow(gameKey)` returning `win && !win.isDestroyed() ? win : undefined`, and retains the `saveEditorWin.webContents?.on?.('console-message', ...)` listener (matching `main-window.ts:244-248` with zero-`any` `eventRecord` narrowing and `saveEditorWin.isDestroyed() || eventRecord?.sender?.isDestroyed?.()` guard), importing `sanitizeAndRedactText` from `../ipc/error-serializer` and capping emitted messages at `2,000` chars (matching deleted `CircularRingBuffer` truncation):
    ```ts
    const sanitized = sanitizeAndRedactText(message).slice(0, 2000);
    const sanitizedKey = sanitizeAndRedactText(normalizedGameKey);
    const safeLevel = typeof level === 'string' || typeof level === 'number' ? String(level) : 'unknown';
    console.log(`[save-editor][RENDERER-LOG][level:${safeLevel}][${sanitizedKey}] ${sanitized}`);
    ```
  - Remove `logBuffer`, `getLogBuffer`, `getLogEntries`, and `diagnosticBufferCapacity` from `save-editor.controller.ts` and `src/main/ipc/types.ts`.
  - Keep `IpcRouter` constructor and `registerMainIpc` returning `void` with zero explicit `any`.
- [x] 3. **Delete Orphan `CircularRingBuffer` Utility**:
  - **Files:**
    - **[DELETE]** [`src/shared/ring-buffer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/ring-buffer.ts)
    - **[DELETE]** [`src/shared/ring-buffer.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/ring-buffer.test.ts)
  - Delete both files once `SaveEditorIpcController.logBuffer` is removed and confirm zero remaining imports across `src/`, `packages/`, and `tests/`.
- [x] 4. **Enforce Single Canonical Wire Shapes & Self-Bound `dispose()` on `AddonsIpcController`**:
  - **Files:**
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.ts)
  - Switch local `isStrictPlainObject` / `isValidSafeNonEmptyKey` to import from `../ingress-guards`.
  - Remove dual positional-vs-object branching across all 18 handlers, preserving the **exact mixed canonical shapes** declared in `src/shared/types/ipc.d.ts` and emitted by `src/preload.ts`:
    - **Positional:** `addons:list-catalog` (`[gameKey?]`), `addons:list-for-game` (`[gameKey]`), `addons:install` (`[addonId]`), `addons:has-data` (`[addonId]`), `addons:uninstall` (`[addonId, options?]`), `addons:pick-external-executable` (`[addonId]`), `addons:clear-external-executable` (`[addonId]`), `addons:get-doc` (`[addonId, docType]`), `sent-requests:delete` (`[id]`), `addons:credentials-status` (`[addonId]`).
    - **Object payload:** `addons:set-pin`, `addons:set-auto-update`, `addons:set-game-config`, `addons:remove-game-config`, `sent-requests:update-issue-url`, `addons:credentials-set`, `addons:credentials-delete`, `addons:task-cancel` (plus already object-only `addons:list-items`, `addons:delete-item`, `addons:clean-deployed`).
  - Add `public dispose(): void` calling `this.unsubscribeTaskEvents?.(); this.unsubscribeTaskEvents = null;` and bind `this.options.app?.on?.('before-quit', () => this.dispose())` once inside `registerHandlers()` (guarded by `private beforeQuitBound = false`, matching `bergamot.controller.ts` and `save-editor.controller.ts`).
  - Keep `this.options.browserWindow ?? electronBrowserWindow` in `broadcastTaskEvent` so unit tests injecting a mock `BrowserWindow` remain hermetic.
- [x] 5. **Split Test Suites, Preserve Redaction Oracles & Update `channel-parity.test.ts`**:
  - **Files:**
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[NEW]** [`src/main/ipc/controllers/save-translation.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-translation.controller.test.ts)
    - **[NEW]** [`src/main/window/save-editor-window-manager.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/save-editor-window-manager.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/channel-parity.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/channel-parity.test.ts)
  - Migrate `save-editor.controller.test.ts:387-412` (`buffers sanitized console-message entries and filters getLogEntries via sanitized gameKey`) to `save-editor-window-manager.test.ts` using a `console.log` spy (restored in `afterEach`), asserting output contains `[save-editor][RENDERER-LOG][level:warning][<USER_DIR>/game-1]` and `<USER_DIR>\\save.dat`, omits `'alice'`, redacts synthetic secrets (`[REDACTED]`), suppresses emission when `saveEditorWin.isDestroyed()` or `event.sender.isDestroyed()` is `true`, and supports the legacy `(event, legacyLevel, legacyMessage)` positional fallback.
  - Replace all remaining `controller.getLogEntries()` IPC secret/path redaction assertions (`save-editor.controller.test.ts` lines `1765`, `1775`, `2295`, `2524`, `2555`) with `console.error` / `console.warn` spy assertions and returned/thrown IPC payload assertions so zero redaction coverage is lost.
  - Migrate legacy positional `save-editor:translate-batch` tests (`save-editor.controller.test.ts` lines `1543-1575`, `1618`, `1672`, `1675`, `1691`, `1699`) into `save-translation.controller.test.ts`: convert valid tests to canonical `{ texts, targetLang, options? }` object payloads and add an explicit test asserting legacy positional arguments reject with `'invalid-payload'`.
  - Add tests verifying: `save-editor:export-json` parents the dialog via `getWindow(gameKey)` (and ignores destroyed windows), `before-quit` aborts `activeLoads`, `AddonsIpcController` rejects wrong-shape payloads (updating `addons.controller.test.ts` line ~576 where an object passed to positional `addons:get-doc` now rejects with `invalid-addon-id`, while keeping `invalid-doc-type` coverage), and `AddonsIpcController.dispose()` / `before-quit` unsubscribes `onTaskEvent` cleanly.
  - Add `src/main/ipc/ingress-guards.ts`, `src/main/ipc/controllers/save-translation.controller.ts`, and `src/main/window/save-editor-window-manager.ts` to `ZERO_ANY_FILES` in `src/main/ipc/channel-parity.test.ts`.

## Acceptance Criteria
- [x] `src/main/ipc/ingress-guards.ts` centralizes shared IPC key/filename/plain-object validation reusing `src/shared/object-guards.ts` across `save-editor`, `save-translation`, `addons`, and `library` controllers.
- [x] Save-file/folder CRUD (`SaveEditorIpcController`), translation IPC (`SaveTranslationIpcController`), and save-editor `BrowserWindow` lifecycle (`createSaveEditorWindowManager`, including sanitized/redacted `console-message` `console.log` forwarding) are separated with `getWindow(gameKey)` dialog-parenting preserved and `activeLoads` aborted on `before-quit`.
- [x] `save-editor:translate-batch` accepts only `{ texts, targetLang, options? }`, and all 18 streamlined `AddonsIpcController` handlers enforce the exact mixed canonical wire shapes in `src/shared/types/ipc.d.ts`.
- [x] `AddonsIpcController.dispose()` unsubscribes task events cleanly on `before-quit` while keeping `registerMainIpc` returning `void`.
- [x] `src/shared/ring-buffer.ts` and `src/shared/ring-buffer.test.ts` are deleted with zero dangling references, and all secret/path redaction assertions are preserved via console spies (`console.log`, `console.error`, `console.warn`) and payload checks.
- [x] `src/main/ipc/channel-parity.test.ts` passes with updated `ZERO_ANY_FILES` and zero explicit `any`.
- [x] Execute automated verification command: workspace builds, strict typecheck, and unit tests pass.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit
```
