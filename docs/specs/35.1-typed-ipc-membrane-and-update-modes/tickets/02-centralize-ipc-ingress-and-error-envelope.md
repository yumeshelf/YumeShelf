# 02 — Centralize IPC Ingress Membrane, Sender-Frame Guard, and Renderer-Realm `IpcDomainError` Wire Envelope

## Epic
PRD: Typed IPC Membrane, Structured Wire Error Envelope, and Persisted Startup Update Modes (`35.1`)

## Status
planned

## Blocked by
- `01` — Reconcile Shared IPC/Game DTO Contracts, Prune Dead Channels, and Type Main Composition Root

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Define Canonical Shared Wire-Error Contract (`src/shared/ipc-error.ts`)**:
  - **Files:**
    - **[NEW]** [`src/shared/ipc-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/ipc-error.ts) *(Replaces: [`src/shared/es3-key-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/es3-key-error.ts), [`src/shared/translation-error-wire.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.ts))*
  - Define the canonical wire error contract in `src/shared/ipc-error.ts` using **`import type` exclusively** for `@yumeshelf/*` error-code unions (`SaveCodecErrorCode`, `TranslationErrorCode`, `AddonErrorCode`, `I18nErrorCode`, `LibraryErrorCode`) so zero runtime imports from `@yumeshelf/*` enter renderer bundles and Vite's `ban-engine-runtime-in-renderer` guard passes cleanly:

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
      this.name =
        serialized.code === 'IPC_ABORTED' || serialized.name === 'AbortError'
          ? 'AbortError'
          : 'IpcDomainError';
      this.code = serialized.code;
      this.domain = serialized.domain;
      this.meta = serialized.meta;
      Object.setPrototypeOf(this, IpcDomainError.prototype);
    }
  }
  ```

  - Export `isIpcDomainError(err: unknown): err is IpcDomainError` and re-home `VALID_TRANSLATION_ERROR_CODES` (previously in `src/shared/translation-error-wire.ts:5`, consumed by `src/main/ipc/controllers/save-editor.controller.ts:281,1008`) as a single-sourced `ReadonlySet<TranslationErrorCode>` in `src/shared/ipc-error.ts`.

- [ ] 2. **Centralize Fail-Closed Sender-Frame Guard, Error Serializer, IPC Router Ingress Wrapper & Dual-Side `realpath` Path Validator**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/sender-guard.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/sender-guard.ts)
    - **[NEW]** [`src/main/ipc/error-serializer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/error-serializer.ts)
    - **[MODIFY]** [`packages/yume-library/src/identity/path-subsumption.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/identity/path-subsumption.ts)
    - **[MODIFY]** [`src/shared/save-size-limit.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/save-size-limit.ts)
    - **[MODIFY]** [`src/shared/types/ipc.d.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/ipc.d.ts)
    - **[MODIFY]** [`src/main/ipc/types.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/types.ts)
    - **[MODIFY]** [`src/main/ipc/router.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/router.ts)
    - **[MODIFY]** [`src/main/ipc/path-validator.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/path-validator.ts)
    - **[MODIFY]** [`src/main/app-updates/helpers.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/helpers.ts)
    - **[MODIFY]** [`src/main/window/app-lifecycle.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.ts)
    - **[MODIFY]** [`src/main/window/main-window.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/bergamot.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/bergamot.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/translation.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.ts)
    - **[MODIFY]** [`src/main/icon-pipeline/service.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/icon-pipeline/service.ts)
  - Implement a single fail-closed `assertAllowedSenderFrame(event, channel, options)` in `src/main/ipc/sender-guard.ts` that checks `event?.senderFrame?.url` against BOTH `paths.indexHtmlPath` and `paths.saveEditorHtmlPath` (plus `options.devServerUrl` / `process.env.VITE_DEV_SERVER_URL` when unpackaged) using `isAllowedWindowNavigation` from `src/main/window/navigation-guard.ts`. Reject missing `options`, missing `senderFrame.url`, unconfigured origins, or foreign origins by throwing `IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame')` (never silently pass). Remove the three duplicated private `assertAllowedSenderFrame` methods from `addons.controller.ts`, `bergamot.controller.ts`, and `translation.controller.ts`.
  - In `src/main/ipc/error-serializer.ts`: export `sanitizeAndRedactText(value: unknown, secrets?: readonly string[]): string` (converting `const text = typeof value === 'string' ? value : sanitizeUserPaths(value); return sanitizeUserPaths(redactSecrets(text, secrets));`) and `extractRedactedSanitizedCauseChain(err: unknown, secrets?: readonly string[], maxDepth = 5)` (mapping each `extractSanitizedCauseChain(err, maxDepth)` entry with `...(entry.name !== undefined ? { name: sanitizeUserPaths(redactSecrets(entry.name, secrets)) } : {})`, `message: sanitizeUserPaths(redactSecrets(entry.message, secrets))`, and `...(entry.stack ? { stack: sanitizeUserPaths(redactSecrets(entry.stack, secrets)) } : {})`) while keeping `src/shared/path-sanitizer.ts` free of `@yumeshelf/translator` runtime imports (`vite.config.ts:18` `ban-engine-runtime-in-renderer`). Also implement `serializeIpcError(err: unknown, channel?: string): SerializedIpcError` to classify `IpcIngressError`, `AbortError` (`err.name === 'AbortError'`), `SaveCodecError` (retaining `parseSaveTooLargeError` in `src/shared/save-size-limit.ts` strictly as a **main-process-only** helper called here to classify `SaveCodecError` instances matching `SAVE_TOO_LARGE:<actual|unknown>:<limit>:` into `SerializedIpcError { code: 'SAVE_TOO_LARGE', domain: 'engine', meta: { actualBytes, limitBytes } }`), `TranslationError` (preserving `missingPairs`), `AddonError` (preserving `ShimFileCollisionError.collidingPath` sanitized via `sanitizeUserPaths(redactSecrets(p))` inside `meta.collisionPaths` when present), `I18nError`, `LibraryError`, and unknown errors into path-sanitized, secret-redacted `SerializedIpcError`. Check depth `0` first (outermost-to-innermost) and walk `.cause` (cycle-guarded with `Set<unknown>`, max depth `5`) as defense-in-depth when classifying wrapped domain errors, always preserving the outer redacted `message` over inner `cause.message`, emitting zero `cause`/`stack` fields on `SerializedIpcError`, and running `sanitizeUserPaths(redactSecrets(...))` on emitted `message` and `meta.collisionPaths`.
  - Define a required typed `IpcRegistrar` contract and `createIpcRegistrar(ipcMain, guardOptions)` factory in `src/main/ipc/router.ts` (and export/wire `ipcRegistrar: IpcRegistrar` in `src/main/ipc/types.ts`):
    ```ts
    export interface IpcRegistrar {
      handle<K extends keyof IpcInvokeChannelMap>(
        channel: K,
        handler: (
          event: Electron.IpcMainInvokeEvent,
          ...args: IpcInvokeChannelMap[K]['args']
        ) => Promise<IpcInvokeChannelMap[K]['result']> | IpcInvokeChannelMap[K]['result']
      ): void;
      on<K extends keyof IpcSendChannelMap>(
        channel: K,
        listener: (
          event: Electron.IpcMainEvent,
          ...args: IpcSendChannelMap[K]
        ) => void | Promise<void>
      ): void;
    }

    export function createIpcRegistrar(
      ipcMain: Electron.IpcMain,
      guardOptions: SenderGuardOptions
    ): IpcRegistrar;
    ```
    - Keep `ipcRegistrar?: IpcRegistrar` optional strictly on `RegisterIpcOptions` (consumed by `IpcRouter` / `registerMainIpc`, where `IpcRouter` constructs `createIpcRegistrar(options.ipcMain, guardOptions)` internally when omitted so callers like `register.ts`, `app-lifecycle.ts`, and `tests/settings-sync.test.js` need no external registrar plumbing), while typing all 6 controller constructors (`addons`, `app`, `bergamot`, `library`, `save-editor`, `translation`) with required `ControllerIpcOptions = Omit<RegisterIpcOptions, 'ipcRegistrar'> & { readonly ipcRegistrar: IpcRegistrar }` so every controller registers **exclusively** through `IpcRegistrar` (zero optional fallback to raw `ipcMain.handle` / `ipcMain.on` that could bypass `assertAllowedSenderFrame` or `IpcWireResponse`).
    - Every `handle` and `on` channel runs `assertAllowedSenderFrame` before invoking the controller handler.
    - Every `handle` channel wraps resolved values into `{ __yumeshelfIpc: 'ok', data }` and catches all thrown/rejected errors via `serializeIpcError(err, channel)` into `{ __yumeshelfIpc: 'err', error }` so zero raw exceptions cross `ipcMain.handle`. When `serialized.code === 'IPC_INTERNAL_ERROR'` (skipping `IPC_ABORTED` / `AbortError` and `IpcIngressError` already logged at warn level), emit a sanitized main-process diagnostic via `console.error(\`[IPC][\${channel}] Unhandled handler error:\`, { code: serialized.code, errorChain })` where each `extractSanitizedCauseChain(err)` entry maps `message: sanitizeUserPaths(redactSecrets(entry.message))` and guarded `...(entry.stack ? { stack: sanitizeUserPaths(redactSecrets(entry.stack)) } : {})` so stack traces and `.cause` chains are never silently lost in the main process while wire payloads remain free of `stack`/`cause`.
    - Every `on` (`send`) channel catches synchronous and async rejections safely, logging sanitized warnings/errors without causing unhandled promise rejections on malformed inputs.
  - Wire `get-icon` in `src/main/icon-pipeline/service.ts` through the same fail-closed sender-frame + `IpcWireResponse` envelope by requiring `options: IconPipelineRegisterIpcOptions` on **`IconPipeline.registerIpcHandler(options)`** (NOT on `IconPipelineOptions` in `createIconPipeline(...)`, so the 26 non-IPC cache/protocol test call sites stay untouched while missing composition-root wiring still fails `typecheck` at compile time):
    ```ts
    export type IconPipelineRegisterIpcOptions =
      | { readonly registerInvoke: IpcRegistrar['handle']; readonly senderGuardOptions?: never }
      | { readonly senderGuardOptions: SenderGuardOptions; readonly registerInvoke?: never };
    ```
    In `src/main/window/app-lifecycle.ts:102` (inside `startMainRuntime`), pass concrete `senderGuardOptions`:
    ```ts
    iconPipeline.registerIpcHandler({
      senderGuardOptions: {
        paths,
        platform: process.platform,
        isPackaged: Boolean(app?.isPackaged),
        devServerUrl: !app?.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined,
      },
    });
    ```
  - Guard `set-minimize-to-tray` in `src/main/window/main-window.ts` in place (do NOT relocate it or refactor window lifecycle; that remains in downstream `35.2`):
    - Maintain a module-level `let senderGuardOptions: SenderGuardOptions | null = null;`.
    - Populate `senderGuardOptions` inside `createMainWindow` alongside `pathsConfig = paths` (strictly before `win.loadURL` / `win.loadFile` at `main-window.ts:342-346`):
      ```ts
      senderGuardOptions = {
        paths,
        platform,
        isPackaged: Boolean(app?.isPackaged),
        devServerUrl: !app?.isPackaged ? devServerUrl : undefined,
      };
      ```
    - Reset `senderGuardOptions = null;` inside `_resetMainWindowStateForTesting()` (`main-window.ts:15-23`).
    - Guard `ipcMain.on('set-minimize-to-tray', (event, enabled) => ...)` at `main-window.ts:101` by wrapping `assertAllowedSenderFrame(event, 'set-minimize-to-tray', senderGuardOptions ?? undefined)` in `try/catch`, failing closed (logging sanitized warning and returning without mutating `minimizeToTray` or calling `updateTrayState()`) whenever `senderGuardOptions` is `null` or the frame is disallowed.
  - Harden controller ingress, canonical Windows `\\?\` / UNC path normalization, and dual-side `realpath` containment:
    - In `packages/yume-library/src/identity/path-subsumption.ts` (`normalizePathForPlatform` & `getParentDirForPlatform`, gated strictly behind `resolved === 'win32'` so POSIX leading-slash collapsing like `//var/log` -> `/var/log` is preserved):
      - Normalize Windows extended-length prefixes before root matching: `//?/UNC/<server>/<share>/...` (case-insensitive `unc`, e.g. `/^\/\/\?\/unc\/([^/]+)\/([^/]+)(?:\/|$)/i`) -> canonical UNC root `//<server>/<share>/`, and `//?/<drive>:/...` -> `<drive>:/...`.
      - Preserve `//<server>/<share>/` as a distinct root on `win32` (with trailing slash when joining segments and `..` clamped at share root) instead of stripping all leading slashes into `/` (preventing `\\server\share\Games\GameA` from colliding with `/server/share/Games`).
      - In `getParentDirForPlatform` on `win32`, treat `/^\/\/[^/]+\/[^/]+\/?$/` as a fixed share-root boundary and return it unchanged instead of truncating to `'//<server>'`.
    - In `src/main/ipc/path-validator.ts`: delegate MultiOS containment directly to `isSubsumedBy(realTarget, realRoot, targetPlatform)` from `@yumeshelf/library/identity` (preserving authentic `realTarget` casing without redundant manual pre-normalization), and add async `resolveValidatedLibraryPath(targetPath, libraryPaths, options)` using standard `fs.promises.realpath` (injectable via `options.realpath`; NOT `realpath.native` so Windows paths do not gain `\\?\` prefixes) on **both** `targetPath` and each candidate `libraryPath` root (skipping roots whose `realpath` throws, and returning `null` on null bytes, target `realpath` failure, or symlink escape):
      ```ts
      if (!targetPath || targetPath.includes('\0')) return null;
      let realTarget: string;
      try {
        realTarget = await realpath(resolvedTarget);
      } catch {
        return null;
      }
      for (const libRoot of roots) {
        if (!libRoot || libRoot.includes('\0')) continue;
        let realRoot: string;
        try {
          realRoot = await realpath(path.resolve(libRoot));
        } catch {
          continue;
        }
        if (isSubsumedBy(realTarget, realRoot, targetPlatform)) {
          return realTarget;
        }
      }
      return null;
      ```
    - In `library.controller.ts`:
      - Add null-safe plain-object ingress validation on `rename-category`, `assign-game-categories`, `remove-game-category`, and `rename-game` (eliminating parameter-list destructuring `TypeError` on `null`/`undefined`/primitive inputs); replace sync `fs.existsSync` in `resolveValidatedLibraryPath` and `open-folder` with async VFS/fs checks; route `reveal-game`, `open-path`, `delete-game`, AND the `launch-yume` fallback path (`library.controller.ts:112-118`) through the async dual-side `resolveValidatedLibraryPath` helper and pass the returned `realTarget` forward.
      - Replace raw `console.warn` calls in `reveal-game` (`line 159`) and `open-path` (`line 168`) security rejections with the controller's existing sanitized host logger `this.logger.warn?.('[SECURITY] Blocked unauthorized reveal-game path', { targetPath })` and `this.logger.warn?.('[SECURITY] Blocked unauthorized open-path path', { targetPath })` (which applies both `redactSecrets` and `sanitizeUserPaths` safely on arbitrary `unknown` values).
    - In `app.controller.ts` & `src/main/app-updates/helpers.ts`:
      - On `log-app-update-debug` (`app.controller.ts:121-127`): apply circular-safe serialization, then sanitize via **both** `redactSecrets` (from `@yumeshelf/translator`) and `sanitizeUserPaths` **before** enforcing the `MAX_UPDATE_DEBUG_LOG_CHARS = 4096` truncation cap and forwarding to `appUpdateServices.logDebug(...)`.
      - In `src/main/app-updates/helpers.ts:39` (`appendUpdateLog`): update `sanitizeUserPaths(message)` to `sanitizeUserPaths(redactSecrets(message))` so all main-process update debug log callers share one centralized redaction + path-sanitization sink.
      - Update `open-external-url` warning logs (`app.controller.ts:145, 150, 158-161`) to use `sanitizeAndRedactText(...)` so malformed/blocked URLs and `shell.openExternal` errors never leak query-string or header-style secrets.
      - Sanitize all three auto-launch catch blocks (`initStartupAutoLaunch` at `:96`, `set-auto-launch` at `:184-187`, `get-auto-launch` at `:206-209`): log sanitized + secret-redacted cause chains (via `createSanitizedLibraryHostLogger` or redacting `extractSanitizedCauseChain(error)` entries, never raw `error` objects), and in `set-auto-launch` route failures through `const serialized = serializeIpcError(error, 'set-auto-launch'); return { success: false, error: serialized.message };` so non-`Error` throws never trigger `TypeError` and zero unsanitized paths/secrets cross `contextBridge` inside `__yumeshelfIpc: 'ok'`.
    - In `save-editor.controller.ts`:
      - Import `VALID_TRANSLATION_ERROR_CODES` from `src/shared/ipc-error.ts` and remove `encodeTranslationIpcError` prefix wrapping in `save-editor:translate-batch` (rethrow sanitized `TranslationError` or `AbortError` directly to `IpcRouter`'s error serializer).
      - Standardize **both** `save-editor:rename-file` and `save-editor:delete-file` to return `{ ok: false, error, code? }` inside `__yumeshelfIpc: 'ok'` for validation and domain/service failures, reusing `serializeIpcError(err, channel)` inside their catch blocks so returned `{ ok: false, error: serialized.message, code: serialized.code }` inherits uniform secret redaction, `<USER_DIR>` sanitization, and typed error codes. Update `src/shared/types/ipc.d.ts` (`renameSaveFile` adds `code?: string`; `deleteSaveFile` adds `error?: string; code?: string`).
      - Sanitize logs and returned error strings uniformly across **all nine remaining outcome-DTO handlers** in `save-editor.controller.ts` that return inside `__yumeshelfIpc: 'ok'` (leaving zero `sanitizeUserPaths`-only catch blocks): use a shared redaction helper mapping `extractSanitizedCauseChain(err)` entries with `message: sanitizeUserPaths(redactSecrets(entry.message))` and `...(entry.stack ? { stack: sanitizeUserPaths(redactSecrets(entry.stack)) } : {})` (or reuse `sanitizeErrorChain`) across `save-editor:select-directory` (`line 377`), `save-folder:open` (`lines 460-469`, also sanitizing `shell.openPath`'s `openError` via `sanitizeUserPaths(redactSecrets(openError))`), `save-editor:set-save-folder-override` (`lines 499-502`, fixing the stale `[IPC][set-save-folder-override]` log prefix to `[IPC][save-editor:set-save-folder-override]`), `save-editor:export-json` (`lines 412-414, 437-444`), `save-editor:write-data` (`lines 724-744`, preserving existing `errorCode` / `EBUSY` semantics while redacting `error`, `stack`, and `extractSanitizedCauseChain(err.cause)` entries), `save-editor:clear-es3-password` (`lines 753-762`), `save-editor:clear-translation-cache` (`lines 1056-1064`), `save-editor:load-translations` (`lines 1079-1087`, preserving the `{}` return contract while redacting `error`/`stack` in `console.error`), and `save-editor:save-translations` (`lines 1138-1147`), routing every `{ ok: false, error }` return payload through `serializeIpcError(err, channel).message`.
      - Preserve authentic typed domain errors upstream of `IpcRouter`'s `serializeIpcError` boundary (never flatten into plain `new Error(...)`):
        - In `src/main/ipc/controllers/save-editor.controller.ts`: update both `save-editor:list-files` (`lines 519-523`) and `save-editor:load-data` (`lines 611-617`) `console.error` blocks to use `sanitizeAndRedactText` and `extractRedactedSanitizedCauseChain` (covering `error`, `stack`, and `causeChain`), and replace `throw new Error(sanitizeUserPaths(rawMsg))` with `throw err` at `line 524` and `line 618` so `SaveCodecError` (`ES3_KEY_REQUIRED`, `ES3_KEY_INVALID`, `SAVE_TOO_LARGE`) and `AbortError` reach `serializeIpcError` intact. At `save-editor:update-translation-config` (`line 985`), preserve dynamic `parsedSecrets` redaction without dropping typed codes (if `err instanceof TranslationError`, rethrow a redacted `new TranslationError(err.code, safeMsg, { secrets: parsedSecrets })` omitting raw `cause`; if `AbortError`, rethrow a redacted `AbortError` omitting raw `cause`; otherwise throw redacted `new Error(safeMsg)`).
    - In `addons.controller.ts` (`addons:import-archive` at `:231-233`, `addons:pick-external-executable` at `:416-419`, and `sent-requests:create` at `:579-582`): route dialog/shell error logs through `extractRedactedSanitizedCauseChain` / `sanitizeAndRedactText`.
    - In `addons.controller.ts` (`sanitizeTaskEventForBroadcast`, `lines 57-104`, importing `redactSecrets` from `@yumeshelf/translator`): route `task.step`, `task.gameName` (across all statuses including the `lines 91-102` fallback branch for `queued`/`completed`/`cancelled`), and `task.errorMessage` (guarded with `typeof task.errorMessage === 'string' ? sanitizeUserPaths(redactSecrets(task.errorMessage)) : sanitizeUserPaths(task.errorMessage)`) through `sanitizeUserPaths(redactSecrets(...))` before broadcasting `addons:task-event`.
    - In `addons.controller.ts` (`logAndRethrow`, `lines 1217-1238`) and `bergamot.controller.ts` (`logAndRethrow`, `lines 274-282`, importing `redactSecrets` from `@yumeshelf/translator` since `@yumeshelf/translator/bergamot` does not re-export it): apply `redactSecrets` alongside `sanitizeUserPaths` in `console.error` diagnostics and replace `throw new Error(safeMsg, { cause: err })` with `throw err` so `AddonError`, `ShimFileCollisionError`, `TranslationError`, and `AbortError` reach `IpcRouter` intact. Also update `bergamot.controller.ts:130-131` (`save-editor:bergamot-download-progress` error event push) to compute `const safeMsg = sanitizeUserPaths(redactSecrets(err instanceof Error ? err.message : String(err)));` before `emitProgress({ pairId: validPairId, status: 'error', message: safeMsg })` so pushed progress error events cannot leak header-style secrets. For `addons:credentials-set` (`addons.controller.ts:691`), pass optional `secrets: typeof rawValue === 'string' ? [rawValue] : undefined` into `logAndRethrow` to redact dynamic `rawValue` in `console.error` and, if present in the error message/cause, rethrow a redacted error preserving `AddonError`/`AbortError` classification without raw `cause`.

- [ ] 3. **Wire Main `SaveCodecError`, Preload Bridge (`window.__yumeshelfBridge`) & Renderer-Realm `IpcDomainError` Hydration**:
  - **Files:**
    - **[MODIFY]** [`src/main/save-editor/index.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts)
    - **[MODIFY]** [`src/preload.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/preload.ts)
    - **[NEW]** [`src/renderer/ipc/electron-api.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/ipc/electron-api.ts)
    - **[MODIFY]** [`src/renderer.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer.ts)
    - **[MODIFY]** [`src/save-editor.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/save-editor.tsx)
  - In `src/main/save-editor/index.ts`: replace `new Error(sanitizeUserPaths(\`[\${code}] \${baseMessage}\`), { cause: err })` with `new SaveCodecError(sanitizeUserPaths(baseMessage), code, { cause: err })`, and widen `deleteSaveFile` return type if needed to align with `{ ok: boolean; error?: string; code?: string }`.
  - In `src/preload.ts`: expose strictly typed `IpcBridgeAPI` on `window.__yumeshelfBridge` via `contextBridge.exposeInMainWorld('__yumeshelfBridge', bridge)` where every invoke method returns `Promise<IpcWireResponse<T>>` (zero thrown `Error` instances cross `contextBridge`).
  - In `src/renderer/ipc/electron-api.ts`: implement `createRendererElectronApi(bridge: IpcBridgeAPI): ElectronAPI` and idempotent `ensureRendererElectronApi(targetWin?: Window): ElectronAPI | undefined` (attaching `targetWin.electronAPI` from `targetWin.__yumeshelfBridge` only if `targetWin.electronAPI` is not already defined, unwrapping `'ok'` -> `data` and `'err'` -> `throw new IpcDomainError(res.error)`). Invoke `ensureRendererElectronApi(targetWin)` at the top of `initRenderer()` (`src/renderer.ts`) and `mountStandaloneSaveEditor()` (`src/save-editor.tsx`) before React mounts or `bindIpcEvents` executes.

- [ ] 4. **Migrate Renderer Consumers, Update ES3 Smoke Script & Delete Legacy Wire Helpers**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/save-editor/store/save-editor-store.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.ts)
    - **[MODIFY]** [`src/renderer/save-editor/components/sidebar/SaveFileList.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/sidebar/SaveFileList.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorContent.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorSearchBar.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonActionsTab.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonActionsTab.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonTaskInputModal.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonTaskInputModal.tsx)
    - **[MODIFY]** [`src/renderer/hooks/useLibraryActions.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/hooks/useLibraryActions.ts)
    - **[MODIFY]** [`scripts/smoke-save-editor-es3-ui.mjs`](file:///d:/Projects/YumeShelf-Org/YumeShelf/scripts/smoke-save-editor-es3-ui.mjs)
    - **[DELETE]** [`src/shared/es3-key-error.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/es3-key-error.ts)
    - **[DELETE]** [`src/shared/translation-error-wire.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.ts)
    - **[DELETE]** [`src/shared/translation-error-wire.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/translation-error-wire.test.ts)
  - Update renderer consumers to read structured `IpcDomainError` fields directly instead of prefix/regex scraping:
    - `save-editor-store.ts`: widen `SaveFileStatus` error variant with optional `readonly errorCode?: IpcErrorCode; readonly errorMeta?: IpcErrorMeta;` and update **all four** `setFileError` sites — `ObservableSaveEditorStore.setFileError` (`line 72`), `SaveEditorActionDispatchers.setFileError` (`line 98`), `SaveEditorStore.setFileError` (`line 317`), AND `SaveEditorStoreProvider`'s `dispatchers` forwarding wrapper (`lines 640-641`, exposed via `SaveEditorDispatchContext` / `useSaveEditorDispatch`) — so `(fileName, errorMessage, meta) => resolvedStore.setFileError(fileName, errorMessage, meta)` forwards the optional 3rd `{ code?, meta? }` argument (storing `errorCode`/`errorMeta` when provided and clearing them when omitted).
    - `SaveFileList.tsx`: pass `isIpcDomainError(err) ? { code: err.code, meta: err.meta } : undefined` to `dispatch.setFileError(...)`, and drop the `(res as { error?: string })` cast at line `772` once `ipc.d.ts` exposes `error?: string` on `deleteSaveFile`.
    - `SaveEditorContent.tsx`: replace `parseSaveTooLargeError(fileStatus.errorMessage)` (`lines 511, 529-536`) with `fileStatus.errorCode === 'SAVE_TOO_LARGE'` reading `fileStatus.errorMeta?.actualBytes` / `limitBytes` and requiring `typeof actualBytes === 'number' && Number.isFinite(actualBytes) && actualBytes >= 0` before calling `formatBytesMiB(actualBytes)` (falling back to `save_editor_large_file_desc_unknown` whenever `errorMeta` is omitted or `actualBytes` is `null`/`undefined`/non-finite/negative so `'0.0 MB'` is never rendered); migrate **both** `parseEs3KeyError(fileStatus.errorMessage)` sites (`line 274` focus-return `useEffect` -> `fileStatus.errorCode === 'ES3_KEY_INVALID'` and `line 585` error view -> `'invalid' | 'required' | null` from `fileStatus.errorCode`). Import only `formatBytesMiB` (and `DEFAULT_SAVE_SIZE_LIMIT_BYTES` if needed) from `src/shared/save-size-limit.ts`; never import `parseSaveTooLargeError` in renderer code.
    - `SaveEditorSearchBar.tsx`: replace `parseTranslationIpcError(err)` at `line 501` with `isIpcDomainError(err)` checking `err.code === 'MODEL_MISSING'` (with `err.meta?.missingPairs`) and `err.code === 'WORKER_CRASHED'`; and update **`handleReload`'s catch block (`line 575`)** to forward `isIpcDomainError(err) ? { code: err.code, meta: err.meta } : undefined` as the 3rd argument to `dispatch.setFileError(...)`.
    - `AddonActionsTab.tsx`, `AddonTaskInputModal.tsx`, `useLibraryActions.ts`: replace duplicated substring-sniffing `extractTaskErrorCode`/`extractAddonErrorCode`/`msg.includes(...)` helpers with shared `isIpcDomainError(err)` (preserving compatibility when unit tests throw `{ code }` mock errors if needed, with zero substring sniffing on error messages).
    - `scripts/smoke-save-editor-es3-ui.mjs` *(manual/on-demand UI smoke script; not executed by `npm run test:unit`)*: mock `window.__yumeshelfBridge` by wrapping all **12 invoke mock methods** (`lines 32-59, 61-65`: `getAppVersion`, `getLanguageState`, `getSaveFolder`, `listSaveFiles`, `loadSaveData`, `clearSaveEs3Password`, `cancelLoadSaveData`, `loadTranslations`, `saveTranslations`, `writeSaveData`, `renameSaveFile`, `deleteSaveFile`) in `IpcWireResponse` envelopes (`{ __yumeshelfIpc: 'ok', data: ... }`), returning `{ __yumeshelfIpc: 'err', error: { code: 'ES3_KEY_REQUIRED' | 'ES3_KEY_INVALID', domain: 'engine', name: 'SaveCodecError', message: '...' } }` instead of throwing bracket-prefixed `Error('[ES3_KEY_REQUIRED] ...')` / `Error('[ES3_KEY_INVALID] ...')`. Keep the event-listener subscription `onSaveLoadProgress: () => () => {}` (`line 60`) unwrapped.
    - Delete `src/shared/es3-key-error.ts`, `src/shared/translation-error-wire.ts`, and `src/shared/translation-error-wire.test.ts`.

- [ ] 5. **Adversarial IPC Ingress, Symlink Containment & Cross-Boundary Error Round-Trip Tests**:
  - **Files:**
    - **[NEW]** [`src/main/ipc/router.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/router.test.ts)
    - **[NEW]** [`src/main/ipc/error-serializer.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/error-serializer.test.ts)
    - **[NEW]** [`src/main/ipc/path-validator.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/path-validator.test.ts)
    - **[NEW]** [`src/renderer/ipc/electron-api.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/ipc/electron-api.test.ts)
    - **[MODIFY]** [`src/shared/path-subsumption.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/path-subsumption.test.ts)
    - **[MODIFY]** [`src/main/app-updates/release-utils.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/release-utils.test.ts)
    - **[MODIFY]** [`src/main/window/app-lifecycle.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/app-lifecycle.test.ts)
    - **[MODIFY]** [`src/main/window/main-window.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/window/main-window.test.ts)
    - **[MODIFY]** [`src/main/icon-pipeline/cache.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/icon-pipeline/cache.test.ts)
    - **[MODIFY]** [`tests/icon-pipeline-optimization.test.js`](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/icon-pipeline-optimization.test.js)
    - **[MODIFY]** [`tests/settings-sync.test.js`](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/settings-sync.test.js)
    - **[MODIFY]** [`src/main/ipc/controllers/library.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/app.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/app.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/save-editor.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/save-editor.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/addons.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/addons.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/bergamot.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/bergamot.controller.test.ts)
    - **[MODIFY]** [`src/main/ipc/controllers/translation.controller.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/translation.controller.test.ts)
    - **[MODIFY]** [`src/renderer/save-editor/store/save-editor-store.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/store/save-editor-store.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorContent.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorContent.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx)
    - **[MODIFY]** [`src/renderer/save-editor/__tests__/save-editor-integration.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/__tests__/save-editor-integration.test.tsx)
  - Test untrusted/missing `senderFrame` rejection across ALL registered `handle` and `on` channels (including `indexHtmlPath` vs `saveEditorHtmlPath` allowed frames and `get-icon`).
  - In `src/main/window/app-lifecycle.test.ts:63`: assert `expect(iconPipeline.registerIpcHandler).toHaveBeenCalledWith({ senderGuardOptions: expect.objectContaining({ paths, platform: process.platform, isPackaged: false }) })` and verify `get-icon` composition-root wiring allows `indexHtmlPath` / `saveEditorHtmlPath` and rejects foreign/missing frames with `IPC_DISALLOWED_SENDER_FRAME`.
  - Update existing icon-pipeline tests for the required `registerIpcHandler(options)` contract:
    - `src/main/icon-pipeline/cache.test.ts` (`lines 1020-1048`): pass allowed `senderGuardOptions` to `pipeline.registerIpcHandler(...)` at line `1029`, pass an allowed `event.senderFrame.url` at line `1041`, assert the `IpcWireResponse` envelope (plus `IPC_DISALLOWED_SENDER_FRAME` on a `null` event), and preserve the `<USER_DIR>` / non-`alice` sanitization assertions at lines `1045-1046`.
    - `tests/icon-pipeline-optimization.test.js` (`lines 1079-1102, 1144, 1234, 1348`): pass allowed `senderGuardOptions` at all three `pipeline.registerIpcHandler(...)` call sites (`1087`, `1144`, `1234`), pass an allowed `event.senderFrame.url` at lines `1097` and `1348` asserting `{ __yumeshelfIpc: 'ok', data: ... }` / `{ __yumeshelfIpc: 'ok', data: null }`, and keep a dedicated `null`-event test asserting `IPC_DISALLOWED_SENDER_FRAME`.
  - In `src/main/window/main-window.test.ts`: capture `ipcMain.on` handlers into a `Map` before any `clearAllMocks()` and assert `set-minimize-to-tray` fails closed on missing/foreign `senderFrame` and pre-`createMainWindow` (`senderGuardOptions === null`), and succeeds for allowed frames.
  - Test `null`, `undefined`, primitive, array, circular, and oversized (`>4096` char) payloads on `log-app-update-debug` in `app.controller.test.ts` confirming secret redaction (`[REDACTED]`), user-path sanitization (`<USER_DIR>`), and `4096`-char truncation without unhandled exceptions; add a direct `appendUpdateLog` secret-redaction assertion in `src/main/app-updates/release-utils.test.ts`.
  - In `app.controller.test.ts` and `library.controller.test.ts`: assert that `open-external-url` on a logging path (unauthorized protocol, malformed URL, or rejecting `shell.openExternal`) with an `api_key=...` URL logs `[REDACTED]` without the raw secret; assert that `set-auto-launch` rejections containing local user paths or secrets return sanitized `{ success: false, error }` inside `__yumeshelfIpc: 'ok'`, redact secrets in `console.error`, and handle non-`Error` throws safely; assert that rejected `reveal-game` and `open-path` calls sanitize `<USER_DIR>` and emit zero raw usernames/paths via `console.warn`.
  - In `src/shared/path-subsumption.test.ts` and `src/main/ipc/path-validator.test.ts`: test (a) legitimate path inside a symlinked library root (accepted), (b) symlink inside root escaping outside `realRoot` (rejected), (c) multi-root partial `realpath` failure (dead root skipped, valid root succeeds), (d) target `realpath` rejection (returns `null`), (e) sibling-prefix bypass (`/Games2` vs `/Games`), (f) POSIX case sensitivity vs Windows case insensitivity, (g) Windows extended-length paths (`\\?\C:\Games\GameA` vs `C:\Games`, `\\?\UNC\server\share\Games\GameA` and lowercase `\\?\unc\server\share\Games\GameA` vs `\\server\share\Games` accepted), (h) Windows UNC root isolation (`\\server\share\Games\GameA` vs `/server/share/Games` rejected, `\\server\share\Games\..\other\GameA` vs `\\server\share\Games` rejected, `getParentDirForPlatform('//server/share', 'win32')` stopping at share root), and (i) POSIX non-regression (`normalizePathForPlatform('//var/log', 'linux') === '/var/log'`).
  - In `src/main/ipc/router.test.ts`: assert that an unexpected `Error` containing a local user path, a header-style secret, and a `.cause` chain produces a `console.error` entry (restoring the spy in `afterEach`/`finally`) containing `[REDACTED]`, `<USER_DIR>`, `errorChain.length > 1`, and neither raw secret nor raw username, while the resolved wire `error` payload has `not.toHaveProperty('stack')` and `not.toHaveProperty('cause')`.
  - In `src/main/ipc/error-serializer.test.ts`: test all 5 package error domains, `AbortError`, redaction/sanitization (including sanitized `ShimFileCollisionError.collidingPath`), both numeric `actualBytes` and `actualBytes: null` (`unknown`) for `SAVE_TOO_LARGE`, cyclic `.cause` termination (`IPC_INTERNAL_ERROR`), `.cause` depth boundary (`5` classified vs `6` fallback), and outer redacted `message` precedence over inner `cause.message`.
  - In `src/renderer/ipc/electron-api.test.ts`: test full `IpcRouter -> structuredClone(wireEnvelope) -> createRendererElectronApi() -> IpcDomainError` round-trip simulating `contextBridge` structured cloning for `SaveCodecError` (`ES3_KEY_REQUIRED`, `ES3_KEY_INVALID`, `SAVE_TOO_LARGE` with `actualBytes`/`limitBytes`), `TranslationError` (`MODEL_MISSING` with `missingPairs`), `AddonError` (`CREDENTIAL_MISSING`, `TASK_GAME_ACTIVE_CONFLICT`), `I18nError`, `LibraryError`, `AbortError` (`err.name === 'AbortError'`, including `{ code: 'IPC_ABORTED', domain: 'ipc', name: 'Error', message: 'aborted' }` satisfying `isCancellationError(err) === true`), and `IPC_DISALLOWED_SENDER_FRAME`.
  - Migrate **all 6 controller test harnesses** (`library.controller.test.ts`, `app.controller.test.ts`, `save-editor.controller.test.ts`, `addons.controller.test.ts`, `bergamot.controller.test.ts:73`, `translation.controller.test.ts:26`) to pass `createIpcRegistrar(mockIpcMain, testGuardOptions)` (or go through `IpcRouter`) and supply an allowed `event.senderFrame.url` for happy-path tests without losing any legacy behavioral assertions:
    - In `src/main/ipc/controllers/translation.controller.test.ts:59-65, 77-80`, `addons.controller.test.ts:326, 1134, 1137, 1152`, and `bergamot.controller.test.ts:172`: convert `.rejects.toThrow('disallowed-sender-frame')` assertions to resolved `{ __yumeshelfIpc: 'err', error: expect.objectContaining({ code: 'IPC_DISALLOWED_SENDER_FRAME' }) }`.
    - Migrate brownfield sanitized-rejection assertions in `addons.controller.test.ts:410-416`, `bergamot.controller.test.ts:440, 455, 462`, `save-editor.controller.test.ts:988-998, 1049-1059`, and `save-editor.controller.test.ts:1710` from `.rejects.toSatisfy(...)` / `.rejects.toThrow(...)` to resolved `{ __yumeshelfIpc: 'err', error: expect.objectContaining({ message: ... }) }` envelopes through `createIpcRegistrar` / `IpcRouter` (preserving all existing `console.error`, `controller.getLogEntries()`, cleanup, and progress-error assertions). Add controller-through-router round-trip assertions verifying `AddonError` (`CREDENTIAL_MISSING` / `TASK_GAME_ACTIVE_CONFLICT`), `ShimFileCollisionError` (sanitized `meta.collisionPaths`), `TranslationError` (`MODEL_MISSING`), `SaveCodecError` (`ES3_KEY_INVALID`, `SAVE_TOO_LARGE`), and `AbortError` survive `logAndRethrow` / `load-data` / `list-files` with exact `code`/`domain`/`meta` (plus `console.error` `[REDACTED]` secret redaction, an opaque non-`sk-` dynamic secret test on `save-editor:update-translation-config`, and a `bergamot.controller.test.ts` assertion verifying a download error containing a header-style secret and local user path emits `[REDACTED]` and `<USER_DIR>` — and neither the raw secret nor raw username — in the `save-editor:bergamot-download-progress` `status: 'error'` payload, plus an `addons.controller.test.ts` assertion verifying `sanitizeTaskEventForBroadcast` emits `[REDACTED]` and `<USER_DIR>` — and neither raw secret nor raw username — across `task.step` (`running`), `task.errorMessage` (`failed`), and `task.gameName` including a non-`running`/non-`failed` status).
    - In `src/main/ipc/controllers/save-editor.controller.test.ts`, update all three migration groups explicitly:
      1. **Outcome-DTO IPC handler tests (`lines 1082-1145`)**: convert the 3 `rename-file` / `delete-file` service-failure assertions from `.rejects.toSatisfy(...)` to resolved `{ ok: false, error }` checks inside `__yumeshelfIpc: 'ok'`, preserving all 3 `expect(res.error).not.toContain('John Doe')` and `expect(res.error).toContain('<USER_DIR>')` assertions. Also add atomic assertions covering all nine outcome-DTO handlers (`save-editor:select-directory:251`, `save-folder:open:187` + catch block, `save-editor:set-save-folder-override` catch block asserting `[IPC][save-editor:set-save-folder-override]` prefix, `save-editor:export-json`, `save-editor:write-data` including nested `causeChain` while preserving `EBUSY`, `save-editor:clear-es3-password`, `save-editor:clear-translation-cache`, `save-editor:load-translations`, and `save-editor:save-translations`) verifying `<USER_DIR>` and `[REDACTED]` (including header-style secrets like `Authorization: Bearer ...` / `api_key=...`) in both `console.warn`/`console.error` (restoring spies in `finally`) and resolved `{ __yumeshelfIpc: 'ok', data: ... }` payloads; also assert `[REDACTED]`, `<USER_DIR>`, and zero raw secret/username in `console.error` (restoring spy in `finally`) when `save-editor:list-files` or `save-editor:load-data` throws an error containing a header-style secret and local user path.
      2. **Direct `service.loadSaveData(...)` ES3 tests (`lines 2038-2077, 2318, 2370`)**: assert `err instanceof SaveCodecError` with `err.code === 'ES3_KEY_REQUIRED' | 'ES3_KEY_INVALID'` directly without `[ES3_KEY_*]` bracket-prefix substring checks (removing legacy `.cause` wrapper expectations where `SaveCodecError` is thrown directly).
      3. **Router-wrapped IPC handler tests (`lines 14, 2471-2487, 2643, 2657`)**: remove the deleted `parseTranslationIpcError` import at line `14`; update the line `2474` mock to `throw new SaveCodecError('Invalid ES3 password', 'ES3_KEY_INVALID')`, pass an allowed `event.senderFrame.url` at line `2482`, and update line `2487` to assert resolved `{ __yumeshelfIpc: 'err', error: expect.objectContaining({ code: 'ES3_KEY_INVALID', domain: 'engine' }) }` (preserving all zero-plaintext-password checks across `console.error`, `console.warn`, and `controller.getLogEntries()`); migrate `save-editor:translate-batch` assertions at lines `2643` and `2657` to resolved `IpcWireResponse` envelopes (`MODEL_MISSING` with `meta.missingPairs: ['ja-en', 'en-vi']`, `WORKER_CRASHED`).
    - In `src/renderer/save-editor/store/save-editor-store.test.tsx`: assert on `store.getSnapshot().fileStatus` via both direct `store.setFileError(...)` and `SaveEditorStoreProvider`'s dispatched `setFileError` (confirming structured `{ code, meta }` populates `errorCode`/`errorMeta` and omitted `meta` clears them).
    - In `src/renderer/save-editor/components/SaveEditorSearchBar.test.tsx`: assert on `store.getSnapshot().fileStatus` when `handleReload` rejects with an `IpcDomainError` (`ES3_KEY_REQUIRED` or `SAVE_TOO_LARGE` with `{ actualBytes, limitBytes }`) vs a plain `Error`.
    - In `src/renderer/save-editor/components/SaveEditorContent.test.tsx`: migrate all 9 legacy string-encoded `store.setFileError(...)` fixtures to pass structured 3rd arguments without `[ES3_KEY_*]` or `SAVE_TOO_LARGE:` prefixes — lines `637, 1662` pass `{ code: 'SAVE_TOO_LARGE', meta: { actualBytes: bytes78Mb, limitBytes: 64 * 1024 * 1024 } }` with `'Save file exceeds maximum allowed size'`; lines `1511, 1538, 1676, 1699` pass `{ code: 'ES3_KEY_REQUIRED' }` with `'ES3 save is encrypted'`; lines `1558, 1587, 1608` pass `{ code: 'ES3_KEY_INVALID' }` with `'Invalid ES3 password'`. Also add `SAVE_TOO_LARGE` assertions covering `meta: { actualBytes: null, limitBytes: 64 * 1024 * 1024 }`, `meta: undefined`, and a non-finite/negative `actualBytes` (`Number.NaN` or `-1`), asserting the alert renders the unknown-size fallback (`'This save file expands beyond the 64 MB limit.'` or a custom `save_editor_large_file_desc_unknown` sentinel) and `not.toContain('0.0 MB')`.
    - In `src/renderer/save-editor/__tests__/save-editor-integration.test.tsx`: update the `setFileError` spy wrapper at `line 680` to forward `(fileName, errorMessage, meta) => baseStore.setFileError(fileName, errorMessage, meta)`, and update raw `'[ES3_KEY_REQUIRED] ...'` / `'[ES3_KEY_INVALID] ...'` error mocks at `lines 958, 961` to `IpcDomainError` (or structured `{ code }` errors).
  - In `tests/settings-sync.test.js` (`lines 52-64` dev-mode and `lines 108-122` packaged-mode, executed by `npm run test:node` / `npm run test:unit`): import `const { pathToFileURL } = require('node:url');`, construct concrete `indexHtmlPath = path.join(tempDir, 'index.html')` and `saveEditorHtmlPath = path.join(tempDir, 'save-editor.html')` in `paths`, invoke `ipcHandlers['get-auto-launch']({ senderFrame: { url: pathToFileURL(indexHtmlPath).href } })`, and assert `assert.deepEqual(autoLaunchValue, { __yumeshelfIpc: 'ok', data: 'minimized' })` (dev-mode) / `assert.deepEqual(autoLaunchValue, { __yumeshelfIpc: 'ok', data: 'on' })` (packaged-mode) while preserving all existing `setLoginItemSettings` assertions.

## Acceptance Criteria
- [ ] `src/shared/ipc-error.ts` defines the canonical wire-error contract using `import type` exclusively for `@yumeshelf/*` error-code unions, sets `IpcDomainError.name = 'AbortError'` when `code === 'IPC_ABORTED' || name === 'AbortError'`, and single-sources `VALID_TRANSLATION_ERROR_CODES`.
- [ ] Every registered IPC channel (`IpcRouter` `handle`/`on` via required `IpcRegistrar` with zero unguarded raw-`ipcMain` fallback across all 6 controllers, `get-icon` via required `registerIpcHandler(options)` wired in `src/main/window/app-lifecycle.ts`, and `set-minimize-to-tray` in `src/main/window/main-window.ts`) enforces centralized fail-closed `assertAllowedSenderFrame` and null-safe ingress parsing without unhandled rejections on malformed inputs; `log-app-update-debug` and `appendUpdateLog` apply both `redactSecrets` and `sanitizeUserPaths` with a `4096`-char cap; `IpcRegistrar.handle` logs sanitized/redacted cause chains on `IPC_INTERNAL_ERROR` (keeping wire payloads free of `stack`/`cause`), `addons.controller.ts` (`sanitizeTaskEventForBroadcast`) and `bergamot.controller.ts` (`save-editor:bergamot-download-progress`) apply both `redactSecrets` and `sanitizeUserPaths` on pushed events, and `library.controller.ts` (`reveal-game`, `open-path`) and `app.controller.ts` (`initStartupAutoLaunch`, `set-auto-launch`, `get-auto-launch`) sanitize user paths and redact secrets across logs and returned error payloads.
- [ ] `packages/yume-library/src/identity/path-subsumption.ts` (Windows extended-length `\\?\` / `\\?\UNC\` & UNC share-root boundaries), `src/main/ipc/path-validator.ts`, and `library.controller.ts` (including `reveal-game`, `open-path`, `delete-game`, and `launch-yume` fallback paths) use async MultiOS `isSubsumedBy` + dual-side `fs.promises.realpath` symlink containment with zero synchronous `fs.existsSync` calls in `resolveValidatedLibraryPath` and `open-folder`.
- [ ] `save-editor:rename-file` and `save-editor:delete-file` both return `{ ok: false, error, code? }` inside `__yumeshelfIpc: 'ok'` using `serializeIpcError` in catch blocks, with aligned `ipc.d.ts` types and zero unsafe casts in `SaveFileList.tsx`.
- [ ] Typed package errors (`SaveCodecError`, `TranslationError`, `AddonError`, `I18nError`, `LibraryError`, `AbortError`) survive `structuredClone` simulation of `contextBridge` intact as renderer-realm `IpcDomainError` with `.code`, `.domain`, `.meta`, and sanitized `.message`; `SaveEditorStoreProvider` `dispatchers.setFileError` and `SaveEditorSearchBar.tsx` `handleReload` preserve `{ code, meta }`; `src/shared/es3-key-error.ts`, `src/shared/translation-error-wire.ts`, renderer `SAVE_TOO_LARGE` regex parsing (`parseSaveTooLargeError` retained strictly for main-process `error-serializer.ts`), and add-on error substring sniffing are removed, with zero remaining references to `translation-error-wire` or `[ES3_KEY_*]` bracket prefixes in tests.
- [ ] Execute automated verification command: `npm run build:main && npm run build:preload && npm run build:vite && npm run typecheck && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck`.

## Verification Command
```bash
npm run build:main && npm run build:preload && npm run build:vite && npm run typecheck && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck
```
