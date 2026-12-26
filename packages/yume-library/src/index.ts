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
  ArchivedGameReason,
  ArchivedGameRecord,
  CanonicalizeOptions,
  CategoryStatePort,
  GamePlatform,
  HiddenGameReason,
  HiddenGameRecord,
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
