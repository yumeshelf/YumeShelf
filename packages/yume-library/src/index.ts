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
