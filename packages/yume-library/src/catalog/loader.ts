import {
  DEFAULT_MAX_SCAN_CONCURRENCY,
  YumeEngine,
  adaptFileSystem,
  collectGameCandidatesDetailed,
  createConcurrencyLimiter,
  dedupeCandidates,
  isAbortError,
  isAutoHiddenExecutable,
  normalizePathForComparison,
  resolveGameTitle,
  type CandidateGame,
  type EngineLogger,
  type ScannerDirEntry,
  type ScannerFileHandle,
  type ScannerFileSystem,
  type ScannerStatResult,
  type TitleResolverFileSystem,
} from '@yumeshelf/engine';
import {
  buildGameKey,
  getFolderBaseName,
  isPlainObject,
  isSafeRecordKey,
  isSubsumedBy,
  normalizePathForPlatform,
  resolvePlatform,
  subsumeLibraryPaths,
  type PlatformInput,
} from '../identity/index.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import { mergeStoredGameRecords } from '../schema/record-merger.js';
import type {
  ArchivedGameReason,
  ArchivedGameRecord,
  CategoryStatePort,
  GamePlatform,
  HiddenGameRecord,
  LibraryConfig,
  LibraryDatabase,
  LogicalGame,
  StoredGameRecord,
} from '../schema/types.js';
import type { ILibraryFileSystem, LibraryDirEntry, LibraryFileStat } from '../vfs.js';
import { normalizeLibraryConfigShape } from './config-manager.js';
import {
  buildArchiveRestoreMap,
  buildLogicalGames,
  buildMoveMigrationMap,
  mapStoredGamesByFolderPath,
  normalizeGameAddons,
  normalizeGameRecord,
} from './continuity.js';

export interface LoadGamesForConfigOptions {
  readonly signal?: AbortSignal;
  readonly maxScanConcurrency?: number;
}

export interface LibraryLoaderContext {
  readonly categoryState?: CategoryStatePort | null;
  readonly fs?: ILibraryFileSystem | null;
  readonly dbFilePath?: string;
  readonly targetPlatform?: PlatformInput;
  readonly logger?: LibraryLogger;
  readonly maxScanConcurrency?: number;
  readonly signal?: AbortSignal;
  readonly loadDB: () => Promise<Readonly<LibraryDatabase>>;
  readonly saveDB?: (db: LibraryDatabase) => Promise<void>;
  readonly persistDbDirectly?: (db: LibraryDatabase) => Promise<void>;
  readonly isDegraded?: () => boolean;
  readonly queue?: <T>(task: () => Promise<T>) => Promise<T>;
}

type ExecutableFileStatus = 'file' | 'not-file' | 'missing' | 'io-error';
type FolderPathStatus = 'exists' | 'missing' | 'io-error';

interface ScannedCandidateMeta {
  readonly sourceGameKey?: string;
  readonly restoredFromArchiveKey?: string;
}

interface ScannedCandidateResult {
  readonly gameKey: string;
  readonly record: StoredGameRecord;
  readonly sourceGameKey?: string;
  readonly restoredFromArchiveKey?: string;
}

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function toEngineLogger(logger: LibraryLogger | undefined): EngineLogger | undefined {
  if (!logger) return undefined;
  return {
    debug: logger.debug
      ? (message, context) => safeLog(logger, 'debug', message, context ? () => context : undefined)
      : undefined,
    info: logger.info
      ? (message, context) => safeLog(logger, 'info', message, context ? () => context : undefined)
      : undefined,
    warn: logger.warn
      ? (message, context) => safeLog(logger, 'warn', message, context ? () => context : undefined)
      : undefined,
    error: logger.error
      ? (message, context) => safeLog(logger, 'error', message, context ? () => context : undefined)
      : undefined,
  };
}

function toScannerStat(stat: LibraryFileStat): ScannerStatResult {
  return {
    size: stat.size,
    mode: stat.mode,
    mtimeMs: stat.mtimeMs,
    isFile: () => (typeof stat.isFile === 'function' ? stat.isFile() : Boolean(stat.isFile)),
    ...(typeof stat.isDirectory === 'function'
      ? { isDirectory: () => stat.isDirectory!() }
      : {}),
  };
}

function toScannerDirEntry(entry: string | LibraryDirEntry): ScannerDirEntry {
  if (typeof entry === 'string') {
    return {
      name: entry,
      isFile: () => true,
      isDirectory: () => false,
    };
  }
  return {
    name: entry.name,
    isFile: () => entry.isFile(),
    ...(typeof entry.isDirectory === 'function' ? { isDirectory: () => entry.isDirectory!() } : {}),
    ...(typeof entry.isSymbolicLink === 'function'
      ? { isSymbolicLink: () => entry.isSymbolicLink!() }
      : {}),
  };
}

export function toScannerFileSystem(fs: ILibraryFileSystem): ScannerFileSystem {
  const scannerFs: ScannerFileSystem = {
    readdir: async (dirPath: string, opts?: { withFileTypes?: boolean }) => {
      if (typeof fs.readdir !== 'function') {
        throw new Error('readdir is not supported by provided fs');
      }
      const entries = await fs.readdir(dirPath, opts);
      return entries.map(toScannerDirEntry);
    },
    ...(typeof fs.stat === 'function'
      ? {
          stat: async (filePath: string) => toScannerStat(await fs.stat!(filePath)),
        }
      : {}),
    ...(typeof fs.access === 'function'
      ? {
          access: (filePath: string) => fs.access!(filePath),
        }
      : {}),
    ...(typeof fs.exists === 'function'
      ? {
          exists: (filePath: string) => fs.exists!(filePath),
        }
      : {}),
    ...(typeof fs.readFile === 'function'
      ? {
          readFile: (filePath: string, encoding?: BufferEncoding) =>
            encoding !== undefined
              ? fs.readFile!(filePath, encoding)
              : fs.readFile!(filePath),
        }
      : {}),
    ...(typeof fs.open === 'function'
      ? {
          open: async (filePath: string, flags?: string): Promise<ScannerFileHandle> => {
            const handle = await fs.open!(filePath, flags ?? 'r');
            return {
              read: async (
                offsetOrBuffer: number | Buffer,
                lengthOrOffset?: number,
                length?: number,
                position?: number
              ) => {
                if (typeof handle.read !== 'function') {
                  throw new Error('handle.read is not supported by provided fs');
                }
                const res = await handle.read(offsetOrBuffer, lengthOrOffset, length, position);
                if (res instanceof Uint8Array && !Buffer.isBuffer(res)) {
                  return Buffer.from(res);
                }
                if (typeof res === 'object' && res !== null && 'bytesRead' in res) {
                  return {
                    bytesRead: res.bytesRead,
                    ...(res.buffer !== undefined
                      ? {
                          buffer: Buffer.isBuffer(res.buffer)
                            ? res.buffer
                            : Buffer.from(res.buffer),
                        }
                      : {}),
                  };
                }
                return res as Buffer;
              },
              ...(typeof handle.readFile === 'function'
                ? { readFile: (opts?: { encoding?: BufferEncoding }) => handle.readFile!(opts) }
                : {}),
              close: () => handle.close(),
            };
          },
        }
      : {}),
  };
  return scannerFs;
}

function toTitleResolverFileSystem(fs: ILibraryFileSystem): TitleResolverFileSystem {
  return {
    readdir: async (dirPath: string, opts?: { withFileTypes?: boolean }) => {
      if (typeof fs.readdir !== 'function') {
        throw new Error('readdir is not supported by provided fs');
      }
      const entries = await fs.readdir(dirPath, opts);
      if (opts?.withFileTypes) {
        return entries.map((entry) => {
          if (typeof entry === 'string') {
            return {
              name: entry,
              isDirectory: () => false,
            };
          }
          return {
            name: entry.name,
            isDirectory: () =>
              typeof entry.isDirectory === 'function' ? entry.isDirectory() : !entry.isFile(),
            ...(typeof entry.isSymbolicLink === 'function'
              ? { isSymbolicLink: () => entry.isSymbolicLink!() }
              : {}),
          };
        });
      }
      return entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
    },
    readFile: async (filePath: string, encoding?: BufferEncoding) => {
      if (typeof fs.readFile !== 'function') {
        throw new Error('readFile is not supported by provided fs');
      }
      return encoding !== undefined
        ? fs.readFile(filePath, encoding)
        : fs.readFile(filePath);
    },
    ...(typeof fs.realpath === 'function'
      ? { realpath: (targetPath: string) => fs.realpath!(targetPath) }
      : {}),
  };
}

async function pathExistsAsync(
  fs: ILibraryFileSystem | null | undefined,
  targetPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (!fs || !targetPath.trim()) return false;
  if (typeof fs.exists === 'function') {
    try {
      return Boolean(await fs.exists(targetPath));
    } catch (err: unknown) {
      if (isAbortError(err, signal)) throw err;
      return false;
    }
  }
  if (typeof fs.access === 'function') {
    try {
      await fs.access(targetPath);
      return true;
    } catch (err: unknown) {
      if (isAbortError(err, signal)) throw err;
      return false;
    }
  }
  if (typeof fs.stat === 'function') {
    try {
      const stat = await fs.stat(targetPath);
      return Boolean(stat);
    } catch (err: unknown) {
      if (isAbortError(err, signal)) throw err;
      return false;
    }
  }
  return false;
}

async function classifyExecutableFile(
  fs: ILibraryFileSystem | null | undefined,
  targetPath: string,
  signal?: AbortSignal
): Promise<ExecutableFileStatus> {
  if (!fs || typeof fs.stat !== 'function' || !targetPath.trim()) return 'missing';
  try {
    const stat = await fs.stat(targetPath);
    if (!stat) return 'missing';
    return (typeof stat.isFile === 'function' ? stat.isFile() : Boolean(stat.isFile))
      ? 'file'
      : 'not-file';
  } catch (err: unknown) {
    if (isAbortError(err, signal)) throw err;
    const code = getErrorCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    return 'io-error';
  }
}

async function classifyFolderPath(
  fs: ILibraryFileSystem | null | undefined,
  targetPath: string,
  signal?: AbortSignal
): Promise<FolderPathStatus> {
  if (!fs || !targetPath.trim()) return 'missing';
  if (typeof fs.stat === 'function') {
    try {
      const stat = await fs.stat(targetPath);
      return stat ? 'exists' : 'missing';
    } catch (err: unknown) {
      if (isAbortError(err, signal)) throw err;
      const code = getErrorCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      return 'io-error';
    }
  }
  return (await pathExistsAsync(fs, targetPath, signal)) ? 'exists' : 'missing';
}

function inferFallbackPlatform(
  candidate: CandidateGame,
  resolvedPlatform: NodeJS.Platform
): GamePlatform {
  if (
    candidate.platform === 'macos' ||
    candidate.platform === 'windows' ||
    candidate.platform === 'linux'
  ) {
    return candidate.platform;
  }
  const lowerExe = candidate.exePath.toLowerCase();
  if (lowerExe.endsWith('.exe')) {
    return 'windows';
  }
  if (
    resolvedPlatform === 'darwin' ||
    lowerExe.endsWith('.app') ||
    lowerExe.includes('.app/') ||
    lowerExe.includes('.app\\')
  ) {
    return 'macos';
  }
  return 'linux';
}

function extractMtimeMs(stats: LibraryFileStat | null | undefined): number {
  if (typeof stats?.mtimeMs === 'number') {
    return stats.mtimeMs;
  }
  if (stats?.mtime !== undefined) {
    const parsed = new Date(stats.mtime).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function copyRecordMap<T extends object>(
  source: unknown
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isPlainObject(source)) return out;
  for (const [key, value] of Object.entries(source)) {
    if (!isSafeRecordKey(key) || !isPlainObject(value)) continue;
    out[key] = value as unknown as T;
  }
  return out;
}

function getSafeRecordEntries<T extends object>(
  source: unknown
): Record<string, T> {
  if (!isPlainObject(source)) return {};
  return source as unknown as Record<string, T>;
}

function isStoredGameLike(value: unknown): value is StoredGameRecord {
  return isPlainObject(value);
}

function applyOptionalManualMetadata(
  target: StoredGameRecord,
  source: StoredGameRecord
): void {
  target.manual = true;
  target.exePath = source.exePath;
  target.engine = source.engine;
  target.platform = source.platform;
  if (typeof source.engineExePath === 'string' && source.engineExePath.trim()) {
    target.engineExePath = source.engineExePath.trim();
  } else {
    delete target.engineExePath;
  }
  if (typeof source.engineRulesVersion === 'number') {
    target.engineRulesVersion = source.engineRulesVersion;
  } else {
    delete target.engineRulesVersion;
  }
}

export async function loadGamesForConfig(
  context: LibraryLoaderContext,
  config: Partial<LibraryConfig> | LibraryConfig | unknown,
  targetPlatform?: PlatformInput,
  options?: LoadGamesForConfigOptions
): Promise<LogicalGame[]> {
  const { categoryState, fs, loadDB, saveDB, logger } = context;
  const signal = options?.signal ?? context.signal;
  const maxScanConcurrency =
    options?.maxScanConcurrency ?? context.maxScanConcurrency ?? DEFAULT_MAX_SCAN_CONCURRENCY;
  const resolvedPlatform = resolvePlatform(targetPlatform || context.targetPlatform);
  const normalizedConfig = normalizeLibraryConfigShape(config, resolvedPlatform, logger);
  if (normalizedConfig.libraryPaths.length === 0) return [];

  const activePaths: string[] = [];
  for (const p of normalizedConfig.libraryPaths) {
    signal?.throwIfAborted();
    if (p && (await pathExistsAsync(fs, p, signal))) {
      activePaths.push(p);
    }
  }

  const db = await loadDB();
  if (context.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LOADER] Library database is in DEGRADED state, skipping scan and persistence:',
      () => ({ isDegraded: true })
    );
    const storedGamesDegraded = getSafeRecordEntries<StoredGameRecord>(db.games);
    const normalizedGamesDegraded = Object.entries(storedGamesDegraded).map(
      ([storedGameKey, record]) => normalizeGameRecord(storedGameKey, record)
    );
    let categoryAssignments: Readonly<Record<string, readonly string[]>> = {};
    if (categoryState?.isDegraded?.() === true) {
      safeLog(
        logger,
        'warn',
        '[LOADER][CATEGORY_DEGRADED] Category state is in degraded mode, skipping category metadata overlay in loader:',
        () => ({ isDegraded: true })
      );
    } else if (categoryState && typeof categoryState.loadCategoryState === 'function') {
      try {
        const snapshot = await categoryState.loadCategoryState();
        categoryAssignments = snapshot?.assignments ?? {};
      } catch (err: unknown) {
        safeLog(
          logger,
          'warn',
          '[LOADER][CATEGORY_LOAD_FAIL] Failed to load category state during library scan:',
          () => ({ error: err })
        );
      }
    }
    return buildLogicalGames(normalizedGamesDegraded, categoryAssignments);
  }

  const storedGames = getSafeRecordEntries<StoredGameRecord>(db.games);
  const archivedGames = getSafeRecordEntries<ArchivedGameRecord>(db.archivedGames);

  if (
    activePaths.length === 0 &&
    Object.keys(storedGames).length === 0 &&
    Object.keys(archivedGames).length === 0
  ) {
    return [];
  }

  let candidates: CandidateGame[] = [];
  const erroredRoots: string[] = [];
  const unreadableDirs: string[] = [];
  const moveMigrationMap = new Map<string, StoredGameRecord & { gameKey: string }>();
  const canonicalActiveRoots = subsumeLibraryPaths(activePaths, resolvedPlatform);
  const limiter = createConcurrencyLimiter(maxScanConcurrency);
  const engineLogger = toEngineLogger(logger);
  const scannerFs = fs ? toScannerFileSystem(fs) : null;
  const titleResolverFs = fs ? toTitleResolverFileSystem(fs) : undefined;

  if (activePaths.length > 0 && scannerFs) {
    signal?.throwIfAborted();
    const scanResults = await Promise.all(
      activePaths.map(async (libPath: string) => {
        signal?.throwIfAborted();
        const scanResult = await collectGameCandidatesDetailed(
          scannerFs,
          libPath,
          libPath,
          0,
          normalizedConfig.maxDepth,
          resolvedPlatform,
          { maxScanConcurrency, signal, logger: engineLogger, limiter }
        );
        if (scanResult.hadRootError) {
          erroredRoots.push(libPath);
        }
        if (scanResult.unreadableDirs.length > 0) {
          unreadableDirs.push(...scanResult.unreadableDirs);
        }
        if (scanResult.hadRootError || scanResult.unreadableDirs.length > 0) {
          safeLog(
            logger,
            'warn',
            '[LOADER][SCAN_IO_ERROR] Directory scan encountered unreadable paths; retaining existing records under affected directories:',
            () => ({
              libraryPath: libPath,
              hadRootError: scanResult.hadRootError,
              unreadableDirs: [...scanResult.unreadableDirs],
            })
          );
        }
        return scanResult;
      })
    );
    candidates = dedupeCandidates(
      scanResults.flatMap((r) => r.candidates),
      resolvedPlatform
    );

    const moveMigrationMaps = activePaths.map((libraryPath: string) =>
      buildMoveMigrationMap({
        candidates,
        libraryPath,
        storedGames,
        targetPlatform: resolvedPlatform,
      })
    );
    for (const m of moveMigrationMaps) {
      for (const [k, v] of m.entries()) {
        moveMigrationMap.set(k, v);
      }
    }
  }

  const storedGamesByFolderPath = mapStoredGamesByFolderPath(storedGames, resolvedPlatform);

  const unmatchedCandidates = candidates.filter((candidate) => {
    const owningLibPath =
      canonicalActiveRoots.find((root: string) =>
        isSubsumedBy(candidate.folderPath, root, resolvedPlatform)
      ) ||
      canonicalActiveRoots[0] ||
      activePaths[0];
    const gameKey = buildGameKey(owningLibPath, candidate.folderPath, resolvedPlatform);
    const folderPathKey = normalizePathForComparison(candidate.folderPath, resolvedPlatform);
    return !(
      (isSafeRecordKey(gameKey) && Object.prototype.hasOwnProperty.call(storedGames, gameKey)) ||
      storedGamesByFolderPath.has(folderPathKey) ||
      moveMigrationMap.has(folderPathKey)
    );
  });
  const archiveRestoreMap = buildArchiveRestoreMap({
    candidates: unmatchedCandidates,
    archivedGames,
    targetPlatform: resolvedPlatform,
  });
  const statFailedFolderPaths = new Set<string>();

  const lastTitleConfig = isPlainObject(db.titleResolutionConfig) ? db.titleResolutionConfig : {};
  const titleConfigUnchanged =
    lastTitleConfig.titleDisplayMode === normalizedConfig.titleDisplayMode &&
    lastTitleConfig.displayProductCodes === normalizedConfig.displayProductCodes &&
    (lastTitleConfig.preferredLocale || '') === (normalizedConfig.preferredLocale || '');

  const candidateResults = await Promise.all(
    candidates.map((candidate) =>
      limiter.run(async (): Promise<ScannedCandidateResult | null> => {
        signal?.throwIfAborted();

        const owningLibPath =
          canonicalActiveRoots.find((root: string) =>
            isSubsumedBy(candidate.folderPath, root, resolvedPlatform)
          ) ||
          canonicalActiveRoots[0] ||
          activePaths[0];

        const gameKey = buildGameKey(owningLibPath, candidate.folderPath, resolvedPlatform);
        if (!isSafeRecordKey(gameKey)) {
          safeLog(
            logger,
            'warn',
            '[LOADER][UNSAFE_SCANNED_KEY] Skipping scanned candidate with unsafe canonical game key:',
            () => ({
              gameKey,
              folderPath: candidate.folderPath,
            })
          );
          return null;
        }

        const folderPathKey = normalizePathForComparison(candidate.folderPath, resolvedPlatform);
        let existingRecord: StoredGameRecord | null = null;
        let sourceGameKey: string | undefined;
        let restoredFromArchiveKey: string | undefined;

        if (Object.prototype.hasOwnProperty.call(storedGames, gameKey)) {
          existingRecord = storedGames[gameKey];
          sourceGameKey = gameKey;
        } else if (storedGamesByFolderPath.has(folderPathKey)) {
          const matched = storedGamesByFolderPath.get(folderPathKey);
          if (matched) {
            existingRecord = matched;
            if (isSafeRecordKey(matched.gameKey)) {
              sourceGameKey = matched.gameKey;
            }
          }
        } else if (moveMigrationMap.has(folderPathKey)) {
          const matched = moveMigrationMap.get(folderPathKey);
          if (matched) {
            existingRecord = matched;
            if (isSafeRecordKey(matched.gameKey)) {
              sourceGameKey = matched.gameKey;
            }
          }
        } else if (
          Object.prototype.hasOwnProperty.call(archivedGames, gameKey) &&
          isPlainObject(archivedGames[gameKey])
        ) {
          existingRecord = archivedGames[gameKey];
          restoredFromArchiveKey = gameKey;
        } else if (archiveRestoreMap.has(folderPathKey)) {
          const matched = archiveRestoreMap.get(folderPathKey);
          if (matched) {
            existingRecord = matched.record;
            restoredFromArchiveKey = matched.archiveKey;
          }
        }

        const folderName = getFolderBaseName(candidate.folderPath);

        let stats: LibraryFileStat | undefined;
        try {
          if (!fs || typeof fs.stat !== 'function') {
            throw new Error('stat is not supported by provided fs');
          }
          stats = await fs.stat(candidate.folderPath);
        } catch (err: unknown) {
          if (isAbortError(err, signal)) throw err;
          statFailedFolderPaths.add(normalizePathForPlatform(candidate.folderPath, resolvedPlatform));
          safeLog(
            logger,
            'warn',
            '[LOADER][STAT_FAIL] Failed to stat candidate folder:',
            () => ({
              folderPath: candidate.folderPath,
              error: err,
            })
          );
          return null;
        }

        let resolvedTitle: string;
        const hasValidCachedName =
          typeof existingRecord?.name === 'string' && existingRecord.name.trim().length > 0;
        const hasMatchingExe = Boolean(
          existingRecord?.exePath &&
            normalizePathForComparison(existingRecord.exePath, resolvedPlatform) ===
              normalizePathForComparison(candidate.exePath, resolvedPlatform)
        );

        if (existingRecord?.customName && hasValidCachedName && existingRecord.name) {
          resolvedTitle = existingRecord.name;
        } else if (titleConfigUnchanged && hasValidCachedName && hasMatchingExe && existingRecord?.name) {
          resolvedTitle = existingRecord.name;
        } else {
          try {
            resolvedTitle = await resolveGameTitle({
              folderPath: candidate.folderPath,
              exePath: candidate.exePath,
              preferredLocale: normalizedConfig.preferredLocale,
              titleDisplayMode: normalizedConfig.titleDisplayMode,
              displayProductCodes: normalizedConfig.displayProductCodes,
              targetPlatform: resolvedPlatform,
              logger: engineLogger,
              fs: titleResolverFs,
            });
          } catch (err: unknown) {
            if (isAbortError(err, signal)) throw err;
            safeLog(
              logger,
              'warn',
              '[LOADER][TITLE_RESOLVE] Failed to resolve title for game:',
              () => ({
                exePath: candidate.exePath,
                folderPath: candidate.folderPath,
                error: err,
              })
            );
            resolvedTitle = folderName;
          }
        }

        const existingEngineExe =
          typeof existingRecord?.engineExePath === 'string'
            ? existingRecord.engineExePath.trim()
            : '';
        const hasMatchingEngineExe = existingEngineExe
          ? normalizePathForComparison(existingEngineExe, resolvedPlatform) ===
            normalizePathForComparison(candidate.engineExePath || '', resolvedPlatform)
          : true;
        const isClassifiedCachedString =
          typeof existingRecord?.engine === 'string' && existingRecord.engine !== 'Others';
        const isCurrentUnclassifiedEngine =
          (existingRecord?.engine === null || existingRecord?.engine === 'Others') &&
          existingRecord?.engineRulesVersion === YumeEngine.ENGINE_RULES_VERSION;
        const hasCachedEngine =
          hasMatchingExe &&
          hasMatchingEngineExe &&
          (isClassifiedCachedString || isCurrentUnclassifiedEngine);

        let engine: string | null;
        let engineRulesVersion: number | undefined;
        let resolvedEngineExePath: string | undefined;

        if (hasCachedEngine) {
          engine = existingRecord?.engine ?? null;
          engineRulesVersion =
            typeof existingRecord?.engineRulesVersion === 'number'
              ? existingRecord.engineRulesVersion
              : YumeEngine.ENGINE_RULES_VERSION;
          resolvedEngineExePath = existingEngineExe || undefined;
        } else {
          resolvedEngineExePath = undefined;
          try {
            const inspectFs = scannerFs ? adaptFileSystem(scannerFs, signal) : undefined;
            const profile = await YumeEngine.inspectExecutable(candidate.exePath, inspectFs);
            engine = YumeEngine.formatEngineName(profile) ?? null;
            if (
              !engine &&
              candidate.engineExePath &&
              normalizePathForComparison(candidate.engineExePath, resolvedPlatform) !==
                normalizePathForComparison(candidate.exePath, resolvedPlatform)
            ) {
              const nestedProfile = await YumeEngine.inspectExecutable(
                candidate.engineExePath,
                inspectFs
              );
              const nestedEngine = YumeEngine.formatEngineName(nestedProfile) ?? null;
              if (nestedEngine) {
                engine = nestedEngine;
                resolvedEngineExePath = candidate.engineExePath;
              }
            }
            engineRulesVersion = YumeEngine.ENGINE_RULES_VERSION;
          } catch (err: unknown) {
            if (isAbortError(err, signal)) throw err;
            safeLog(
              logger,
              'warn',
              '[LOADER][ENGINE_INSPECT] Failed to inspect executable for engine profile:',
              () => ({
                exePath: candidate.exePath,
                error: err,
              })
            );
            engine = null;
            engineRulesVersion = undefined;
            resolvedEngineExePath = undefined;
          }
        }

        const currentMtimeMs = extractMtimeMs(stats);
        const hasCachedSize =
          currentMtimeMs > 0 &&
          existingRecord?.sizeMtime === currentMtimeMs &&
          typeof existingRecord?.sizeBytes === 'number';
        let sizeBytes: number;
        let sizeMtime: number;
        if (hasCachedSize && existingRecord) {
          sizeBytes = existingRecord.sizeBytes ?? 0;
          sizeMtime = existingRecord.sizeMtime ?? currentMtimeMs;
        } else {
          try {
            const sizeResult = await YumeEngine.calculateDirectorySize(
              candidate.folderPath,
              fs?.isNativeNodeFs === true
                ? undefined
                : scannerFs
                  ? adaptFileSystem(scannerFs, signal)
                  : undefined
            );
            sizeBytes = sizeResult.sizeBytes;
            sizeMtime = currentMtimeMs || sizeResult.mtimeMs;
          } catch (err: unknown) {
            if (isAbortError(err, signal)) throw err;
            safeLog(
              logger,
              'warn',
              '[LOADER][DIR_SIZE] Failed to calculate directory size:',
              () => ({
                folderPath: candidate.folderPath,
                error: err,
              })
            );
            sizeBytes = existingRecord?.sizeBytes || 0;
            sizeMtime = currentMtimeMs;
          }
        }

        const initialAddons = normalizeGameAddons(existingRecord?.addons);
        const record: StoredGameRecord = {
          dateAdded: existingRecord?.dateAdded || stats?.birthtimeMs || Date.now(),
          engine,
          ...(engineRulesVersion !== undefined ? { engineRulesVersion } : {}),
          exePath: candidate.exePath,
          ...(resolvedEngineExePath ? { engineExePath: resolvedEngineExePath } : {}),
          platform: inferFallbackPlatform(candidate, resolvedPlatform),
          favorite: existingRecord?.favorite || false,
          folderName,
          folderPath: candidate.folderPath,
          lastPlayed: existingRecord?.lastPlayed || 0,
          name:
            existingRecord?.customName && existingRecord.name
              ? existingRecord.name
              : resolvedTitle,
          customName: Boolean(existingRecord?.customName),
          relativePath: gameKey,
          playtime: existingRecord?.playtime || 0,
          ...(existingRecord?.saveFolderOverride !== undefined
            ? { saveFolderOverride: existingRecord.saveFolderOverride }
            : {}),
          ...(typeof existingRecord?.es3Password === 'string' && existingRecord.es3Password.trim()
            ? { es3Password: existingRecord.es3Password.trim() }
            : {}),
          ...(existingRecord?.runnerConfig !== undefined
            ? { runnerConfig: existingRecord.runnerConfig }
            : {}),
          ...(initialAddons ? { addons: initialAddons } : {}),
          sizeBytes,
          sizeMtime,
        };

        return { gameKey, record, sourceGameKey, restoredFromArchiveKey };
      }, signal)
    )
  );

  const scannedGames: Record<string, StoredGameRecord> = {};
  const scannedMetaByKey = new Map<string, ScannedCandidateMeta>();
  for (const item of candidateResults) {
    if (item) {
      scannedGames[item.gameKey] = item.record;
      scannedMetaByKey.set(item.gameKey, {
        sourceGameKey: item.sourceGameKey,
        restoredFromArchiveKey: item.restoredFromArchiveKey,
      });
    }
  }

  const persistPhase = async (): Promise<Record<string, StoredGameRecord>> => {
    signal?.throwIfAborted();
    const latestDb = await loadDB();
    const latestStoredGames = getSafeRecordEntries<StoredGameRecord>(latestDb.games);
    const latestArchivedGames = getSafeRecordEntries<ArchivedGameRecord>(latestDb.archivedGames);
    const latestHiddenGames = latestDb.hiddenGames;
    const unhiddenSet = new Set<string>(
      Array.isArray(latestDb.unhiddenGameKeys)
        ? latestDb.unhiddenGameKeys.filter(
            (k): k is string => typeof k === 'string' && isSafeRecordKey(k)
          )
        : []
    );

    const nextGames: Record<string, StoredGameRecord> = {};
    const nextArchivedGames = copyRecordMap<ArchivedGameRecord>(latestArchivedGames);
    const nextHiddenGames = copyRecordMap<HiddenGameRecord>(latestHiddenGames);

    const consumedSourceKeys = new Set<string>();
    const restoredArchiveKeys = new Set<string>();

    const authoritativeRoots =
      latestDb.config?.libraryPaths && latestDb.config.libraryPaths.length > 0
        ? latestDb.config.libraryPaths
        : normalizedConfig.libraryPaths;

    const authoritativeCanonicalRoots = subsumeLibraryPaths(authoritativeRoots, resolvedPlatform);

    // Stage 1: Scanned Games Overlay
    for (const [scannedKey, scannedRecord] of Object.entries(scannedGames)) {
      signal?.throwIfAborted();
      const authoritativeOwningLibPath = authoritativeCanonicalRoots.find((root: string) =>
        isSubsumedBy(scannedRecord.folderPath, root, resolvedPlatform)
      );
      if (!authoritativeOwningLibPath) {
        continue;
      }

      const gameKey = buildGameKey(
        authoritativeOwningLibPath,
        scannedRecord.folderPath,
        resolvedPlatform
      );
      if (!isSafeRecordKey(gameKey)) {
        safeLog(
          logger,
          'warn',
          '[LOADER][UNSAFE_SCANNED_KEY] Skipping scanned candidate with unsafe canonical game key:',
          () => ({
            gameKey,
            folderPath: scannedRecord.folderPath,
          })
        );
        continue;
      }

      const meta = scannedMetaByKey.get(scannedKey);
      const sourceGameKey = meta?.sourceGameKey;
      const restoredFromArchiveKey = meta?.restoredFromArchiveKey;

      consumedSourceKeys.add(gameKey);
      if (sourceGameKey) {
        consumedSourceKeys.add(sourceGameKey);
      }
      if (restoredFromArchiveKey) {
        restoredArchiveKeys.add(restoredFromArchiveKey);
      }

      const nextRecord: StoredGameRecord = {
        ...scannedRecord,
        gameKey,
        relativePath: gameKey,
      };

      if (Object.prototype.hasOwnProperty.call(nextHiddenGames, gameKey)) {
        const existingHidden = nextHiddenGames[gameKey];
        nextHiddenGames[gameKey] = {
          ...nextRecord,
          hiddenAt: existingHidden.hiddenAt,
          hiddenReason: existingHidden.hiddenReason,
          hiddenFromKey: existingHidden.hiddenFromKey || gameKey,
        };
        continue;
      }

      if (isAutoHiddenExecutable(nextRecord.exePath) && !unhiddenSet.has(gameKey)) {
        nextHiddenGames[gameKey] = {
          ...nextRecord,
          hiddenAt: Date.now(),
          hiddenReason: 'auto',
          hiddenFromKey: gameKey,
        };
        continue;
      }

      const latest =
        (Object.prototype.hasOwnProperty.call(latestStoredGames, gameKey)
          ? latestStoredGames[gameKey]
          : undefined) ??
        (sourceGameKey && Object.prototype.hasOwnProperty.call(latestStoredGames, sourceGameKey)
          ? latestStoredGames[sourceGameKey]
          : undefined) ??
        (restoredFromArchiveKey &&
        Object.prototype.hasOwnProperty.call(latestArchivedGames, restoredFromArchiveKey)
          ? latestArchivedGames[restoredFromArchiveKey]
          : undefined);

      if (latest?.manual === true) {
        const isValidExeString =
          typeof latest.exePath === 'string' && latest.exePath.trim().length > 0;
        const normExe = isValidExeString
          ? normalizePathForPlatform(latest.exePath, resolvedPlatform)
          : '';
        const normFolder = normalizePathForPlatform(nextRecord.folderPath, resolvedPlatform);
        const isNotFolder = isValidExeString && normExe !== normFolder;
        const isContained =
          isValidExeString &&
          isSubsumedBy(latest.exePath, nextRecord.folderPath, resolvedPlatform);

        if (isValidExeString && isNotFolder && isContained) {
          const exeStatus = await classifyExecutableFile(fs, latest.exePath, signal);
          if (exeStatus === 'file') {
            applyOptionalManualMetadata(nextRecord, latest);
          } else if (exeStatus === 'io-error') {
            applyOptionalManualMetadata(nextRecord, latest);
            safeLog(
              logger,
              'warn',
              '[LOADER][MANUAL_EXE_IO_ERROR] Preserving manual executable metadata due to transient stat I/O error:',
              () => ({
                gameKey,
                exePath: latest.exePath,
                folderPath: nextRecord.folderPath,
                reason: 'exe-stat-io-error',
              })
            );
          } else {
            nextRecord.manual = false;
            safeLog(
              logger,
              'warn',
              '[LOADER][MANUAL_EXE_FALLBACK] Stored manual executable invalid, escaping, directory, or missing from disk, falling back to scanned candidate:',
              () => ({
                gameKey,
                missingExe: latest.exePath,
                fallbackExe: nextRecord.exePath,
                folderPath: nextRecord.folderPath,
              })
            );
          }
        } else {
          nextRecord.manual = false;
          safeLog(
            logger,
            'warn',
            '[LOADER][MANUAL_EXE_FALLBACK] Stored manual executable invalid, escaping, directory, or missing from disk, falling back to scanned candidate:',
            () => ({
              gameKey,
              missingExe: latest.exePath,
              fallbackExe: nextRecord.exePath,
              folderPath: nextRecord.folderPath,
            })
          );
        }
      }

      if (latest) {
        if (latest.customName && latest.name) {
          nextRecord.name = latest.name;
          nextRecord.customName = true;
        }
        if (typeof latest.favorite === 'boolean') nextRecord.favorite = latest.favorite;
        if (typeof latest.playtime === 'number') nextRecord.playtime = latest.playtime;
        if (typeof latest.lastPlayed === 'number') nextRecord.lastPlayed = latest.lastPlayed;
        if (latest.dateAdded !== undefined) nextRecord.dateAdded = latest.dateAdded;
        if (latest.saveFolderOverride !== undefined) {
          nextRecord.saveFolderOverride = latest.saveFolderOverride;
        }
        if (latest.runnerConfig !== undefined) nextRecord.runnerConfig = latest.runnerConfig;
        if (typeof latest.es3Password === 'string' && latest.es3Password.trim()) {
          nextRecord.es3Password = latest.es3Password.trim();
        } else {
          delete nextRecord.es3Password;
        }
        const latestAddons = normalizeGameAddons(latest.addons);
        if (latestAddons) {
          nextRecord.addons = latestAddons;
        } else {
          delete nextRecord.addons;
        }
      }

      const recordWithArchiveFields = nextRecord as StoredGameRecord & Partial<ArchivedGameRecord>;
      delete recordWithArchiveFields.archivedAt;
      delete recordWithArchiveFields.archiveReason;
      delete recordWithArchiveFields.archivedFromKey;
      nextGames[gameKey] = nextRecord;
    }

    // Stage 2: Inactive Library Paths Sweep
    const inactivePaths = authoritativeRoots.filter(
      (p: string) =>
        !activePaths.some(
          (ap: string) =>
            normalizePathForPlatform(ap, resolvedPlatform) ===
            normalizePathForPlatform(p, resolvedPlatform)
        )
    );

    if (inactivePaths.length > 0) {
      for (const [storedGameKey, record] of Object.entries(latestStoredGames)) {
        if (
          !isSafeRecordKey(storedGameKey) ||
          !storedGameKey.trim() ||
          !isStoredGameLike(record) ||
          typeof record.folderPath !== 'string' ||
          !record.folderPath.trim()
        ) {
          safeLog(
            logger,
            'warn',
            '[LOADER][UNSAFE_INACTIVE_KEY] Skipping stored record with unsafe key or malformed folderPath under inactive path:',
            () => ({
              storedGameKey,
              folderPath: isStoredGameLike(record) ? record.folderPath : undefined,
            })
          );
          continue;
        }

        const matchesInactive = inactivePaths.some((ip: string) =>
          isSubsumedBy(record.folderPath, ip, resolvedPlatform)
        );
        if (matchesInactive && !Object.prototype.hasOwnProperty.call(nextGames, storedGameKey)) {
          nextGames[storedGameKey] = record;
          consumedSourceKeys.add(storedGameKey);
        }
      }
    }

    // Stage 3: Folder Pre-Indexing for Deduplication
    const existingFolderPaths = new Set(
      Object.values(nextGames).map((g) => normalizePathForPlatform(g.folderPath, resolvedPlatform))
    );

    // Stage 4: Active Paths Manual Game Retention Sweep
    const canonicalConfigRoots = authoritativeCanonicalRoots;
    for (const [storedKey, record] of Object.entries(latestStoredGames)) {
      signal?.throwIfAborted();
      if (!isSafeRecordKey(storedKey) || !isStoredGameLike(record)) continue;
      if (record.manual !== true) continue;

      // 1. Coordinate validation (FIRST)
      const isExeStr = typeof record.exePath === 'string' && record.exePath.trim().length > 0;
      const isFolderStr =
        typeof record.folderPath === 'string' && record.folderPath.trim().length > 0;
      const normRecordFolder = isFolderStr
        ? normalizePathForPlatform(record.folderPath, resolvedPlatform)
        : '';
      const normRecordExe = isExeStr
        ? normalizePathForPlatform(record.exePath, resolvedPlatform)
        : '';

      if (!isExeStr || !isFolderStr || !normRecordFolder || !normRecordExe) {
        safeLog(
          logger,
          'warn',
          '[LOADER][MANUAL_CORRUPT] Skipping corrupt stored manual game record with invalid filesystem coordinates:',
          () => ({
            gameKey: storedKey,
            exePath: record.exePath,
            folderPath: record.folderPath,
          })
        );
        continue;
      }

      // 2. Deduplication check (SECOND)
      if (existingFolderPaths.has(normRecordFolder)) {
        continue;
      }

      // 3. Root containment check against canonicalConfigRoots (THIRD)
      const canonicalOwningLibPath = canonicalConfigRoots.find((root) =>
        isSubsumedBy(record.folderPath, root, resolvedPlatform)
      );
      if (
        !canonicalOwningLibPath ||
        normRecordFolder === normalizePathForPlatform(canonicalOwningLibPath, resolvedPlatform)
      ) {
        safeLog(
          logger,
          'info',
          '[LOADER][MANUAL_PURGE] Purged stored manual game record failing library root containment:',
          () => ({
            gameKey: record.gameKey || storedKey,
            folderPath: record.folderPath,
            reason: !canonicalOwningLibPath ? 'outside-library-roots' : 'root-level-executable',
          })
        );
        continue;
      }

      // 4. Folder boundary containment check (FOURTH)
      if (
        !isSubsumedBy(normRecordExe, normRecordFolder, resolvedPlatform) ||
        normRecordExe === normRecordFolder
      ) {
        safeLog(
          logger,
          'info',
          '[LOADER][MANUAL_PURGE] Purged stored manual game record failing folder containment:',
          () => ({
            gameKey: record.gameKey || storedKey,
            exePath: record.exePath,
            folderPath: record.folderPath,
            reason:
              normRecordExe === normRecordFolder
                ? 'executable-is-directory'
                : 'executable-escapes-folder',
          })
        );
        continue;
      }

      // 5. Physical disk existence and regular file check (FIFTH)
      const exeStatus = await classifyExecutableFile(fs, record.exePath, signal);
      if (exeStatus === 'io-error') {
        safeLog(
          logger,
          'warn',
          '[LOADER][MANUAL_STAT_IO_ERROR] Retaining manual game record after transient executable stat I/O error:',
          () => ({
            gameKey: record.gameKey || storedKey,
            exePath: record.exePath,
            folderPath: record.folderPath,
            reason: 'exe-stat-io-error',
          })
        );
        statFailedFolderPaths.add(normRecordFolder);
        continue;
      }

      const folderStatus = await classifyFolderPath(fs, record.folderPath, signal);
      if (folderStatus === 'io-error') {
        safeLog(
          logger,
          'warn',
          '[LOADER][MANUAL_STAT_IO_ERROR] Retaining manual game record after transient folder stat I/O error:',
          () => ({
            gameKey: record.gameKey || storedKey,
            exePath: record.exePath,
            folderPath: record.folderPath,
            reason: 'folder-stat-io-error',
          })
        );
        statFailedFolderPaths.add(normRecordFolder);
        continue;
      }

      const folderExists = folderStatus === 'exists';
      const isExeFile = exeStatus === 'file';
      if (!folderExists || !isExeFile) {
        safeLog(
          logger,
          'info',
          '[LOADER][MANUAL_PURGE] Purged stored manual game record missing from physical disk or executable is not a regular file:',
          () => ({
            gameKey: record.gameKey || storedKey,
            exePath: record.exePath,
            folderPath: record.folderPath,
            folderExists,
            isExeFile,
            reason:
              !folderExists || exeStatus === 'missing'
                ? 'missing-from-disk'
                : 'executable-is-directory',
          })
        );
        continue;
      }

      // 6. Canonical key derivation and prototype guard (SIXTH)
      const canonicalGameKey = buildGameKey(
        canonicalOwningLibPath,
        record.folderPath,
        resolvedPlatform
      );
      if (!isSafeRecordKey(canonicalGameKey) || !canonicalGameKey.trim()) {
        safeLog(
          logger,
          'warn',
          '[LOADER][UNSAFE_MANUAL_KEY] Skipping stored manual game with unsafe canonical game key:',
          () => ({
            gameKey: storedKey,
            canonicalGameKey,
            folderPath: record.folderPath,
          })
        );
        continue;
      }

      const manualRecord: StoredGameRecord = { ...record };
      const normalizedManualAddons = normalizeGameAddons(manualRecord.addons);
      if (normalizedManualAddons) {
        manualRecord.addons = normalizedManualAddons;
      } else {
        delete manualRecord.addons;
      }
      manualRecord.gameKey = canonicalGameKey;
      manualRecord.relativePath = canonicalGameKey;
      nextGames[canonicalGameKey] = manualRecord;
      consumedSourceKeys.add(storedKey);
      consumedSourceKeys.add(canonicalGameKey);
      existingFolderPaths.add(normRecordFolder);
    }

    // Stage 4.5: I/O Error Retention Sweep (protect records under errored roots, unreadable dirs, or stat-failed paths)
    if (erroredRoots.length > 0 || unreadableDirs.length > 0 || statFailedFolderPaths.size > 0) {
      for (const [storedKey, record] of Object.entries(latestStoredGames)) {
        if (!isSafeRecordKey(storedKey) || !isStoredGameLike(record)) continue;
        if (
          consumedSourceKeys.has(storedKey) ||
          Object.prototype.hasOwnProperty.call(nextGames, storedKey)
        ) {
          continue;
        }
        if (typeof record.folderPath !== 'string' || !record.folderPath.trim()) continue;

        const recordFolder = record.folderPath;
        const normRecordFolder = normalizePathForPlatform(recordFolder, resolvedPlatform);
        const underErroredRoot = erroredRoots.some((root) =>
          isSubsumedBy(recordFolder, root, resolvedPlatform)
        );
        const overlapsUnreadableDir = unreadableDirs.some(
          (dir) =>
            isSubsumedBy(recordFolder, dir, resolvedPlatform) ||
            isSubsumedBy(dir, recordFolder, resolvedPlatform)
        );
        const isStatFailed = statFailedFolderPaths.has(normRecordFolder);

        if (underErroredRoot || overlapsUnreadableDir || isStatFailed) {
          nextGames[storedKey] = record;
          consumedSourceKeys.add(storedKey);
          existingFolderPaths.add(normRecordFolder);
        }
      }
    }

    // Stage 5: Non-Destructive Soft-Archive for Missing Active Games
    let archivedCount = 0;
    let restoredCount = 0;
    const reasonCounts: Record<string, number> = {};

    for (const [storedKey, record] of Object.entries(latestStoredGames)) {
      if (!isSafeRecordKey(storedKey) || !isStoredGameLike(record)) continue;
      if (
        consumedSourceKeys.has(storedKey) ||
        Object.prototype.hasOwnProperty.call(nextGames, storedKey)
      ) {
        continue;
      }
      if (typeof record.folderPath !== 'string' || !record.folderPath.trim()) continue;

      const recordFolder = record.folderPath;
      const normRecordFolder = normalizePathForPlatform(recordFolder, resolvedPlatform);
      if (existingFolderPaths.has(normRecordFolder)) continue;

      const underActiveRoot = activePaths.some((ap: string) =>
        isSubsumedBy(recordFolder, ap, resolvedPlatform)
      );
      if (!underActiveRoot) continue;

      const prevArchive = Object.prototype.hasOwnProperty.call(nextArchivedGames, storedKey)
        ? nextArchivedGames[storedKey]
        : undefined;
      const archiveReason: ArchivedGameReason =
        record.manual === true ? 'manual-exe-missing' : 'missing-on-scan';
      const mergedBase = mergeStoredGameRecords(prevArchive, record, {
        strategy: 'overlay',
      });
      const mergedRecord: ArchivedGameRecord = {
        ...mergedBase,
        name:
          record.customName && record.name
            ? record.name
            : prevArchive?.customName && prevArchive.name
              ? prevArchive.name
              : record.name,
        archivedAt: Date.now(),
        archiveReason,
        archivedFromKey: storedKey,
      };
      const activeRecordAddons = normalizeGameAddons(record.addons);
      if (activeRecordAddons) {
        mergedRecord.addons = activeRecordAddons;
      } else {
        delete mergedRecord.addons;
      }

      nextArchivedGames[storedKey] = mergedRecord;
      archivedCount++;
      reasonCounts[archiveReason] = (reasonCounts[archiveReason] || 0) + 1;
    }

    // Stage 6: Prune Restored & Active Duplicates from nextArchivedGames in O(M)
    for (const restoredKey of restoredArchiveKeys) {
      if (Object.prototype.hasOwnProperty.call(nextArchivedGames, restoredKey)) {
        delete nextArchivedGames[restoredKey];
        restoredCount++;
      }
    }
    for (const [archiveKey, archiveRec] of Object.entries(nextArchivedGames)) {
      if (
        Object.prototype.hasOwnProperty.call(nextGames, archiveKey) ||
        (typeof archiveRec?.folderPath === 'string' &&
          existingFolderPaths.has(
            normalizePathForPlatform(archiveRec.folderPath, resolvedPlatform)
          ))
      ) {
        delete nextArchivedGames[archiveKey];
      }
    }

    if (archivedCount > 0 || restoredCount > 0) {
      safeLog(
        logger,
        'info',
        '[LOADER][ARCHIVE_SYNC] Synchronized archived games:',
        () => ({
          archivedCount,
          restoredCount,
          reasons: reasonCounts,
        })
      );
    }

    // Degraded check strictly prior to persistence:
    if (context.isDegraded?.() === true) {
      safeLog(
        logger,
        'warn',
        '[LOADER] Persistence aborted: database is in DEGRADED state.',
        () => ({ isDegraded: true })
      );
      return nextGames;
    }

    const mergedConfig = normalizeLibraryConfigShape(
      latestDb.config || normalizedConfig,
      resolvedPlatform,
      logger
    );
    mergedConfig.libraryPaths = [...authoritativeRoots];
    mergedConfig.libraryPath = authoritativeRoots[0] || '';

    const nextDb: LibraryDatabase = {
      ...latestDb,
      config: mergedConfig,
      titleResolutionConfig: {
        titleDisplayMode: normalizedConfig.titleDisplayMode,
        displayProductCodes: normalizedConfig.displayProductCodes,
        preferredLocale: normalizedConfig.preferredLocale,
      },
      games: nextGames,
      archivedGames: nextArchivedGames,
      hiddenGames: nextHiddenGames,
    };

    const persistFn = context.persistDbDirectly || saveDB;
    signal?.throwIfAborted();
    if (persistFn) {
      try {
        await persistFn(nextDb);
      } catch (err: unknown) {
        safeLog(
          logger,
          'error',
          '[LOADER][PERSIST_FAIL] Failed to persist database in loader persistPhase:',
          () => ({
            dbFilePath: context.dbFilePath,
            error: err,
          })
        );
        throw err;
      }
    }

    return nextGames;
  };

  signal?.throwIfAborted();
  const finalGames = context.queue ? await context.queue(persistPhase) : await persistPhase();
  const normalizedGames = Object.entries(finalGames).map(([storedGameKey, record]) =>
    normalizeGameRecord(storedGameKey, record)
  );

  let categoryAssignments: Readonly<Record<string, readonly string[]>> = {};
  if (categoryState?.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LOADER][CATEGORY_DEGRADED] Category state is in degraded mode, skipping category metadata overlay in loader:',
      () => ({ isDegraded: true })
    );
  } else if (categoryState && typeof categoryState.loadCategoryState === 'function') {
    try {
      const snapshot = await categoryState.loadCategoryState();
      categoryAssignments = snapshot?.assignments ?? {};
    } catch (err: unknown) {
      safeLog(
        logger,
        'warn',
        '[LOADER][CATEGORY_LOAD_FAIL] Failed to load category state during library scan:',
        () => ({ error: err })
      );
    }
  }

  return buildLogicalGames(normalizedGames, categoryAssignments);
}
