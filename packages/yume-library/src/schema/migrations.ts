import type { EngineCompatibilityRules } from '@yumeshelf/addons';
import {
  WRAPPER_DIRECTORY_NAMES,
  mapStoredEngineToCompatibilityInput,
  matchesEngineCompatibility,
  resolveBundleRoot,
} from '@yumeshelf/engine';
import { normalizeLibraryConfigShape } from '../catalog/config-manager.js';
import { buildLogicalGameId, normalizeGameAddons } from '../catalog/continuity.js';
import type { CategoryState } from '../categories/tree-utils.js';
import { LibraryError } from '../errors.js';
import {
  buildGameKey,
  getFolderBaseName,
  isPlainObject,
  isSafeRecordKey,
  isSubsumedBy,
  normalizePathForPlatform,
  subsumeLibraryPaths,
  type PlatformInput,
} from '../identity/index.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem } from '../vfs.js';
import {
  mergeStoredGameRecords,
  type MergeStoredGameRecordOptions,
} from './record-merger.js';
import type {
  ArchivedGameReason,
  ArchivedGameRecord,
  CanonicalizeOptions,
  CategoryStatePort,
  LibraryDatabase,
  MigrationContext,
  StorageMigrationFunction,
  StoredGameRecord,
} from './types.js';

export const CURRENT_SCHEMA_VERSION = 5;
export const XUNITY_AUTOTRANSLATOR_ADDON_ID = 'xunity-autotranslator';
export const MAX_COMMITTED_SESSION_IDS = 200;

const CHROMIUM_BACKGROUND_ADDON_ID = 'background-chromium';
const CHROMIUM_BACKGROUND_COMPATIBILITY: EngineCompatibilityRules = [
  { tag: 'RPGM', variants: ['mv', 'mz'] },
  'HTML',
];

const ROOT_ENVELOPE_KEYS = new Set<string>([
  'config',
  'games',
  'archivedGames',
  'hiddenGames',
  'unhiddenGameKeys',
  'committedSessionIds',
  'pendingMigratedAddons',
  'schemaVersion',
  'titleResolutionConfig',
]);

interface RawLegacyGameRecord extends StoredGameRecord {
  runInBackground?: boolean;
  autoTranslate?: boolean;
  migratedFromGameKey?: string;
}

interface RawLegacyArchivedGameRecord extends ArchivedGameRecord {
  runInBackground?: boolean;
  autoTranslate?: boolean;
  migratedFromGameKey?: string;
}

interface RawLegacyLibraryDatabase {
  schemaVersion?: unknown;
  config?: unknown;
  games?: Record<string, unknown>;
  archivedGames?: Record<string, unknown>;
  hiddenGames?: Record<string, unknown>;
  unhiddenGameKeys?: unknown;
  committedSessionIds?: unknown;
  pendingMigratedAddons?: unknown;
  titleResolutionConfig?: unknown;
  [key: string]: unknown;
}

function mergeLegacyGameRecords(
  existing: RawLegacyGameRecord | undefined,
  incoming: RawLegacyGameRecord,
  options: MergeStoredGameRecordOptions
): RawLegacyGameRecord {
  const {
    runInBackground: existingBg,
    autoTranslate: existingAt,
    migratedFromGameKey: _oldMig,
    ...canonicalExisting
  } = existing ?? ({} as RawLegacyGameRecord);
  const {
    runInBackground: incomingBg,
    autoTranslate: incomingAt,
    migratedFromGameKey: _newMig,
    ...canonicalIncoming
  } = incoming;

  const merged: RawLegacyGameRecord = {
    ...mergeStoredGameRecords(
      existing !== undefined ? (canonicalExisting as StoredGameRecord) : undefined,
      canonicalIncoming as StoredGameRecord,
      options
    ),
  };
  if (Boolean(existingBg || incomingBg)) {
    merged.runInBackground = true;
  } else {
    delete merged.runInBackground;
  }
  if (Boolean(existingAt || incomingAt)) {
    merged.autoTranslate = true;
  } else {
    delete merged.autoTranslate;
  }
  delete merged.migratedFromGameKey;
  return merged;
}

async function pathExistsAsync(
  fs: ILibraryFileSystem | null | undefined,
  targetPath: string
): Promise<boolean> {
  if (!fs) return false;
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

function omitEs3PasswordForLog(record: unknown): unknown {
  if (!isPlainObject(record)) return record;
  const { es3Password: _omitEs3Password, ...rest } = record;
  return rest;
}

function cloneAssignments(
  assignments: Readonly<Record<string, readonly string[]>> | undefined
): Record<string, string[]> {
  const copy: Record<string, string[]> = {};
  if (!isPlainObject(assignments)) return copy;
  for (const key of Object.keys(assignments)) {
    if (!isSafeRecordKey(key)) continue;
    const value = assignments[key];
    if (Array.isArray(value)) {
      copy[key] = [...value];
    }
  }
  return copy;
}

export async function canonicalizeStoredGames(
  db: LibraryDatabase | Record<string, unknown>,
  categoryState: CategoryStatePort | null | undefined,
  libraryPaths: readonly string[],
  targetPlatform?: PlatformInput,
  options?: CanonicalizeOptions
): Promise<{ migratedCount: number }> {
  const logger = options?.logger;
  const rawDb = db as RawLegacyLibraryDatabase;
  const subsumedRoots = subsumeLibraryPaths([...(libraryPaths || [])], targetPlatform);

  let catState: CategoryState | null | undefined = null;
  if (typeof categoryState?.loadCategoryState === 'function') {
    catState = await categoryState.loadCategoryState();
  }

  if (categoryState?.isDegraded?.() === true) {
    safeLog(
      logger,
      'error',
      '[STORAGE_CANONICALIZE] Category state is in degraded state after load, aborting canonicalization:',
      () => ({ isBootstrapMigration: options?.isBootstrapMigration })
    );
    throw new LibraryError('STORAGE_DEGRADED', 'Category state is in degraded state');
  }

  const originalGames = isPlainObject(rawDb.games) ? rawDb.games : {};
  const originalEntries = Object.entries(originalGames);
  const initialAssignments = cloneAssignments(catState?.assignments);
  const nextAssignments: Record<string, string[]> = {};
  for (const key of Object.keys(initialAssignments)) {
    nextAssignments[key] = [...initialAssignments[key]];
  }
  const stationaryIds = new Set<string>();
  const remappedOldIds = new Set<string>();
  const pendingCategoryMerges = new Map<string, Set<string>>();
  const nextGames: Record<string, RawLegacyGameRecord> = {};
  const nextArchivedGames: Record<string, RawLegacyArchivedGameRecord> = {};
  const uncontainedEntries: Array<[string, RawLegacyGameRecord]> = [];
  const survivingLogicalIds = new Set<string>();
  let catMutated = false;
  let migratedCount = 0;

  // Pass 1: Contained Games Indexing & NextGames Accumulation
  for (const [legacyKey, rawRecord] of originalEntries) {
    if (
      !isPlainObject(rawRecord) ||
      typeof rawRecord.folderPath !== 'string' ||
      !rawRecord.folderPath.trim()
    ) {
      const safeRecord = omitEs3PasswordForLog(rawRecord);
      safeLog(
        logger,
        'warn',
        '[STORAGE_CANONICALIZE] Skipping malformed stored game record with missing or invalid folderPath:',
        () => ({ legacyKey, record: safeRecord })
      );
      continue;
    }

    if (!isSafeRecordKey(legacyKey)) {
      safeLog(logger, 'warn', '[STORAGE_CANONICALIZE] Blocked prototype pollution legacy key:', () => ({
        legacyKey,
      }));
      continue;
    }

    const record = rawRecord as unknown as RawLegacyGameRecord;
    const matchingRoot = subsumedRoots.find((root) =>
      isSubsumedBy(record.folderPath, root, targetPlatform)
    );

    if (matchingRoot) {
      if (
        normalizePathForPlatform(record.folderPath, targetPlatform) ===
        normalizePathForPlatform(matchingRoot, targetPlatform)
      ) {
        safeLog(
          logger,
          'warn',
          '[STORAGE_CANONICALIZE] Blocked root-level stored game record without dedicated game folder:',
          () => ({ legacyKey, folderPath: record.folderPath, matchingRoot })
        );
        uncontainedEntries.push([legacyKey, record]);
        continue;
      }

      const canonicalGameKey = buildGameKey(matchingRoot, record.folderPath, targetPlatform);

      if (
        typeof canonicalGameKey !== 'string' ||
        !canonicalGameKey.trim() ||
        !isSafeRecordKey(canonicalGameKey)
      ) {
        safeLog(logger, 'warn', '[STORAGE_CANONICALIZE] Blocked unsafe canonical game key:', () => ({
          legacyKey,
          canonicalGameKey,
          folderPath: record.folderPath,
        }));
        continue;
      }

      const fallbackOldId = buildLogicalGameId({
        ...record,
        gameKey: legacyKey,
        relativePath: record.relativePath || legacyKey,
      });
      const canonicalId = buildLogicalGameId({
        ...record,
        gameKey: canonicalGameKey,
        relativePath: canonicalGameKey,
      });
      survivingLogicalIds.add(fallbackOldId);
      survivingLogicalIds.add(canonicalId);

      const existing = Object.prototype.hasOwnProperty.call(nextGames, canonicalGameKey)
        ? nextGames[canonicalGameKey]
        : undefined;

      // Site 1: Pass 1 nextGames merge
      nextGames[canonicalGameKey] = mergeLegacyGameRecords(existing, record, {
        canonicalGameKey,
        relativePath: canonicalGameKey,
        strategy: 'canonical',
      });

      if (canonicalGameKey !== legacyKey) {
        migratedCount++;
      }

      const newGameId = buildLogicalGameId(nextGames[canonicalGameKey]);
      survivingLogicalIds.add(newGameId);

      if (newGameId === fallbackOldId) {
        stationaryIds.add(newGameId);
      } else {
        remappedOldIds.add(fallbackOldId);
        if (
          Array.isArray(initialAssignments[fallbackOldId]) &&
          initialAssignments[fallbackOldId].length > 0
        ) {
          let mergeSet = pendingCategoryMerges.get(newGameId);
          if (!mergeSet) {
            mergeSet = new Set<string>();
            pendingCategoryMerges.set(newGameId, mergeSet);
          }
          for (const cat of initialAssignments[fallbackOldId]) {
            mergeSet.add(cat);
          }
        }
      }
    } else {
      uncontainedEntries.push([legacyKey, record]);
    }
  }

  // Pass 1A-Archive: Rebuild nextArchivedGames & Auto-Promote Matching Archived Games
  if (isPlainObject(rawDb.archivedGames)) {
    for (const [archiveKey, archivedEntry] of Object.entries(rawDb.archivedGames)) {
      if (!isSafeRecordKey(archiveKey) || !isPlainObject(archivedEntry)) {
        continue;
      }

      const archivedRecord = archivedEntry as unknown as RawLegacyArchivedGameRecord;
      const isPathArchive =
        archivedRecord.archiveReason === 'library-path-removed' ||
        archivedRecord.archiveReason === 'library-path-changed' ||
        archivedRecord.archiveReason === 'library-setup-replaced';

      const matchingRoot =
        isPathArchive &&
        typeof archivedRecord.folderPath === 'string' &&
        archivedRecord.folderPath.trim()
          ? subsumedRoots.find((root) =>
              isSubsumedBy(archivedRecord.folderPath, root, targetPlatform)
            )
          : undefined;

      const isStrictlySubsumed =
        matchingRoot !== undefined &&
        normalizePathForPlatform(archivedRecord.folderPath, targetPlatform) !==
          normalizePathForPlatform(matchingRoot, targetPlatform);

      if (matchingRoot && isStrictlySubsumed) {
        const canonicalGameKey = buildGameKey(
          matchingRoot,
          archivedRecord.folderPath,
          targetPlatform
        );

        if (
          typeof canonicalGameKey === 'string' &&
          canonicalGameKey.trim() &&
          isSafeRecordKey(canonicalGameKey)
        ) {
          const {
            archivedAt: _archivedAt,
            archiveReason: _archiveReason,
            archivedFromKey: _archivedFromKey,
            ...restRecord
          } = archivedRecord;

          const fallbackOldId = buildLogicalGameId({
            ...restRecord,
            gameKey: archiveKey,
            relativePath: restRecord.relativePath || archiveKey,
          });
          const canonicalId = buildLogicalGameId({
            ...restRecord,
            gameKey: canonicalGameKey,
            relativePath: canonicalGameKey,
          });
          survivingLogicalIds.add(fallbackOldId);
          survivingLogicalIds.add(canonicalId);

          const existing = Object.prototype.hasOwnProperty.call(nextGames, canonicalGameKey)
            ? nextGames[canonicalGameKey]
            : undefined;

          // Site 2: Pass 1A-Archive auto-promotion into nextGames
          nextGames[canonicalGameKey] = mergeLegacyGameRecords(existing, restRecord, {
            canonicalGameKey,
            relativePath: canonicalGameKey,
            strategy: 'canonical',
          });

          if (canonicalGameKey !== archiveKey) {
            migratedCount++;
          }

          const newGameId = buildLogicalGameId(nextGames[canonicalGameKey]);
          survivingLogicalIds.add(newGameId);

          if (newGameId === fallbackOldId) {
            stationaryIds.add(newGameId);
          } else {
            remappedOldIds.add(fallbackOldId);
            if (
              Array.isArray(initialAssignments[fallbackOldId]) &&
              initialAssignments[fallbackOldId].length > 0
            ) {
              let mergeSet = pendingCategoryMerges.get(newGameId);
              if (!mergeSet) {
                mergeSet = new Set<string>();
                pendingCategoryMerges.set(newGameId, mergeSet);
              }
              for (const cat of initialAssignments[fallbackOldId]) {
                mergeSet.add(cat);
              }
            }
          }
          continue;
        }
      }

      const retainedArchived: RawLegacyArchivedGameRecord = { ...archivedRecord };
      const normalizedArchivedAddons = normalizeGameAddons(retainedArchived.addons);
      if (normalizedArchivedAddons) {
        retainedArchived.addons = normalizedArchivedAddons;
      } else {
        delete retainedArchived.addons;
      }
      nextArchivedGames[archiveKey] = retainedArchived;
    }
  }

  // Pass 1B: Uncontained Records Retention Sweep
  if (options?.purgeOrphans !== true && options?.archiveOrphans !== true) {
    for (const [legacyKey, record] of uncontainedEntries) {
      if (Object.prototype.hasOwnProperty.call(nextGames, legacyKey)) {
        const existing = nextGames[legacyKey];
        // Site 3: Pass 1B uncontained retention merge (existing-wins structural precedence)
        nextGames[legacyKey] = mergeLegacyGameRecords(existing, record, {
          strategy: 'existing-wins',
        });

        const newGameId = buildLogicalGameId(nextGames[legacyKey]);
        const fallbackOldId = buildLogicalGameId({
          ...record,
          gameKey: legacyKey,
          relativePath: record.relativePath || legacyKey,
        });

        if (newGameId === fallbackOldId) {
          stationaryIds.add(newGameId);
        } else {
          remappedOldIds.add(fallbackOldId);
          if (
            Array.isArray(initialAssignments[fallbackOldId]) &&
            initialAssignments[fallbackOldId].length > 0
          ) {
            let mergeSet = pendingCategoryMerges.get(newGameId);
            if (!mergeSet) {
              mergeSet = new Set<string>();
              pendingCategoryMerges.set(newGameId, mergeSet);
            }
            for (const cat of initialAssignments[fallbackOldId]) {
              mergeSet.add(cat);
            }
          }
        }

        survivingLogicalIds.add(newGameId);
        survivingLogicalIds.add(fallbackOldId);
      } else {
        nextGames[legacyKey] = mergeLegacyGameRecords(undefined, record, {
          canonicalGameKey: legacyKey,
          relativePath: record.relativePath ? record.relativePath.replace(/\\/g, '/') : legacyKey,
          strategy: 'existing-wins',
        });
        const retainedId = buildLogicalGameId(nextGames[legacyKey]);
        stationaryIds.add(retainedId);
        survivingLogicalIds.add(retainedId);
      }
    }
  }

  // Category Assignment Two-Phase Reconciliation (Post-Pass 1B, Pre-Pass 2)
  if (categoryState && catState?.assignments) {
    try {
      // Phase A (Vacated Source Cleanup)
      for (const oldId of remappedOldIds) {
        if (
          !stationaryIds.has(oldId) &&
          Object.prototype.hasOwnProperty.call(nextAssignments, oldId)
        ) {
          delete nextAssignments[oldId];
          catMutated = true;
        }
      }

      // Phase B (Target Merge Commit)
      for (const [targetId, incomingCategories] of pendingCategoryMerges.entries()) {
        const existingTags = Array.isArray(nextAssignments[targetId])
          ? nextAssignments[targetId]
          : [];
        nextAssignments[targetId] = Array.from(new Set([...existingTags, ...incomingCategories]));
        catMutated = true;
      }
    } catch (err) {
      safeLog(
        logger,
        'error',
        '[STORAGE_CANONICALIZE] Failed to migrate category assignments:',
        () => ({ error: err })
      );
      throw err;
    }
  }

  // Pass 2: Orphan Evaluation & Archive / Category Purge Sweep
  if (options?.archiveOrphans === true) {
    const now = Date.now();
    const reason: ArchivedGameReason = options.archiveReason || 'library-path-removed';
    for (const [legacyKey, record] of uncontainedEntries) {
      if (!isSafeRecordKey(legacyKey)) {
        continue;
      }
      const existing = Object.prototype.hasOwnProperty.call(nextArchivedGames, legacyKey)
        ? nextArchivedGames[legacyKey]
        : undefined;
      // Site 4: Pass 2 archiveOrphans merge (overlay + archive metadata)
      const mergedLegacy = mergeLegacyGameRecords(existing, record, {
        strategy: 'overlay',
        now,
      });
      nextArchivedGames[legacyKey] = {
        ...mergedLegacy,
        archivedAt: now,
        archiveReason: reason,
        archivedFromKey: legacyKey,
      };
    }
  } else if (options?.purgeOrphans === true) {
    let purgedGamesCount = 0;
    let purgedCategoriesCount = 0;
    for (const [legacyKey, record] of uncontainedEntries) {
      const orphanId = buildLogicalGameId({
        ...record,
        gameKey: legacyKey,
        relativePath: record.relativePath || legacyKey,
      });
      if (!survivingLogicalIds.has(orphanId)) {
        if (
          catState?.assignments &&
          Object.prototype.hasOwnProperty.call(nextAssignments, orphanId)
        ) {
          delete nextAssignments[orphanId];
          purgedCategoriesCount++;
          catMutated = true;
        }
      }
      purgedGamesCount++;
      safeLog(
        logger,
        'info',
        '[STORAGE_CANONICALIZE] Purged orphaned stored game and category assignments:',
        () => ({ legacyKey, orphanId, folderPath: record.folderPath })
      );
    }
    safeLog(logger, 'info', '[STORAGE_CANONICALIZE] Orphan purge sweep completed:', () => ({
      purgedGamesCount,
      purgedCategoriesCount,
    }));
  }

  rawDb.games = nextGames;
  rawDb.archivedGames = nextArchivedGames;

  for (const key of Object.keys(nextGames)) {
    delete nextGames[key].migratedFromGameKey;
  }

  if (catMutated && categoryState && catState) {
    if (categoryState.isDegraded?.() === true) {
      safeLog(
        logger,
        'error',
        '[STORAGE_CANONICALIZE] Category state is in degraded state during persistence, aborting canonicalization:',
        () => ({ isBootstrapMigration: options?.isBootstrapMigration })
      );
      throw new LibraryError('STORAGE_DEGRADED', 'Category state is in degraded state');
    }

    if (typeof categoryState.saveCategoryState === 'function') {
      await categoryState.saveCategoryState({ ...catState, assignments: nextAssignments });
    }

    if (categoryState.isDegraded?.() === true) {
      safeLog(
        logger,
        'error',
        '[STORAGE_CANONICALIZE] Category state is in degraded state during persistence, aborting canonicalization:',
        () => ({ isBootstrapMigration: options?.isBootstrapMigration })
      );
      throw new LibraryError('STORAGE_DEGRADED', 'Category state is in degraded state');
    }
  }

  return { migratedCount };
}

const migrationM0to1: StorageMigrationFunction = async (
  db: Record<string, unknown>,
  context: MigrationContext,
  targetPlatform?: PlatformInput
): Promise<Record<string, unknown>> => {
  const rawDb = db as RawLegacyLibraryDatabase;

  // 1. Initialize db.games
  const gamesMap: Record<string, unknown> = isPlainObject(rawDb.games) ? rawDb.games : {};
  rawDb.games = gamesMap;

  // 2. Normalize db.config
  const normalizedConfig = normalizeLibraryConfigShape(rawDb.config, targetPlatform, context.logger);
  if (!normalizedConfig.libraryPaths || normalizedConfig.libraryPaths.length === 0) {
    const defaultGamesDir = context.defaultGamesDir;
    if (
      typeof defaultGamesDir === 'string' &&
      defaultGamesDir.trim().length > 0 &&
      !/\0|\r|\n/.test(defaultGamesDir)
    ) {
      const canonicalDefault = normalizePathForPlatform(defaultGamesDir.trim(), targetPlatform);
      if (
        canonicalDefault !== '/' &&
        !/^[A-Za-z]:\/?$/.test(canonicalDefault) &&
        (await pathExistsAsync(context.fs, defaultGamesDir))
      ) {
        normalizedConfig.libraryPaths = [defaultGamesDir];
        normalizedConfig.libraryPath = defaultGamesDir;
      } else {
        normalizedConfig.libraryPaths = [];
        normalizedConfig.libraryPath = '';
      }
    } else {
      normalizedConfig.libraryPaths = [];
      normalizedConfig.libraryPath = '';
    }
  }
  rawDb.config = normalizedConfig;

  const candidateRoots = subsumeLibraryPaths(normalizedConfig.libraryPaths, targetPlatform);

  // 3. Scan root db envelope for unversioned top-level legacy game records
  const rootKeys = Object.keys(rawDb);
  for (const key of rootKeys) {
    if (!Object.prototype.hasOwnProperty.call(rawDb, key)) {
      continue;
    }
    if (!isSafeRecordKey(key) || ROOT_ENVELOPE_KEYS.has(key)) {
      continue;
    }
    const val = rawDb[key];
    if (
      isPlainObject(val) &&
      typeof val.folderPath === 'string' &&
      val.folderPath.trim().length > 0 &&
      typeof val.exePath === 'string' &&
      val.exePath.trim().length > 0
    ) {
      const record: RawLegacyGameRecord = { ...(val as unknown as RawLegacyGameRecord) };
      // 4. Resolve effectiveFolder
      let effectiveFolder = record.folderPath;
      if (
        record.folderPath.toLowerCase().endsWith('.app') ||
        Boolean(resolveBundleRoot(record.exePath || record.folderPath))
      ) {
        effectiveFolder =
          resolveBundleRoot(record.exePath || record.folderPath) || record.folderPath;
      } else if (record.exePath) {
        const normExe = normalizePathForPlatform(record.exePath, targetPlatform);
        const normExeDir = normExe.includes('/')
          ? normExe.slice(0, normExe.lastIndexOf('/')) || '/'
          : normExe;
        const normFolder = normalizePathForPlatform(record.folderPath, targetPlatform);

        if (
          isSubsumedBy(normExeDir, normFolder, targetPlatform) &&
          normExeDir !== normFolder
        ) {
          let currentDir = record.exePath.replace(/\\/g, '/');
          currentDir = currentDir.includes('/')
            ? currentDir.slice(0, currentDir.lastIndexOf('/')) || '/'
            : currentDir;

          while (
            normalizePathForPlatform(currentDir, targetPlatform) !== normFolder &&
            isSubsumedBy(
              normalizePathForPlatform(currentDir, targetPlatform),
              normFolder,
              targetPlatform
            )
          ) {
            if (currentDir === '/' || /^[A-Za-z]:\/?$/.test(currentDir)) {
              break;
            }
            const leaf = getFolderBaseName(currentDir).toLowerCase();
            if (WRAPPER_DIRECTORY_NAMES.has(leaf)) {
              let parentDir = currentDir.includes('/')
                ? currentDir.slice(0, currentDir.lastIndexOf('/')) || '/'
                : '/';
              if (/^[A-Za-z]:$/.test(parentDir)) {
                parentDir = `${parentDir}/`;
              }
              const normParent = normalizePathForPlatform(parentDir, targetPlatform);
              if (
                isSubsumedBy(normParent, normFolder, targetPlatform) &&
                !candidateRoots.some(
                  (root: string) =>
                    normParent === normalizePathForPlatform(root, targetPlatform)
                )
              ) {
                currentDir = parentDir;
              } else {
                break;
              }
            } else {
              break;
            }
          }
          effectiveFolder = currentDir;
        }
      }

      const resolvedFolderName = getFolderBaseName(effectiveFolder) || record.folderName;
      record.folderPath = effectiveFolder;
      record.folderName = resolvedFolderName;

      const existingRecord =
        Object.prototype.hasOwnProperty.call(gamesMap, key) && isPlainObject(gamesMap[key])
          ? (gamesMap[key] as unknown as RawLegacyGameRecord)
          : undefined;

      // Site 5: migrationM0to1 root-key collision merge
      gamesMap[key] = mergeLegacyGameRecords(existingRecord, record, {
        canonicalGameKey: key,
        relativePath: key,
        folderPath: effectiveFolder,
        ...(existingRecord !== undefined
          ? { folderName: record.folderName || existingRecord.folderName }
          : { folderName: record.folderName }),
        strategy: 'canonical',
      });
      delete rawDb[key];
    }
  }

  // 5. Delegate storage and category re-keying
  await canonicalizeStoredGames(
    rawDb,
    context.categoryState,
    normalizedConfig.libraryPaths,
    targetPlatform,
    { isBootstrapMigration: true, logger: context.logger }
  );

  return rawDb;
};

const migrationM1to2: StorageMigrationFunction = async (db: Record<string, unknown>) => {
  const rawDb = db as RawLegacyLibraryDatabase;
  if (!isPlainObject(rawDb.games)) {
    rawDb.games = {};
  }
  for (const [key, record] of Object.entries(rawDb.games)) {
    if (!isSafeRecordKey(key) || !isPlainObject(record)) {
      continue;
    }
    const storedRecord = record as unknown as StoredGameRecord;
    const rawPassword = storedRecord.es3Password;
    if (typeof rawPassword === 'string') {
      const trimmed = rawPassword.trim();
      if (trimmed) {
        storedRecord.es3Password = trimmed;
      } else {
        delete storedRecord.es3Password;
      }
    } else {
      delete storedRecord.es3Password;
    }
  }
  return rawDb;
};

const migrationM2to3: StorageMigrationFunction = async (db: Record<string, unknown>) => {
  const rawDb = db as RawLegacyLibraryDatabase;
  if (!isPlainObject(rawDb.games)) {
    rawDb.games = {};
  }

  const nextArchivedGames: Record<string, ArchivedGameRecord> = {};
  if (isPlainObject(rawDb.archivedGames)) {
    for (const [key, entry] of Object.entries(rawDb.archivedGames)) {
      if (!isSafeRecordKey(key) || !isPlainObject(entry)) {
        continue;
      }
      nextArchivedGames[key] = entry as unknown as ArchivedGameRecord;
    }
  }
  rawDb.archivedGames = nextArchivedGames;

  const rawSessions = Array.isArray(rawDb.committedSessionIds) ? rawDb.committedSessionIds : [];
  const dedupedSessions: string[] = [];
  const seenSessions = new Set<string>();
  for (const id of rawSessions) {
    if (typeof id !== 'string') {
      continue;
    }
    const trimmed = id.trim();
    if (trimmed.length > 0 && !seenSessions.has(trimmed)) {
      seenSessions.add(trimmed);
      dedupedSessions.push(trimmed);
    }
  }
  rawDb.committedSessionIds = dedupedSessions.slice(-MAX_COMMITTED_SESSION_IDS);

  return rawDb;
};

function appendPendingMigratedAddon(db: RawLegacyLibraryDatabase, addonId: string): void {
  const existing = Array.isArray(db.pendingMigratedAddons)
    ? db.pendingMigratedAddons.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0
      )
    : [];
  if (!existing.includes(addonId)) {
    db.pendingMigratedAddons = [...existing, addonId];
  } else {
    db.pendingMigratedAddons = existing;
  }
}

function migrateRecordRunInBackgroundToAddon(record: RawLegacyGameRecord): boolean {
  let migrated = false;
  if (
    record.runInBackground === true &&
    matchesEngineCompatibility(
      mapStoredEngineToCompatibilityInput(record.engine),
      CHROMIUM_BACKGROUND_COMPATIBILITY
    )
  ) {
    const normalizedExisting = normalizeGameAddons(record.addons) ?? [];
    const alreadyConfigured = normalizedExisting.some(
      (entry) => entry.addonId === CHROMIUM_BACKGROUND_ADDON_ID
    );
    const nextAddons = alreadyConfigured
      ? normalizedExisting
      : normalizeGameAddons([
          ...normalizedExisting,
          { addonId: CHROMIUM_BACKGROUND_ADDON_ID, enabled: true },
        ]);
    if (nextAddons) {
      record.addons = nextAddons;
    }
    migrated = true;
  }
  delete record.runInBackground;
  return migrated;
}

const migrationM3to4: StorageMigrationFunction = async (db: Record<string, unknown>) => {
  const rawDb = db as RawLegacyLibraryDatabase;
  let migratedChromium = false;
  if (isPlainObject(rawDb.games)) {
    for (const [key, record] of Object.entries(rawDb.games)) {
      if (!isSafeRecordKey(key) || !isPlainObject(record)) {
        continue;
      }
      if (migrateRecordRunInBackgroundToAddon(record as unknown as RawLegacyGameRecord)) {
        migratedChromium = true;
      }
    }
  }

  if (isPlainObject(rawDb.archivedGames)) {
    for (const [key, record] of Object.entries(rawDb.archivedGames)) {
      if (!isSafeRecordKey(key) || !isPlainObject(record)) {
        continue;
      }
      if (migrateRecordRunInBackgroundToAddon(record as unknown as RawLegacyGameRecord)) {
        migratedChromium = true;
      }
    }
  }

  if (migratedChromium) {
    appendPendingMigratedAddon(rawDb, CHROMIUM_BACKGROUND_ADDON_ID);
  }

  return rawDb;
};

function migrateRecordAutoTranslateToAddon(record: RawLegacyGameRecord): boolean {
  let migrated = false;
  if (record.autoTranslate === true) {
    const normalizedExisting = normalizeGameAddons(record.addons) ?? [];
    const alreadyConfigured = normalizedExisting.some(
      (entry) => entry.addonId === XUNITY_AUTOTRANSLATOR_ADDON_ID
    );
    const nextAddons = alreadyConfigured
      ? normalizedExisting
      : normalizeGameAddons([
          ...normalizedExisting,
          { addonId: XUNITY_AUTOTRANSLATOR_ADDON_ID, enabled: true },
        ]);
    if (nextAddons) {
      record.addons = nextAddons;
    }
    migrated = true;
  }
  delete record.autoTranslate;
  return migrated;
}

const migrationM4to5: StorageMigrationFunction = async (db: Record<string, unknown>) => {
  const rawDb = db as RawLegacyLibraryDatabase;
  let migratedXunity = false;
  if (isPlainObject(rawDb.games)) {
    for (const [key, record] of Object.entries(rawDb.games)) {
      if (!isSafeRecordKey(key) || !isPlainObject(record)) {
        continue;
      }
      if (migrateRecordAutoTranslateToAddon(record as unknown as RawLegacyGameRecord)) {
        migratedXunity = true;
      }
    }
  }

  if (isPlainObject(rawDb.archivedGames)) {
    for (const [key, record] of Object.entries(rawDb.archivedGames)) {
      if (!isSafeRecordKey(key) || !isPlainObject(record)) {
        continue;
      }
      if (migrateRecordAutoTranslateToAddon(record as unknown as RawLegacyGameRecord)) {
        migratedXunity = true;
      }
    }
  }

  if (migratedXunity) {
    appendPendingMigratedAddon(rawDb, XUNITY_AUTOTRANSLATOR_ADDON_ID);
  }

  return rawDb;
};

const BASELINE_MIGRATIONS: Readonly<Record<number, StorageMigrationFunction>> = Object.freeze({
  1: migrationM0to1,
  2: migrationM1to2,
  3: migrationM2to3,
  4: migrationM3to4,
  5: migrationM4to5,
});

export async function runStorageMigrations(
  db: Record<string, unknown>,
  context: MigrationContext = {},
  targetPlatform?: PlatformInput,
  targetVersion: number = CURRENT_SCHEMA_VERSION
): Promise<LibraryDatabase> {
  const logger = context.logger;
  const rawVersion: unknown = isPlainObject(db) ? (db.schemaVersion ?? 0) : 0;
  if (typeof rawVersion !== 'number' || !Number.isSafeInteger(rawVersion) || rawVersion < 0) {
    safeLog(
      logger,
      'error',
      '[STORAGE_MIGRATIONS] Invalid schemaVersion in database envelope:',
      () => ({ rawVersion, targetVersion })
    );
    throw new LibraryError(
      'INVALID_STATE',
      'Invalid database schemaVersion: expected non-negative safe integer',
      { context: { rawVersion, targetVersion } }
    );
  }

  const registry: Readonly<Record<number, StorageMigrationFunction>> = context.migrations
    ? { ...BASELINE_MIGRATIONS, ...context.migrations }
    : BASELINE_MIGRATIONS;

  let currentVersion = rawVersion;
  let currentDb = db;

  safeLog(logger, 'info', '[STORAGE_MIGRATIONS] Starting storage migrations:', () => ({
    initialVersion: currentVersion,
    targetVersion,
  }));

  while (currentVersion < targetVersion) {
    const nextVersion = currentVersion + 1;
    const migrationFn = Object.prototype.hasOwnProperty.call(registry, nextVersion)
      ? registry[nextVersion]
      : undefined;
    if (!migrationFn || typeof migrationFn !== 'function') {
      safeLog(
        logger,
        'error',
        '[STORAGE_MIGRATIONS] Missing migration function for schema version:',
        () => ({ currentVersion, nextVersion, targetVersion })
      );
      throw new LibraryError(
        'MIGRATION_FAILED',
        `Missing migration step for schema version ${nextVersion}`,
        { context: { currentVersion, nextVersion, targetVersion } }
      );
    }

    try {
      const migratedDb = await migrationFn(currentDb, context, targetPlatform);
      if (!isPlainObject(migratedDb)) {
        safeLog(
          logger,
          'error',
          '[STORAGE_MIGRATIONS] Migration step returned invalid non-plain object database structure:',
          () => ({ currentVersion, nextVersion })
        );
        throw new LibraryError(
          'MIGRATION_FAILED',
          'Migration step returned invalid database structure: expected plain object',
          { context: { currentVersion, nextVersion } }
        );
      }
      currentDb = migratedDb;
      safeLog(logger, 'info', '[STORAGE_MIGRATIONS] Applied migration step:', () => ({
        fromVersion: currentVersion,
        toVersion: nextVersion,
      }));
    } catch (err) {
      safeLog(logger, 'error', '[STORAGE_MIGRATIONS] Migration step execution failed:', () => ({
        fromVersion: currentVersion,
        targetVersion: nextVersion,
        error: err,
      }));
      throw err;
    }

    currentDb.schemaVersion = nextVersion;
    currentVersion = nextVersion;
  }

  return currentDb as unknown as LibraryDatabase;
}
