export {
  LibraryError,
  type LibraryErrorCode,
  type LibraryErrorOptions,
} from './errors.js';

export {
  NOOP_LOGGER,
  isSensitiveLogKey,
  safeLog,
  type LibraryLogger,
} from './logger.js';

export type {
  ILibraryFileSystem,
  LibraryDirEntry,
  LibraryFileHandle,
  LibraryFileStat,
} from './vfs.js';

export {
  createSerializedQueue,
  quarantineCorruptFile,
  readJsonWithBackupRecovery,
  readJsonWithRetry,
  writeAtomicJson,
  writeAtomicJsonWithBackup,
  writeAtomicString,
  type AtomicWriteOptions,
  type BackupRecoveryOptions,
  type BackupRecoveryResult,
  type QuarantineFileOptions,
} from './storage/atomic-json-store.js';

export {
  CATEGORY_STATE_VERSION,
  DEFAULT_MAX_CATEGORY_DEPTH,
  createCategoryId,
  flattenTree,
  normalizeAssignments,
  normalizeCategoryId,
  normalizeCategoryName,
  normalizeCategoryState,
  normalizeTree,
  pruneAssignments,
  removeCategorySubtree,
  type CategoryAssignments,
  type CategoryNode,
  type CategoryState,
  type CategoryTree,
  type RemoveCategorySubtreeResult,
  type TreeTraversalOptions,
} from './categories/tree-utils.js';

export {
  CategoryStore,
  type CategoryServiceResult,
  type CategoryStoreOptions,
  type CreateCategoryResult,
  type DeleteCategoryResult,
  type FileStatFingerprint,
  type RenameCategoryResult,
} from './categories/category-store.js';

export type {
  AppUpdatesMode,
  ArchivedGameReason,
  ArchivedGameRecord,
  CanonicalizeOptions,
  CategoryStatePort,
  GamePlatform,
  HiddenGameReason,
  HiddenGameRecord,
  LanguagePackUpdatesMode,
  LibraryConfig,
  LibraryDatabase,
  LogicalGame,
  LogicalGameInstance,
  MigrationContext,
  NormalizedGameRecord,
  StorageMigrationFunction,
  StoredGameRecord,
  TitleResolutionConfig,
} from './schema/types.js';

export {
  buildArchiveRestoreMap,
  buildContinuitySignature,
  buildInstanceId,
  buildLogicalGameId,
  buildLogicalGames,
  buildMoveMigrationMap,
  choosePrimaryRecord,
  compareLogicalRecordDepth,
  getExecutableStem,
  mapStoredGamesByFolderPath,
  mergeGameAddons,
  normalizeComparableText,
  normalizeGameAddons,
  normalizeGameRecord,
  normalizeRelativeGameKey,
  type ArchiveRestoreMatch,
  type ArchiveRestoreOptions,
  type LogicalGameIdentityInput,
  type MoveMigrationCandidate,
  type MoveMigrationOptions,
  type StoredGameWithKey,
} from './catalog/continuity.js';

export {
  mergeStoredGameRecords,
  type MergeStoredGameRecordOptions,
  type StoredGameMergeStrategy,
} from './schema/record-merger.js';

export {
  CURRENT_SCHEMA_VERSION,
  MAX_COMMITTED_SESSION_IDS,
  XUNITY_AUTOTRANSLATOR_ADDON_ID,
  canonicalizeStoredGames,
  runStorageMigrations,
} from './schema/migrations.js';

export {
  DEFAULT_LIBRARY_MAX_DEPTH,
  MAX_LIBRARY_MAX_DEPTH,
  MIN_LIBRARY_MAX_DEPTH,
  addLibraryPath,
  changeLibraryPath,
  clampLibraryMaxDepth,
  normalizeLibraryConfigShape,
  removeLibraryPath,
  resolveLibraryConfig,
  resolveLibraryFolderToOpen,
  rewritePathPrefix,
  setFolderAlias,
  setupLibrary,
  updateLibraryConfig,
  type FolderPickerOptions,
  type FolderPickerPort,
  type LibraryConfigManagerContext,
  type ResolveLibraryConfigOptions,
  type SetFolderAliasResult,
} from './catalog/config-manager.js';

export {
  loadGamesForConfig,
  type LibraryLoaderContext,
  type LoadGamesForConfigOptions,
} from './catalog/loader.js';

export {
  createLibraryStore,
  withCategoryRollback,
  type LibraryStore,
  type LibraryStoreLifecycle,
  type LibraryStoreOptions,
} from './catalog/library-store.js';

export {
  assertNotDegraded,
  choosePrimaryEntryDeterministic,
  isValidGameKey,
  persistWithFallback,
  readStoredGames,
  resolveLogicalGroupKeys,
  resolvePrimaryLogicalGameKey,
  type LibraryActionContext,
  type LogicalGroupKeysLookup,
} from './actions/target-resolution.js';

export {
  getGameEs3Password,
  getGameRecord,
  renameGame,
  setGameEs3Password,
  setSaveFolderOverride,
  toggleFavorite,
} from './actions/game-metadata-actions.js';

export {
  hideGame,
  listHiddenGames,
  unhideGame,
  type HiddenGameSummary,
} from './actions/game-visibility-actions.js';

export {
  pruneAddonFromAllGames,
  removeGameAddonConfig,
  setGameAddonConfig,
} from './actions/game-addons-actions.js';

export {
  addPlaytime,
  finalizeTrackedSession,
  type FinalizeTrackedSessionResult,
} from './actions/playtime-actions.js';

export {
  addManualGameCore,
  type AddManualGameCoreResult,
  type AddManualGameOptions,
} from './actions/manual-game-importer.js';

export {
  DEFAULT_GLOBAL_RUNNER_SETTINGS,
  MAX_CUSTOM_RUNNERS,
  normalizeGameRunnerConfig,
  normalizeGlobalRunnerSettings,
  type DetectedRunner,
  type GameRunnerConfig,
  type GameRunnerServiceOptions,
  type GlobalRunnerSettings,
  type PosixPermissionOptions,
  type ResolvedLaunchParameters,
  type RunnerMode,
  type RunnerSettingsPersistencePort,
  type RunnerTargetPlatform,
} from './runner/types.js';

export { detectInstalledRunners } from './runner/detector.js';

export {
  determineRunnerMode,
  ensurePosixExecutablePermissions,
  isLinuxExecutable,
  resolveGameLaunch,
} from './runner/resolver.js';

export { GameRunnerService } from './runner/runner-service.js';
