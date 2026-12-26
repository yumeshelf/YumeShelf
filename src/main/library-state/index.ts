import * as scanner from './scanner';
import {
    CURRENT_SCHEMA_VERSION,
    MAX_COMMITTED_SESSION_IDS,
    createLibraryStore,
    loadGamesForConfig,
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
    setFolderAlias,
    resolveLibraryFolderToOpen,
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
    addManualGameCore,
    hideGame,
    unhideGame,
    listHiddenGames,
    type AddManualGameCoreResult,
    type AddManualGameOptions,
    type ArchivedGameRecord,
    type ArchivedGameReason,
    type FinalizeTrackedSessionResult,
    type FolderPickerPort,
    type HiddenGameRecord,
    type HiddenGameReason,
    type HiddenGameSummary,
    type ILibraryFileSystem,
    type LibraryActionContext,
    type LibraryConfigManagerContext,
    type LibraryDatabase,
    type LibraryFileHandle,
    type LibraryLogger,
    type LogicalGame,
    type StorageMigrationFunction,
    type StoredGameRecord
} from '@yumeshelf/library';
import {
    isSubsumedBy,
    resolvePlatform,
    type PlatformInput
} from '../../shared/path-subsumption';
import type { GameAddonConfig } from '@yumeshelf/addons';
import { createSanitizedLibraryHostLogger } from '../core/library-host-logger';
import { extractSanitizedCauseChain } from '../../shared/path-sanitizer';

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
    loadGamesForConfig,
    resolveLibraryConfig,
    setupLibrary,
    addLibraryPath,
    removeLibraryPath,
    changeLibraryPath,
    updateLibraryConfig,
    resolveLibraryFolderToOpen,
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
    hideGame,
    unhideGame,
    listHiddenGames,
    type AddManualGameCoreResult,
    type AddManualGameOptions,
    type ArchivedGameRecord,
    type ArchivedGameReason,
    type FinalizeTrackedSessionResult,
    type HiddenGameRecord,
    type HiddenGameReason,
    type HiddenGameSummary,
    type LibraryDatabase,
    type StorageMigrationFunction,
    type StoredGameRecord
};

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

export interface AddManualGameHostContext {
    categoryState?: LibraryActionContext['categoryState'];
    defaultGamesDir?: string;
    dialog?: { showOpenDialog?: (options: Record<string, unknown>) => Promise<{ canceled?: boolean; filePaths?: string[] }> } | null;
    fs?: any;
    fsSync?: any;
    targetPlatform?: PlatformInput;
    logger?: LibraryLogger;
    loadDB: () => Promise<Readonly<LibraryDatabase>>;
    saveDB: (db: LibraryDatabase) => Promise<void>;
    persistDbDirectly?: (db: LibraryDatabase) => Promise<void>;
    isDegraded?: () => boolean;
    queue?: <T>(task: () => Promise<T>) => Promise<T>;
    getLogicalGameKeys?: (logicalId: string) => readonly string[];
    hasCommittedSessionId?: (sessionId: string) => boolean;
}

function wrapHostHandle(handle: any): LibraryFileHandle {
    return {
        writeFile: (data: string, encoding: BufferEncoding = 'utf8') =>
            handle.writeFile(data, encoding),
        sync: () => handle.sync(),
        close: () => handle.close(),
        ...(typeof handle.read === 'function'
            ? {
                  read: (
                      buffer: number | Uint8Array | Buffer,
                      offset?: number,
                      length?: number,
                      position?: number | null
                  ) => handle.read(buffer, offset, length, position)
              }
            : {}),
        ...(typeof handle.readFile === 'function'
            ? {
                  readFile: (opts?: { encoding?: BufferEncoding }) => handle.readFile(opts)
              }
            : {})
    };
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
        ...(typeof fsAsync?.open === 'function'
            ? {
                  open: async (filePath: string, flags: string) =>
                      wrapHostHandle(await fsAsync.open(filePath, flags))
              }
            : {}),
        ...(typeof fsAsync?.readFile === 'function'
            ? {
                  readFile: ((filePath: string, encoding?: BufferEncoding) =>
                      encoding !== undefined
                          ? fsAsync.readFile(filePath, encoding)
                          : fsAsync.readFile(filePath)) as ILibraryFileSystem['readFile']
              }
            : {}),
        ...(typeof fsAsync?.readdir === 'function'
            ? {
                  readdir: (dirPath: string, opts?: { withFileTypes?: boolean }) =>
                      opts?.withFileTypes
                          ? fsAsync.readdir(dirPath, { withFileTypes: true })
                          : fsAsync.readdir(dirPath)
              }
            : {}),
        ...(typeof fsAsync?.realpath === 'function'
            ? {
                  realpath: (filePath: string) => fsAsync.realpath(filePath)
              }
            : {}),
        ...(typeof fsAsync?.stat === 'function'
            ? {
                  stat: (filePath: string) => fsAsync.stat(filePath)
              }
            : {}),
        ...(typeof fsAsync?.chmod === 'function'
            ? {
                  chmod: (filePath: string, mode: number) => fsAsync.chmod(filePath, mode)
              }
            : {}),
        ...(typeof fsAsync?.rename === 'function'
            ? {
                  rename: (oldPath: string, newPath: string) => fsAsync.rename(oldPath, newPath)
              }
            : {}),
        ...(typeof fsAsync?.copyFile === 'function'
            ? {
                  copyFile: (src: string, dest: string) => fsAsync.copyFile(src, dest)
              }
            : {}),
        ...(typeof fsAsync?.unlink === 'function'
            ? {
                  unlink: (filePath: string) => fsAsync.unlink(filePath)
              }
            : {}),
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
        ...(typeof fsAsync?.access === 'function'
            ? {
                  access: (p: string) => fsAsync.access(p)
              }
            : {})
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

function createLibraryStateHostLogger(): LibraryLogger {
    const baseLogger = createSanitizedLibraryHostLogger();
    const wrapContext = (
        context?: Readonly<Record<string, unknown>>
    ): Readonly<Record<string, unknown>> | undefined => {
        if (!context || typeof context.error !== 'string') {
            return context;
        }
        const { error, ...rest } = context;
        return {
            ...rest,
            errorChain: extractSanitizedCauseChain(error)
        };
    };
    return {
        debug: (message, context) => baseLogger.debug?.(message, wrapContext(context)),
        info: (message, context) => baseLogger.info?.(message, wrapContext(context)),
        warn: (message, context) => baseLogger.warn?.(message, wrapContext(context)),
        error: (message, context) => baseLogger.error?.(message, wrapContext(context))
    };
}

export async function addManualGame(
    context: AddManualGameHostContext,
    options?: { folderPath?: string; targetPlatform?: PlatformInput } | string
): Promise<{ ok: boolean; game?: LogicalGame; canceled?: boolean; error?: string }> {
    const normalizedOpts =
        typeof options === 'string' ? { folderPath: options.trim() } : (options ?? {});

    if (context.isDegraded?.() === true) {
        console.warn('[LIBRARY_STATE][ADD_MANUAL_GAME] Operation aborted: database is in DEGRADED state');
        return { ok: false, error: 'degraded-database' };
    }

    const db = await context.loadDB();

    if (context.isDegraded?.() === true) {
        console.warn('[LIBRARY_STATE][ADD_MANUAL_GAME] Operation aborted: database is in DEGRADED state');
        return { ok: false, error: 'degraded-database' };
    }

    const targetPlatform = normalizedOpts.targetPlatform || context.targetPlatform;
    const config = normalizeLibraryConfigShape(db?.config, targetPlatform);

    if (!config.libraryPaths || config.libraryPaths.length === 0) {
        console.warn(
            '[LIBRARY_STATE][ADD_MANUAL_GAME] Aborted: no library paths configured in library.',
            { configuredRoots: config.libraryPaths }
        );
        return { ok: false, error: 'outside-library' };
    }

    const { dialog } = context;
    if (!dialog?.showOpenDialog) {
        console.warn(
            '[LIBRARY_STATE][ADD_MANUAL_GAME] Native directory open dialog is unavailable in current runtime context.',
            { targetPlatform }
        );
        return { ok: false, error: 'dialog-unavailable' };
    }

    const rawFolderPath = normalizedOpts.folderPath;
    const explicitFolderPath =
        typeof rawFolderPath === 'string' &&
        rawFolderPath.trim().length > 0 &&
        !/\0|\r|\n/.test(rawFolderPath) &&
        !['__proto__', 'constructor', 'prototype'].includes(rawFolderPath.trim())
            ? rawFolderPath.trim()
            : undefined;

    const validatedEnclosing =
        explicitFolderPath &&
        config.libraryPaths.some((r: string) => isSubsumedBy(explicitFolderPath, r, targetPlatform))
            ? explicitFolderPath
            : undefined;

    const adaptedFs = adaptLibraryFs(context.fs, context.fsSync);
    const configContext: LibraryConfigManagerContext = {
        categoryState: context.categoryState,
        defaultGamesDir: context.defaultGamesDir,
        fs: adaptedFs,
        targetPlatform,
        logger: context.logger,
        loadDB: async () => (await context.loadDB()) as LibraryDatabase,
        saveDB: context.persistDbDirectly ?? context.saveDB,
        persistDbDirectly: context.persistDbDirectly,
        isDegraded: context.isDegraded,
        queue: context.queue
    };

    const fallbackDefault =
        (await resolveLibraryFolderToOpen(configContext)) || config.libraryPaths[0];
    const defaultPath = validatedEnclosing || fallbackDefault;

    const normPlatform = resolvePlatform(targetPlatform);
    let filters: { name: string; extensions: string[] }[];
    if (normPlatform === 'win32') {
        filters = [
            { name: 'Executables', extensions: ['exe'] },
            { name: 'All Files', extensions: ['*'] }
        ];
    } else if (normPlatform === 'darwin') {
        filters = [
            { name: 'Applications', extensions: ['app'] },
            { name: 'All Files', extensions: ['*'] }
        ];
    } else {
        filters = [{ name: 'All Files', extensions: ['*'] }];
    }

    let result: { canceled?: boolean; filePaths?: string[] };
    try {
        result = await dialog.showOpenDialog({
            defaultPath,
            filters,
            properties: ['openFile']
        });
    } catch (err) {
        console.error('[ADD_MANUAL_GAME] Open dialog failed:', { error: err, defaultPath });
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    if (
        result.canceled === true ||
        !result.filePaths ||
        result.filePaths.length === 0 ||
        !result.filePaths[0]
    ) {
        return { ok: false, canceled: true };
    }

    const selectedPath = result.filePaths[0];
    const actionContext: LibraryActionContext = {
        categoryState: context.categoryState,
        fs: adaptedFs,
        targetPlatform,
        logger: context.logger,
        loadDB: context.loadDB,
        saveDB: context.persistDbDirectly ?? context.saveDB,
        persistDbDirectly: context.persistDbDirectly,
        isDegraded: context.isDegraded,
        queue: context.queue,
        getLogicalGameKeys: context.getLogicalGameKeys,
        hasCommittedSessionId: context.hasCommittedSessionId
    };
    return await addManualGameCore(actionContext, selectedPath, {
        enclosingFolderPath: validatedEnclosing,
        targetPlatform
    });
}

export function createLibraryState(options: LibraryContext) {
    const targetPlatform = options.targetPlatform || (process.platform as PlatformInput);
    const hostLogger = createLibraryStateHostLogger();
    const adaptedFs = adaptLibraryFs(options.fs, options.fsSync);
    const folderPicker = adaptFolderPicker(options);

    const store = createLibraryStore({
        fs: adaptedFs,
        dbFilePath: options.dbFilePath,
        categoryState: options.categoryState,
        defaultGamesDir: options.defaultGamesDir,
        folderPicker,
        targetPlatform,
        logger: hostLogger,
        retryCount: options.retryCount,
        retryDelayMs: options.retryDelayMs,
        migrations: options.migrations,
        loadDB: options.loadDB,
        saveDB: options.saveDB
    });

    const hostManualGameContext: AddManualGameHostContext = {
        categoryState: options.categoryState,
        defaultGamesDir: options.defaultGamesDir,
        dialog: options.dialog,
        fs: options.fs,
        fsSync: options.fsSync,
        targetPlatform,
        logger: hostLogger,
        loadDB: () => store.loadDB(),
        saveDB: (db: LibraryDatabase) => store.persistDbDirectly(db),
        persistDbDirectly: (db: LibraryDatabase) => store.persistDbDirectly(db),
        isDegraded: () => store.isDegraded(),
        queue: store.queue,
        getLogicalGameKeys: (logicalId: string) => store.getLogicalGameKeys(logicalId),
        hasCommittedSessionId: (sessionId: string) => store.hasCommittedSessionId(sessionId)
    };

    return {
        addPlaytime: (gameKey: string, durationMs: number) =>
            store.addPlaytime(gameKey, durationMs),
        finalizeTrackedSession: (
            gameKey: string,
            durationMs: number,
            endedAt: number,
            exePath?: string,
            sessionId?: string
        ) =>
            store.finalizeTrackedSession(gameKey, durationMs, endedAt, exePath, sessionId),
        getGameRecord: (gameKey: string) => store.getGameRecord(gameKey),
        loadGamesForConfig: (config: any, callTargetPlatform?: PlatformInput) =>
            store.loadGamesForConfig(config, callTargetPlatform || targetPlatform),
        renameGame: (gameKey: string, newName: string) => store.renameGame(gameKey, newName),
        resolveLibraryConfig: (callTargetPlatform?: PlatformInput) =>
            store.resolveLibraryConfig(callTargetPlatform, {
                forceWelcomeSetup: process.argv.some(
                    (arg) => arg.toLowerCase() === '--welcome' || arg.toLowerCase() === '-w'
                )
            }),
        resolveLibraryFolderToOpen: () => store.resolveLibraryFolderToOpen(),
        setSaveFolderOverride: (gameKey: string, folderPath: string) =>
            store.setSaveFolderOverride(gameKey, folderPath),
        getGameEs3Password: (gameKey: string) => store.getGameEs3Password(gameKey),
        setGameEs3Password: (gameKey: string, password: string | null) =>
            store.setGameEs3Password(gameKey, password),
        setupLibrary: (type: 'default' | 'custom', callTargetPlatform?: PlatformInput) =>
            store.setupLibrary(type, callTargetPlatform),
        addLibraryPath: (callTargetPlatform?: PlatformInput) =>
            store.addLibraryPath(callTargetPlatform),
        removeLibraryPath: (targetPath: string, callTargetPlatform?: PlatformInput) =>
            store.removeLibraryPath(targetPath, callTargetPlatform),
        changeLibraryPath: (oldPath: string, callTargetPlatform?: PlatformInput) =>
            store.changeLibraryPath(oldPath, callTargetPlatform),
        toggleFavorite: (gameKey: string, targetFavorite?: boolean) =>
            store.toggleFavorite(gameKey, targetFavorite),
        hideGame: (gameKey: string) => store.hideGame(gameKey),
        unhideGame: (gameKey: string) => store.unhideGame(gameKey),
        listHiddenGames: () => store.listHiddenGames(),
        setGameAddonConfig: (gameKey: string, config: GameAddonConfig) =>
            store.setGameAddonConfig(gameKey, config),
        removeGameAddonConfig: (gameKey: string, addonId: string) =>
            store.removeGameAddonConfig(gameKey, addonId),
        pruneAddonFromAllGames: (addonId: string) => store.pruneAddonFromAllGames(addonId),
        getPendingMigratedAddons: () => store.getPendingMigratedAddons(),
        clearPendingMigratedAddon: (addonId: string) => store.clearPendingMigratedAddon(addonId),
        setFolderAlias: (
            folderPath: string,
            alias: string,
            callTargetPlatform?: PlatformInput
        ) => store.setFolderAlias(folderPath, alias, callTargetPlatform || targetPlatform),
        updateLibraryConfig: (updates: any, callTargetPlatform?: PlatformInput) =>
            store.updateLibraryConfig(updates, callTargetPlatform),
        addManualGameCore: (targetPath: string, addOptions?: AddManualGameOptions) =>
            store.addManualGameCore(targetPath, addOptions),
        addManualGame: (
            addOptions?: { folderPath?: string; targetPlatform?: PlatformInput } | string
        ) => {
            const normalizedOpts =
                typeof addOptions === 'string'
                    ? { folderPath: addOptions.trim() }
                    : (addOptions ?? {});
            return addManualGame(hostManualGameContext, {
                ...normalizedOpts,
                targetPlatform: normalizedOpts.targetPlatform || targetPlatform
            });
        },
        saveDB: (db: any) => store.saveDB(db),
        loadDB: () => store.loadDB(),
        isDegraded: () => store.isDegraded(),
        getDbFilePath: () => store.getDbFilePath()
    };
}
