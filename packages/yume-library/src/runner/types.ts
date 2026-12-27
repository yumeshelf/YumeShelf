import * as path from 'node:path';
import type { IEnvironmentPaths } from '@yumeshelf/engine';
import { isSafeRecordKey } from '../identity/index.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem } from '../vfs.js';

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

export const MAX_CUSTOM_RUNNERS = 64;

export const DEFAULT_GLOBAL_RUNNER_SETTINGS: GlobalRunnerSettings = Object.freeze({
  defaultLinuxNativeMode: 'native',
  defaultWindowsExeMode: 'wine',
  defaultWinePrefix: '',
  customRunners: Object.freeze([]) as unknown as DetectedRunner[],
});

const VALID_RUNNER_MODES: ReadonlySet<RunnerMode> = new Set<RunnerMode>([
  'native',
  'wine',
  'proton',
  'umu',
  'custom',
  'auto',
]);

const BLOCKED_INJECTION_ENV_KEYS: ReadonlySet<string> = new Set<string>([
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
]);

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const UNSAFE_VALUE_CHAR_RE = /[\0\r\n]/;

/**
 * Package-internal strict plain-object check (`Object.prototype` or `null` prototype).
 * If a third subsystem outside `runner/` and `config-manager.ts` later requires strict
 * prototype validation, elevate this helper to a shared guard module.
 */
export function isStrictPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidRunnerMode(value: unknown): value is RunnerMode {
  return typeof value === 'string' && VALID_RUNNER_MODES.has(value as RunnerMode);
}

function isLogSafeEnvKey(raw: string): boolean {
  return !raw.includes('=') && !CONTROL_CHAR_RE.test(raw);
}

export function isSafeAbsoluteRunnerPath(value: unknown): value is string {
  if (typeof value !== 'string' || UNSAFE_VALUE_CHAR_RE.test(value)) {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (!(path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed))) {
    return false;
  }
  return !trimmed.split(/[\\/]+/).includes('..');
}

function sanitizeEnvRecord(
  raw: unknown,
  field: string,
  logger?: LibraryLogger
): Record<string, string> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isStrictPlainObject(raw)) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid runner env map', () => ({
      field,
      reason: 'expected-plain-object',
    }));
    return undefined;
  }

  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const trimmedKey = rawKey.trim();
    const buildCtx = (reason: string): Readonly<Record<string, unknown>> =>
      isLogSafeEnvKey(rawKey)
        ? { field, reason, envKey: rawKey }
        : { field, reason };

    if (!trimmedKey || !isSafeRecordKey(rawKey) || !isSafeRecordKey(trimmedKey)) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped unsafe runner env key', () =>
        buildCtx('unsafe-or-empty-env-key')
      );
      continue;
    }
    if (rawKey.includes('=') || CONTROL_CHAR_RE.test(rawKey)) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped malformed runner env key', () =>
        buildCtx('forbidden-char-in-env-key')
      );
      continue;
    }
    if (BLOCKED_INJECTION_ENV_KEYS.has(trimmedKey.toUpperCase())) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped blocked injection env key', () =>
        buildCtx('blocked-injection-env-key')
      );
      continue;
    }
    if (typeof rawVal !== 'string' || UNSAFE_VALUE_CHAR_RE.test(rawVal)) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid runner env value', () =>
        buildCtx('invalid-env-value')
      );
      continue;
    }
    out[rawKey] = rawVal;
  }
  return out;
}

function sanitizeArgsArray(
  raw: unknown,
  field: string,
  logger?: LibraryLogger
): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid runner args list', () => ({
      field,
      reason: 'expected-array',
    }));
    return undefined;
  }

  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && !UNSAFE_VALUE_CHAR_RE.test(item)) {
      out.push(item);
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid runner argument', () => ({
        field,
        reason: 'invalid-arg-value',
      }));
    }
  }
  return out;
}

function normalizeDetectedRunner(
  raw: unknown,
  logger?: LibraryLogger
): DetectedRunner | null {
  if (!isStrictPlainObject(raw)) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped malformed custom runner entry', () => ({
      field: 'customRunners',
      reason: 'expected-plain-object',
    }));
    return null;
  }

  const rawId = raw.id;
  if (
    typeof rawId !== 'string' ||
    !rawId.trim() ||
    !isSafeRecordKey(rawId) ||
    !isSafeRecordKey(rawId.trim()) ||
    UNSAFE_VALUE_CHAR_RE.test(rawId)
  ) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped custom runner with invalid id', () => ({
      field: 'customRunners.id',
      reason: 'invalid-runner-id',
    }));
    return null;
  }

  const rawName = raw.name;
  if (
    typeof rawName !== 'string' ||
    !rawName.trim() ||
    UNSAFE_VALUE_CHAR_RE.test(rawName)
  ) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped custom runner with invalid name', () => ({
      field: 'customRunners.name',
      reason: 'invalid-runner-name',
    }));
    return null;
  }

  if (!isValidRunnerMode(raw.mode)) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped custom runner with invalid mode', () => ({
      field: 'customRunners.mode',
      reason: 'invalid-runner-mode',
    }));
    return null;
  }

  if (!isSafeAbsoluteRunnerPath(raw.path)) {
    safeLog(logger, 'warn', '[GAME-RUNNER] Dropped custom runner with invalid path', () => ({
      field: 'customRunners.path',
      reason: 'invalid-absolute-path',
    }));
    return null;
  }

  const parsed: DetectedRunner = {
    id: rawId.trim(),
    name: rawName.trim(),
    mode: raw.mode,
    path: raw.path.trim(),
  };

  if (raw.version !== undefined) {
    if (
      typeof raw.version === 'string' &&
      raw.version.trim().length > 0 &&
      !UNSAFE_VALUE_CHAR_RE.test(raw.version)
    ) {
      parsed.version = raw.version.trim();
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid custom runner version', () => ({
        field: 'customRunners.version',
        reason: 'invalid-runner-version',
      }));
    }
  }

  if (raw.isDefault !== undefined) {
    if (typeof raw.isDefault === 'boolean') {
      parsed.isDefault = raw.isDefault;
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Dropped invalid custom runner isDefault flag', () => ({
        field: 'customRunners.isDefault',
        reason: 'expected-boolean',
      }));
    }
  }

  return parsed;
}

export function normalizeGlobalRunnerSettings(
  raw: unknown,
  logger?: LibraryLogger
): GlobalRunnerSettings {
  if (!isStrictPlainObject(raw)) {
    if (raw !== undefined) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored non-plain global runner settings', () => ({
        field: 'runnerSettings',
        reason: 'expected-plain-object',
      }));
    }
    return {
      defaultLinuxNativeMode: DEFAULT_GLOBAL_RUNNER_SETTINGS.defaultLinuxNativeMode,
      defaultWindowsExeMode: DEFAULT_GLOBAL_RUNNER_SETTINGS.defaultWindowsExeMode,
      defaultWinePrefix: DEFAULT_GLOBAL_RUNNER_SETTINGS.defaultWinePrefix,
      customRunners: [],
    };
  }

  let defaultLinuxNativeMode: RunnerMode = DEFAULT_GLOBAL_RUNNER_SETTINGS.defaultLinuxNativeMode;
  if (raw.defaultLinuxNativeMode !== undefined) {
    if (isValidRunnerMode(raw.defaultLinuxNativeMode)) {
      defaultLinuxNativeMode = raw.defaultLinuxNativeMode;
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid defaultLinuxNativeMode', () => ({
        field: 'defaultLinuxNativeMode',
        reason: 'invalid-runner-mode',
      }));
    }
  }

  let defaultWindowsExeMode: RunnerMode = DEFAULT_GLOBAL_RUNNER_SETTINGS.defaultWindowsExeMode;
  if (raw.defaultWindowsExeMode !== undefined) {
    if (isValidRunnerMode(raw.defaultWindowsExeMode)) {
      defaultWindowsExeMode = raw.defaultWindowsExeMode;
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid defaultWindowsExeMode', () => ({
        field: 'defaultWindowsExeMode',
        reason: 'invalid-runner-mode',
      }));
    }
  }

  let defaultWinePrefix = '';
  if (raw.defaultWinePrefix !== undefined && raw.defaultWinePrefix !== '') {
    if (isSafeAbsoluteRunnerPath(raw.defaultWinePrefix)) {
      defaultWinePrefix = raw.defaultWinePrefix.trim();
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid defaultWinePrefix path', () => ({
        field: 'defaultWinePrefix',
        reason: 'invalid-absolute-path',
      }));
    }
  }

  const customRunners: DetectedRunner[] = [];
  if (raw.customRunners !== undefined) {
    if (!Array.isArray(raw.customRunners)) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored non-array customRunners', () => ({
        field: 'customRunners',
        reason: 'expected-array',
      }));
    } else {
      const seenIds = new Set<string>();
      for (const entry of raw.customRunners) {
        if (customRunners.length >= MAX_CUSTOM_RUNNERS) {
          safeLog(logger, 'warn', '[GAME-RUNNER] Truncated customRunners exceeding maximum limit', () => ({
            field: 'customRunners',
            reason: 'max-custom-runners-exceeded',
          }));
          break;
        }
        const normalized = normalizeDetectedRunner(entry, logger);
        if (!normalized) {
          continue;
        }
        if (seenIds.has(normalized.id)) {
          safeLog(logger, 'warn', '[GAME-RUNNER] Dropped duplicate custom runner id', () => ({
            field: 'customRunners.id',
            reason: 'duplicate-runner-id',
          }));
          continue;
        }
        seenIds.add(normalized.id);
        customRunners.push(normalized);
      }
    }
  }

  return {
    defaultLinuxNativeMode,
    defaultWindowsExeMode,
    defaultWinePrefix,
    customRunners,
  };
}

export function normalizeGameRunnerConfig(
  raw: unknown,
  logger?: LibraryLogger
): GameRunnerConfig {
  if (!isStrictPlainObject(raw)) {
    if (raw !== undefined) {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored non-plain game runner config', () => ({
        field: 'runnerConfig',
        reason: 'expected-plain-object',
      }));
    }
    return {};
  }

  const out: GameRunnerConfig = {};

  if (raw.mode !== undefined) {
    if (isValidRunnerMode(raw.mode)) {
      out.mode = raw.mode;
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid runnerConfig.mode', () => ({
        field: 'mode',
        reason: 'invalid-runner-mode',
      }));
    }
  }

  if (raw.customRunnerPath !== undefined && raw.customRunnerPath !== '') {
    if (isSafeAbsoluteRunnerPath(raw.customRunnerPath)) {
      out.customRunnerPath = raw.customRunnerPath.trim();
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid runnerConfig.customRunnerPath', () => ({
        field: 'customRunnerPath',
        reason: 'invalid-absolute-path',
      }));
    }
  }

  const customArgs = sanitizeArgsArray(raw.customArgs, 'customArgs', logger);
  if (customArgs !== undefined) {
    out.customArgs = customArgs;
  }

  const customEnv = sanitizeEnvRecord(raw.customEnv, 'customEnv', logger);
  if (customEnv !== undefined) {
    out.customEnv = customEnv;
  }

  if (raw.winePrefixPath !== undefined && raw.winePrefixPath !== '') {
    if (isSafeAbsoluteRunnerPath(raw.winePrefixPath)) {
      out.winePrefixPath = raw.winePrefixPath.trim();
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid runnerConfig.winePrefixPath', () => ({
        field: 'winePrefixPath',
        reason: 'invalid-absolute-path',
      }));
    }
  }

  if (raw.protonPath !== undefined && raw.protonPath !== '') {
    if (isSafeAbsoluteRunnerPath(raw.protonPath)) {
      out.protonPath = raw.protonPath.trim();
    } else {
      safeLog(logger, 'warn', '[GAME-RUNNER] Ignored invalid runnerConfig.protonPath', () => ({
        field: 'protonPath',
        reason: 'invalid-absolute-path',
      }));
    }
  }

  return out;
}
