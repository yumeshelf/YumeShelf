import * as scanner from './scanner';
import * as actions from './actions';
import {
    CURRENT_SCHEMA_VERSION,
    MAX_COMMITTED_SESSION_IDS,
    createLibraryStore,
    loadGamesForConfig,
    runStorageMigrations,
    buildLogicalGameId,
    normalizeGameAddons,
    mergeGameAddons,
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
    type LibraryFileHandle,
    type StorageMigrationFunction,
    type StoredGameRecord
} from '@yumeshelf/library';
import type { PlatformInput } from '../../shared/path-subsumption';
import type { GameAddonConfig } from '@yumeshelf/addons';
import { createSanitizedLibraryHostLogger } from '../core/library-host-logger';
import { extractSanitizedCauseChain } from '../../shared/path-sanitizer';
import type { LibraryLogger } from '@yumeshelf/library';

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
    type ArchivedGameRecord,
    type ArchivedGameReason,
    type HiddenGameRecord,
    type HiddenGameReason,
    type LibraryDatabase,
    type StorageMigrationFunction,
    type StoredGameRecord
};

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

    // Legacy `src/main/library-state/actions.ts` mutates objects returned by `loadDB()`
    // in place until Ticket 04.1 migrates actions to COW inside `@yumeshelf/library`.
    // Clone cached frozen snapshots here to avoid strict-mode TypeError on mutation.
    const legacyActionsContext = {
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
        loadDB: async () => structuredClone(await store.loadDB()) as LibraryDatabase,
        saveDB: (db: LibraryDatabase) => store.persistDbDirectly(db),
        persistDbDirectly: (db: LibraryDatabase) => store.persistDbDirectly(db),
        isDegraded: () => store.isDegraded(),
        queue: store.queue
    };

    return {
        addPlaytime: (gameKey: string, durationMs: number) =>
            store.queue(() => addPlaytime(legacyActionsContext, gameKey, durationMs)),
        finalizeTrackedSession: (
            gameKey: string,
            durationMs: number,
            endedAt: number,
            exePath?: string,
            sessionId?: string
        ) =>
            store.queue(() =>
                finalizeTrackedSession(
                    legacyActionsContext,
                    gameKey,
                    durationMs,
                    endedAt,
                    exePath,
                    sessionId
                )
            ),
        getGameRecord: (gameKey: string) => getGameRecord(legacyActionsContext, gameKey),
        loadGamesForConfig: (config: any, callTargetPlatform?: PlatformInput) =>
            store.loadGamesForConfig(config, callTargetPlatform || targetPlatform),
        renameGame: (gameKey: string, newName: string) =>
            store.queue(() => renameGame(legacyActionsContext, gameKey, newName)),
        resolveLibraryConfig: (callTargetPlatform?: PlatformInput) =>
            store.resolveLibraryConfig(callTargetPlatform, {
                forceWelcomeSetup: process.argv.some(
                    (arg) => arg.toLowerCase() === '--welcome' || arg.toLowerCase() === '-w'
                )
            }),
        resolveLibraryFolderToOpen: () => store.resolveLibraryFolderToOpen(),
        setSaveFolderOverride: (gameKey: string, folderPath: string) =>
            store.queue(() => setSaveFolderOverride(legacyActionsContext, gameKey, folderPath)),
        getGameEs3Password: (gameKey: string) => getGameEs3Password(legacyActionsContext, gameKey),
        setGameEs3Password: (gameKey: string, password: string | null) =>
            store.queue(() => setGameEs3Password(legacyActionsContext, gameKey, password)),
        setupLibrary: (type: 'default' | 'custom', callTargetPlatform?: PlatformInput) =>
            store.setupLibrary(type, callTargetPlatform),
        addLibraryPath: (callTargetPlatform?: PlatformInput) =>
            store.addLibraryPath(callTargetPlatform),
        removeLibraryPath: (targetPath: string, callTargetPlatform?: PlatformInput) =>
            store.removeLibraryPath(targetPath, callTargetPlatform),
        changeLibraryPath: (oldPath: string, callTargetPlatform?: PlatformInput) =>
            store.changeLibraryPath(oldPath, callTargetPlatform),
        toggleFavorite: (gameKey: string, targetFavorite?: boolean) =>
            store.queue(() => toggleFavorite(legacyActionsContext, gameKey, targetFavorite)),
        hideGame: (gameKey: string) =>
            store.queue(() => hideGame(legacyActionsContext, gameKey)),
        unhideGame: (gameKey: string) =>
            store.queue(() => unhideGame(legacyActionsContext, gameKey)),
        listHiddenGames: () => listHiddenGames(legacyActionsContext),
        setGameAddonConfig: (gameKey: string, config: GameAddonConfig) =>
            store.queue(() => setGameAddonConfig(legacyActionsContext, gameKey, config)),
        removeGameAddonConfig: (gameKey: string, addonId: string) =>
            store.queue(() => removeGameAddonConfig(legacyActionsContext, gameKey, addonId)),
        pruneAddonFromAllGames: (addonId: string) =>
            store.queue(() => pruneAddonFromAllGames(legacyActionsContext, addonId)),
        getPendingMigratedAddons: () => store.getPendingMigratedAddons(),
        clearPendingMigratedAddon: (addonId: string) => store.clearPendingMigratedAddon(addonId),
        setFolderAlias: (
            folderPath: string,
            alias: string,
            callTargetPlatform?: PlatformInput
        ) =>
            store.queue(() =>
                setFolderAlias(
                    legacyActionsContext,
                    folderPath,
                    alias,
                    callTargetPlatform || targetPlatform
                )
            ),
        updateLibraryConfig: (updates: any, callTargetPlatform?: PlatformInput) =>
            store.updateLibraryConfig(updates, callTargetPlatform),
        addManualGameCore: (targetPath: string, addOptions?: actions.AddManualGameOptions) =>
            addManualGameCore(legacyActionsContext, targetPath, addOptions),
        addManualGame: (
            addOptions?: { folderPath?: string; targetPlatform?: PlatformInput } | string
        ) => {
            const normalizedOpts =
                typeof addOptions === 'string'
                    ? { folderPath: addOptions.trim() }
                    : (addOptions ?? {});
            return addManualGame(legacyActionsContext, {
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
