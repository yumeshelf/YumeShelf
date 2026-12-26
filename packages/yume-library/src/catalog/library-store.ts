import type { FileStatFingerprint } from '../categories/category-store.js';
import type { CategoryState } from '../categories/tree-utils.js';
import { isPlainObject, isSafeRecordKey, type PlatformInput } from '../identity/index.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import {
  CURRENT_SCHEMA_VERSION,
  MAX_COMMITTED_SESSION_IDS,
  runStorageMigrations,
} from '../schema/migrations.js';
import type {
  CategoryStatePort,
  LibraryConfig,
  LibraryDatabase,
  LogicalGame,
  StorageMigrationFunction,
  StoredGameRecord,
} from '../schema/types.js';
import {
  createSerializedQueue,
  readJsonWithBackupRecovery,
  writeAtomicJsonWithBackup,
} from '../storage/atomic-json-store.js';
import { deepFreeze } from '../storage/deep-freeze.js';
import type { ILibraryFileSystem, LibraryFileStat } from '../vfs.js';
import {
  addLibraryPath,
  changeLibraryPath,
  normalizeLibraryConfigShape,
  removeLibraryPath,
  resolveLibraryConfig,
  resolveLibraryFolderToOpen,
  setupLibrary,
  updateLibraryConfig,
  type FolderPickerPort,
  type LibraryConfigManagerContext,
  type ResolveLibraryConfigOptions,
} from './config-manager.js';
import { buildLogicalGameId } from './continuity.js';
import {
  loadGamesForConfig,
  type LibraryLoaderContext,
  type LoadGamesForConfigOptions,
} from './loader.js';

export type { FileStatFingerprint };

export type LibraryStoreLifecycle =
  | { readonly status: 'unloaded' }
  | { readonly status: 'migrating'; readonly inFlight: Promise<Readonly<LibraryDatabase>> }
  | {
      readonly status: 'ready';
      readonly db: Readonly<LibraryDatabase>;
      readonly fingerprint: FileStatFingerprint | null;
    }
  | {
      readonly status: 'degraded';
      readonly fallback: Readonly<LibraryDatabase> | null;
      readonly reason: string;
    };

export interface LibraryStoreOptions {
  readonly fs?: ILibraryFileSystem | null;
  readonly dbFilePath?: string;
  readonly categoryState?: CategoryStatePort | null;
  readonly defaultGamesDir?: string;
  readonly folderPicker?: FolderPickerPort | null;
  readonly targetPlatform?: PlatformInput;
  readonly logger?: LibraryLogger;
  readonly retryCount?: number;
  readonly retryDelayMs?: number;
  readonly maxScanConcurrency?: number;
  readonly migrations?: Readonly<Record<number, StorageMigrationFunction>>;
  readonly loadDB?: () => Promise<Record<string, unknown> | LibraryDatabase>;
  readonly saveDB?: (db: LibraryDatabase) => Promise<void>;
}

export interface LibraryStore {
  loadDB(): Promise<Readonly<LibraryDatabase>>;
  saveDB(db: LibraryDatabase): Promise<void>;
  persistDbDirectly(db: LibraryDatabase): Promise<void>;
  loadGamesForConfig(
    config: Partial<LibraryConfig> | LibraryConfig | unknown,
    targetPlatform?: PlatformInput,
    options?: LoadGamesForConfigOptions
  ): Promise<LogicalGame[]>;
  isDegraded(): boolean;
  getLifecycleState(): LibraryStoreLifecycle;
  getDbFilePath(): string;
  getPendingMigratedAddons(): Promise<string[]>;
  clearPendingMigratedAddon(addonId: string): Promise<void>;
  getLogicalGameKeys(logicalId: string): readonly string[];
  hasCommittedSessionId(sessionId: string): boolean;
  queue<T>(task: () => Promise<T>): Promise<T>;
  resolveLibraryConfig(
    targetPlatform?: PlatformInput,
    options?: ResolveLibraryConfigOptions
  ): Promise<LibraryConfig | null>;
  resolveLibraryFolderToOpen(): Promise<string>;
  setupLibrary(
    type: 'default' | 'custom',
    targetPlatform?: PlatformInput
  ): Promise<LibraryConfig | null>;
  addLibraryPath(targetPlatform?: PlatformInput): Promise<LibraryConfig | null>;
  removeLibraryPath(
    targetPath: string,
    targetPlatform?: PlatformInput
  ): Promise<LibraryConfig | null>;
  changeLibraryPath(
    oldPath: string,
    targetPlatform?: PlatformInput
  ): Promise<LibraryConfig | null>;
  updateLibraryConfig(
    updates: Partial<LibraryConfig>,
    targetPlatform?: PlatformInput
  ): Promise<LibraryConfig>;
}

const EMPTY_FROZEN_FALLBACK: Readonly<LibraryDatabase> = deepFreeze(
  {} as LibraryDatabase
);
const EMPTY_GAME_KEYS: readonly string[] = Object.freeze([]);

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function extractFingerprint(
  stat: LibraryFileStat | null | undefined
): FileStatFingerprint | null {
  if (
    stat &&
    typeof stat.size === 'number' &&
    stat.size > 0 &&
    typeof stat.mtimeMs === 'number'
  ) {
    return typeof stat.ino === 'number'
      ? { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }
      : { size: stat.size, mtimeMs: stat.mtimeMs };
  }
  return null;
}

function fingerprintsMatch(
  cached: FileStatFingerprint,
  current: LibraryFileStat | null | undefined
): boolean {
  if (
    !current ||
    typeof current.size !== 'number' ||
    current.size <= 0 ||
    typeof current.mtimeMs !== 'number'
  ) {
    return false;
  }
  if (cached.size !== current.size || cached.mtimeMs !== current.mtimeMs) {
    return false;
  }
  if (typeof current.ino === 'number' && cached.ino !== current.ino) {
    return false;
  }
  return true;
}

function buildColdStartDatabase(
  targetPlatform?: PlatformInput
): Readonly<LibraryDatabase> {
  return deepFreeze({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    config: normalizeLibraryConfigShape({}, targetPlatform),
    games: {},
    archivedGames: {},
    committedSessionIds: [],
  });
}

function cloneCategoryStateSnapshot(
  rawCat: CategoryState | null | undefined
): CategoryState | null {
  if (rawCat === undefined || rawCat === null) {
    return null;
  }
  try {
    return structuredClone(rawCat);
  } catch {
    return JSON.parse(JSON.stringify(rawCat)) as CategoryState;
  }
}

/**
 * Coordinates snapshot, commit, and best-effort compensating rollback for
 * `CategoryStore` alongside a `library_db.json` write/migration operation.
 *
 * Because `library_db.json` and `categories.json` are two separate JSON files
 * without a shared OS transaction, rollback restores the previously captured
 * category snapshot on failure and logs secondary rollback errors without
 * masking the original failure.
 */
export async function withCategoryRollback<T>(
  categoryState: CategoryStatePort | null | undefined,
  logger: LibraryLogger | undefined,
  dbFilePath: string | undefined,
  operation: () => Promise<T>
): Promise<T> {
  let catStateSnapshot: CategoryState | null = null;
  if (typeof categoryState?.loadCategoryState === 'function') {
    try {
      const rawCat = await categoryState.loadCategoryState();
      catStateSnapshot = cloneCategoryStateSnapshot(rawCat);
    } catch {
      // Category snapshot failure prior to operation is non-fatal
    }
  }

  try {
    return await operation();
  } catch (err: unknown) {
    if (
      catStateSnapshot !== null &&
      typeof categoryState?.saveCategoryState === 'function'
    ) {
      try {
        await categoryState.saveCategoryState(catStateSnapshot);
      } catch (rollbackErr: unknown) {
        safeLog(
          logger,
          'error',
          '[STORAGE_MIGRATIONS] Secondary category rollback failed:',
          () => ({
            dbFilePath: dbFilePath ?? '',
            rollbackError: rollbackErr,
            originalError: err,
          })
        );
      }
    }
    throw err;
  }
}

export function createLibraryStore(options: LibraryStoreOptions): LibraryStore {
  const {
    fs = null,
    dbFilePath = '',
    categoryState = null,
    defaultGamesDir = '',
    folderPicker = null,
    targetPlatform,
    logger,
    retryCount,
    retryDelayMs,
    maxScanConcurrency,
    migrations,
    loadDB: injectedLoadDB,
    saveDB: injectedSaveDB,
  } = options;

  const serializedQueue = createSerializedQueue();
  let lifecycle: LibraryStoreLifecycle = { status: 'unloaded' };
  let lastCommittedDb: Readonly<LibraryDatabase> | null = null;
  let hasLoadedPersistentState = false;
  let commitEpoch = 0;
  let migrationFailureEpoch = 0;

  // Post-commit derived indexes (invalidated/rebuilt strictly after commit succeeds).
  let logicalIdIndex: Map<string, readonly string[]> | null = null;
  let committedSessionIdsSet = new Set<string>();

  const isDegraded = (): boolean => {
    if (!dbFilePath && !injectedLoadDB) return false;
    return lifecycle.status === 'degraded';
  };

  const getCurrentFallback = (): Readonly<LibraryDatabase> | null => {
    if (lifecycle.status === 'ready') return lifecycle.db;
    if (lifecycle.status === 'degraded' && lifecycle.fallback !== null) {
      return lifecycle.fallback;
    }
    return lastCommittedDb;
  };

  const rebuildPostCommitIndexes = (db: Readonly<LibraryDatabase>): void => {
    logicalIdIndex = null;
    const nextSessions = new Set<string>();
    if (Array.isArray(db.committedSessionIds)) {
      const tail =
        db.committedSessionIds.length > MAX_COMMITTED_SESSION_IDS
          ? db.committedSessionIds.slice(-MAX_COMMITTED_SESSION_IDS)
          : db.committedSessionIds;
      for (const id of tail) {
        if (typeof id === 'string' && id.length > 0) {
          nextSessions.add(id);
        }
      }
    }
    committedSessionIdsSet = nextSessions;
  };

  const ensureLogicalIdIndex = (): Map<string, readonly string[]> => {
    if (logicalIdIndex !== null) {
      return logicalIdIndex;
    }
    const index = new Map<string, string[]>();
    const activeDb = getCurrentFallback();
    const games = activeDb?.games;
    if (isPlainObject(games)) {
      for (const [gameKey, record] of Object.entries(games)) {
        if (!isSafeRecordKey(gameKey) || !isPlainObject(record)) continue;
        const logicalId = buildLogicalGameId(record as unknown as StoredGameRecord);
        if (!logicalId) continue;
        const existing = index.get(logicalId);
        if (existing) {
          existing.push(gameKey);
        } else {
          index.set(logicalId, [gameKey]);
        }
      }
    }
    const frozenIndex = new Map<string, readonly string[]>();
    for (const [logicalId, keys] of index.entries()) {
      frozenIndex.set(logicalId, Object.freeze(keys));
    }
    logicalIdIndex = frozenIndex;
    return frozenIndex;
  };

  const resolveConcurrentLifecycle = async (
    fallbackOnUnloaded: Readonly<LibraryDatabase>,
    fallbackOnDegraded: Readonly<LibraryDatabase>
  ): Promise<Readonly<LibraryDatabase>> => {
    switch (lifecycle.status) {
      case 'ready':
        return lifecycle.db;
      case 'migrating':
        return await lifecycle.inFlight;
      case 'degraded':
        return lifecycle.fallback ?? fallbackOnDegraded;
      case 'unloaded':
        return fallbackOnUnloaded;
    }
  };

  const persistDbDirectlyInternal = async (
    callerDb: LibraryDatabase,
    opts?: { readonly allowDuringMigration?: boolean }
  ): Promise<Readonly<LibraryDatabase>> => {
    if (!opts?.allowDuringMigration && isDegraded()) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE] Persistence aborted: database is in DEGRADED state.',
        () => ({ dbFilePath })
      );
      throw new Error('Database is in degraded state');
    }

    const cloned = structuredClone(callerDb) as LibraryDatabase;

    if (typeof injectedSaveDB === 'function') {
      await injectedSaveDB(cloned);
      const frozen = deepFreeze(cloned);
      commitEpoch++;
      hasLoadedPersistentState = true;
      lastCommittedDb = frozen;
      lifecycle = { status: 'ready', db: frozen, fingerprint: null };
      rebuildPostCommitIndexes(frozen);
      return frozen;
    }

    if (dbFilePath && fs) {
      await writeAtomicJsonWithBackup(dbFilePath, cloned, {
        fs,
        retryCount,
        retryDelayMs,
        logger,
      });
      const postStat =
        typeof fs.stat === 'function'
          ? await fs.stat(dbFilePath).catch(() => null)
          : null;
      const nextFingerprint = extractFingerprint(postStat);
      const frozen = deepFreeze(cloned);
      commitEpoch++;
      hasLoadedPersistentState = true;
      lastCommittedDb = frozen;
      lifecycle = { status: 'ready', db: frozen, fingerprint: nextFingerprint };
      rebuildPostCommitIndexes(frozen);
      return frozen;
    }

    const frozen = deepFreeze(cloned);
    commitEpoch++;
    lastCommittedDb = frozen;
    lifecycle = { status: 'ready', db: frozen, fingerprint: null };
    rebuildPostCommitIndexes(frozen);
    return frozen;
  };

  const persistDbDirectly = async (callerDb: LibraryDatabase): Promise<void> => {
    await persistDbDirectlyInternal(callerDb);
  };

  const loadDB = async (): Promise<Readonly<LibraryDatabase>> => {
    const isFileBacked =
      typeof injectedLoadDB !== 'function' && Boolean(dbFilePath) && fs !== null;

    if (
      isFileBacked &&
      lifecycle.status === 'ready' &&
      lifecycle.fingerprint !== null &&
      typeof fs.stat === 'function'
    ) {
      const stat = await fs.stat(dbFilePath).catch(() => null);
      if (fingerprintsMatch(lifecycle.fingerprint, stat)) {
        return lifecycle.db;
      }
    }

    const entryEpoch = commitEpoch;
    const failureEpochAtEntry = migrationFailureEpoch;
    let data: unknown;
    let nextFingerprint: FileStatFingerprint | null = null;

    if (typeof injectedLoadDB === 'function') {
      try {
        data = await injectedLoadDB();
        if (isPlainObject(data)) {
          hasLoadedPersistentState = true;
        }
      } catch (err: unknown) {
        if (commitEpoch !== entryEpoch) {
          return resolveConcurrentLifecycle(
            buildColdStartDatabase(targetPlatform),
            getCurrentFallback() ?? EMPTY_FROZEN_FALLBACK
          );
        }
        if (getErrorCode(err) === 'ENOENT') {
          if (hasLoadedPersistentState) {
            const fallback = getCurrentFallback();
            commitEpoch++;
            lifecycle = {
              status: 'degraded',
              fallback,
              reason: 'missing-after-load',
            };
            safeLog(
              logger,
              'error',
              '[LIBRARY_STATE] Storage load failed, entering degraded state:',
              () => ({
                dbFilePath,
                reason: 'missing-after-load',
                error: err,
              })
            );
            return fallback ?? EMPTY_FROZEN_FALLBACK;
          }
          lifecycle = { status: 'unloaded' };
          return buildColdStartDatabase(targetPlatform);
        }
        const fallback = getCurrentFallback();
        commitEpoch++;
        lifecycle = {
          status: 'degraded',
          fallback,
          reason: 'read-error',
        };
        safeLog(
          logger,
          'error',
          '[LIBRARY_STATE] Storage load failed, entering degraded state:',
          () => ({
            dbFilePath,
            reason: 'read-error',
            error: err,
          })
        );
        return fallback ?? EMPTY_FROZEN_FALLBACK;
      }
    } else if (dbFilePath && fs) {
      const preStat =
        typeof fs.stat === 'function'
          ? await fs.stat(dbFilePath).catch(() => null)
          : null;

      const recovery = await readJsonWithBackupRecovery<Record<string, unknown>>(
        dbFilePath,
        {
          fs,
          retryCount,
          retryDelayMs,
          hasLoadedBefore: hasLoadedPersistentState,
          validate: isPlainObject,
          logger,
        }
      );

      if (recovery.status === 'cold-start') {
        const coldDb = buildColdStartDatabase(targetPlatform);
        if (commitEpoch !== entryEpoch) {
          return resolveConcurrentLifecycle(
            coldDb,
            getCurrentFallback() ?? EMPTY_FROZEN_FALLBACK
          );
        }
        lifecycle = { status: 'unloaded' };
        return coldDb;
      }

      if (recovery.status === 'degraded') {
        const fallback = getCurrentFallback();
        if (commitEpoch !== entryEpoch) {
          return resolveConcurrentLifecycle(
            fallback ?? EMPTY_FROZEN_FALLBACK,
            fallback ?? EMPTY_FROZEN_FALLBACK
          );
        }
        commitEpoch++;
        lifecycle = {
          status: 'degraded',
          fallback,
          reason: recovery.reason,
        };
        safeLog(
          logger,
          'error',
          '[LIBRARY_STATE] Storage load failed, entering degraded state:',
          () => ({
            dbFilePath,
            reason: recovery.reason,
            ...(recovery.error !== undefined ? { error: recovery.error } : {}),
            ...(recovery.backupError !== undefined
              ? { backupError: recovery.backupError }
              : {}),
          })
        );
        return fallback ?? EMPTY_FROZEN_FALLBACK;
      }

      if (recovery.status === 'restored') {
        hasLoadedPersistentState = true;
        data = recovery.data;
        nextFingerprint = null;
        safeLog(
          logger,
          'warn',
          '[LIBRARY_STATE][BACKUP_RESTORED] Recovered library database from rolling .bak snapshot:',
          () => ({ dbFilePath })
        );
      } else {
        hasLoadedPersistentState = true;
        data = recovery.data;
        nextFingerprint = extractFingerprint(preStat);
      }
    } else {
      return getCurrentFallback() ?? EMPTY_FROZEN_FALLBACK;
    }

    if (!isPlainObject(data)) {
      const fallback = getCurrentFallback();
      if (commitEpoch !== entryEpoch) {
        return resolveConcurrentLifecycle(
          fallback ?? EMPTY_FROZEN_FALLBACK,
          fallback ?? EMPTY_FROZEN_FALLBACK
        );
      }
      commitEpoch++;
      lifecycle = {
        status: 'degraded',
        fallback,
        reason: 'invalid-shape',
      };
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE] Storage load failed, entering degraded state:',
        () => ({
          dbFilePath,
          reason: 'invalid-shape',
          error: new Error('Invalid root database structure: expected plain object'),
        })
      );
      return fallback ?? EMPTY_FROZEN_FALLBACK;
    }

    const rawVersion: unknown = data.schemaVersion ?? 0;
    if (
      typeof rawVersion !== 'number' ||
      !Number.isSafeInteger(rawVersion) ||
      rawVersion < 0
    ) {
      const dataFallback = deepFreeze(
        structuredClone(data) as unknown as LibraryDatabase
      );
      const fallback = getCurrentFallback() ?? dataFallback;
      if (commitEpoch !== entryEpoch) {
        return resolveConcurrentLifecycle(dataFallback, fallback);
      }
      commitEpoch++;
      lifecycle = {
        status: 'degraded',
        fallback,
        reason: 'invalid-shape',
      };
      safeLog(
        logger,
        'error',
        '[LIBRARY_STATE] Storage load failed, entering degraded state:',
        () => ({
          dbFilePath,
          reason: 'invalid-shape',
          error: new Error(
            'Invalid database schemaVersion: expected non-negative safe integer'
          ),
        })
      );
      return fallback;
    }

    const initialVersion = rawVersion;

    if (initialVersion > CURRENT_SCHEMA_VERSION) {
      const dataFallback = deepFreeze(
        structuredClone(data) as unknown as LibraryDatabase
      );
      const fallback = getCurrentFallback() ?? dataFallback;
      if (commitEpoch !== entryEpoch) {
        return resolveConcurrentLifecycle(dataFallback, fallback);
      }
      commitEpoch++;
      lifecycle = {
        status: 'degraded',
        fallback,
        reason: 'unsupported-future-version',
      };
      safeLog(
        logger,
        'error',
        '[STORAGE_MIGRATIONS] Database schema version is newer than supported version, entering degraded state:',
        () => ({
          dbFilePath,
          databaseVersion: initialVersion,
          maxSupportedVersion: CURRENT_SCHEMA_VERSION,
        })
      );
      return fallback;
    }

    if (initialVersion === CURRENT_SCHEMA_VERSION) {
      const frozen = deepFreeze(
        structuredClone(data) as unknown as LibraryDatabase
      );
      if (commitEpoch !== entryEpoch) {
        return resolveConcurrentLifecycle(
          frozen,
          getCurrentFallback() ?? EMPTY_FROZEN_FALLBACK
        );
      }
      lastCommittedDb = frozen;
      lifecycle = {
        status: 'ready',
        db: frozen,
        fingerprint: nextFingerprint,
      };
      rebuildPostCommitIndexes(frozen);
      return frozen;
    }

    if (lifecycle.status === 'migrating') {
      return await lifecycle.inFlight;
    }

    if (commitEpoch !== entryEpoch) {
      return resolveConcurrentLifecycle(
        deepFreeze(structuredClone(data) as unknown as LibraryDatabase),
        getCurrentFallback() ?? EMPTY_FROZEN_FALLBACK
      );
    }

    if (
      migrationFailureEpoch !== failureEpochAtEntry ||
      (lastCommittedDb && (lastCommittedDb.schemaVersion ?? 0) >= CURRENT_SCHEMA_VERSION)
    ) {
      return (
        getCurrentFallback() ??
        deepFreeze(structuredClone(data) as unknown as LibraryDatabase)
      );
    }

    const priorFallback = getCurrentFallback();
    const rawFallback = deepFreeze(
      structuredClone(data) as unknown as LibraryDatabase
    );

    const migrationPromise = (async (): Promise<Readonly<LibraryDatabase>> => {
      try {
        return await withCategoryRollback(
          categoryState,
          logger,
          dbFilePath,
          async () => {
            const migrated = await runStorageMigrations(
              structuredClone(data) as Record<string, unknown>,
              {
                categoryState,
                defaultGamesDir,
                fs,
                logger,
                migrations,
              },
              targetPlatform
            );
            const persisted = await persistDbDirectlyInternal(migrated, {
              allowDuringMigration: true,
            });
            safeLog(
              logger,
              'info',
              '[STORAGE_MIGRATIONS] Successfully completed and persisted storage migrations:',
              () => ({
                fromVersion: initialVersion,
                currentVersion: migrated.schemaVersion,
              })
            );
            return persisted;
          }
        );
      } catch (err: unknown) {
        safeLog(
          logger,
          'error',
          '[STORAGE_MIGRATIONS] Migration runner failed, entering degraded state:',
          () => ({
            dbFilePath,
            initialVersion,
            targetVersion: CURRENT_SCHEMA_VERSION,
            error: err,
          })
        );
        const degradedFallback = priorFallback ?? rawFallback;
        commitEpoch++;
        migrationFailureEpoch++;
        lifecycle = {
          status: 'degraded',
          fallback: degradedFallback,
          reason: 'migration-failed',
        };
        return degradedFallback;
      }
    })();

    commitEpoch++;
    lifecycle = { status: 'migrating', inFlight: migrationPromise };
    return await migrationPromise;
  };

  const saveDB = (db: LibraryDatabase): Promise<void> =>
    serializedQueue(() => persistDbDirectly(db));

  const loaderContext: LibraryLoaderContext = {
    categoryState,
    fs,
    dbFilePath,
    targetPlatform,
    logger,
    maxScanConcurrency,
    loadDB,
    saveDB: persistDbDirectly,
    persistDbDirectly,
    isDegraded,
    queue: serializedQueue,
  };

  const configManagerContext: LibraryConfigManagerContext = {
    categoryState,
    defaultGamesDir,
    fs,
    folderPicker,
    targetPlatform,
    logger,
    loadDB: async () => (await loadDB()) as LibraryDatabase,
    saveDB: persistDbDirectly,
    persistDbDirectly,
    isDegraded,
    queue: serializedQueue,
  };

  const getPendingMigratedAddons = async (): Promise<string[]> => {
    const db = await loadDB();
    if (isDegraded() || !Array.isArray(db.pendingMigratedAddons)) {
      return [];
    }
    return db.pendingMigratedAddons.filter(
      (id): id is string => typeof id === 'string' && id.trim().length > 0
    );
  };

  const clearPendingMigratedAddon = (addonId: string): Promise<void> =>
    serializedQueue(async () => {
      const db = await loadDB();
      if (isDegraded() || !Array.isArray(db.pendingMigratedAddons)) {
        return;
      }
      const filtered = db.pendingMigratedAddons.filter(
        (id): id is string =>
          typeof id === 'string' && id.trim().length > 0 && id !== addonId
      );
      if (filtered.length === db.pendingMigratedAddons.length) {
        return;
      }
      const nextDb: LibraryDatabase = { ...db };
      if (filtered.length === 0) {
        delete nextDb.pendingMigratedAddons;
      } else {
        nextDb.pendingMigratedAddons = filtered;
      }
      await persistDbDirectly(nextDb);
    });

  return {
    loadDB,
    saveDB,
    persistDbDirectly,
    loadGamesForConfig: (
      config: Partial<LibraryConfig> | LibraryConfig | unknown,
      callTargetPlatform?: PlatformInput,
      callOptions?: LoadGamesForConfigOptions
    ) =>
      loadGamesForConfig(
        loaderContext,
        config,
        callTargetPlatform || targetPlatform,
        callOptions
      ),
    isDegraded,
    getLifecycleState: () => lifecycle,
    getDbFilePath: () => dbFilePath,
    getPendingMigratedAddons,
    clearPendingMigratedAddon,
    getLogicalGameKeys: (logicalId: string): readonly string[] => {
      if (!logicalId) return EMPTY_GAME_KEYS;
      return ensureLogicalIdIndex().get(logicalId) ?? EMPTY_GAME_KEYS;
    },
    hasCommittedSessionId: (sessionId: string): boolean => {
      if (!sessionId) return false;
      return committedSessionIdsSet.has(sessionId);
    },
    queue: serializedQueue,
    resolveLibraryConfig: (
      callTargetPlatform?: PlatformInput,
      resolveOptions?: ResolveLibraryConfigOptions
    ) =>
      serializedQueue(() =>
        resolveLibraryConfig(configManagerContext, callTargetPlatform, resolveOptions)
      ),
    resolveLibraryFolderToOpen: () => resolveLibraryFolderToOpen(configManagerContext),
    setupLibrary: (type: 'default' | 'custom', callTargetPlatform?: PlatformInput) =>
      setupLibrary(configManagerContext, type, callTargetPlatform),
    addLibraryPath: (callTargetPlatform?: PlatformInput) =>
      addLibraryPath(configManagerContext, callTargetPlatform),
    removeLibraryPath: (targetPath: string, callTargetPlatform?: PlatformInput) =>
      removeLibraryPath(configManagerContext, targetPath, callTargetPlatform),
    changeLibraryPath: (oldPath: string, callTargetPlatform?: PlatformInput) =>
      changeLibraryPath(configManagerContext, oldPath, callTargetPlatform),
    updateLibraryConfig: (
      updates: Partial<LibraryConfig>,
      callTargetPlatform?: PlatformInput
    ) =>
      serializedQueue(() =>
        updateLibraryConfig(configManagerContext, updates, callTargetPlatform)
      ),
  };
}
