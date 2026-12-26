import * as scanner from './scanner';
import * as loader from './loader';
import * as actions from './actions';
import {
    CURRENT_SCHEMA_VERSION,
    MAX_COMMITTED_SESSION_IDS,
    runStorageMigrations,
    buildLogicalGameId,
    normalizeGameAddons,
    mergeGameAddons,
    normalizeLibraryConfigShape,
    resolveLibraryConfig,
    setupLibrary,
    addLibraryPath,
    removeLibraryPath,
    changeLibraryPath,
    updateLibraryConfig,
    resolveLibraryFolderToOpen,
    type ArchivedGameRecord,
    type ArchivedGameReason,
    type FolderPickerPort,
    type HiddenGameRecord,
    type HiddenGameReason,
    type ILibraryFileSystem,
    type LibraryDatabase,
    type StorageMigrationFunction,
    type StoredGameRecord
} from '@yumeshelf/library';
import type { PlatformInput } from '../../shared/path-subsumption';
import type { GameAddonConfig } from '@yumeshelf/addons';
import {
    sanitizeUserPaths,
    extractSanitizedCauseChain
} from '../../shared/path-sanitizer';
import { createSanitizedLibraryHostLogger } from '../core/library-host-logger';
import {
    writeAtomicJsonWithBackup,
    readJsonWithBackupRecovery,
    createSerializedQueue
} from '../core/shared-io';

export const {
    MAX_LIBRARY_MAX_DEPTH,
    MIN_LIBRARY_MAX_DEPTH,
    DEFAULT_LIBRARY_MAX_DEPTH,
    clampLibraryMaxDepth,
    isRecognizedExecutable,
    pickPreferredExecutable,
    collectGameCandidates,
    collectGameCandidatesDetailed,
    dedupeCandidates
} = scanner;

export type { DetailedScanResult } from './scanner';

export {
    buildLogicalGameId,
    normalizeGameAddons,
    mergeGameAddons,
    CURRENT_SCHEMA_VERSION,
    MAX_COMMITTED_SESSION_IDS,
    runStorageMigrations,
    resolveLibraryConfig,
    setupLibrary,
    addLibraryPath,
    removeLibraryPath,
    changeLibraryPath,
    updateLibraryConfig,
    resolveLibraryFolderToOpen,
    type ArchivedGameRecord,
    type ArchivedGameReason,
    type HiddenGameRecord,
    type HiddenGameReason,
    type LibraryDatabase,
    type StorageMigrationFunction,
    type StoredGameRecord
};

export const {
    loadGamesForConfig
} = loader;

export const {
    renameGame,
    toggleFavorite,
    setGameAddonConfig,
    removeGameAddonConfig,
    pruneAddonFromAllGames,
    addPlaytime,
    finalizeTrackedSession,
    getGameRecord,
    setSaveFolderOverride,
    getGameEs3Password,
    setGameEs3Password,
    setFolderAlias,
    addManualGameCore,
    addManualGame,
    hideGame,
    unhideGame,
    listHiddenGames
} = actions;

export type { AddManualGameOptions, FinalizeTrackedSessionResult, HiddenGameSummary } from './actions';

/**
 * Shared context interface for library state operations
 */
export interface LibraryContext {
    categoryState: any;
    defaultGamesDir: string;
    dialog: any;
    fs: any;
    fsSync: any;
    dbFilePath: string;
    targetPlatform?: PlatformInput;
    folderPickerSeam?: (options?: any) => Promise<string[] | undefined>;
    loadDB?: () => Promise<Record<string, any>>;
    saveDB?: (db: any) => Promise<void>;
    retryCount?: number;
    retryDelayMs?: number;
    migrations?: Readonly<Record<number, StorageMigrationFunction>>;
}

function adaptLibraryFs(fsAsync: any, fsSync: any): ILibraryFileSystem | null {
    if (!fsAsync && !fsSync) {
        return null;
    }
    return {
        writeFile: async (filePath: string, data: string) => {
            if (typeof fsAsync?.writeFile === 'function') {
                await fsAsync.writeFile(filePath, data, 'utf8');
                return;
            }
            fsSync?.writeFileSync?.(filePath, data, 'utf8');
        },
        exists: async (targetPath: string) => {
            if (typeof fsAsync?.exists === 'function') {
                return Boolean(await fsAsync.exists(targetPath));
            }
            if (typeof fsAsync?.access === 'function') {
                try {
                    await fsAsync.access(targetPath);
                    return true;
                } catch {
                    return false;
                }
            }
            if (typeof fsSync?.existsSync === 'function') {
                return Boolean(fsSync.existsSync(targetPath));
            }
            return false;
        },
        mkdir: async (targetPath: string, opts?: { recursive?: boolean }) => {
            if (typeof fsAsync?.mkdir === 'function') {
                return await fsAsync.mkdir(targetPath, opts);
            }
            return fsSync?.mkdirSync?.(targetPath, opts);
        },
        access: typeof fsAsync?.access === 'function' ? (p: string) => fsAsync.access(p) : undefined
    };
}

function adaptFolderPicker(options: LibraryContext): FolderPickerPort | null {
    if (typeof options.folderPickerSeam === 'function') {
        return async (pickerOptions) => {
            const result = await options.folderPickerSeam!(pickerOptions);
            return Array.isArray(result) ? result : undefined;
        };
    }
    if (typeof options.dialog?.showOpenDialog === 'function') {
        return async (pickerOptions) => {
            const result = await options.dialog.showOpenDialog(pickerOptions);
            if (Array.isArray(result)) {
                return result;
            }
            return result?.canceled ? undefined : result?.filePaths;
        };
    }
    return null;
}

export function createLibraryState(options: LibraryContext) {
    let cachedDb: Record<string, any> | null = null;
    let hasLoadedPersistentState = false;
    let isDegradedState = false;
    let migrationFailureEpoch = 0;
    let inFlightMigration: Promise<LibraryDatabase> | null = null;
    const targetPlatform = options.targetPlatform || (process.platform as PlatformInput);
    const serializedQueue = createSerializedQueue();
    const hostLogger = createSanitizedLibraryHostLogger();
    const adaptedFs = adaptLibraryFs(options.fs, options.fsSync);
    const folderPicker = adaptFolderPicker(options);

    const isPlainRecord = (raw: unknown): raw is Record<string, any> =>
        raw !== null && typeof raw === 'object' && !Array.isArray(raw);

    const isDegraded = (): boolean => {
        if (!options.dbFilePath && !options.loadDB) return false;
        return isDegradedState;
    };

    const persistDbDirectly = async (db: any): Promise<void> => {
        if (isDegraded()) {
            console.warn('[LIBRARY_STATE] Persistence aborted: database is in DEGRADED state.', {
                dbFilePath: sanitizeUserPaths(options.dbFilePath)
            });
            throw new Error('Database is in degraded state');
        }
        if (typeof (options as any).saveDB === 'function') {
            await (options as any).saveDB(db);
            cachedDb = db;
            hasLoadedPersistentState = true;
            return;
        }
        if (options.dbFilePath) {
            await writeAtomicJsonWithBackup(options.dbFilePath, db, {
                fs: options.fs,
                retryCount: options.retryCount,
                retryDelayMs: options.retryDelayMs
            });
            cachedDb = db;
            hasLoadedPersistentState = true;
        }
    };

    const loadDB = async (): Promise<LibraryDatabase> => {
        const failureEpochAtEntry = migrationFailureEpoch;
        let data: any;

        if (typeof options.loadDB === 'function') {
            try {
                data = await options.loadDB();
                if (isPlainRecord(data)) {
                    hasLoadedPersistentState = true;
                }
            } catch (err: any) {
                if (err?.code === 'ENOENT') {
                    if (hasLoadedPersistentState) {
                        isDegradedState = true;
                        console.error('[LIBRARY_STATE] Storage load failed, entering degraded state:', {
                            dbFilePath: sanitizeUserPaths(options.dbFilePath),
                            reason: 'missing-after-load',
                            errorChain: extractSanitizedCauseChain(err)
                        });
                        return (cachedDb || {}) as LibraryDatabase;
                    }
                    isDegradedState = false;
                    return {
                        schemaVersion: CURRENT_SCHEMA_VERSION,
                        config: normalizeLibraryConfigShape({}, targetPlatform),
                        games: {},
                        archivedGames: {},
                        committedSessionIds: []
                    };
                }
                isDegradedState = true;
                console.error('[LIBRARY_STATE] Storage load failed, entering degraded state:', {
                    dbFilePath: sanitizeUserPaths(options.dbFilePath),
                    reason: 'read-error',
                    errorChain: extractSanitizedCauseChain(err)
                });
                return (cachedDb || {}) as LibraryDatabase;
            }
        } else if (options.dbFilePath) {
            const recovery = await readJsonWithBackupRecovery<Record<string, any>>(options.dbFilePath, {
                fs: options.fs,
                retryCount: options.retryCount,
                retryDelayMs: options.retryDelayMs,
                hasLoadedBefore: hasLoadedPersistentState,
                validate: isPlainRecord
            });

            if (recovery.status === 'cold-start') {
                isDegradedState = false;
                return {
                    schemaVersion: CURRENT_SCHEMA_VERSION,
                    config: normalizeLibraryConfigShape({}, targetPlatform),
                    games: {},
                    archivedGames: {},
                    committedSessionIds: []
                };
            }

            if (recovery.status === 'degraded') {
                isDegradedState = true;
                console.error('[LIBRARY_STATE] Storage load failed, entering degraded state:', {
                    dbFilePath: sanitizeUserPaths(options.dbFilePath),
                    reason: recovery.reason,
                    errorChain: recovery.error !== undefined ? extractSanitizedCauseChain(recovery.error) : [],
                    backupErrorChain: recovery.backupError !== undefined ? extractSanitizedCauseChain(recovery.backupError) : undefined
                });
                return (cachedDb || {}) as LibraryDatabase;
            }

            if (recovery.status === 'restored') {
                hasLoadedPersistentState = true;
                data = recovery.data;
                console.warn('[LIBRARY_STATE][BACKUP_RESTORED] Recovered library database from rolling .bak snapshot:', {
                    dbFilePath: sanitizeUserPaths(options.dbFilePath)
                });
            } else {
                hasLoadedPersistentState = true;
                data = recovery.data;
            }
        } else {
            return (cachedDb || {}) as LibraryDatabase;
        }

        if (!isPlainRecord(data)) {
            isDegradedState = true;
            console.error('[LIBRARY_STATE] Storage load failed, entering degraded state:', {
                dbFilePath: sanitizeUserPaths(options.dbFilePath),
                reason: 'invalid-shape',
                errorChain: extractSanitizedCauseChain(new Error('Invalid root database structure: expected plain object'))
            });
            return (cachedDb || {}) as LibraryDatabase;
        }

        const rawVersion: unknown = data.schemaVersion ?? 0;

        if (typeof rawVersion !== 'number' || !Number.isSafeInteger(rawVersion) || rawVersion < 0) {
            isDegradedState = true;
            console.error('[LIBRARY_STATE] Storage load failed, entering degraded state:', {
                dbFilePath: sanitizeUserPaths(options.dbFilePath),
                reason: 'invalid-shape',
                errorChain: extractSanitizedCauseChain(new Error('Invalid database schemaVersion: expected non-negative safe integer'))
            });
            return (cachedDb || data) as LibraryDatabase;
        }

        const initialVersion = rawVersion;

        if (initialVersion > CURRENT_SCHEMA_VERSION) {
            console.error('[STORAGE_MIGRATIONS] Database schema version is newer than supported version, entering degraded state:', {
                dbFilePath: sanitizeUserPaths(options.dbFilePath),
                databaseVersion: initialVersion,
                maxSupportedVersion: CURRENT_SCHEMA_VERSION
            });
            isDegradedState = true;
            return (cachedDb || data) as LibraryDatabase;
        }

        if (initialVersion === CURRENT_SCHEMA_VERSION) {
            isDegradedState = false;
            cachedDb = data;
            return data as LibraryDatabase;
        }

        if (inFlightMigration !== null) {
            return await inFlightMigration;
        }

        if (migrationFailureEpoch !== failureEpochAtEntry || (cachedDb && (cachedDb.schemaVersion ?? 0) >= CURRENT_SCHEMA_VERSION)) {
            return (cachedDb || data) as LibraryDatabase;
        }

        const migrationPromise = (async () => {
            let catStateSnapshot: any = null;
            if (typeof context.categoryState?.loadCategoryState === 'function') {
                try {
                    const rawCat = await context.categoryState.loadCategoryState();
                    if (rawCat !== undefined) {
                        catStateSnapshot = JSON.parse(JSON.stringify(rawCat));
                    }
                } catch {
                    // category snapshot failure is non-fatal
                }
            }

            try {
                data = await runStorageMigrations(
                    data,
                    {
                        categoryState: context.categoryState,
                        defaultGamesDir: context.defaultGamesDir,
                        fs: adaptedFs,
                        logger: hostLogger,
                        migrations: options.migrations
                    },
                    options.targetPlatform || targetPlatform
                );
                isDegradedState = false;
                await persistDbDirectly(data);
                console.info('[STORAGE_MIGRATIONS] Successfully completed and persisted storage migrations:', {
                    fromVersion: initialVersion,
                    currentVersion: data.schemaVersion
                });
                cachedDb = data;
                return data as LibraryDatabase;
            } catch (err: any) {
                if (catStateSnapshot !== null && typeof context.categoryState?.saveCategoryState === 'function') {
                    try {
                        await context.categoryState.saveCategoryState(catStateSnapshot);
                    } catch (rollbackErr: any) {
                        console.error('[STORAGE_MIGRATIONS] Secondary category rollback failed:', {
                            dbFilePath: sanitizeUserPaths(options.dbFilePath),
                            rollbackErrorChain: extractSanitizedCauseChain(rollbackErr),
                            originalErrorChain: extractSanitizedCauseChain(err)
                        });
                    }
                }
                console.error('[STORAGE_MIGRATIONS] Migration runner failed, entering degraded state:', {
                    dbFilePath: sanitizeUserPaths(options.dbFilePath),
                    initialVersion,
                    targetVersion: CURRENT_SCHEMA_VERSION,
                    errorChain: extractSanitizedCauseChain(err)
                });
                isDegradedState = true;
                migrationFailureEpoch++;
                return (cachedDb || data) as LibraryDatabase;
            }
        })();

        inFlightMigration = migrationPromise;
        migrationPromise
            .finally(() => {
                if (inFlightMigration === migrationPromise) {
                    inFlightMigration = null;
                }
            })
            .catch(() => {});

        return await migrationPromise;
    };

    const saveDB = (db: any) => serializedQueue(() => persistDbDirectly(db));

    const context = {
        categoryState: options.categoryState,
        defaultGamesDir: options.defaultGamesDir,
        dialog: options.dialog,
        folderPickerSeam: options.folderPickerSeam,
        folderPicker,
        fs: options.fs,
        fsSync: options.fsSync,
        dbFilePath: options.dbFilePath,
        targetPlatform,
        logger: hostLogger,
        migrations: options.migrations,
        loadDB,
        saveDB: persistDbDirectly,
        persistDbDirectly,
        isDegraded,
        queue: serializedQueue
    };

    const configManagerContext = {
        ...context,
        fs: adaptedFs
    };

    return {
        addPlaytime: (gameKey: string, durationMs: number) => serializedQueue(() => addPlaytime(context, gameKey, durationMs)),
        finalizeTrackedSession: (gameKey: string, durationMs: number, endedAt: number, exePath?: string, sessionId?: string) => serializedQueue(() => finalizeTrackedSession(context, gameKey, durationMs, endedAt, exePath, sessionId)),
        getGameRecord: (gameKey: string) => getGameRecord(context, gameKey),
        loadGamesForConfig: (config: any, targetPlatform?: PlatformInput) => loadGamesForConfig(context, config, targetPlatform || context.targetPlatform),
        renameGame: (gameKey: string, newName: string) => serializedQueue(() => renameGame(context, gameKey, newName)),
        resolveLibraryConfig: (targetPlatform?: PlatformInput) =>
            serializedQueue(() =>
                resolveLibraryConfig(configManagerContext, targetPlatform, {
                    forceWelcomeSetup: process.argv.some(
                        (arg) => arg.toLowerCase() === '--welcome' || arg.toLowerCase() === '-w'
                    )
                })
            ),
        resolveLibraryFolderToOpen: () => resolveLibraryFolderToOpen(configManagerContext),
        setSaveFolderOverride: (gameKey: string, folderPath: string) => serializedQueue(() => setSaveFolderOverride(context, gameKey, folderPath)),
        getGameEs3Password: (gameKey: string) => getGameEs3Password(context, gameKey),
        setGameEs3Password: (gameKey: string, password: string | null) => serializedQueue(() => setGameEs3Password(context, gameKey, password)),
        setupLibrary: (type: 'default' | 'custom', targetPlatform?: PlatformInput) => setupLibrary(configManagerContext, type, targetPlatform),
        addLibraryPath: (targetPlatform?: PlatformInput) => addLibraryPath(configManagerContext, targetPlatform),
        removeLibraryPath: (path: string, targetPlatform?: PlatformInput) => removeLibraryPath(configManagerContext, path, targetPlatform),
        changeLibraryPath: (oldPath: string, targetPlatform?: PlatformInput) => changeLibraryPath(configManagerContext, oldPath, targetPlatform),
        toggleFavorite: (gameKey: string, targetFavorite?: boolean) => serializedQueue(() => toggleFavorite(context, gameKey, targetFavorite)),
        hideGame: (gameKey: string) => serializedQueue(() => hideGame(context, gameKey)),
        unhideGame: (gameKey: string) => serializedQueue(() => unhideGame(context, gameKey)),
        listHiddenGames: () => listHiddenGames(context),
        setGameAddonConfig: (gameKey: string, config: GameAddonConfig) =>
            serializedQueue(() => setGameAddonConfig(context, gameKey, config)),
        removeGameAddonConfig: (gameKey: string, addonId: string) =>
            serializedQueue(() => removeGameAddonConfig(context, gameKey, addonId)),
        pruneAddonFromAllGames: (addonId: string) =>
            serializedQueue(() => pruneAddonFromAllGames(context, addonId)),
        getPendingMigratedAddons: async (): Promise<string[]> => {
            const db = await loadDB();
            if (isDegraded()) {
                return [];
            }
            if (!Array.isArray(db.pendingMigratedAddons)) {
                return [];
            }
            return db.pendingMigratedAddons.filter(
                (id): id is string => typeof id === 'string' && id.trim().length > 0
            );
        },
        clearPendingMigratedAddon: (addonId: string): Promise<void> =>
            serializedQueue(async () => {
                const db = await loadDB();
                if (isDegraded() || !Array.isArray(db.pendingMigratedAddons)) {
                    return;
                }
                const filtered = db.pendingMigratedAddons.filter(
                    (id): id is string => typeof id === 'string' && id.trim().length > 0 && id !== addonId
                );
                if (filtered.length === db.pendingMigratedAddons.length) {
                    return;
                }
                if (filtered.length === 0) {
                    delete db.pendingMigratedAddons;
                } else {
                    db.pendingMigratedAddons = filtered;
                }
                await persistDbDirectly(db);
            }),
        setFolderAlias: (folderPath: string, alias: string, targetPlatform?: PlatformInput) => serializedQueue(() => setFolderAlias(context, folderPath, alias, targetPlatform || context.targetPlatform)),
        updateLibraryConfig: (updates: any, targetPlatform?: PlatformInput) => serializedQueue(() => updateLibraryConfig(configManagerContext, updates, targetPlatform)),
        addManualGameCore: (targetPath: string, options?: actions.AddManualGameOptions) =>
            addManualGameCore(context, targetPath, options),
        addManualGame: (options?: { folderPath?: string; targetPlatform?: PlatformInput } | string) => {
            const normalizedOpts = typeof options === 'string' ? { folderPath: options.trim() } : (options ?? {});
            return addManualGame(context, { ...normalizedOpts, targetPlatform: normalizedOpts.targetPlatform || context.targetPlatform });
        },
        saveDB,
        loadDB,
        isDegraded,
        getDbFilePath: () => options.dbFilePath
    };
}
