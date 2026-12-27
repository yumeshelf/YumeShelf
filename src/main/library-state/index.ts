import {
  collectGameCandidatesDetailed as engineCollectGameCandidatesDetailed,
  dedupeCandidates,
  isRecognizedExecutable,
  pickPreferredExecutable,
  type CandidateGame,
  type DetailedScanResult,
  type ScanOptions,
  type ScannerFileSystem,
} from '@yumeshelf/engine';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_LIBRARY_MAX_DEPTH,
  MAX_COMMITTED_SESSION_IDS,
  MAX_LIBRARY_MAX_DEPTH,
  MIN_LIBRARY_MAX_DEPTH,
  addLibraryPath,
  addManualGameCore,
  addPlaytime,
  buildLogicalGameId,
  changeLibraryPath,
  clampLibraryMaxDepth,
  createLibraryStore,
  finalizeTrackedSession,
  getGameEs3Password,
  getGameRecord,
  hideGame,
  listHiddenGames,
  loadGamesForConfig,
  mergeGameAddons,
  normalizeGameAddons,
  normalizeLibraryConfigShape,
  pruneAddonFromAllGames,
  removeGameAddonConfig,
  removeLibraryPath,
  renameGame,
  resolveLibraryConfig,
  resolveLibraryFolderToOpen,
  runStorageMigrations,
  setFolderAlias,
  setGameAddonConfig,
  setGameEs3Password,
  setSaveFolderOverride,
  setupLibrary,
  toggleFavorite,
  unhideGame,
  updateLibraryConfig,
  type AddManualGameCoreResult,
  type AddManualGameOptions,
  type ArchivedGameReason,
  type ArchivedGameRecord,
  type CategoryStatePort,
  type FinalizeTrackedSessionResult,
  type FolderPickerOptions,
  type FolderPickerPort,
  type HiddenGameReason,
  type HiddenGameRecord,
  type HiddenGameSummary,
  type LibraryActionContext,
  type LibraryConfig,
  type LibraryConfigManagerContext,
  type LibraryDatabase,
  type LibraryLogger,
  type LogicalGame,
  type StorageMigrationFunction,
  type StoredGameRecord,
} from '@yumeshelf/library';
import {
  createNodeLibraryFileSystem,
  type NodeLibraryFsPromisesLike,
} from '@yumeshelf/library/node';
import {
  isSubsumedBy,
  resolvePlatform,
  type PlatformInput,
} from '@yumeshelf/library/identity';
import type { GameAddonConfig } from '@yumeshelf/addons';
import { createSanitizedLibraryHostLogger } from '../core/library-host-logger';
import { resilientRename } from '../core/resilient-rename';

export async function collectGameCandidatesDetailed(
  fs: ScannerFileSystem,
  libraryPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  targetPlatform: NodeJS.Platform = process.platform,
  options?: ScanOptions
): Promise<DetailedScanResult> {
  return engineCollectGameCandidatesDetailed(
    fs,
    libraryPath,
    currentPath,
    depth,
    maxDepth,
    targetPlatform,
    {
      logger: createSanitizedLibraryHostLogger(),
      ...options,
    }
  );
}

export async function collectGameCandidates(
  fs: ScannerFileSystem,
  libraryPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  targetPlatform: NodeJS.Platform = process.platform,
  options?: ScanOptions
): Promise<CandidateGame[]> {
  return (
    await collectGameCandidatesDetailed(
      fs,
      libraryPath,
      currentPath,
      depth,
      maxDepth,
      targetPlatform,
      options
    )
  ).candidates;
}

export {
  MAX_LIBRARY_MAX_DEPTH,
  MIN_LIBRARY_MAX_DEPTH,
  DEFAULT_LIBRARY_MAX_DEPTH,
  clampLibraryMaxDepth,
  isRecognizedExecutable,
  pickPreferredExecutable,
  dedupeCandidates,
  type DetailedScanResult,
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
  type StoredGameRecord,
};

export interface HostDialogResult {
  canceled?: boolean;
  filePaths?: string[];
}

export interface HostDialogOpenOptions {
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
  properties?: Array<
    'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles' | 'createDirectory'
  >;
}

export interface HostDialogPort {
  showOpenDialog?: (
    options: HostDialogOpenOptions
  ) => Promise<HostDialogResult | string[] | undefined>;
}

export type HostCategoryStatePort = Omit<CategoryStatePort, 'saveCategoryState'> & {
  saveCategoryState?: (
    nextState: Parameters<NonNullable<CategoryStatePort['saveCategoryState']>>[0]
  ) => Promise<unknown>;
};

/**
 * Shared Electron host context interface for library state operations.
 */
export interface LibraryContext {
  categoryState?: HostCategoryStatePort | null;
  defaultGamesDir: string;
  dialog?: HostDialogPort | null;
  fs?: NodeLibraryFsPromisesLike | null;
  fsSync?: unknown;
  dbFilePath: string;
  targetPlatform?: PlatformInput;
  folderPickerSeam?: (options?: FolderPickerOptions) => Promise<string[] | undefined>;
  loadDB?: () => Promise<Record<string, unknown> | LibraryDatabase>;
  saveDB?: (db: LibraryDatabase) => Promise<void>;
  retryCount?: number;
  retryDelayMs?: number;
  migrations?: Readonly<Record<number, StorageMigrationFunction>>;
}

export interface AddManualGameHostContext {
  categoryState?: LibraryActionContext['categoryState'];
  defaultGamesDir?: string;
  dialog?: HostDialogPort | null;
  fs?: NodeLibraryFsPromisesLike | null;
  fsSync?: unknown;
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

function adaptFolderPicker(options: LibraryContext): FolderPickerPort | null {
  if (typeof options.folderPickerSeam === 'function') {
    return async (pickerOptions) => {
      const result = await options.folderPickerSeam!(pickerOptions);
      return Array.isArray(result) ? result : undefined;
    };
  }
  if (typeof options.dialog?.showOpenDialog === 'function') {
    return async (pickerOptions) => {
      const result = await options.dialog!.showOpenDialog!(
        (pickerOptions ?? {}) as HostDialogOpenOptions
      );
      if (Array.isArray(result)) {
        return result;
      }
      return result?.canceled ? undefined : result?.filePaths;
    };
  }
  return null;
}

function toNodeFsOrNull(
  fsImpl: NodeLibraryFsPromisesLike | null | undefined
): NodeLibraryFsPromisesLike | null {
  return fsImpl ?? null;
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

  const adaptedFs = createNodeLibraryFileSystem(toNodeFsOrNull(context.fs), (src, dest) =>
    resilientRename(src, dest)
  );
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
    queue: context.queue,
  };

  const fallbackDefault =
    (await resolveLibraryFolderToOpen(configContext)) || config.libraryPaths[0];
  const defaultPath = validatedEnclosing || fallbackDefault;

  const normPlatform = resolvePlatform(targetPlatform);
  let filters: { name: string; extensions: string[] }[];
  if (normPlatform === 'win32') {
    filters = [
      { name: 'Executables', extensions: ['exe'] },
      { name: 'All Files', extensions: ['*'] },
    ];
  } else if (normPlatform === 'darwin') {
    filters = [
      { name: 'Applications', extensions: ['app'] },
      { name: 'All Files', extensions: ['*'] },
    ];
  } else {
    filters = [{ name: 'All Files', extensions: ['*'] }];
  }

  let result: HostDialogResult | string[] | undefined;
  try {
    result = await dialog.showOpenDialog({
      defaultPath,
      filters,
      properties: ['openFile'],
    });
  } catch (err: unknown) {
    console.error('[ADD_MANUAL_GAME] Open dialog failed:', { error: err, defaultPath });
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const filePaths = Array.isArray(result) ? result : result?.filePaths;
  const canceled = !Array.isArray(result) && result?.canceled === true;
  if (canceled || !filePaths || filePaths.length === 0 || !filePaths[0]) {
    return { ok: false, canceled: true };
  }

  const selectedPath = filePaths[0];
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
    hasCommittedSessionId: context.hasCommittedSessionId,
  };
  return await addManualGameCore(actionContext, selectedPath, {
    enclosingFolderPath: validatedEnclosing,
    targetPlatform,
  });
}

function adaptCategoryState(
  categoryState: HostCategoryStatePort | null | undefined
): CategoryStatePort | null {
  if (!categoryState) {
    return null;
  }
  return {
    ...(typeof categoryState.loadCategoryState === 'function'
      ? { loadCategoryState: () => categoryState.loadCategoryState!() }
      : {}),
    ...(typeof categoryState.saveCategoryState === 'function'
      ? {
          saveCategoryState: async (nextState) => {
            await categoryState.saveCategoryState!(nextState);
          },
        }
      : {}),
    ...(typeof categoryState.isDegraded === 'function'
      ? { isDegraded: () => categoryState.isDegraded!() }
      : {}),
  };
}

export function createLibraryState(options: LibraryContext) {
  const targetPlatform = options.targetPlatform || (process.platform as PlatformInput);
  const hostLogger = createSanitizedLibraryHostLogger();
  const adaptedCategoryState = adaptCategoryState(options.categoryState);
  const adaptedFs = createNodeLibraryFileSystem(toNodeFsOrNull(options.fs), (src, dest) =>
    resilientRename(src, dest)
  );
  const folderPicker = adaptFolderPicker(options);
  const forceWelcomeSetup = process.argv.some(
    (arg) => arg.toLowerCase() === '--welcome' || arg.toLowerCase() === '-w'
  );

  const store = createLibraryStore({
    fs: adaptedFs,
    dbFilePath: options.dbFilePath,
    categoryState: adaptedCategoryState,
    defaultGamesDir: options.defaultGamesDir,
    folderPicker,
    targetPlatform,
    logger: hostLogger,
    retryCount: options.retryCount,
    retryDelayMs: options.retryDelayMs,
    migrations: options.migrations,
    loadDB: options.loadDB,
    saveDB: options.saveDB,
  });

  const hostManualGameContext: AddManualGameHostContext = {
    categoryState: adaptedCategoryState,
    defaultGamesDir: options.defaultGamesDir,
    dialog: options.dialog,
    fs: options.fs,
    targetPlatform,
    logger: hostLogger,
    loadDB: () => store.loadDB(),
    saveDB: (db: LibraryDatabase) => store.persistDbDirectly(db),
    persistDbDirectly: (db: LibraryDatabase) => store.persistDbDirectly(db),
    isDegraded: () => store.isDegraded(),
    queue: store.queue,
    getLogicalGameKeys: (logicalId: string) => store.getLogicalGameKeys(logicalId),
    hasCommittedSessionId: (sessionId: string) => store.hasCommittedSessionId(sessionId),
  };

  return {
    addPlaytime: (gameKey: string, durationMs: number) => store.addPlaytime(gameKey, durationMs),
    finalizeTrackedSession: (
      gameKey: string,
      durationMs: number,
      endedAt: number,
      exePath?: string,
      sessionId?: string
    ) => store.finalizeTrackedSession(gameKey, durationMs, endedAt, exePath, sessionId),
    getGameRecord: (gameKey: string) => store.getGameRecord(gameKey),
    loadGamesForConfig: (
      config: Partial<LibraryConfig> | LibraryConfig | unknown,
      callTargetPlatform?: PlatformInput
    ) => store.loadGamesForConfig(config, callTargetPlatform || targetPlatform),
    renameGame: (gameKey: string, newName: string) => store.renameGame(gameKey, newName),
    resolveLibraryConfig: (callTargetPlatform?: PlatformInput) =>
      store.resolveLibraryConfig(callTargetPlatform, { forceWelcomeSetup }),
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
    updateLibraryConfig: (
      updates: Partial<LibraryConfig>,
      callTargetPlatform?: PlatformInput
    ) => store.updateLibraryConfig(updates, callTargetPlatform),
    addManualGameCore: (targetPath: string, addOptions?: AddManualGameOptions) =>
      store.addManualGameCore(targetPath, addOptions),
    addManualGame: (
      addOptions?: { folderPath?: string; targetPlatform?: PlatformInput } | string
    ) => {
      const normalizedOpts =
        typeof addOptions === 'string' ? { folderPath: addOptions.trim() } : (addOptions ?? {});
      return addManualGame(hostManualGameContext, {
        ...normalizedOpts,
        targetPlatform: normalizedOpts.targetPlatform || targetPlatform,
      });
    },
    saveDB: (db: LibraryDatabase) => store.saveDB(db),
    loadDB: () => store.loadDB(),
    isDegraded: () => store.isDegraded(),
    getDbFilePath: () => store.getDbFilePath(),
  };
}

export type LibraryStateService = ReturnType<typeof createLibraryState>;
