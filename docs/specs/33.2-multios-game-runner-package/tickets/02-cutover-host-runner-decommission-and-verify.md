# 02 — Cut Over Electron Host to `@yumeshelf/library`, Delete `src/main/game-runner/`, and Run Full Verification

## Epic
PRD: MultiOS `GameRunnerService` Extraction & Hardening (`@yumeshelf/library` & `@yumeshelf/playtime`)

## Status
planned

## Blocked by
- `01` — MultiOS `@yumeshelf/playtime` Launch Parity and Headless `GameRunnerService` in `@yumeshelf/library`

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Decommission `src/main/game-runner/` and Rewire Host Imports & Shared Types**:
  - **Files:** **[DELETE]** [src/main/game-runner/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/types.ts), **[DELETE]** [src/main/game-runner/detector.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/detector.ts), **[DELETE]** [src/main/game-runner/resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/resolver.ts), **[DELETE]** [src/main/game-runner/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/index.ts), **[MODIFY]** [src/main/playtime-session-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/playtime-session-manager.ts), **[MODIFY]** [src/main/playtime-session-manager/addon-session-hooks.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/playtime-session-manager/addon-session-hooks.test.ts), **[MODIFY]** [src/shared/types/game.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/shared/types/game.ts)
  - Delete all 4 files under `src/main/game-runner/` (leaving zero legacy files behind).
  - Rewire `ResolvedLaunchParameters` imports in `src/main/playtime-session-manager.ts` and `src/main/playtime-session-manager/addon-session-hooks.test.ts` to `@yumeshelf/library`, and wire `warn(message: string, meta?: PlaytimeErrorLogMeta): void` in `createElectronPlaytimeLogger()` (`src/main/playtime-session-manager.ts:59–84`) forwarding `sanitizeUserPaths(message)` plus sanitized `gameKey`, `sessionId`, `reason`, and `phase` to `console.warn` so stripped-env/arg warnings are surfaced in the Electron host.
  - Add `runnerSettings?: GlobalRunnerSettings;` to `LibraryConfig` in `src/shared/types/game.ts` via `import type { GlobalRunnerSettings } from '@yumeshelf/library'` (strictly type-only so Vite's `ban-engine-runtime-in-renderer` guard stays green).

- [ ] 2. **Wire Durable `GameRunnerService` Persistence, Harden `launch-yume`, and Prune Dead Runner IPC Handlers in `LibraryIpcController`**:
  - **Files:** **[MODIFY]** [src/main/ipc/controllers/library.controller.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.ts), **[MODIFY]** [src/main/ipc/controllers/library.controller.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/ipc/controllers/library.controller.test.ts)
  - Replace `import { GameRunnerService } from '../../game-runner'` with `import { GameRunnerService, type LibraryLogger } from '@yumeshelf/library';`, `import { isSafeRecordKey } from '@yumeshelf/library/identity';`, and `import { resilientRename } from '../../core/resilient-rename';`. Store a single `private readonly logger: LibraryLogger = createSanitizedLibraryHostLogger();` on `LibraryIpcController` (from `../../core/library-host-logger`) and instantiate `GameRunnerService` with `createNodeLibraryFileSystem(undefined, resilientRename)` from `@yumeshelf/library/node`, `logger: this.logger`, `targetPlatform: options.platform`, and guarded persistence hydration:
    ```ts
    persistence: {
      loadSettings: async () =>
        (await options.libraryState?.resolveLibraryConfig?.())?.runnerSettings,
    }
    ```
  - Inside `update-library-config`, ONLY after `libraryState.updateLibraryConfig(...)` resolves AND `(result?.runnerSettings !== undefined || Object.prototype.hasOwnProperty.call(updates, 'runnerSettings'))`, call synchronous memory-only `this.gameRunnerService.syncSettings(result?.runnerSettings)` so persisted `LibraryConfig.runnerSettings` and in-memory `GameRunnerService` cache stay synchronized with zero split-brain and zero redundant writes through `persistence.saveSettings`.
  - Remove the 3 unexposed dead IPC handlers (`get-runner-settings`, `set-runner-settings`, `detect-installed-runners`) per `PRD.md` `INTENTIONALLY_CHANGED`.
  - Harden `launch-yume` (`lines 71–88`):
    - Guard against `null`/non-object IPC payloads before destructuring `{ gameKey, exePath }`.
    - Validate `gameKey` (`typeof gameKey === 'string' && isSafeRecordKey(gameKey) && !/[\0\r\n]/.test(gameKey)`) before calling `libraryState?.getGameRecord(gameKey)`; return early on invalid `gameKey`.
    - Restore the non-empty trimmed string guard BEFORE `path.resolve(trustedExe)` so `""` or whitespace-only paths (from either stored `record?.exePath` or renderer fallback `exePath`) return cleanly without resolving `process.cwd()` or logging a spurious security warning:
      ```ts
      if (typeof trustedExe !== 'string' || !trustedExe.trim()) {
        return;
      }
      if (/[\0\r\n]/.test(trustedExe)) {
        if (!record?.exePath) {
          this.logger.warn?.('[SECURITY] Blocked unauthorized launch-yume fallback path', { gameKey });
        }
        return;
      }
      ```
    - After `const safeExe = path.resolve(trustedExe);`, when falling back to renderer-supplied `exePath` (`!record?.exePath`): fail closed if `!config?.libraryPaths?.length || !isPathWithinLibrary(safeExe, config.libraryPaths)`. If blocked, emit `this.logger.warn?.('[SECURITY] Blocked unauthorized launch-yume fallback path', { gameKey })` and return early without calling `resolveLaunch` or `launchTrackedGame`.
    - Use async `fsPromises.access` instead of synchronous `fs.existsSync` before resolving launch parameters via `this.gameRunnerService.resolveLaunch({ platform: record?.platform, exePath: safeExe, gameKey }, record?.runnerConfig)`.
    - Replace raw `console.error` at line `86` with structured sanitized logging so `playtime-helper` and launch errors preserve `errorChain` without leaking raw paths/secrets:
      ```ts
      this.logger.error?.('[PLAYTIME][SESSIONS] failed to launch tracked game', {
        gameKey,
        error,
      });
      ```
  - Extend `src/main/ipc/controllers/library.controller.test.ts` (capturing `ipcMain.on` listeners alongside `ipcMain.handle` at line `17`, and creating real existing temp files cleaned up in `afterEach` for both in-library and out-of-library `exePath` cases) to verify:
    - (a) `get-runner-settings`, `set-runner-settings`, and `detect-installed-runners` are not registered.
    - (b) All 3 branches of `(result?.runnerSettings !== undefined || Object.prototype.hasOwnProperty.call(updates, 'runnerSettings'))` on `update-library-config`: (1) positive update with `runnerSettings: { defaultWindowsExeMode: 'proton', ... }` updates `GameRunnerService` (verified by subsequent `launch-yume` observing `launchParams.runnerMode === 'proton'`), (2) unrelated config update (e.g. `{ libraryPaths: [...] }`) AND prototype-inherited `Object.create({ runnerSettings: undefined })` (no own `runnerSettings` property) preserve hydrated `'proton'` without overwriting/resetting, and (3) explicit own `{ runnerSettings: undefined }` reset reverts to default `'wine'`.
    - (c) `launch-yume` hydrates persisted `LibraryConfig.runnerSettings` and forwards resolved `launchParams` to `playtimeSessionManager.launchTrackedGame`.
    - (d) Malformed `launch-yume` payloads (`null`, primitive, array) and invalid `gameKey` (`__proto__`, `constructor`, `prototype`, `""`, non-string, `\0|\r|\n`) return cleanly without calling `getGameRecord` or `launchTrackedGame`.
    - (e) Empty/whitespace `trustedExe` and fallback renderer-supplied `exePath` (when `record?.exePath` is absent) using **real existing temp files** for both in-library and out-of-library paths:
      - Empty `""` and whitespace `"   "` `exePath` (both renderer fallback and stored `record.exePath: "   "`) assert `resolveLaunch`, `launchTrackedGame`, AND `vi.spyOn(console, 'warn')` are NOT called.
      - Every blocked fallback case (outside `config.libraryPaths`, missing/empty `config.libraryPaths`, or `\0|\r|\n` path) asserts **both** non-execution (`resolveLaunch` and `launchTrackedGame` not called) **and** `vi.spyOn(console, 'warn')` matching `'[SECURITY] Blocked unauthorized launch-yume fallback path'` with `{ gameKey }`.
      - Valid in-library fallback is forwarded cleanly to `resolveLaunch` and `launchTrackedGame`.
    - (f) On `launchTrackedGame` error, `vi.spyOn(console, 'error')` observes sanitized logger output with redacted paths/secrets and structured `errorChain` (not raw `console.error`).

- [ ] 3. **Rewire Regression Test, Update Package Docs, Add Changelog Fragment & Run Full Verification**:
  - **Files:** **[MODIFY]** [tests/game-runner.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/game-runner.test.js), **[MODIFY]** [packages/README.md](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/README.md), **[NEW]** [.changes/multios-game-runner-extraction.md](file:///D:/Projects/YumeShelf-Org/YumeShelf/.changes/multios-game-runner-extraction.md)
  - Rewire `tests/game-runner.test.js` from `../dist/main/game-runner` to `@yumeshelf/library` using async `ILibraryFileSystem` / `IEnvironmentPaths` seams, updating line `11` (`ensureLinuxExecutablePermissions` -> `ensurePosixExecutablePermissions`) and line `256` (`service.updateSettings(...)` -> `await service.updateSettings(...)`), preserving all existing legacy regression assertions intact (including line `107` `mode === 0o755` fallback when `stat` is omitted and line `157` `STEAM_COMPAT_DATA_PATH === '/home/gamer/.local/share/YumeShelf/proton-prefix'` when `XDG_DATA_HOME` is unset), and adding macOS `.app`/Mach-O + `normalizeSessionJournal` `'macos'` assertions.
  - Update the `@yumeshelf/library` row in `packages/README.md` to include MultiOS `GameRunnerService` and `LibraryConfig.runnerSettings`.
  - Add `.changes/multios-game-runner-extraction.md` with frontmatter `bump: minor` and concise technical notes per `AGENTS.md`.

## Acceptance Criteria
- [ ] `src/main/game-runner/` is completely deleted and zero imports referencing `game-runner` remain anywhere in `src/`, `packages/`, or `tests/`.
- [ ] `LibraryIpcController` consumes `@yumeshelf/library`'s `GameRunnerService` backed by persisted `LibraryConfig.runnerSettings` (via `options.libraryState?.resolveLibraryConfig?.()` and own-property-guarded `syncSettings` verified across positive, unrelated/prototype-inherited, and own `{ runnerSettings: undefined }` reset branches), imports `isSafeRecordKey` from `@yumeshelf/library/identity`, shares one `createSanitizedLibraryHostLogger()` instance, validates `gameKey`, non-empty trimmed `trustedExe` (returning cleanly on `""`/`"   "` with zero `console.warn`), and fail-closed `isPathWithinLibrary` fallback `exePath` in `launch-yume` (verified with real existing temp files + `vi.spyOn(console, 'warn')` security warning assertions + sanitized error logging), guards malformed `launch-yume` payloads, wires `warn` in `createElectronPlaytimeLogger()`, and no longer registers the 3 unexposed dead runner IPC handlers.
- [ ] `tests/game-runner.test.js` (with `ensurePosixExecutablePermissions`, `await service.updateSettings(...)`, and all preserved legacy assertions), `src/main/ipc/controllers/library.controller.test.ts`, `src/main/playtime-session-manager/addon-session-hooks.test.ts`, `src/main/core/vite-renderer-guard.test.ts`, `npm run verify:deps`, `npm run verify:no-ts-nocheck`, and `npm run changes:check` all pass.
- [ ] Execute automated verification command: `npm run build:main && npm run typecheck && npm run test:playtime && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck && npm run changes:check && cargo test --manifest-path packages/yume-playtime/native/Cargo.toml`.

## Verification Command
```bash
npm run build:main && npm run typecheck && npm run test:playtime && npm run test:unit && npm run verify:deps && npm run verify:no-ts-nocheck && npm run changes:check && cargo test --manifest-path packages/yume-playtime/native/Cargo.toml
```
