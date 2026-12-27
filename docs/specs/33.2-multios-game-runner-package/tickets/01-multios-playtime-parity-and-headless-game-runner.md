# 01 — MultiOS `@yumeshelf/playtime` Launch Parity and Headless `GameRunnerService` in `@yumeshelf/library`

## Epic
PRD: MultiOS `GameRunnerService` Extraction & Hardening (`@yumeshelf/library` & `@yumeshelf/playtime`)

## Status
planned

## Blocked by
None — can start immediately *(upstream `docs/specs/33.1-headless-library-and-category-package` shipped in `v3.6.2`)*

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **MultiOS `'macos'`, Native Launch Parity & Defense-in-Depth Ingress Guards in `@yumeshelf/playtime` (TS + Rust Helper)**:
  - **Files:** **[MODIFY]** [packages/yume-playtime/src/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/src/types.ts), **[MODIFY]** [packages/yume-playtime/src/internal-io.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/src/internal-io.ts), **[MODIFY]** [packages/yume-playtime/src/journal.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/src/journal.ts), **[MODIFY]** [packages/yume-playtime/src/session-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/src/session-manager.ts), **[MODIFY]** [packages/yume-playtime/native/src/main.rs](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/native/src/main.rs)
  - In `packages/yume-playtime/src/types.ts`:
    - Widen `SessionJournal.targetPlatform` and `PlaytimeLaunchParameters.targetPlatform` from `'windows' | 'linux'` to `'windows' | 'linux' | 'macos'`, and accept `'macos'` in `normalizeSessionJournal`.
    - Add optional `warn?` to `PlaytimeLogger` (leaving `PlaytimeErrorLogMeta` unchanged so existing `@ts-expect-error` checks on `phase` remain intact):
      ```ts
      export interface PlaytimeLogger {
        info?(message: string): void;
        warn?(message: string, meta?: PlaytimeErrorLogMeta): void;
        error?(message: string, meta?: PlaytimeErrorLogMeta): void;
      }
      ```
  - In `packages/yume-playtime/src/internal-io.ts` (zero dependency on `@yumeshelf/library`), export shared ingress predicates alongside `isSafeRecordKey`:
    - `BLOCKED_INJECTION_ENV_KEYS`: case-insensitive blocklist (`LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `DYLD_FALLBACK_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`; leave `WINEDLLOVERRIDES` unblocked).
    - `isSafeEnvKey(key: unknown): key is string`: requires `typeof key === 'string'`, non-empty after `.trim()`, `isSafeRecordKey(key) && isSafeRecordKey(key.trim())`, no `=`, no `\0`, `\r`, `\n`, or ASCII control characters `[\x00-\x1f\x7f]`, and `key.trim().toUpperCase()` not in `BLOCKED_INJECTION_ENV_KEYS`.
    - `isSafeEnvValue(value: unknown): value is string` and `isSafeArgValue(value: unknown): value is string`: require `typeof value === 'string'` and `!/[\0\r\n]/.test(value)`.
  - Enforce those shared predicates in BOTH:
    - `packages/yume-playtime/src/journal.ts` (`normalizeSessionJournal` lines `48–56` for `env` entries and line `75` filtering `runnerArgs` with `typeof a === 'string' && isSafeArgValue(a)` instead of `.map(String)`, keeping `SESSION_SCHEMA_VERSION = 1` and `normalizeSessionJournal`'s signature unchanged).
    - `packages/yume-playtime/src/session-manager.ts` (`launchTrackedGame` in **both** merge loops: initial `launchParams.args`/`launchParams.env` at lines `412–420` AND `onBeforeLaunch` `hookResult.launchArgs`/`hookResult.launchEnv` at lines `446–464`), calling `logger?.warn?.(...)` with `{ gameKey, reason }` (omitting `phase`) when invalid/dangerous env keys or args are stripped — escaping control characters via `JSON.stringify(key)` (or logging reason-only if `key.includes('=')`) and NEVER logging env values.
  - Add optional `readonly platform?: NodeJS.Platform;` to `HeadlessPlaytimeSessionManagerOptions` (defaulting to `process.platform`) and derive fallback `targetPlatform` via `effectivePlatform === 'win32' ? 'windows' : effectivePlatform === 'darwin' ? 'macos' : 'linux'`.
  - In `launchTrackedGame`, populate `initialJournal.runner` with `effectiveLaunchParams.command` whenever `(launchParams?.runnerMode && launchParams.runnerMode !== 'native') || (launchParams?.command && launchParams.command !== exePath)`, preserve `initialJournal.exePath = exePath` so `.app` bundle launches spawn the resolved inner binary while `finalizeTrackedSession` still matches the stored record, and update `initialJournal.targetPlatform` (`session-manager.ts:495`) from `launchParams?.targetPlatform` to `effectiveLaunchParams.targetPlatform`.
  - In `packages/yume-playtime/native/src/main.rs`:
    - Add `#[serde(default, skip_serializing_if = "Option::is_none")] target_platform: Option<String>` to `SessionJournal` so heartbeat/finalization writes preserve `targetPlatform`, and update the 3 existing Rust `SessionJournal` test struct literals (`lines 1431-1449, 1503-1521, 1553-1571`, with `runner_args` at `1447, 1519, 1569`) with `target_platform: None`.
    - Add symmetric defense-in-depth ingress predicates matching `internal-io.ts` verbatim:
      ```rust
      const BLOCKED_INJECTION_ENV_KEYS: &[&str] = &[
          "LD_PRELOAD",
          "LD_LIBRARY_PATH",
          "LD_AUDIT",
          "DYLD_INSERT_LIBRARIES",
          "DYLD_LIBRARY_PATH",
          "DYLD_FALLBACK_LIBRARY_PATH",
          "DYLD_FRAMEWORK_PATH",
          "NODE_OPTIONS",
          "ELECTRON_RUN_AS_NODE",
      ];

      fn is_safe_record_key(key: &str) -> bool {
          !key.is_empty() && !matches!(key, "__proto__" | "constructor" | "prototype")
      }

      fn is_safe_env_key(key: &str) -> bool {
          let trimmed = key.trim();
          if trimmed.is_empty() || !is_safe_record_key(key) || !is_safe_record_key(trimmed) {
              return false;
          }
          if key.contains('=') || key.bytes().any(|b| b <= 0x1f || b == 0x7f) {
              return false;
          }
          let upper = trimmed.to_ascii_uppercase();
          !BLOCKED_INJECTION_ENV_KEYS.contains(&upper.as_str())
      }

      fn is_safe_env_or_arg_value(value: &str) -> bool {
          !value.contains('\0') && !value.contains('\r') && !value.contains('\n')
      }
      ```
    - Extract pure `build_launch_command(journal: &SessionJournal) -> (Command, Vec<String>)`: apply `is_safe_env_or_arg_value(arg)` to `journal.runner_args` on BOTH runner spawns and native (`runner: None` or blank/whitespace) spawns, apply `is_safe_env_key(key) && is_safe_env_or_arg_value(val)` to `journal.env`, and push sanitized warning strings into the returned `Vec<String>` (including raw key ONLY when free of `=` and control bytes; otherwise logging only the rejection reason — never any env value or unescaped `\r`/`\n`).
    - Pass `&config.log_path` into `launch_game_process(&journal, &config.log_path)` from both `#[cfg(windows)]` and `#[cfg(not(windows))]` `run_launch_mode` call sites, forwarding each returned warning via `append_log(log_path, format!("warning sessionId={} {}", journal.session_id, warning))` (never `eprintln!`).

- [ ] 2. **Runner Contracts, Defaults & Hardened Ingress Sanitization in `@yumeshelf/library`**:
  - **Files:** **[NEW]** [packages/yume-library/src/runner/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/runner/types.ts) (Replaces: [src/main/game-runner/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/types.ts))
  - Keep `runner/types.ts` strictly acyclic at both compile-time and runtime: define `export type RunnerTargetPlatform = 'windows' | 'linux' | 'macos';` directly inside `runner/types.ts` (structurally identical to `GamePlatform`, with zero imports from `../schema/types.js`, `../catalog/*`, `detector.ts`, or `runner-service.ts`), using `node:path` plus type-only imports (`ILibraryFileSystem` from `../vfs.js`, `IEnvironmentPaths` from `@yumeshelf/engine`, `LibraryLogger` from `../logger.js`) and runtime value imports (`isSafeRecordKey` from `../identity/index.js`, `safeLog` from `../logger.js`):
    ```ts
    export type RunnerMode = 'native' | 'wine' | 'proton' | 'umu' | 'custom' | 'auto';
    export type RunnerTargetPlatform = 'windows' | 'linux' | 'macos';

    export interface GameRunnerConfig {
      mode?: RunnerMode;
      customRunnerPath?: string;
      customArgs?: string[];
      customEnv?: Record<string, string>;
      winePrefixPath?: string;
      protonPath?: string;
    }

    export interface DetectedRunner {
      id: string;
      name: string;
      mode: RunnerMode;
      path: string;
      version?: string;
      isDefault?: boolean;
    }

    export interface GlobalRunnerSettings {
      defaultLinuxNativeMode: RunnerMode;
      defaultWindowsExeMode: RunnerMode;
      defaultWinePrefix: string;
      customRunners: DetectedRunner[];
    }

    export interface ResolvedLaunchParameters {
      command: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      runnerMode: RunnerMode;
      targetPlatform: RunnerTargetPlatform;
    }

    export interface RunnerSettingsPersistencePort {
      readonly loadSettings?: () => Promise<Partial<GlobalRunnerSettings> | undefined>;
      readonly saveSettings?: (next: GlobalRunnerSettings) => Promise<GlobalRunnerSettings | void>;
    }

    export interface GameRunnerServiceOptions {
      readonly fs?: ILibraryFileSystem;
      readonly envPaths?: IEnvironmentPaths;
      readonly targetPlatform?: NodeJS.Platform;
      readonly env?: Readonly<Record<string, string | undefined>>;
      readonly logger?: LibraryLogger;
      readonly initialSettings?: Partial<GlobalRunnerSettings>;
      readonly persistence?: RunnerSettingsPersistencePort;
    }

    export interface PosixPermissionOptions {
      readonly fs?: ILibraryFileSystem;
      readonly targetPlatform?: NodeJS.Platform;
      readonly signal?: AbortSignal;
      readonly logger?: LibraryLogger;
    }
    ```
  - Export package-internal `isStrictPlainObject(value: unknown): value is Record<string, unknown>` from `packages/yume-library/src/runner/types.ts` (do **not** re-export from `packages/yume-library/src/index.ts`, keeping the 10 new runner runtime exports unchanged and leaving `packages/yume-library/src/identity/` untouched; add a brief comment noting that if a third subsystem outside `runner/` and `config-manager.ts` later requires strict prototype validation, elevate it to a shared guard module):
    ```ts
    export function isStrictPlainObject(value: unknown): value is Record<string, unknown> {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
      }
      const proto = Object.getPrototypeOf(value);
      return proto === Object.prototype || proto === null;
    }
    ```
  - Export `DEFAULT_GLOBAL_RUNNER_SETTINGS`, `MAX_CUSTOM_RUNNERS = 64`, `normalizeGlobalRunnerSettings(raw, logger?)`, and `normalizeGameRunnerConfig(raw, logger?)`:
    - Enforce `isStrictPlainObject` (`proto === Object.prototype || proto === null`) on config, `customEnv`, and `DetectedRunner` records.
    - Validate `RunnerMode` allowlist (`'native' | 'wine' | 'proton' | 'umu' | 'custom' | 'auto'`).
    - Enforce platform-agnostic absolute-path & segment-level traversal validation (`(path.posix.isAbsolute(p) || path.win32.isAbsolute(p)) && !p.split(/[\\/]+/).includes('..') && !/[\0\r\n]/.test(p)`) on `customRunners[].path`, non-empty `defaultWinePrefix` (in `normalizeGlobalRunnerSettings`), and `customRunnerPath`, `winePrefixPath`, `protonPath` (in `normalizeGameRunnerConfig`).
    - Validate `customEnv` keys: reject empty/whitespace-only keys, keys containing `=`, `\0`, `\r`, `\n`, or ASCII control characters `[\x00-\x1f\x7f]`, unsafe prototype keys via `isSafeRecordKey(key) && isSafeRecordKey(key.trim())`, and dangerous dynamic linker / runtime-injection keys case-insensitively (`LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `DYLD_FALLBACK_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`; leave `WINEDLLOVERRIDES` unblocked).
    - Enforce string-only `customArgs` and `customEnv` values free of `\0|\r|\n` (never log `customEnv` values regardless of key name).
    - Parse every `DetectedRunner` entry in `customRunners` with a strict field-level allowlist: strict plain object, `id` passing `isSafeRecordKey(entry.id) && entry.id.trim().length > 0 && !/[\0\r\n]/.test(entry.id)` and non-empty `name` free of `\0|\r|\n`, `mode` in allowlist, valid absolute non-traversal `path` free of `\0|\r|\n`, optional string `version` free of `\0|\r|\n`, optional boolean `isDefault` (stripping all unknown keys), deduplicating by `id`, and capping `customRunners.length <= MAX_CUSTOM_RUNNERS`.
    - Emit lazy `safeLog(logger, 'warn', ...)` for dropped env keys, malformed `DetectedRunner` entries, or invalid paths, naming only `field`, `reason`, and `envKey` ONLY when `isLogSafeEnvKey(rawKey)` holds (`const isLogSafeEnvKey = (raw: string): boolean => !raw.includes('=') && !/[\x00-\x1f\x7f]/.test(raw);`; use `envKey`, NOT `key`, because `SENSITIVE_LOG_KEYS` in `packages/yume-library/src/logger.ts:29` includes `'key'`; omit `envKey` whenever `!isLogSafeEnvKey(rawKey)` so pasted `KEY=SECRET` strings or control chars never leak, and never log any env **value**).

- [ ] 3. **Async VFS `access(path, mode)` Seam, `wrapNativeFileHandle` 2-Arg Read Fix & Persisted `LibraryConfig.runnerSettings` in `@yumeshelf/library`**:
  - **Files:** **[MODIFY]** [packages/yume-library/src/vfs.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/vfs.ts), **[MODIFY]** [packages/yume-library/src/node.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/node.ts), **[MODIFY]** [packages/yume-library/src/schema/types.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/schema/types.ts), **[MODIFY]** [packages/yume-library/src/catalog/config-manager.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/catalog/config-manager.ts)
  - Widen `ILibraryFileSystem.access?(filePath: string, mode?: number): Promise<void>` and forward optional `mode` in **both** `createNodeLibraryFileSystem` branches in `packages/yume-library/src/node.ts` (line `111` native `fsPromises` adapter and line `221` injected `fsImpl` wrapper: `mode !== undefined ? impl.access(filePath, mode) : impl.access(filePath)`).
  - Fix `wrapNativeFileHandle` in `packages/yume-library/src/node.ts:58-69` (matching parameter names in `vfs.ts:13-16`: `offsetOrBuffer`, `lengthOrOffset`, `length`, `position`) so the 2-argument numeric `(offset, length)` overload permitted by `LibraryFileHandle.read` clamps both `readPosition` and `readLength` and allocates a buffer instead of falling back to `Buffer.alloc(0)`:
    ```ts
    if (typeof offsetOrBuffer === 'number') {
      const readPosition = Number.isFinite(offsetOrBuffer)
        ? Math.max(0, Math.trunc(offsetOrBuffer))
        : 0;
      const readLength = Number.isFinite(lengthOrOffset)
        ? Math.max(0, Math.trunc(lengthOrOffset as number))
        : 0;
      const target = Buffer.alloc(readLength);
      return handle.read(target, 0, readLength, readPosition);
    }
    ```
  - Add optional `runnerSettings?: GlobalRunnerSettings` to `LibraryConfig` (keep `CURRENT_SCHEMA_VERSION = 5`) and narrow `StoredGameRecord.runnerConfig` from `Record<string, unknown>` to `GameRunnerConfig`.
  - In `config-manager.ts`:
    - Import `isStrictPlainObject` and `normalizeGlobalRunnerSettings` from `../runner/types.js` (acyclic: `runner/` has zero `../catalog/*` imports).
    - Add `'runnerSettings'` to `PERMISSIBLE_CONFIG_KEYS`.
    - In `updateLibraryConfig` (alongside the existing `folderAliases` guard at lines `1191-1193`), enforce fail-fast strict prototype validation before mutating state (rejecting `null`, primitives, arrays, `Date`, `Map`, `Set`, `RegExp`, and custom class instances while accepting `Object.prototype` and `null`-prototype plain objects; full-object replacement semantics matching `saveEditorTranslation`):
      ```ts
      if (safeUpdates.runnerSettings !== undefined && !isStrictPlainObject(safeUpdates.runnerSettings)) {
        throw new LibraryError('INVALID_ARGUMENT', 'Invalid runnerSettings: expected plain object');
      }
      ```
    - Normalize `base.runnerSettings` via `normalizeGlobalRunnerSettings(base.runnerSettings, logger)` inside `normalizeLibraryConfigShape` ONLY when `base.runnerSettings !== undefined` (omitting the property when absent so existing empty-config snapshots remain identical).
    - In `cloneDatabaseForMutation` (keeping its `(db: LibraryDatabase)` signature unchanged), destructure `runnerSettings` out before spreading `...restConfig` so non-plain `db.config.runnerSettings` is never copied verbatim onto the clone, and re-attach strict DTO-normalized `runnerSettings` only when `isStrictPlainObject(rawRunnerSettings)` holds (preserving deep-frozen COW safety):
      ```ts
      const { runnerSettings: rawRunnerSettings, ...restConfig } = db.config;
      // spread `...restConfig` instead of `...db.config`, then:
      ...(isStrictPlainObject(rawRunnerSettings)
        ? { runnerSettings: normalizeGlobalRunnerSettings(rawRunnerSettings) }
        : {}),
      ```

- [ ] 4. **Headless MultiOS `GameRunnerService` & Root Exports in `@yumeshelf/library`**:
  - **Files:** **[NEW]** [packages/yume-library/src/runner/detector.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/runner/detector.ts) (Replaces: [src/main/game-runner/detector.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/detector.ts)), **[NEW]** [packages/yume-library/src/runner/resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/runner/resolver.ts) (Replaces: [src/main/game-runner/resolver.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/resolver.ts)), **[NEW]** [packages/yume-library/src/runner/runner-service.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/runner/runner-service.ts) (Replaces: [src/main/game-runner/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/index.ts)), **[MODIFY]** [packages/yume-library/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/index.ts)
  - Implement strict, zero-`any`, zero-`fsSync`, zero-`console.*` runner modules over `LibraryError`, `safeLog`, `AbortSignal`, `ILibraryFileSystem`, and `@yumeshelf/engine` seams (`IEnvironmentPaths`, `StandardEnvironmentPaths`, `resolveBundleRoot`, `resolveAppBundleExecutable`, `MachOInspector`, `IFileSystem`). **Subsystem Layering Invariant:** Files under `packages/yume-library/src/runner/` MUST have **zero imports from `../catalog/*`** (do NOT import `toScannerFileSystem` from `packages/yume-library/src/catalog/loader.ts`).
  - **Optional `IEnvironmentPaths` Guards (`detector.ts`, `resolver.ts`):** Guard optional `IEnvironmentPaths` methods with explicit fallbacks so minimal `IEnvironmentPaths` mocks never fail `tsc` or throw at runtime:
    ```ts
    const home = envPaths.getHomeDir();
    const xdgDataHome =
      envPaths.getXdgDataHome?.() ||
      env.XDG_DATA_HOME ||
      (home ? path.posix.join(home, '.local', 'share') : '');
    const xdgConfigHome =
      envPaths.getXdgConfigHome?.() ||
      env.XDG_CONFIG_HOME ||
      (home ? path.posix.join(home, '.config') : '');
    const macAppSupport =
      envPaths.getMacApplicationSupportHome?.() ||
      envPaths.getAppSupportDir();
    ```
  - **Async MultiOS Discovery (`runner/detector.ts`):**
    - `win32`: register `native-windows` and return.
    - `linux`: register `native-linux`; discover Wine/UMU from `PATH` + standard `/usr/bin` / `/usr/local/bin` / `~/.local/bin`, Steam Proton from `<home>/.steam`, `<xdgDataHome>/Steam`, and Flatpak Steam, plus Bottles (`<xdgDataHome>/bottles/runners`), Lutris (`<xdgDataHome>/lutris/runners/wine`), and Heroic (`<xdgConfigHome>/heroic/tools/{wine,proton}`) alongside Flatpak equivalents — all via async `fs.exists`/`fs.readdir` and the guarded `xdgDataHome`/`xdgConfigHome`/`home` paths, checking `signal?.throwIfAborted()`.
    - `darwin`: register `native-macos`; NEVER scan Linux `/usr/bin/wine`, `~/.steam`, or Flatpak `.var/app/*` paths; discover macOS compatibility runners in order: Whisky (`<macAppSupport>/com.isaacmarovitz.Whisky/Libraries/Wine/bin/{wine64,wine}`, `/Applications/Whisky.app/Contents/Resources/Libraries/Wine/bin/wine64`), CrossOver (`/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/{wine,wine64}`, `/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/CrossOver-Hosted Application/wineloader`), Homebrew Wine (`/opt/homebrew/bin/{wine64,wine}`, `/usr/local/bin/{wine64,wine}`), and `PATH` `wine64`/`wine`.
  - **Async MultiOS Launch Resolution & End-to-End Cancellation (`runner/resolver.ts`):**
    - Use `pathApi = targetPlatform === 'win32' ? path.win32 : path.posix` everywhere (never host `path.extname`), including inside `isLinuxExecutable(filePath: string, targetPlatform?: NodeJS.Platform): boolean` (defaulting to `path.posix` when `targetPlatform` is omitted).
    - Define `isAbortError(err: unknown): boolean` (`typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'`).
    - Implement self-contained `adaptLibraryFsToEngineFs(fs: ILibraryFileSystem, signal?: AbortSignal): IFileSystem` inside `runner/resolver.ts` returning `IFileSystem` directly (zero `../catalog/*` imports; avoids `adaptFileSystem`'s `handle.read.length === 2` arity trap):
      - Call `signal?.throwIfAborted()` at async entry points including `exists`, `access`, `stat`, `readdir`, `open`, `handle.read`, and `readFile`, and inside `exists`/`access`/`stat` catch blocks call `signal?.throwIfAborted();` first and `if (isAbortError(err)) throw err;` (never swallowing cancellation into `false`).
      - Defensively guard optional `readdir?`, `stat?`, `isFile?`, `isDirectory?`, `isSymbolicLink?`, `exists?`, `access?`, `readFile?`, `open?`, `handle.read?`, and `handle.readFile?` so sparse in-memory `ILibraryFileSystem` mocks never fail `tsc` or throw `TypeError`.
      - Translate `@yumeshelf/engine`'s 2-argument `IFileHandle.read(offset: number, length: number): Promise<Buffer>` into the 4-argument `Buffer` form expected by `LibraryFileHandle.read` (`const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0; const safeLength = Number.isFinite(length) ? Math.max(0, Math.trunc(length)) : 0; const targetBuffer = Buffer.alloc(safeLength); const res = await handle.read(targetBuffer, 0, safeLength, safeOffset);`), normalizing `Buffer` / `Uint8Array` / `{ bytesRead, buffer }` (falling back to `res.buffer ?? targetBuffer` and slicing `.subarray(0, Math.max(0, res.bytesRead))` so short reads never leak trailing zero padding), and deterministically close handles inside `try/finally` whenever `typeof handle.read !== 'function'` or in any `readFile()`-over-`open()` fallback (preventing FD leaks).
    - Export `ensurePosixExecutablePermissions(filePath: string, options?: PosixPermissionOptions): Promise<void>` operating on BOTH `linux` and `darwin`: call `options?.signal?.throwIfAborted();` at entry and before `chmod`; check `fs.access(filePath, 1)` (`X_OK`) with `(stat.mode & 0o111) !== 0` fallback when `access` is absent; apply least-privilege `fs.chmod(filePath, typeof stat?.mode === 'number' ? (stat.mode & 0o777) | 0o100 : 0o755)` in `try/catch`; and inside every `catch (err)` block around `access`, `stat`, and `chmod`, execute `options?.signal?.throwIfAborted(); if (isAbortError(err)) throw err;` BEFORE logging `EROFS`/`EACCES` sanitized warnings via `safeLog` (so cancellation always throws canonical `signal.reason` / `AbortError` with zero spurious warnings, while non-aborted read-only DMG errors log cleanly without throwing).
    - **Shared Synchronous Platform Classification (`determineRunnerMode` & `resolveGameLaunch`):** Share a single classification predicate across `determineRunnerMode` and `resolveGameLaunch`:
      ```ts
      if (runnerConfig?.mode && runnerConfig.mode !== 'auto') {
        return runnerConfig.mode;
      }

      const isMacAppPath =
        targetPlatform === 'darwin' && Boolean(resolveBundleRoot(game.exePath));
      const isTargetMacos = game.platform === 'macos' || isMacAppPath;
      if (isTargetMacos) {
        return 'native';
      }

      const isTargetLinux =
        game.platform === 'linux' ||
        (targetPlatform !== 'darwin' &&
          (isLinuxExecutable(game.exePath, targetPlatform) ||
            (!game.exePath.toLowerCase().endsWith('.exe') && targetPlatform === 'linux')));
      if (isTargetLinux) {
        return globalSettings?.defaultLinuxNativeMode || 'native';
      }
      ```
      Add a JSDoc note on `determineRunnerMode` explaining that synchronous mode resolution cannot inspect binary headers for extensionless standalone Mach-O executables lacking `game.platform: 'macos'` on `darwin` (those are detected asynchronously by `MachOInspector.fromPath` inside `resolveGameLaunch`).
    - On `darwin`: detect `.app` bundles (outer or inner path) via `resolveBundleRoot` and resolve inner binary via `resolveAppBundleExecutable(bundleRoot, adaptedEngineFs, 'darwin', signal, logger)` (throwing `LibraryError('NOT_FOUND', ...)` if no inner binary exists — never misclassifying as Windows `'wine'`); detect standalone Mach-O binaries via `game.platform === 'macos'` or `await MachOInspector.fromPath(targetPath, adaptedEngineFs)` followed immediately by `signal?.throwIfAborted();` (because `MachOInspector.fromPath` catches all errors and returns `null` at `macho-inspector.ts:91`, this ensures mid-probe cancellation rejects with `AbortError` instead of falling through to Wine lookup; when not aborted and `runnerConfig?.mode` is unset or `'auto'` on `darwin` and `MachOInspector.fromPath` matches, override `mode = 'native'` and `targetPlatform = 'macos'` *before* any Wine/Whisky/CrossOver existence check); launch both natively (`runnerMode: 'native'`, `targetPlatform: 'macos'`, `cwd = path.posix.dirname(resolvedCommand)`); and resolve Windows `.exe` games via detected macOS Wine/Whisky/CrossOver (throwing `LibraryError('NOT_FOUND', ...)` when `'wine'` has neither `customRunnerPath` nor a detected macOS Wine binary).
    - On `linux`: route default Proton `STEAM_COMPAT_DATA_PATH` through guarded `xdgDataHome` (`<xdgDataHome>/YumeShelf/proton-prefix`).
    - Throw `LibraryError('NOT_FOUND', ...)` on missing Linux/macOS Wine or Proton binary and `LibraryError('INVALID_ARGUMENT', ...)` on missing `customRunnerPath` for `'custom'` mode or invalid paths.
  - **Cache Invalidation, Shared `envPaths` & Persistence (`runner/runner-service.ts`):**
    - Construct a single shared `StandardEnvironmentPaths` instance when `options.envPaths` is omitted, passing a shallow mutable copy `env: options.env ? { ...options.env } : process.env`, and reuse it across both `detectInstalledRunners` and `resolveGameLaunch`.
    - Track `private cachedRunners: DetectedRunner[] | null = null` (distinguishing uncached `null` from cached empty `[]`), `private hydrated = false`, `private hydrationPromise: Promise<void> | null = null`, and a monotonic `private settingsVersion = 0` epoch counter.
    - Separate `updateSettings` and `syncSettings` contracts explicitly:
      ```ts
      /**
       * Merges `{ ...this.settings, ...next }` (against `DEFAULT_GLOBAL_RUNNER_SETTINGS` if
       * called prior to hydration or `syncSettings`), normalizes via `normalizeGlobalRunnerSettings`,
       * and persists the full normalized snapshot via `persistence.saveSettings` (when configured)
       * BEFORE mutating in-memory state or invalidating `cachedRunners`. Failed persistence writes
       * leave `this.settings`, `this.cachedRunners`, and `this.hydrated` intact. Uses monotonic
       * `settingsVersion` so stale async writes never clobber newer state: on a winning commit
       * (`versionAtStart === this.settingsVersion` after `persistence.saveSettings` resolves, or
       * synchronously when no `saveSettings` port is configured), increments `this.settingsVersion += 1`,
       * commits state, sets `this.hydrated = true` (so subsequent `ensureHydrated()` never overwrites
       * committed writes with stale `persistence.loadSettings()` data), and invalidates `cachedRunners`
       * if `customRunners` changed structurally; a superseded write leaves `this.settings`,
       * `this.cachedRunners`, and `this.hydrated` untouched and returns `this.getSettings()`.
       */
      async updateSettings(next: Partial<GlobalRunnerSettings>): Promise<GlobalRunnerSettings>;

      /**
       * Synchronously updates in-memory settings WITHOUT calling `persistence.saveSettings`.
       * Marks hydration complete, increments `settingsVersion`, resets to cloned
       * `DEFAULT_GLOBAL_RUNNER_SETTINGS` when `next === undefined` (or merges `{ ...this.settings, ...next }`
       * and normalizes + clones `customRunners` when defined), and immediately sets
       * `this.cachedRunners = null` whenever `customRunners` changes structurally.
       */
      syncSettings(next: Partial<GlobalRunnerSettings> | undefined): GlobalRunnerSettings;
      ```
    - Lazy single-flight hydration (`ensureHydrated()`) via `persistence.loadSettings` inside `resolveLaunch` and `getDetectedRunners`: skip when `this.hydrated` is already `true`; capture `const versionAtStart = this.settingsVersion;` before awaiting `persistence.loadSettings()`; clear `this.hydrationPromise = null` in `finally`; and commit loaded settings + set `this.hydrated = true` ONLY when `versionAtStart === this.settingsVersion` (so an in-flight `loadSettings()` never overwrites concurrent `syncSettings()`/`updateSettings()` state, leaving `this.hydrated` untouched on a losing epoch and allowing retry after a transient `loadSettings()` rejection). Return deep-cloned copies from `getSettings()` (`{ ...this.settings, customRunners: this.settings.customRunners.map((r) => ({ ...r })) }`) and `getDetectedRunners()`.
  - Export all 10 new runner runtime symbols (`GameRunnerService`, `detectInstalledRunners`, `resolveGameLaunch`, `determineRunnerMode`, `ensurePosixExecutablePermissions`, `isLinuxExecutable`, `normalizeGlobalRunnerSettings`, `normalizeGameRunnerConfig`, `DEFAULT_GLOBAL_RUNNER_SETTINGS`, `MAX_CUSTOM_RUNNERS`) and types (`RunnerMode`, `RunnerTargetPlatform`, `GameRunnerConfig`, `DetectedRunner`, `GlobalRunnerSettings`, `ResolvedLaunchParameters`, `RunnerSettingsPersistencePort`, `GameRunnerServiceOptions`, `PosixPermissionOptions`) via explicit named exports in [packages/yume-library/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/src/index.ts) (`0` `export *`; do NOT touch `src/identity/`).

- [ ] 5. **MultiOS Unit, Real-FS Mach-O, Adversarial Security, Race, VFS, Contract, Rust & ESM/CJS Export Smoke Tests**:
  - **Files:** **[NEW]** [packages/yume-library/tests/game-runner.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/game-runner.test.ts), **[MODIFY]** [packages/yume-library/tests/config.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/config.test.ts), **[MODIFY]** [packages/yume-library/tests/loader.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/loader.test.ts), **[MODIFY]** [packages/yume-library/tests/migrations.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/migrations.test.ts), **[MODIFY]** [packages/yume-library/tests/exports-smoke.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-library/tests/exports-smoke.test.ts), **[MODIFY]** [packages/yume-playtime/tests/journal.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/tests/journal.test.ts), **[MODIFY]** [packages/yume-playtime/tests/session-manager.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/tests/session-manager.test.ts), **[MODIFY]** [packages/yume-playtime/native/src/main.rs](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-playtime/native/src/main.rs)
  - Update both the fixture literals AND assertions for the 4 synthetic `runnerConfig` fixtures in `packages/yume-library/tests/loader.test.ts` and `migrations.test.ts` to valid `GameRunnerConfig` shapes.
  - Add `@yumeshelf/playtime` tests:
    - `journal.test.ts`: `'macos'` preserved in `normalizeSessionJournal`, plus adversarial env/arg boundaries (empty/whitespace `""`/`"   "`, `"FOO=BAR"`, control chars `"BAD\x01KEY"`/`"BAD\x1fKEY"`/`"BAD\x7fKEY"`, all blocked injection keys with mixed/lower case variants `"ld_preload"`, `"Ld_Library_Path"`, `"LD_AUDIT"`, `"DYLD_INSERT_LIBRARIES"`, `"dyld_library_path"`, `"DYLD_FALLBACK_LIBRARY_PATH"`, `"DYLD_FRAMEWORK_PATH"`, `"node_options"`, `"ELECTRON_RUN_AS_NODE"`, and `\0`/`\r`/`\n` in `runnerArgs` and `env` values + non-string `runnerArgs` elements dropped instead of coerced).
    - `session-manager.test.ts`: `'macos'` on `PlaytimeLaunchParameters` (with `@ts-expect-error` still rejecting `'darwin'`), `darwin -> 'macos'` default reading back the persisted session journal JSON from disk to assert `journal.targetPlatform === 'macos'` when `launchParams.targetPlatform` is omitted, `.app` resolved `command !== exePath` routing to `journal.runner`, AND adversarial filtering of dangerous/malformed env keys (`ld_preload`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`, `FOO=BAR`, empty/whitespace, control chars `[\x00-\x1f\x7f]`) and invalid args (`\0`/`\r`/`\n`) from **both** `launchParams` and `onBeforeLaunch` hook outputs — using an injected recording `PlaytimeLogger` (`info`, `warn`, `error`) to assert: (a) distinct `warn` entries naming the rejected field/key and reason are emitted for both merge loops, (b) valid sibling args/env entries are retained in the persisted journal JSON on disk, and (c) `JSON.stringify` over all recorded `warn`/`info`/`error` messages and `meta` payloads contains **zero** secret env values (e.g. `'SUPER_SECRET_VALUE'`).
    - Rust `cargo test` in `packages/yume-playtime/native/src/main.rs`: update the 3 existing `SessionJournal` test literals (`lines 1431-1449, 1503-1521, 1553-1571`; `runner_args` at `1447, 1519, 1569`) with `target_platform: None`; test `build_launch_command` across all 3 spawn configurations (`runner: Some("/usr/bin/wine")`, `runner: None`, `runner: Some("   ")`) asserting positive pass-through of valid `runner_args`/`env` via `cmd.get_args()`/`cmd.get_envs()`, dropping trimmed mixed-case blocked injection keys (`" ld_preload "`, `" Node_Options "`, plus all keys in `BLOCKED_INJECTION_ENV_KEYS`), prototype-pollution keys (`"__proto__"`, `"constructor"`, `"prototype"`), `"   "`, `"FOO=BAR"`, control-byte keys, and `\0`/`\r`/`\n` values in args/env, AND asserting the returned `Vec<String>` warnings contain zero `\r`/`\n` and zero secret env values; plus `target_platform: Some("macos".to_string())` JSON round-trip.
  - Add `packages/yume-library/tests/game-runner.test.ts` importing exclusively from public `@yumeshelf/library` and `@yumeshelf/library/node` entrypoints:
    - MultiOS resolution & discovery: `win32`, `linux` (ELF/`AppImage`/`.sh`, custom `XDG_DATA_HOME`/`XDG_CONFIG_HOME`, Proton XDG prefix, Wine->Proton fallback, missing runner `LibraryError('NOT_FOUND')`), `darwin` (`.app` outer & inner paths, unresolvable `.app` `LibraryError('NOT_FOUND')`, standalone Mach-O header inspection overriding mode to `'native'` before Wine lookup — covering BOTH in-memory mocks returning `Buffer`, `Uint8Array`, and short-read `{ bytesRead, buffer }` where `bytesRead < length` AND a **real-filesystem temp-file Mach-O test** using `createNodeLibraryFileSystem()` with a 32-byte fixture `const header = Buffer.alloc(32); header.writeUInt32BE(0xcffaedfe, 0); header.writeInt32LE(0x0100000c, 4);` in `os.tmpdir()`, cleaned up in `finally`, asserting `resolveGameLaunch` on `targetPlatform: 'darwin'` returns `runnerMode: 'native'` and `targetPlatform: 'macos'`), `EROFS`/`EACCES` chmod warning via recording logger + least-privilege `stat.mode | 0o100` mode preservation, Windows `.exe` via Whisky/CrossOver/Homebrew Wine, zero Linux path probes on `darwin`.
    - Direct `determineRunnerMode` and `isLinuxExecutable(filePath, targetPlatform?)` assertions (`.app`, inner `.app/Contents/MacOS/...`, `{ platform: 'macos', exePath: '/Games/MyGame' }`, `'/Games/MyGame.exe'` on `darwin`, explicit non-`'auto'` override, unmarked extensionless `darwin` binary, `'win32'` backslash `.exe` -> `false`, `'linux'` `.x86_64`/extensionless -> `true`).
    - Sparse mocks & end-to-end cancellation: minimal `IEnvironmentPaths` stub omitting optional methods + sparse `ILibraryFileSystem` mocks and mid-probe `AbortSignal` cancellation exercised strictly through public `resolveGameLaunch`: (a) aborting `AbortController` during `stat`/`open` inside the `darwin` extensionless Mach-O probe asserts `rejects.toMatchObject({ name: 'AbortError' })` and zero Wine fallback probes; (b) aborting `AbortController` during `access`/`stat`/`chmod` inside `ensurePosixExecutablePermissions` with a recording `LibraryLogger` asserts **both** `rejects.toMatchObject({ name: 'AbortError' })` **and** zero `warn` entries emitted.
    - Adversarial ingress boundaries: empty/whitespace keys (`""`, `"   "`), `"FOO=BAR"`, `"MY_API_TOKEN=SUPER_SECRET_KEY_VALUE"`, control chars (`"BAD\x01KEY"`, `"BAD\x1fKEY"`, `"BAD\x7fKEY"`), prototype-pollution keys, all blocked injection keys with mixed/lower case variants (`"ld_preload"`, `"Ld_Library_Path"`, `"LD_AUDIT"`, `"DYLD_INSERT_LIBRARIES"`, `"dyld_library_path"`, `"DYLD_FALLBACK_LIBRARY_PATH"`, `"DYLD_FRAMEWORK_PATH"`, `"node_options"`, `"ELECTRON_RUN_AS_NODE"`), `\0`/`\r`/`\n` in `customArgs` and `customEnv` values, POSIX + Windows absolute/relative/`..` paths (`'/opt/wine'`, `'/opt/../etc/wine'`, `'relative/wine'`, `'C:\\Wine\\wine.exe'`, `'C:\\a\\..\\b\\wine.exe'`, `'.\\wine.exe'`), malformed `DetectedRunner` entries (non-plain object, `__proto__`/`constructor`/`prototype`/whitespace-only `id`, empty/control-char `id`/`name`/`path`/`version`, invalid `mode`, non-boolean `isDefault`, extra unknown keys stripped), duplicate-`id` deduplication (two valid entries sharing an `id` -> length `1` with deterministic winner), `MAX_CUSTOM_RUNNERS + 1` (65) distinct valid `DetectedRunner` entries truncating cleanly to length `64`, and verifying recording `LibraryLogger.warn` entries across BOTH `isLogSafeEnvKey` branches: (a) safe rejected keys (e.g., `"ld_preload"`, `"NODE_OPTIONS"`) emit `field`, `reason`, and `envKey` in `context`; (b) unsafe keys (`"MY_API_TOKEN=SUPER_SECRET_KEY_VALUE"`, `"FOO=BAR"`, `"BAD\x01KEY"`, `"BAD\x1fKEY"`, `"BAD\x7fKEY"`) emit `field` and `reason` while omitting `envKey` (`!('envKey' in (context ?? {}))`), and `JSON.stringify` over all recorded `warn` `message`+`context` entries contains **zero** occurrences of `'SUPER_SECRET_KEY_VALUE'`, `'FOO=BAR'`, raw control bytes, or any leaked `customEnv` values.
    - Persistence, caching & deterministic race ordering: `await updateSettings({ customRunners })` immediate cache invalidation + failed persistence rollback, cold-service `updateSettings` hydration preservation (on a cold service with `targetPlatform: 'linux'`, a mocked Proton runner, and a `persistence.loadSettings` spy returning stale `{ defaultWindowsExeMode: 'wine' }`, `await service.updateSettings({ defaultWindowsExeMode: 'proton' })` followed by `await service.getDetectedRunners()` and `await service.resolveLaunch({ exePath: '/games/test.exe', platform: 'windows' })` asserts `expect(loadSettings).not.toHaveBeenCalled()`, `service.getSettings().defaultWindowsExeMode === 'proton'`, and `resolved.runnerMode === 'proton'`), `syncSettings(undefined)` resetting to `DEFAULT_GLOBAL_RUNNER_SETTINGS` with `persistence.saveSettings` call count `0` and subsequent `getDetectedRunners()`/`resolveLaunch()` not overwriting synced settings via lazy `loadSettings`, `getSettings()` deep-cloning `customRunners`, AND **three deterministic deferred-promise race tests** exercising monotonic `settingsVersion`: (a) concurrent `updateSettings` race (slow `d1` vs fast `d2` -> `d2` wins even after `d1` resolves late, and `d1` returns `d2`'s authoritative state), (b) `updateSettings` vs `syncSettings` race (slow `d1` vs synchronous `syncSettings` -> `syncSettings` wins even after `d1` resolves late), and (c) in-flight `loadSettings` hydration vs `syncSettings` race (start `const inflight = service.getDetectedRunners()` while `persistence.loadSettings()` awaits deferred `d1`, call `service.syncSettings({ defaultWindowsExeMode: 'proton' })`, resolve `d1` with `{ defaultWindowsExeMode: 'wine' }`, `await inflight`, and assert `service.getSettings().defaultWindowsExeMode === 'proton'`).
    - Static verification that `packages/yume-library/src/runner/` has zero `../catalog/` imports, and `@ts-expect-error` compile-time checks.
  - Extend `packages/yume-library/tests/config.test.ts`:
    - `runnerSettings` allowlist and strict fail-fast `isStrictPlainObject` rejection: assert `rejects.toMatchObject({ name: 'LibraryError', code: 'INVALID_ARGUMENT' })` (with `saveDB` not called) for all 7 non-plain inputs (`null`, `'string'`, `123`, `[]`, `new Date()`, `new Map()`, and a custom class instance `new (class CustomRunnerSettings {})()`).
    - Positive `proto === null` acceptance: assert `Object.assign(Object.create(null), { defaultWindowsExeMode: 'proton' })` is accepted by `updateLibraryConfig` and persisted cleanly.
    - Ingress sanitization and COW-safe deep-frozen `cloneDatabaseForMutation`: exercise the module-private `cloneDatabaseForMutation` through a public config-manager action (`addLibraryPath`, `setupLibrary`, `removeLibraryPath`, or `changeLibraryPath` — not `setFolderAlias`, which bypasses `cloneDatabaseForMutation`) on a deep-frozen DB containing an extra unknown key, an unsafe runner field, and a relative/`..` path inside `db.config.runnerSettings`, asserting exact normalized output without throwing.
  - Extend `packages/yume-library/tests/exports-smoke.test.ts`: `EXPECTED_ROOT_EXPORTS` covering all 10 new runner runtime exports + browser-purity verification of `dist/identity.*`, PLUS:
    - Explicit `createNodeLibraryFileSystem` `access(filePath, mode)` tests covering **both** `packages/yume-library/src/node.ts` branches: (a) native `fsPromises` (`node.ts:111`) using a real temp file in `os.tmpdir()` with `fs.constants.X_OK` (`1`) and `undefined` (guarded by `process.platform !== 'win32'`), and (b) injected `fsImpl` spy (`node.ts:221`) asserting `mode` is forwarded when defined and omitted when `undefined`.
    - Explicit `wrapNativeFileHandle` 2-argument numeric `handle.read(offset, length)` test on a real temp file via built `dist/node.js` and `dist/node.cjs` asserting `handle.read(0, 8)` (`bytesRead === 8`, `res.buffer.subarray(0, res.bytesRead)` matches bytes `[0..8)`), non-zero offset `handle.read(4, 4)` (`bytesRead === 4`, `res.buffer.subarray(0, res.bytesRead)` matches bytes `[4..8)`), and negative/non-finite offset clamping (`handle.read(-1, 4)` and `handle.read(Number.NaN, 4)` both clamp `readPosition` to `0` and return `bytesRead === 4` matching bytes `[0..4)` without throwing), with `try { ... } finally { await handle.close(); await fs.rm(tmpDir, { recursive: true, force: true }); }`.

## Acceptance Criteria
- [ ] `@yumeshelf/playtime` accepts `'macos'` in `PlaytimeLaunchParameters` / `SessionJournal`, adds optional `warn?` to `PlaytimeLogger`, persists `effectiveLaunchParams.targetPlatform` into `initialJournal.targetPlatform`, routes resolved native `.app` commands via `journal.runner`, enforces shared env-key / dangerous-linker-key / `\0|\r|\n` arg & env-value guards across `journal.ts`, both `launchParams` and `onBeforeLaunch` hook merges in `session-manager.ts` (verified via recording `PlaytimeLogger.warn` with zero leaked secret env values), AND Rust `build_launch_command(journal) -> (Command, Vec<String>)` (forwarding `runner_args` on native + runner spawns, logging warnings via `append_log` with `sessionId`, and round-tripping `target_platform` with all 3 existing Rust test literals updated).
- [ ] `@yumeshelf/library` exports all 10 new runner runtime symbols (`GameRunnerService`, `detectInstalledRunners`, `resolveGameLaunch`, `determineRunnerMode`, `ensurePosixExecutablePermissions`, `isLinuxExecutable`, `normalizeGlobalRunnerSettings`, `normalizeGameRunnerConfig`, `DEFAULT_GLOBAL_RUNNER_SETTINGS`, `MAX_CUSTOM_RUNNERS`) via explicit named exports (`0` `export *`, `0` `fsSync`, `0` `console.*`, `0` `any`), translates clamped 2-arg `(offset, length)` -> 4-arg `Buffer` reads in `adaptLibraryFsToEngineFs` and fixes clamped 2-arg numeric `handle.read(offset, length)` in `wrapNativeFileHandle` (verified with real-FS 32-byte Mach-O detection via `createNodeLibraryFileSystem()` and `exports-smoke.test.ts` `read(0, 8)`/`read(4, 4)`/`read(-1, 4)`/`read(Number.NaN, 4)` tests), propagates `AbortSignal` cancellation cleanly across `adaptLibraryFsToEngineFs`, `MachOInspector.fromPath`, and `ensurePosixExecutablePermissions` (verified with mid-probe cancellation tests asserting `AbortError`, zero Wine fallback, and zero `warn` entries), enforces hardened env/arg/path/`DetectedRunner` ingress normalization (including `isStrictPlainObject`, `isLogSafeEnvKey`-gated `envKey` diagnostic context omitting `envKey` on `=` or control chars with zero leaked `SUPER_SECRET_KEY_VALUE`/`FOO=BAR`/control bytes or `customEnv` values, duplicate-`id` deduplication, and `MAX_CUSTOM_RUNNERS = 64` cap), verifies `createNodeLibraryFileSystem` `access(filePath, mode)` forwarding in both `node.ts:111` and `node.ts:221` branches, keeps `packages/yume-library/src/runner/` strictly acyclic (zero imports from `../catalog/*` and zero imports from `../schema/types.js` in `runner/types.ts`), and keeps `dist/identity.js` / `dist/identity.cjs` zero-`node:*` with zero edits to `src/identity/`.
- [ ] `LibraryConfig.runnerSettings` persists cleanly under `CURRENT_SCHEMA_VERSION = 5` (fail-fast `isStrictPlainObject` `LibraryError('INVALID_ARGUMENT')` on non-plain-object updates including `Date`/`Map`/class instances, positive `Object.create(null)` acceptance, and destructured strict DTO-normalized COW-safe cloning in `cloneDatabaseForMutation`), `StoredGameRecord.runnerConfig` is typed as `GameRunnerConfig`, `async GameRunnerService.updateSettings` increments `this.settingsVersion += 1` and sets `this.hydrated = true` on a winning commit (verified by cold-service `updateSettings` -> `getDetectedRunners()`/`resolveLaunch()` test asserting `loadSettings` is not called and `'proton'` is preserved), immediately invalidates `cachedRunners` on `customRunners` changes without corrupting state when persistence fails, monotonic `settingsVersion` wins all three out-of-order races (concurrent `updateSettings`, `updateSettings` vs `syncSettings`, and in-flight `loadSettings` hydration vs `syncSettings`), and sync `syncSettings(next | undefined)` updates memory without triggering `persistence.saveSettings`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/playtime test && pnpm --filter @yumeshelf/playtime typecheck && pnpm --filter @yumeshelf/library test && pnpm --filter @yumeshelf/library typecheck && cargo test --manifest-path packages/yume-playtime/native/Cargo.toml`.

## Verification Command
```bash
pnpm --filter @yumeshelf/playtime test && pnpm --filter @yumeshelf/playtime typecheck && pnpm --filter @yumeshelf/library test && pnpm --filter @yumeshelf/library typecheck && cargo test --manifest-path packages/yume-playtime/native/Cargo.toml
```
