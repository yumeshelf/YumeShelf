import {
  normalizeSaveEditorTranslationConfig,
  redactErrorCause,
  redactSecrets,
} from '@yumeshelf/translator';
import type { CategoryState } from '../categories/tree-utils.js';
import { LibraryError } from '../errors.js';
import {
  isPlainObject,
  isSafeRecordKey,
  isSubsumedBy,
  normalizePathForPlatform,
  resolvePlatform,
  tokenizePathSegments,
  type PlatformInput,
} from '../identity/index.js';
import { isSensitiveLogKey, safeLog, type LibraryLogger } from '../logger.js';
import { isStrictPlainObject, normalizeGlobalRunnerSettings } from '../runner/types.js';
import { canonicalizeStoredGames } from '../schema/migrations.js';
import type {
  AppUpdatesMode,
  ArchivedGameRecord,
  CategoryStatePort,
  HiddenGameRecord,
  LanguagePackUpdatesMode,
  LibraryConfig,
  LibraryDatabase,
  StoredGameRecord,
} from '../schema/types.js';
import type { ILibraryFileSystem } from '../vfs.js';

export const DEFAULT_LIBRARY_MAX_DEPTH = 5;
export const MIN_LIBRARY_MAX_DEPTH = 0;
export const MAX_LIBRARY_MAX_DEPTH = 12;

const MAX_PREFERRED_LOCALE_LENGTH = 35;
const SAFE_LOCALE_SEGMENT_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const ILLEGAL_PATH_CHAR_RE = /\0|\r|\n/;
const ROOT_PATH_RE = /^[A-Za-z]:\/?$/;
const ALIAS_CONTROL_CHAR_RE = /[\r\n\t\x00-\x1f]/g;
const MAX_FOLDER_ALIAS_LENGTH = 255;

const PERMISSIBLE_CONFIG_KEYS = new Set<string>([
  'libraryPaths',
  'folderAliases',
  'telemetryEnabled',
  'titleDisplayMode',
  'displayProductCodes',
  'autoAllowLargeSaves',
  'preferredLocale',
  'maxDepth',
  'autoLaunch',
  'minimizeToTray',
  'exposeBetaOptions',
  'saveEditorTranslation',
  'addonCleanOnExitMode',
  'addonMarketplaceAutoFilterByEngine',
  'addonShowIncompatibleByDefault',
  'appUpdatesMode',
  'languagePackUpdatesMode',
  'runnerSettings',
]);

const ALLOWED_UPDATE_MODES = new Set<string>(['automatic', 'notify', 'off']);

function normalizeUpdateMode<T extends AppUpdatesMode | LanguagePackUpdatesMode>(
  value: unknown,
  fallback: T
): T {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  return (ALLOWED_UPDATE_MODES.has(normalized) ? normalized : fallback) as T;
}

export interface FolderPickerOptions {
  readonly properties?: readonly string[];
  readonly defaultPath?: string;
  readonly title?: string;
}

export type FolderPickerPort = (
  options?: FolderPickerOptions
) => Promise<readonly string[] | undefined>;

export interface LibraryConfigManagerContext {
  readonly categoryState?: CategoryStatePort | null;
  readonly defaultGamesDir?: string;
  readonly fs?: ILibraryFileSystem | null;
  readonly folderPicker?: FolderPickerPort | null;
  readonly targetPlatform?: PlatformInput;
  readonly logger?: LibraryLogger;
  readonly loadDB: () => Promise<LibraryDatabase>;
  readonly saveDB: (db: LibraryDatabase) => Promise<void>;
  readonly persistDbDirectly?: (db: LibraryDatabase) => Promise<void>;
  readonly isDegraded?: () => boolean;
  readonly queue?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export interface ResolveLibraryConfigOptions {
  readonly forceWelcomeSetup?: boolean;
}

export interface SetFolderAliasResult {
  readonly ok: boolean;
  readonly config?: LibraryConfig;
  readonly error?: string;
}

export function clampLibraryMaxDepth(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LIBRARY_MAX_DEPTH;
  return Math.min(MAX_LIBRARY_MAX_DEPTH, Math.max(MIN_LIBRARY_MAX_DEPTH, parsed));
}

function isSafeAliasKey(key: string): boolean {
  return isSafeRecordKey(key) && isSafeRecordKey(key.trim().toLowerCase());
}

function sanitizeFolderAliasValue(rawAlias: unknown): string {
  if (typeof rawAlias !== 'string') return '';
  return rawAlias.replace(ALIAS_CONTROL_CHAR_RE, '').trim().slice(0, MAX_FOLDER_ALIAS_LENGTH).trim();
}

function isInvalidPathString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && ILLEGAL_PATH_CHAR_RE.test(value);
}

function isFilesystemRootPath(canonicalPath: string): boolean {
  return canonicalPath === '/' || ROOT_PATH_RE.test(canonicalPath);
}

export function normalizeLibraryConfigShape(
  config: unknown,
  targetPlatform?: PlatformInput,
  logger?: LibraryLogger
): LibraryConfig {
  const base = isPlainObject(config) ? config : {};
  const rawPaths =
    base.libraryPaths !== undefined
      ? base.libraryPaths
      : base.libraryPath
        ? [base.libraryPath]
        : [];
  const incomingPaths = Array.isArray(rawPaths) ? rawPaths : [];

  const libraryPaths: string[] = [];
  const seen = new Set<string>();

  for (const p of incomingPaths) {
    if (typeof p !== 'string' || p.trim() === '') {
      continue;
    }
    if (ILLEGAL_PATH_CHAR_RE.test(p)) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][CONFIG_PATH_INJECTION] Omitted invalid library path containing illegal characters:',
        () => ({ path: p })
      );
      continue;
    }
    const canonicalPath = normalizePathForPlatform(p, targetPlatform);
    if (!canonicalPath) {
      continue;
    }
    if (isFilesystemRootPath(canonicalPath)) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][CONFIG] Blocked configuration of filesystem root as library path:',
        () => ({ targetPath: p })
      );
      continue;
    }
    if (!seen.has(canonicalPath)) {
      seen.add(canonicalPath);
      libraryPaths.push(p.trim().replace(/[\\/]+$/, ''));
    }
  }

  const folderAliases: Record<string, string> = {};
  if (isPlainObject(base.folderAliases)) {
    for (const key of Object.keys(base.folderAliases)) {
      if (typeof key !== 'string' || !key.trim()) {
        continue;
      }
      if (!isSafeAliasKey(key)) {
        continue;
      }
      if (ILLEGAL_PATH_CHAR_RE.test(key)) {
        continue;
      }
      const canonicalKey = normalizePathForPlatform(key, targetPlatform);
      if (!canonicalKey || !isSafeAliasKey(canonicalKey)) {
        continue;
      }
      const sanitizedVal = sanitizeFolderAliasValue(base.folderAliases[key]);
      if (!sanitizedVal) {
        continue;
      }
      folderAliases[canonicalKey] = sanitizedVal;
    }
  }

  const rawLocale = typeof base.preferredLocale === 'string' ? base.preferredLocale.trim() : '';
  let preferredLocale: string | undefined;
  if (rawLocale.length > 0) {
    if (rawLocale.length <= MAX_PREFERRED_LOCALE_LENGTH && SAFE_LOCALE_SEGMENT_RE.test(rawLocale)) {
      preferredLocale = rawLocale;
    } else {
      safeLog(logger, 'debug', 'invalid_preferred_locale', () => ({
        reason: rawLocale.length > MAX_PREFERRED_LOCALE_LENGTH ? 'exceeds-max-length' : 'rejected-locale-segment',
      }));
    }
  }

  const runnerSettings =
    base.runnerSettings !== undefined
      ? normalizeGlobalRunnerSettings(base.runnerSettings, logger)
      : undefined;

  return {
    libraryPaths,
    libraryPath: libraryPaths[0] || '',
    folderAliases,
    maxDepth: clampLibraryMaxDepth(base.maxDepth),
    autoLaunch:
      base.autoLaunch === 'minimized'
        ? 'minimized'
        : base.autoLaunch === 'on' || base.autoLaunch === 'true' || base.autoLaunch === true,
    minimizeToTray: typeof base.minimizeToTray === 'boolean' ? base.minimizeToTray : false,
    telemetryEnabled: typeof base.telemetryEnabled === 'boolean' ? base.telemetryEnabled : undefined,
    exposeBetaOptions: typeof base.exposeBetaOptions === 'boolean' ? base.exposeBetaOptions : false,
    titleDisplayMode: base.titleDisplayMode === 'legacy_folder' ? 'legacy_folder' : 'metadata',
    displayProductCodes:
      typeof base.displayProductCodes === 'boolean' ? base.displayProductCodes : false,
    autoAllowLargeSaves:
      typeof base.autoAllowLargeSaves === 'boolean' ? base.autoAllowLargeSaves : false,
    preferredLocale,
    saveEditorTranslation: normalizeSaveEditorTranslationConfig(
      base.saveEditorTranslation as Parameters<typeof normalizeSaveEditorTranslationConfig>[0]
    ),
    addonCleanOnExitMode:
      base.addonCleanOnExitMode === 'always' || base.addonCleanOnExitMode === 'never'
        ? base.addonCleanOnExitMode
        : 'default',
    addonMarketplaceAutoFilterByEngine:
      typeof base.addonMarketplaceAutoFilterByEngine === 'boolean'
        ? base.addonMarketplaceAutoFilterByEngine
        : false,
    addonShowIncompatibleByDefault:
      typeof base.addonShowIncompatibleByDefault === 'boolean'
        ? base.addonShowIncompatibleByDefault
        : false,
    appUpdatesMode: normalizeUpdateMode<AppUpdatesMode>(base.appUpdatesMode, 'notify'),
    languagePackUpdatesMode: normalizeUpdateMode<LanguagePackUpdatesMode>(
      base.languagePackUpdatesMode,
      'automatic'
    ),
    ...(runnerSettings !== undefined ? { runnerSettings } : {}),
  };
}

function deepValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepValuesEqual(objA[key], objB[key])) return false;
  }
  return true;
}

function areLibraryConfigsEqual(a: LibraryConfig, b: LibraryConfig): boolean {
  return deepValuesEqual(a, b);
}

function collectSensitiveValuesForLog(
  value: unknown,
  out: string[],
  seen: WeakSet<object> = new WeakSet<object>()
): void {
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectSensitiveValuesForLog(item, out, seen);
    }
    return;
  }

  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (!isSafeRecordKey(key)) continue;
    const prop = value[key];
    if (isSensitiveLogKey(key) && typeof prop === 'string' && prop.trim().length > 0) {
      out.push(prop);
    } else if (prop !== null && typeof prop === 'object') {
      collectSensitiveValuesForLog(prop, out, seen);
    }
  }
}

function sanitizeConfigUpdatesForLog(
  value: unknown,
  seen: WeakSet<object> = new WeakSet<object>()
): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => sanitizeConfigUpdatesForLog(item, seen));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (!isSafeRecordKey(key)) continue;
    if (isSensitiveLogKey(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    out[key] = sanitizeConfigUpdatesForLog(value[key], seen);
  }
  return out;
}

function cloneRecordMap<T extends object>(
  source: Readonly<Record<string, T>> | undefined
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isPlainObject(source)) return out;
  for (const key of Object.keys(source)) {
    if (!isSafeRecordKey(key)) continue;
    const val = source[key];
    if (isPlainObject(val)) {
      out[key] = { ...val } as T;
    }
  }
  return out;
}

function cloneDatabaseForMutation(db: LibraryDatabase): LibraryDatabase {
  let nextConfig: LibraryConfig;
  if (db.config) {
    const { runnerSettings: rawRunnerSettings, ...restConfig } = db.config;
    nextConfig = {
      ...restConfig,
      libraryPaths: Array.isArray(db.config.libraryPaths) ? [...db.config.libraryPaths] : [],
      folderAliases: isPlainObject(db.config.folderAliases)
        ? { ...db.config.folderAliases }
        : {},
      ...(isStrictPlainObject(rawRunnerSettings)
        ? { runnerSettings: normalizeGlobalRunnerSettings(rawRunnerSettings) }
        : {}),
    };
  } else {
    nextConfig = normalizeLibraryConfigShape({});
  }
  const cloned: LibraryDatabase = {
    ...db,
    config: nextConfig,
    games: cloneRecordMap<StoredGameRecord>(db.games),
    archivedGames: cloneRecordMap<ArchivedGameRecord>(db.archivedGames),
    committedSessionIds: Array.isArray(db.committedSessionIds) ? [...db.committedSessionIds] : [],
  };
  if (db.hiddenGames !== undefined) {
    cloned.hiddenGames = cloneRecordMap<HiddenGameRecord>(db.hiddenGames);
  }
  if (Array.isArray(db.unhiddenGameKeys)) {
    cloned.unhiddenGameKeys = [...db.unhiddenGameKeys];
  }
  if (Array.isArray(db.pendingMigratedAddons)) {
    cloned.pendingMigratedAddons = [...db.pendingMigratedAddons];
  }
  return cloned;
}

function cloneCategoryState(state: CategoryState | null | undefined): CategoryState | null {
  if (!state) return null;
  const assignments: Record<string, string[]> = {};
  if (isPlainObject(state.assignments)) {
    for (const key of Object.keys(state.assignments)) {
      if (!isSafeRecordKey(key)) continue;
      const list = state.assignments[key];
      if (Array.isArray(list)) {
        assignments[key] = [...list];
      }
    }
  }
  return {
    ...state,
    tree: Array.isArray(state.tree) ? JSON.parse(JSON.stringify(state.tree)) : [],
    assignments,
  };
}

async function pathExistsAsync(
  fs: ILibraryFileSystem | null | undefined,
  targetPath: string
): Promise<boolean> {
  if (!fs || typeof targetPath !== 'string' || !targetPath.trim()) return false;
  if (typeof fs.exists === 'function') {
    return Boolean(await fs.exists(targetPath));
  }
  if (typeof fs.access === 'function') {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function promptDirectoryPicker(
  context: LibraryConfigManagerContext,
  options: FolderPickerOptions = {}
): Promise<string | null> {
  if (typeof context.folderPicker !== 'function') {
    return null;
  }
  try {
    const result = await context.folderPicker(options);
    if (!Array.isArray(result) || result.length === 0) {
      return null;
    }
    const chosenPath = result[0];
    return typeof chosenPath === 'string' && chosenPath.length > 0 ? chosenPath : null;
  } catch (err) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][DIRECTORY_PICKER] Native directory open dialog failed:',
      () => ({ error: err })
    );
    return null;
  }
}

async function snapshotCategoryStateSafely(
  context: LibraryConfigManagerContext,
  action: string,
  targetPath: string
): Promise<CategoryState | null> {
  try {
    if (typeof context.categoryState?.loadCategoryState === 'function') {
      const rawCat = await context.categoryState.loadCategoryState();
      return cloneCategoryState(rawCat);
    }
  } catch (err) {
    safeLog(
      context.logger,
      'warn',
      '[LIBRARY_STATE][CONFIG_MUTATION] Failed to snapshot category state prior to path mutation:',
      () => ({ action, targetPath, error: err })
    );
  }
  return null;
}

async function rollbackCategoryStateSafely(
  context: LibraryConfigManagerContext,
  catStateSnapshot: CategoryState | null,
  action: string,
  targetPath: string,
  primaryErr: unknown
): Promise<void> {
  try {
    if (catStateSnapshot && typeof context.categoryState?.saveCategoryState === 'function') {
      await context.categoryState.saveCategoryState(catStateSnapshot);
    }
  } catch (rollbackErr) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][CONFIG_MUTATION] Secondary category rollback failed:',
      () => ({
        action,
        targetPath,
        rollbackError: rollbackErr,
        originalError: primaryErr,
      })
    );
  }
}

function validateAndSanitizeChosenPath(
  chosenPath: string,
  targetPlatform: PlatformInput | undefined,
  logger: LibraryLogger | undefined
): { canonicalPath: string; sanitizedPath: string } {
  if (typeof chosenPath !== 'string' || !chosenPath.trim() || ILLEGAL_PATH_CHAR_RE.test(chosenPath)) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][CONFIG_PATH_INJECTION] Blocked invalid path containing illegal characters:',
      () => ({ path: chosenPath })
    );
    throw new LibraryError('INVALID_ARGUMENT', 'Invalid library path: path contains illegal characters');
  }
  const canonicalPath = normalizePathForPlatform(chosenPath.trim(), targetPlatform);
  if (!canonicalPath || isFilesystemRootPath(canonicalPath)) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][CONFIG] Blocked configuration of filesystem root as library path:',
      () => ({ targetPath: chosenPath })
    );
    throw new LibraryError(
      'INVALID_ARGUMENT',
      'Blocked configuration of filesystem root as library path'
    );
  }
  return {
    canonicalPath,
    sanitizedPath: chosenPath.trim().replace(/[\\/]+$/, ''),
  };
}

export function rewritePathPrefix(
  targetPath: string,
  oldRoot: string,
  newRoot: string,
  targetPlatform?: PlatformInput
): string {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    return targetPath;
  }
  if (!isSubsumedBy(targetPath, oldRoot, targetPlatform)) {
    return targetPath;
  }

  const platform = resolvePlatform(targetPlatform);
  const oldNorm = normalizePathForPlatform(oldRoot, targetPlatform);
  const targetNorm = normalizePathForPlatform(targetPath, targetPlatform);
  if (!oldNorm || !targetNorm) {
    return targetPath;
  }

  const oldSegCount = tokenizePathSegments(oldNorm, platform).length;
  const targetSegments = tokenizePathSegments(targetPath, platform);
  const relativeSegments = targetSegments.slice(oldSegCount);

  const sep = platform === 'win32' && newRoot.includes('\\') ? '\\' : '/';
  const trimmedNewRoot = newRoot.trim();
  const isRoot = /^[A-Za-z]:[\\/]*$/.test(trimmedNewRoot) || /^[\\/]+$/.test(trimmedNewRoot);
  const base = isRoot
    ? /^[A-Za-z]:$/.test(trimmedNewRoot)
      ? `${trimmedNewRoot}${sep}`
      : trimmedNewRoot
    : trimmedNewRoot.replace(/[\\/]+$/, '');

  if (relativeSegments.length === 0) {
    return base;
  }
  return isRoot ? `${base}${relativeSegments.join(sep)}` : `${base}${sep}${relativeSegments.join(sep)}`;
}

export async function resolveLibraryConfig(
  context: LibraryConfigManagerContext,
  targetPlatform?: PlatformInput,
  options?: ResolveLibraryConfigOptions
): Promise<LibraryConfig | null> {
  if (options?.forceWelcomeSetup === true) {
    return null;
  }

  const { defaultGamesDir, fs, loadDB, saveDB, logger } = context;
  const db = await loadDB();
  const config = normalizeLibraryConfigShape(db.config, targetPlatform, logger);

  if (config.libraryPaths.length === 0) {
    if (
      typeof defaultGamesDir === 'string' &&
      defaultGamesDir.trim().length > 0 &&
      !ILLEGAL_PATH_CHAR_RE.test(defaultGamesDir)
    ) {
      const canonicalDefault = normalizePathForPlatform(defaultGamesDir.trim(), targetPlatform);
      if (
        canonicalDefault &&
        !isFilesystemRootPath(canonicalDefault) &&
        (await pathExistsAsync(fs, defaultGamesDir))
      ) {
        config.libraryPaths = [defaultGamesDir];
        config.libraryPath = defaultGamesDir;
      }
    }
  }

  const hasGames = isPlainObject(db.games);
  const existingConfig = db.config
    ? normalizeLibraryConfigShape(db.config, targetPlatform, logger)
    : null;
  const configChanged = !existingConfig || !areLibraryConfigsEqual(existingConfig, config);

  if (configChanged && !context.isDegraded?.() && hasGames) {
    const workingDb: LibraryDatabase = { ...db, config };
    await saveDB(workingDb);
  }
  return config;
}

export async function setupLibrary(
  context: LibraryConfigManagerContext,
  type: 'default' | 'custom',
  targetPlatform?: PlatformInput
): Promise<LibraryConfig | null> {
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const { defaultGamesDir, fs, loadDB, persistDbDirectly, saveDB, queue, logger } = context;
  const saveFn = persistDbDirectly || saveDB;

  await loadDB();
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  let nextLibraryPath = '';

  if (type === 'default') {
    const { sanitizedPath } = validateAndSanitizeChosenPath(
      defaultGamesDir ?? '',
      targetPlatform,
      logger
    );
    if (fs && !(await pathExistsAsync(fs, sanitizedPath))) {
      await fs.mkdir?.(sanitizedPath, { recursive: true });
    }
    nextLibraryPath = sanitizedPath;
  } else {
    const chosenPath = await promptDirectoryPicker(context, { properties: ['openDirectory'] });
    if (!chosenPath) {
      return null;
    }
    const { sanitizedPath } = validateAndSanitizeChosenPath(chosenPath, targetPlatform, logger);
    nextLibraryPath = sanitizedPath;
  }

  const persistTask = async (): Promise<LibraryConfig> => {
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    const currentConfig = normalizeLibraryConfigShape(db.config, targetPlatform, logger);
    const nextConfig = normalizeLibraryConfigShape(
      {
        ...currentConfig,
        libraryPaths: [nextLibraryPath],
        folderAliases: currentConfig.folderAliases || {},
      },
      targetPlatform,
      logger
    );
    nextConfig.libraryPath = nextConfig.libraryPaths[0] || '';

    const workingDb = cloneDatabaseForMutation(db);
    workingDb.config = nextConfig;
    const catStateSnapshot = await snapshotCategoryStateSafely(
      context,
      'setupLibrary',
      nextLibraryPath
    );

    try {
      await canonicalizeStoredGames(
        workingDb,
        context.categoryState,
        nextConfig.libraryPaths,
        targetPlatform,
        {
          archiveOrphans: true,
          archiveReason: 'library-setup-replaced',
          logger,
        }
      );
      await saveFn(workingDb);
      return nextConfig;
    } catch (err) {
      await rollbackCategoryStateSafely(context, catStateSnapshot, 'setupLibrary', nextLibraryPath, err);
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE][CONFIG_MUTATION] Failed to persist library path mutation:',
        () => ({ action: 'setupLibrary', targetPath: nextLibraryPath, error: err })
      );
      throw err;
    }
  };

  return queue ? queue(persistTask) : persistTask();
}

export async function addLibraryPath(
  context: LibraryConfigManagerContext,
  targetPlatform?: PlatformInput
): Promise<LibraryConfig | null> {
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const { loadDB, persistDbDirectly, saveDB, queue, logger } = context;
  const saveFn = persistDbDirectly || saveDB;

  await loadDB();
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const chosenPath = await promptDirectoryPicker(context, { properties: ['openDirectory'] });
  if (!chosenPath) {
    return null;
  }

  const { canonicalPath, sanitizedPath } = validateAndSanitizeChosenPath(
    chosenPath,
    targetPlatform,
    logger
  );

  const persistTask = async (): Promise<LibraryConfig> => {
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    const config = normalizeLibraryConfigShape(db.config, targetPlatform, logger);

    if (config.libraryPaths.some((p) => normalizePathForPlatform(p, targetPlatform) === canonicalPath)) {
      return config;
    }

    const nextConfig: LibraryConfig = {
      ...config,
      libraryPaths: [...config.libraryPaths, sanitizedPath],
    };
    nextConfig.libraryPath = nextConfig.libraryPaths[0] || '';

    const workingDb = cloneDatabaseForMutation(db);
    workingDb.config = nextConfig;
    const catStateSnapshot = await snapshotCategoryStateSafely(
      context,
      'addLibraryPath',
      sanitizedPath
    );

    try {
      await canonicalizeStoredGames(
        workingDb,
        context.categoryState,
        nextConfig.libraryPaths,
        targetPlatform,
        { logger }
      );
      await saveFn(workingDb);
      return nextConfig;
    } catch (err) {
      await rollbackCategoryStateSafely(context, catStateSnapshot, 'addLibraryPath', sanitizedPath, err);
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE][CONFIG_MUTATION] Failed to persist library path mutation:',
        () => ({ action: 'addLibraryPath', targetPath: sanitizedPath, error: err })
      );
      throw err;
    }
  };

  return queue ? queue(persistTask) : persistTask();
}

export async function removeLibraryPath(
  context: LibraryConfigManagerContext,
  targetPath: string,
  targetPlatform?: PlatformInput
): Promise<LibraryConfig | null> {
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const { loadDB, persistDbDirectly, saveDB, queue, logger } = context;
  const saveFn = persistDbDirectly || saveDB;

  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][REMOVE_PATH] Invalid target path: expected non-empty string',
      () => ({ targetPath })
    );
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    return normalizeLibraryConfigShape(db.config, targetPlatform, logger);
  }

  const persistTask = async (): Promise<LibraryConfig> => {
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    const config = normalizeLibraryConfigShape(db.config, targetPlatform, logger);
    const targetCanonical = normalizePathForPlatform(targetPath, targetPlatform);
    const index = config.libraryPaths.findIndex(
      (p) => normalizePathForPlatform(p, targetPlatform) === targetCanonical
    );

    if (index === -1) {
      const isRootTarget = isFilesystemRootPath(targetCanonical);
      const rawPaths = Array.isArray(db.config?.libraryPaths)
        ? db.config.libraryPaths
        : db.config?.libraryPath
          ? [db.config.libraryPath]
          : [];
      const wasPresentInRaw = rawPaths.some(
        (p) => typeof p === 'string' && normalizePathForPlatform(p, targetPlatform) === targetCanonical
      );

      if (isRootTarget && wasPresentInRaw) {
        if (config.libraryPaths.length === 0) {
          safeLog(
            logger,
            'warn',
            '[LIBRARY_STATE][REMOVE_PATH] Cannot remove library path: path not found or minimum root count reached',
            () => ({ targetPath, configuredCount: 0 })
          );
          return config;
        }
        const nextConfig: LibraryConfig = {
          ...config,
          libraryPath: config.libraryPaths[0] || '',
          folderAliases: { ...(config.folderAliases || {}) },
        };
        const workingDb = cloneDatabaseForMutation(db);
        workingDb.config = nextConfig;
        const catStateSnapshot = await snapshotCategoryStateSafely(
          context,
          'removeLibraryPath',
          targetPath
        );

        try {
          await canonicalizeStoredGames(
            workingDb,
            context.categoryState,
            nextConfig.libraryPaths,
            targetPlatform,
            {
              archiveOrphans: true,
              archiveReason: 'library-path-removed',
              logger,
            }
          );
          await saveFn(workingDb);
          return nextConfig;
        } catch (err) {
          await rollbackCategoryStateSafely(
            context,
            catStateSnapshot,
            'removeLibraryPath',
            targetPath,
            err
          );
          safeLog(
            logger,
            'error',
            '[LIBRARY_STATE][CONFIG_MUTATION] Failed to persist library path mutation:',
            () => ({ action: 'removeLibraryPath', targetPath, error: err })
          );
          throw err;
        }
      }

      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][REMOVE_PATH] Cannot remove library path: path not found or minimum root count reached',
        () => ({ targetPath, configuredCount: config.libraryPaths.length })
      );
      return config;
    }

    if (config.libraryPaths.length <= 1) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][REMOVE_PATH] Cannot remove library path: path not found or minimum root count reached',
        () => ({ targetPath, configuredCount: config.libraryPaths.length })
      );
      return config;
    }

    const nextPaths = config.libraryPaths.filter((_, i) => i !== index);
    const nextConfig: LibraryConfig = {
      ...config,
      libraryPaths: nextPaths,
      libraryPath: nextPaths[0] || '',
      folderAliases: { ...(config.folderAliases || {}) },
    };
    const workingDb = cloneDatabaseForMutation(db);
    workingDb.config = nextConfig;
    const catStateSnapshot = await snapshotCategoryStateSafely(
      context,
      'removeLibraryPath',
      targetPath
    );

    try {
      await canonicalizeStoredGames(
        workingDb,
        context.categoryState,
        nextConfig.libraryPaths,
        targetPlatform,
        {
          archiveOrphans: true,
          archiveReason: 'library-path-removed',
          logger,
        }
      );
      await saveFn(workingDb);
      return nextConfig;
    } catch (err) {
      await rollbackCategoryStateSafely(
        context,
        catStateSnapshot,
        'removeLibraryPath',
        targetPath,
        err
      );
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE][CONFIG_MUTATION] Failed to persist library path mutation:',
        () => ({ action: 'removeLibraryPath', targetPath, error: err })
      );
      throw err;
    }
  };

  return queue ? queue(persistTask) : persistTask();
}

export async function changeLibraryPath(
  context: LibraryConfigManagerContext,
  oldPath: string,
  targetPlatform?: PlatformInput
): Promise<LibraryConfig | null> {
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const { loadDB, persistDbDirectly, saveDB, queue, logger } = context;
  const saveFn = persistDbDirectly || saveDB;

  if (typeof oldPath !== 'string' || !oldPath.trim()) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][CHANGE_PATH] Invalid oldPath: expected non-empty string',
      () => ({ oldPath })
    );
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    return normalizeLibraryConfigShape(db.config, targetPlatform, logger);
  }

  const initialDb = await loadDB();
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }
  const currentConfig = normalizeLibraryConfigShape(initialDb.config, targetPlatform, logger);
  const oldCanonical = normalizePathForPlatform(oldPath, targetPlatform);
  const oldIndex = currentConfig.libraryPaths.findIndex(
    (p) => normalizePathForPlatform(p, targetPlatform) === oldCanonical
  );
  if (oldIndex === -1) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][CHANGE_PATH] Target oldPath not found in configured library paths:',
      () => ({ oldPath })
    );
    return null;
  }

  const chosenPath = await promptDirectoryPicker(context, {
    properties: ['openDirectory'],
    defaultPath: oldPath,
  });
  if (!chosenPath) {
    return null;
  }

  const { canonicalPath, sanitizedPath } = validateAndSanitizeChosenPath(
    chosenPath,
    targetPlatform,
    logger
  );

  if (canonicalPath === oldCanonical) {
    return null;
  }

  const persistTask = async (): Promise<LibraryConfig | null> => {
    const db = await loadDB();
    if (context.isDegraded?.() === true) {
      throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
    }
    const config = normalizeLibraryConfigShape(db.config, targetPlatform, logger);
    const targetIndex = config.libraryPaths.findIndex(
      (p) => normalizePathForPlatform(p, targetPlatform) === oldCanonical
    );
    if (targetIndex === -1) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][CHANGE_PATH] Target oldPath no longer found in configured library paths during persist task:',
        () => ({ oldPath, configuredRoots: config.libraryPaths })
      );
      return null;
    }

    const workingDb = cloneDatabaseForMutation(db);
    const catStateSnapshot = await snapshotCategoryStateSafely(
      context,
      'changeLibraryPath',
      sanitizedPath
    );

    const isDuplicateOfExisting = config.libraryPaths.some(
      (p) =>
        normalizePathForPlatform(p, targetPlatform) === canonicalPath &&
        normalizePathForPlatform(p, targetPlatform) !== oldCanonical
    );

    let nextPaths: string[];
    let nextAliases: Record<string, string>;

    if (isDuplicateOfExisting) {
      if (config.libraryPaths.length <= 1) {
        throw new LibraryError('INVALID_STATE', 'Cannot prune path: minimum root count reached');
      }
      nextPaths = config.libraryPaths.filter((_, i) => i !== targetIndex);
      nextAliases = { ...(config.folderAliases || {}) };
    } else {
      nextPaths = [...config.libraryPaths];
      nextPaths[targetIndex] = sanitizedPath;
      nextAliases = {};
      for (const [aliasKey, aliasVal] of Object.entries(config.folderAliases || {})) {
        const canonicalAliasKey = normalizePathForPlatform(aliasKey, targetPlatform);
        if (isSubsumedBy(canonicalAliasKey, oldCanonical, targetPlatform)) {
          let newKey = canonicalPath;
          if (canonicalAliasKey !== oldCanonical) {
            const subpath = canonicalAliasKey.slice(
              oldCanonical.endsWith('/') ? oldCanonical.length : oldCanonical.length + 1
            );
            newKey = subpath
              ? canonicalPath.endsWith('/')
                ? `${canonicalPath}${subpath}`
                : `${canonicalPath}/${subpath}`
              : canonicalPath;
          }
          const canonicalNewKey = normalizePathForPlatform(newKey, targetPlatform);
          if (canonicalNewKey && isSafeAliasKey(canonicalNewKey)) {
            nextAliases[canonicalNewKey] = aliasVal;
          }
        } else if (canonicalAliasKey && isSafeAliasKey(canonicalAliasKey)) {
          nextAliases[canonicalAliasKey] = aliasVal;
        }
      }
    }

    const nextConfig: LibraryConfig = {
      ...config,
      libraryPaths: nextPaths,
      libraryPath: nextPaths[0] || '',
      folderAliases: nextAliases,
    };
    workingDb.config = nextConfig;

    if (!isDuplicateOfExisting) {
      const buckets: Array<Record<string, StoredGameRecord> | undefined> = [
        workingDb.games,
        workingDb.archivedGames,
        workingDb.hiddenGames,
      ];
      for (const bucket of buckets) {
        if (!isPlainObject(bucket)) {
          continue;
        }
        for (const [recordKey, record] of Object.entries(bucket)) {
          if (!isSafeRecordKey(recordKey) || !isPlainObject(record)) {
            continue;
          }
          const typedRecord = record as StoredGameRecord;
          if (
            typeof typedRecord.folderPath === 'string' &&
            isSubsumedBy(typedRecord.folderPath, oldCanonical, targetPlatform)
          ) {
            typedRecord.folderPath = rewritePathPrefix(
              typedRecord.folderPath,
              oldPath,
              sanitizedPath,
              targetPlatform
            );
            if (typeof typedRecord.exePath === 'string' && typedRecord.exePath.trim()) {
              typedRecord.exePath = rewritePathPrefix(
                typedRecord.exePath,
                oldPath,
                sanitizedPath,
                targetPlatform
              );
            }
            if (typeof typedRecord.engineExePath === 'string' && typedRecord.engineExePath.trim()) {
              typedRecord.engineExePath = rewritePathPrefix(
                typedRecord.engineExePath,
                oldPath,
                sanitizedPath,
                targetPlatform
              );
            }
          }
        }
      }
    }

    try {
      await canonicalizeStoredGames(
        workingDb,
        context.categoryState,
        nextConfig.libraryPaths,
        targetPlatform,
        isDuplicateOfExisting
          ? { archiveOrphans: true, archiveReason: 'library-path-changed', logger }
          : { logger }
      );
      await saveFn(workingDb);
      return nextConfig;
    } catch (err) {
      await rollbackCategoryStateSafely(
        context,
        catStateSnapshot,
        'changeLibraryPath',
        sanitizedPath,
        err
      );
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE][CONFIG_MUTATION] Failed to persist library path mutation:',
        () => ({ action: 'changeLibraryPath', targetPath: sanitizedPath, error: err })
      );
      throw err;
    }
  };

  return queue ? queue(persistTask) : persistTask();
}

export async function updateLibraryConfig(
  context: LibraryConfigManagerContext,
  updates: Partial<LibraryConfig> = {},
  targetPlatform?: PlatformInput
): Promise<LibraryConfig> {
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const { loadDB, persistDbDirectly, saveDB, logger } = context;
  const saveFn = persistDbDirectly || saveDB;

  // Non-mutating removal of legacy singular libraryPath to prevent directory injection
  const { libraryPath: _ignoredLibraryPath, ...safeUpdates } = updates as Partial<LibraryConfig> & {
    libraryPath?: unknown;
  };

  if (safeUpdates.libraryPaths !== undefined) {
    if (
      !Array.isArray(safeUpdates.libraryPaths) ||
      safeUpdates.libraryPaths.length === 0 ||
      safeUpdates.libraryPaths.some((p) => typeof p !== 'string' || !p.trim())
    ) {
      throw new LibraryError(
        'INVALID_ARGUMENT',
        'Invalid libraryPaths: expected non-empty array of non-empty path strings'
      );
    }
    for (const item of safeUpdates.libraryPaths) {
      if (isInvalidPathString(item)) {
        safeLog(
          logger,
          'warn',
          '[SECURITY][CONFIG_PATH_INJECTION] Blocked invalid path containing illegal characters or invalid type in updateLibraryConfig:',
          () => ({ path: item })
        );
        throw new LibraryError(
          'INVALID_ARGUMENT',
          'Invalid libraryPaths: path contains illegal characters'
        );
      }
    }
  }

  if (safeUpdates.folderAliases !== undefined && !isPlainObject(safeUpdates.folderAliases)) {
    throw new LibraryError('INVALID_ARGUMENT', 'Invalid folderAliases: expected plain object');
  }

  if (safeUpdates.runnerSettings !== undefined && !isStrictPlainObject(safeUpdates.runnerSettings)) {
    throw new LibraryError('INVALID_ARGUMENT', 'Invalid runnerSettings: expected plain object');
  }

  const db = await loadDB();
  if (context.isDegraded?.() === true) {
    throw new LibraryError('STORAGE_DEGRADED', 'Database is in degraded state');
  }

  const currentConfig = normalizeLibraryConfigShape(db.config, targetPlatform, logger);

  if (safeUpdates.libraryPaths !== undefined) {
    const currentCanonical = Array.from(
      new Set(currentConfig.libraryPaths.map((p) => normalizePathForPlatform(p, targetPlatform)))
    );
    if (currentCanonical.length === 0) {
      throw new LibraryError('INVALID_STATE', 'Cannot reorder empty libraryPaths configuration');
    }
    const updateCanonicalList = safeUpdates.libraryPaths.map((p) =>
      normalizePathForPlatform(p, targetPlatform)
    );
    if (new Set(updateCanonicalList).size !== safeUpdates.libraryPaths.length) {
      throw new LibraryError('INVALID_ARGUMENT', 'Duplicate libraryPaths in permutation');
    }
    const updateCanonical = Array.from(new Set(updateCanonicalList));
    if (updateCanonical.length !== currentCanonical.length) {
      throw new LibraryError('INVALID_ARGUMENT', 'Invalid libraryPaths permutation length');
    }
    if (!updateCanonical.every((p) => currentCanonical.includes(p))) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][CONFIG_PATH_INJECTION] Blocked unauthorized library path in permutation:',
        () => ({
          unauthorizedPaths: updateCanonical.filter((p) => !currentCanonical.includes(p)),
          configuredRoots: currentConfig.libraryPaths,
        })
      );
      throw new LibraryError('INVALID_ARGUMENT', 'Unauthorized libraryPath in permutation');
    }
  }

  const mergedFolderAliases: Record<string, string> = { ...(currentConfig.folderAliases || {}) };

  if (safeUpdates.folderAliases !== undefined) {
    const preExistingCanonicalKeys = new Set(
      Object.keys(currentConfig.folderAliases || {}).map((k) =>
        normalizePathForPlatform(k, targetPlatform)
      )
    );

    const sanitizedUpdatesAliases: Record<string, string> = {};

    for (const key of Object.keys(safeUpdates.folderAliases)) {
      if (!Object.prototype.hasOwnProperty.call(safeUpdates.folderAliases, key)) {
        continue;
      }
      if (!isSafeAliasKey(key) || !key.trim()) {
        continue;
      }
      if (ILLEGAL_PATH_CHAR_RE.test(key)) {
        safeLog(
          logger,
          'warn',
          '[SECURITY][CONFIG_ALIAS_INJECTION] Blocked folder alias key containing illegal characters:',
          () => ({ key })
        );
        continue;
      }
      const canonicalKey = normalizePathForPlatform(key, targetPlatform);
      if (!canonicalKey || !isSafeAliasKey(canonicalKey)) {
        continue;
      }

      const isPreExisting = preExistingCanonicalKeys.has(canonicalKey);
      if (!isPreExisting) {
        const isContained = currentConfig.libraryPaths.some((root) =>
          isSubsumedBy(canonicalKey, root, targetPlatform)
        );
        if (!isContained) {
          safeLog(
            logger,
            'warn',
            '[SECURITY][CONFIG_ALIAS_INJECTION] Blocked unauthorized folder alias key outside library roots:',
            () => ({ aliasKey: canonicalKey, configuredRoots: currentConfig.libraryPaths })
          );
          throw new LibraryError(
            'INVALID_ARGUMENT',
            'Unauthorized folder alias key outside library roots'
          );
        }
      }

      const rawVal = safeUpdates.folderAliases[key];
      sanitizedUpdatesAliases[canonicalKey] = sanitizeFolderAliasValue(rawVal);
    }

    for (const [canonicalKey, val] of Object.entries(sanitizedUpdatesAliases)) {
      if (val) {
        mergedFolderAliases[canonicalKey] = val;
      } else {
        delete mergedFolderAliases[canonicalKey];
      }
    }
  }

  const filteredUpdates: Record<string, unknown> = {};
  for (const key of Object.keys(safeUpdates)) {
    if (
      Object.prototype.hasOwnProperty.call(safeUpdates, key) &&
      isSafeRecordKey(key) &&
      PERMISSIBLE_CONFIG_KEYS.has(key)
    ) {
      filteredUpdates[key] = (safeUpdates as Record<string, unknown>)[key];
    }
  }

  const mergedConfig: Record<string, unknown> = {
    ...currentConfig,
    ...filteredUpdates,
    ...(safeUpdates.folderAliases !== undefined ? { folderAliases: mergedFolderAliases } : {}),
  };

  const nextConfig = normalizeLibraryConfigShape(mergedConfig, targetPlatform, logger);
  const workingDb: LibraryDatabase = {
    ...db,
    config: nextConfig,
  };

  try {
    await saveFn(workingDb);
  } catch (err) {
    safeLog(
      logger,
      'error',
      '[LIBRARY_STATE][CONFIG_UPDATE] Failed to persist configuration updates:',
      () => {
        const secretValues: string[] = [];
        collectSensitiveValuesForLog(updates, secretValues);
        collectSensitiveValuesForLog(filteredUpdates, secretValues);
        const redactedError = redactErrorCause(err, secretValues);
        const redactedMessage =
          err instanceof Error
            ? redactSecrets(err.message, secretValues)
            : typeof err === 'string'
              ? redactSecrets(err, secretValues)
              : undefined;
        return {
          updates: sanitizeConfigUpdatesForLog(filteredUpdates),
          error: redactedError,
          ...(redactedMessage !== undefined ? { redactedMessage } : {}),
        };
      }
    );
    throw err;
  }

  return nextConfig;
}

export async function setFolderAlias(
  context: LibraryConfigManagerContext,
  folderPath: string,
  alias: string,
  targetPlatform?: PlatformInput
): Promise<SetFolderAliasResult> {
  const { logger } = context;
  const canonicalFolderPath =
    typeof folderPath === 'string' ? normalizePathForPlatform(folderPath, targetPlatform) : '';

  if (
    typeof folderPath !== 'string' ||
    !folderPath.trim() ||
    ILLEGAL_PATH_CHAR_RE.test(folderPath) ||
    !isSafeAliasKey(folderPath) ||
    !canonicalFolderPath ||
    !isSafeAliasKey(canonicalFolderPath)
  ) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][SET_FOLDER_ALIAS] Blocked invalid folder path containing illegal characters or unsafe key:',
      () => ({ folderPath })
    );
    return { ok: false, error: 'invalid-folder-path' };
  }

  if (context.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][SET_FOLDER_ALIAS] Operation aborted: database is in DEGRADED state',
      () => ({ folderPath, alias })
    );
    return { ok: false, error: 'degraded-database' };
  }

  const { loadDB, saveDB, persistDbDirectly } = context;
  const db = await loadDB();

  if (context.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][SET_FOLDER_ALIAS] Operation aborted: database is in DEGRADED state',
      () => ({ folderPath, alias })
    );
    return { ok: false, error: 'degraded-database' };
  }

  const config = normalizeLibraryConfigShape(db.config, targetPlatform, logger);
  const nextAliases: Record<string, string> = { ...(config.folderAliases || {}) };

  const preExistingCanonicalKeys = new Set(
    Object.keys(nextAliases).map((k) => normalizePathForPlatform(k, targetPlatform))
  );
  const isPreExisting = preExistingCanonicalKeys.has(canonicalFolderPath);

  if (!isPreExisting) {
    const isContained = config.libraryPaths.some((root) =>
      isSubsumedBy(canonicalFolderPath, root, targetPlatform)
    );
    if (!isContained) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][SET_FOLDER_ALIAS] Blocked unauthorized folder path outside library roots:',
        () => ({ folderPath })
      );
      return { ok: false, error: 'outside-library' };
    }
  }

  const cleanAlias = sanitizeFolderAliasValue(alias);

  if (!cleanAlias) {
    delete nextAliases[canonicalFolderPath];
    for (const k of Object.keys(nextAliases)) {
      if (normalizePathForPlatform(k, targetPlatform) === canonicalFolderPath) {
        delete nextAliases[k];
      }
    }
  } else {
    for (const k of Object.keys(nextAliases)) {
      if (
        k !== canonicalFolderPath &&
        normalizePathForPlatform(k, targetPlatform) === canonicalFolderPath
      ) {
        delete nextAliases[k];
      }
    }
    nextAliases[canonicalFolderPath] = cleanAlias;
  }

  const nextConfig: LibraryConfig = {
    ...config,
    folderAliases: nextAliases,
  };
  const workingDb: LibraryDatabase = {
    ...db,
    config: nextConfig,
  };

  try {
    const persistFn = persistDbDirectly || saveDB;
    await persistFn(workingDb);
    return { ok: true, config: nextConfig };
  } catch (err) {
    safeLog(logger, 'error', '[LIBRARY_STATE][SET_FOLDER_ALIAS] Failed to persist folder alias:', () => ({
      folderPath,
      alias,
      error: err,
    }));
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function resolveLibraryFolderToOpen(
  context: LibraryConfigManagerContext
): Promise<string> {
  const { defaultGamesDir, fs } = context;
  const config = await resolveLibraryConfig(context);
  if (config?.libraryPaths) {
    for (const p of config.libraryPaths) {
      if (await pathExistsAsync(fs, p)) return p;
    }
  }
  if (defaultGamesDir && (await pathExistsAsync(fs, defaultGamesDir))) {
    return defaultGamesDir;
  }
  return '';
}
