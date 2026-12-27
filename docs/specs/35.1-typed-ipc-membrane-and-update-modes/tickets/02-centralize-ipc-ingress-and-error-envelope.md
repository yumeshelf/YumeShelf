# 02 — Centralize IPC Ingress Membrane, Sender-Frame Guard, and Renderer-Realm `IpcDomainError` Wire Envelope

## Epic
PRD: Typed IPC Membrane, Structured Wire Error Envelope, and Persisted Startup Update Modes (`35.1`)

## Status
planned

## Blocked by
- `01` — Reconcile Shared IPC/Game DTO Contracts, Prune Dead Channels, and Type Main Composition Root

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Centralize Fail-Closed Sender-Frame Guard, IPC Router Ingress Wrapper & MultiOS Async Path Validator**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/sender-guard.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/sender-guard.ts)
    - **[NEW]** [`src/main/ipc/error-serializer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/error-serializer.ts)
    - **[MODIFY]** [`src/main/ipc/router.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/router.ts)
    - **[MODIFY]** [`src/main/ipc/path-validator.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/path-validator.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/bergamot.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/bergamot.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/translation.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)
    - **[MODIFY]** [`src/main/icon-pipeline/service.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/icon-pipeline/service.ts)
  - Implement a single fail-closed `assertAllowedSenderFrame(event, channel, options)` in `src/main/ipc/sender-guard.ts` that checks `event?.senderFrame?.url` against BOTH `paths.indexHtmlPath` and `paths.saveEditorHtmlPath` (plus `process.env.VITE_DEV_SERVER_URL` when unpackaged) using `isAllowedWindowNavigation` from `src/main/window/navigation-guard.ts`. Reject missing `senderFrame.url`, unconfigured origins, or foreign origins by throwing `IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame')` (never silently pass). Remove the three duplicated private `assertAllowedSenderFrame` methods from `addons.controller.ts`, `bergamot.controller.ts`, and `translation.controller.ts`.
  - Upgrade `IpcRouter` (`src/main/ipc/router.ts`) to provide typed registration helpers (`handle<K extends keyof IpcInvokeChannelMap>(channel, handler)` and `on<K extends keyof IpcSendChannelMap>(channel, listener)`) injected into all controllers:
    - Every `handle` and `on` channel runs `assertAllowedSenderFrame` before invoking the controller handler.
    - Every `handle` channel wraps resolved values into `{ __yumeshelfIpc: 'ok', data }` and catches all thrown/rejected errors via `serializeIpcError(err, channel)` into `{ __yumeshelfIpc: 'err', error }` so zero raw exceptions cross `ipcMain.handle`!
    - Every `on` (`send`) channel catches synchronous and async rejections safely, logging sanitized warnings/errors without causing unhandled promise rejections on malformed inputs.
    - Wire `get-icon` in `src/main/icon-pipeline/service.ts` through the same sender-frame + wire-envelope helper (accepting an optional typed `registerInvoke` / `senderGuardOptions` seam on `IconPipelineOptions`).
  - Harden controller ingress gaps:
    - In `library.controller.ts`: add null-safe plain-object ingress validation on `rename-category`, `assign-game-categories`, `remove-game-category`, and `rename-game` (eliminating parameter-list destructuring `TypeError` on `null`/`undefined`/primitive inputs); replace sync `fs.existsSync` in `resolveValidatedLibraryPath` and `open-folder` with async VFS/fs checks.
    - In `app.controller.ts`: enforce a `MAX_UPDATE_DEBUG_LOG_CHARS = 4096` cap on `log-app-update-debug` (truncating/bounding serialized payloads before writing to disk, and handling circular objects safely without throwing).
    - In `src/main/ipc/path-validator.ts`: delegate MultiOS containment to `isSubsumedBy` from `@yumeshelf/library/identity` with `targetPlatform`, and add async `resolveValidatedLibraryPath(targetPath, libraryPaths, options)` that resolves symlinks via injectable `realpath` (rejecting symlink escapes whose real target leaves `libraryPaths`, null bytes, and non-existent paths).

- [ ] 2. **Implement Lossless Structured IPC Wire Envelope & Renderer-Realm `IpcDomainError` Hydration (Retiring All 4 Legacy Error Schemes)**:
  - **Files:**
    - **[NEW]** [`src/shared/ipc-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/ipc-error.ts) *(Replaces: [`src/shared/es3-key-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/es3-key-error.ts), [`src/shared/translation-error-wire.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.ts))*
    - **[MODIFY]** [`src/shared/save-size-limit.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/save-size-limit.ts)
    - **[MODIFY]** [`src/main/save-editor/index.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts)
    - **[MODIFY]** [`src/preload.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/preload.ts)
    - **[NEW]** [`src/renderer/ipc/electron-api.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/ipc/electron-api.ts)
    - **[MODIFY]** [`src/renderer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer.ts)
    - **[MODIFY]** [`src/save-editor.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/save-editor.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/store/save-editor-store.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.ts)
    - **[MODIFY]** [`src/renderer/save-editor/components/sidebar/SaveFileList.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/sidebar/SaveFileList.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorContent.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorSearchBar.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonActionsTab.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonActionsTab.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonTaskInputModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonTaskInputModal.tsx)
    - **[MODIFY]** [`src/renderer/hooks/useLibraryActions.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useLibraryActions.ts)
    - **[DELETE]** [`src/shared/es3-key-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/es3-key-error.ts)
    - **[DELETE]** [`src/shared/translation-error-wire.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.ts)
    - **[DELETE]** [`src/shared/translation-error-wire.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.test.ts)
  - Define the canonical wire error contract in `src/shared/ipc-error.ts`:

  ```ts
  export type IpcErrorDomain = 'engine' | 'translator' | 'addons' | 'i18n' | 'library' | 'ipc';

  export type IpcTransportErrorCode =
    | 'IPC_DISALLOWED_SENDER_FRAME'
    | 'IPC_INVALID_PAYLOAD'
    | 'IPC_UNAUTHORIZED_PATH'
    | 'IPC_SERVICE_UNAVAILABLE'
    | 'IPC_ABORTED'
    | 'IPC_INTERNAL_ERROR';

  export type IpcErrorCode =
    | SaveCodecErrorCode
    | 'SAVE_TOO_LARGE'
    | TranslationErrorCode
    | AddonErrorCode
    | I18nErrorCode
    | LibraryErrorCode
    | IpcTransportErrorCode;

  export interface IpcErrorMeta {
    readonly actualBytes?: number | null;
    readonly limitBytes?: number;
    readonly missingPairs?: readonly string[];
    readonly collisionPaths?: readonly string[];
  }

  export interface SerializedIpcError {
    readonly code: IpcErrorCode;
    readonly domain: IpcErrorDomain;
    readonly message: string;
    readonly name: string;
    readonly meta?: IpcErrorMeta;
  }

  export type IpcWireResponse<T> =
    | { readonly __yumeshelfIpc: 'ok'; readonly data: T }
    | { readonly __yumeshelfIpc: 'err'; readonly error: SerializedIpcError };

  export class IpcDomainError extends Error {
    readonly code: IpcErrorCode;
    readonly domain: IpcErrorDomain;
    readonly meta?: IpcErrorMeta;

    constructor(serialized: SerializedIpcError) {
      super(serialized.message);
      this.name = serialized.name === 'AbortError' ? 'AbortError' : 'IpcDomainError';
      this.code = serialized.code;
      this.domain = serialized.domain;
      this.meta = serialized.meta;
      Object.setPrototypeOf(this, IpcDomainError.prototype);
    }
  }
  ```

  - In `src/main/ipc/error-serializer.ts`: classify `IpcIngressError`, `AbortError` (`err.name === 'AbortError'`), `SaveCodecError` (extracting structured `actualBytes` / `limitBytes` into `code: 'SAVE_TOO_LARGE'` when `SAVE_TOO_LARGE` size overflow occurs), `TranslationError` (preserving `missingPairs`), `AddonError` (preserving `ShimFileCollisionError` collision paths if present), `I18nError`, `LibraryError`, and unknown errors into path-sanitized, secret-redacted `SerializedIpcError`.
  - In `src/main/save-editor/index.ts`: replace `new Error(sanitizeUserPaths(\`[\${code}] \${baseMessage}\`), { cause: err })` with `new SaveCodecError(sanitizeUserPaths(baseMessage), code, { cause: err })`.
  - In `src/main/ipc/controllers/save-editor.controller.ts`:
    - Remove `encodeTranslationIpcError` prefix wrapping in `save-editor:translate-batch` — rethrow the sanitized `TranslationError` (or `AbortError`) directly to `IpcRouter`'s error serializer.
    - Eliminate mixed return-vs-throw error signaling in `save-editor:rename-file` and `save-editor:delete-file` so invalid payloads and service failures follow one consistent contract within the save-editor file mutation family.
  - In `src/preload.ts`: expose strictly typed `IpcBridgeAPI` on `window.__yumeshelfBridge` via `contextBridge.exposeInMainWorld('__yumeshelfBridge', bridge)` where every invoke method returns `Promise<IpcWireResponse<T>>` (zero thrown `Error` instances cross `contextBridge`!).
  - In `src/renderer/ipc/electron-api.ts`: implement `createRendererElectronApi(bridge: IpcBridgeAPI): ElectronAPI` and idempotent `ensureRendererElectronApi(targetWin?: Window): ElectronAPI | undefined` (attaching `targetWin.electronAPI` from `targetWin.__yumeshelfBridge` only if `targetWin.electronAPI` is not already defined, unwrapping `'ok'` -> `data` and `'err'` -> `throw new IpcDomainError(res.error)`). Invoke `ensureRendererElectronApi(targetWin)` at the top of `initRenderer()` (`src/renderer.ts`) and `mountStandaloneSaveEditor()` (`src/save-editor.tsx`) before React mounts or `bindIpcEvents` executes.
  - Update renderer consumers to read structured `IpcDomainError` fields directly instead of prefix/regex scraping:
    - `save-editor-store.ts`: widen `SaveFileStatus` error variant with optional `readonly errorCode?: IpcErrorCode; readonly errorMeta?: IpcErrorMeta;` and accept optional `{ code, meta }` in `setFileError`.
    - `SaveFileList.tsx`: pass `isIpcDomainError(err) ? { code: err.code, meta: err.meta } : undefined` to `dispatch.setFileError(...)`.
    - `SaveEditorContent.tsx`: replace `parseSaveTooLargeError(fileStatus.errorMessage)` and `parseEs3KeyError(fileStatus.errorMessage)` with `fileStatus.errorCode === 'SAVE_TOO_LARGE'` (reading `fileStatus.errorMeta?.actualBytes` / `limitBytes`) and `fileStatus.errorCode === 'ES3_KEY_INVALID' | 'ES3_KEY_REQUIRED'`. Keep `DEFAULT_SAVE_SIZE_LIMIT_BYTES` and `formatBytesMiB` in `src/shared/save-size-limit.ts`; delete `src/shared/es3-key-error.ts`.
    - `SaveEditorSearchBar.tsx`: replace `parseTranslationIpcError(err)` with `isIpcDomainError(err)` checking `err.code === 'MODEL_MISSING'` (with `err.meta?.missingPairs`) and `err.code === 'WORKER_CRASHED'`; delete `src/shared/translation-error-wire.ts` and `src/shared/translation-error-wire.test.ts`.
    - `AddonActionsTab.tsx`, `AddonTaskInputModal.tsx`, `useLibraryActions.ts`: replace duplicated substring-sniffing `extractTaskErrorCode`/`extractAddonErrorCode`/`msg.includes(...)` helpers with shared `isIpcDomainError(err)` (preserving compatibility when unit tests throw `{ code }` mock errors if needed, with zero substring sniffing on error messages).

- [ ] 3. **Adversarial IPC Ingress, Symlink Containment & Cross-Boundary Error Round-Trip Tests**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/router.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/router.test.ts)
    - **[NEW]** [`src/main/ipc/path-validator.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/path-validator.test.ts)
    - **[NEW]** [`src/renderer/ipc/electron-api.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/ipc/electron-api.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.test.ts)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorContent.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx)
  - Test untrusted/missing `senderFrame` rejection across ALL registered `handle` and `on` channels (including `indexHtmlPath` vs `saveEditorHtmlPath` allowed frames and `get-icon`).
  - Test `null`, `undefined`, primitive, array, and oversized (`>4096` char `log-app-update-debug`) payloads without unhandled main-process exceptions.
  - Test `path-validator.test.ts` on POSIX case sensitivity, Windows case insensitivity, `..` traversal, and symlink targets escaping library root via injected `realpath`.
  - Test full `IpcRouter -> structuredClone(wireEnvelope) -> createRendererElectronApi() -> IpcDomainError` round-trip simulating `contextBridge` structured cloning for `SaveCodecError` (`ES3_KEY_REQUIRED`, `ES3_KEY_INVALID`, `SAVE_TOO_LARGE` with `actualBytes`/`limitBytes`), `TranslationError` (`MODEL_MISSING` with `missingPairs`), `AddonError` (`CREDENTIAL_MISSING`, `TASK_GAME_ACTIVE_CONFLICT`), `I18nError`, `LibraryError`, `AbortError` (`err.name === 'AbortError'`), and `IPC_DISALLOWED_SENDER_FRAME`.
  - Update existing controller/renderer tests to exercise the canonical wire envelope and `IpcDomainError` contracts without losing any legacy behavioral assertions.

## Acceptance Criteria
- [ ] Every registered IPC channel (`handle`, `on`, and `get-icon`) enforces centralized fail-closed `assertAllowedSenderFrame` and null-safe ingress parsing without unhandled rejections on malformed inputs; `log-app-update-debug` caps payload length at `4096` chars.
- [ ] `src/main/ipc/path-validator.ts` and `library.controller.ts` use async MultiOS `isSubsumedBy` + `realpath` symlink containment with zero synchronous `fs.existsSync` calls in `resolveValidatedLibraryPath` and `open-folder`.
- [ ] Typed package errors (`SaveCodecError`, `TranslationError`, `AddonError`, `I18nError`, `LibraryError`, `AbortError`) survive `structuredClone` simulation of `contextBridge` intact as renderer-realm `IpcDomainError` with `.code`, `.domain`, `.meta`, and sanitized `.message`; `src/shared/es3-key-error.ts`, `src/shared/translation-error-wire.ts`, renderer `SAVE_TOO_LARGE` regex parsing, and add-on error substring sniffing are removed.
- [ ] Execute automated verification command: `npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck`.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run typecheck && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck
```
