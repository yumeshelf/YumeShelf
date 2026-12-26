import {
  WRAPPER_DIRECTORY_NAMES,
  YumeEngine,
  adaptFileSystem,
  normalizePathForComparison,
  resolveAppBundleExecutable,
  resolveBundleRoot,
  type GameEngineProfile,
} from '@yumeshelf/engine';
import { normalizeLibraryConfigShape } from '../catalog/config-manager.js';
import {
  buildLogicalGameId,
  buildLogicalGames,
  normalizeGameAddons,
  normalizeGameRecord,
} from '../catalog/continuity.js';
import { toScannerFileSystem } from '../catalog/loader.js';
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
import { safeLog } from '../logger.js';
import type {
  GamePlatform,
  LibraryDatabase,
  LogicalGame,
  NormalizedGameRecord,
  StoredGameRecord,
} from '../schema/types.js';
import type { LibraryFileStat } from '../vfs.js';
import { persistWithFallback, readStoredGames, type LibraryActionContext } from './target-resolution.js';

export interface AddManualGameOptions {
  readonly enclosingFolderPath?: string;
  readonly targetPlatform?: PlatformInput;
}

export interface AddManualGameCoreResult {
  readonly ok: boolean;
  readonly game?: LogicalGame;
  readonly error?: string;
}

const ILLEGAL_PATH_CHAR_RE = /\0|\r|\n/;
const ROOT_PATH_RE = /^[A-Za-z]:\/?$/;

export async function addManualGameCore(
  context: LibraryActionContext,
  targetPath: string,
  options?: AddManualGameOptions
): Promise<AddManualGameCoreResult> {
  const { logger } = context;

  if (
    typeof targetPath !== 'string' ||
    !targetPath.trim() ||
    ILLEGAL_PATH_CHAR_RE.test(targetPath)
  ) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][MANUAL_ADD] Invalid target path: expected non-empty string without illegal characters',
      () => ({ targetPath })
    );
    return { ok: false, error: 'target-not-found' };
  }

  if (context.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
      () => ({ targetPath })
    );
    return { ok: false, error: 'degraded-database' };
  }

  const opts: AddManualGameOptions = options ?? {};
  const platform = resolvePlatform(opts.targetPlatform ?? context.targetPlatform);

  const db = await context.loadDB();
  if (context.isDegraded?.() === true) {
    safeLog(
      logger,
      'warn',
      '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
      () => ({ targetPath })
    );
    return { ok: false, error: 'degraded-database' };
  }

  const config = normalizeLibraryConfigShape(db.config, platform, logger);
  const candidateRoots = subsumeLibraryPaths(config.libraryPaths, platform);

  const cleanTarget = targetPath.trim().replace(/[\\/]+$/, '');
  const casedTarget = cleanTarget.replace(/\\/g, '/');
  const normalizedTarget = normalizePathForPlatform(cleanTarget, platform);

  const isContainedInRoots =
    candidateRoots.length > 0 &&
    candidateRoots.some((rootPath) => isSubsumedBy(cleanTarget, rootPath, platform));
  if (!isContainedInRoots) {
    safeLog(logger, 'warn', '[SECURITY][MANUAL_ADD] Blocked executable path outside library roots:', () => ({
      targetPath,
    }));
    return { ok: false, error: 'outside-library' };
  }

  if (opts.enclosingFolderPath !== undefined) {
    const enc = opts.enclosingFolderPath;
    const isEnclosingSafe =
      typeof enc === 'string' &&
      enc.trim().length > 0 &&
      !ILLEGAL_PATH_CHAR_RE.test(enc) &&
      isSafeRecordKey(enc.trim());

    if (
      !isEnclosingSafe ||
      !isSubsumedBy(normalizedTarget, normalizePathForPlatform(enc, platform), platform)
    ) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] Blocked invalid enclosing folder path containing illegal characters, unsafe key, or outside enclosing folder:',
        () => ({
          targetPath,
          enclosingFolderPath: opts.enclosingFolderPath,
        })
      );
      return { ok: false, error: 'outside-enclosing-folder' };
    }
  }

  const isOuterAppBundle = cleanTarget.toLowerCase().endsWith('.app');
  const bundleRoot = resolveBundleRoot(cleanTarget);
  const isMacBundle = isOuterAppBundle || Boolean(bundleRoot);

  const fsStat = context.fs?.stat;
  let stats: LibraryFileStat | null = null;
  if (typeof fsStat === 'function') {
    stats = await fsStat.call(context.fs, targetPath).catch(async () => {
      if (targetPath !== cleanTarget) {
        return await fsStat.call(context.fs, cleanTarget).catch(() => null);
      }
      return null;
    });
  }

  if (
    !stats ||
    (isOuterAppBundle ? stats.isDirectory?.() !== true : stats.isFile?.() !== true)
  ) {
    safeLog(logger, 'warn', '[SECURITY][MANUAL_ADD] Target path not found on disk:', () => ({
      targetPath,
    }));
    return { ok: false, error: 'target-not-found' };
  }

  const scannerFs = context.fs ? toScannerFileSystem(context.fs) : null;
  const adaptedFs = scannerFs ? adaptFileSystem(scannerFs) : undefined;

  let folderPath: string;
  if (isMacBundle) {
    const resolvedBundleRoot =
      resolveBundleRoot(cleanTarget) || (isOuterAppBundle ? cleanTarget : undefined);
    folderPath = (resolvedBundleRoot || cleanTarget).replace(/\\/g, '/').replace(/\/+$/, '');
  } else {
    let currentDir = casedTarget.includes('/')
      ? casedTarget.slice(0, casedTarget.lastIndexOf('/')) || '/'
      : casedTarget;
    while (currentDir && currentDir !== '/' && !ROOT_PATH_RE.test(currentDir)) {
      const leafDir = currentDir.includes('/')
        ? currentDir.slice(currentDir.lastIndexOf('/') + 1)
        : currentDir;
      if (WRAPPER_DIRECTORY_NAMES.has(leafDir.toLowerCase())) {
        let parentDir = currentDir.includes('/')
          ? currentDir.slice(0, currentDir.lastIndexOf('/')) || '/'
          : '/';
        if (/^[A-Za-z]:$/.test(parentDir)) {
          parentDir = `${parentDir}/`;
        }
        if (
          candidateRoots.some(
            (root) =>
              normalizePathForPlatform(parentDir, platform) ===
              normalizePathForPlatform(root, platform)
          )
        ) {
          break;
        }
        if (!candidateRoots.some((root) => isSubsumedBy(parentDir, root, platform))) {
          break;
        }
        currentDir = parentDir;
      } else {
        break;
      }
    }
    folderPath = currentDir;
  }

  let exePath = '';
  if (isOuterAppBundle) {
    let bundleExecutable: string | null = null;
    try {
      bundleExecutable = await resolveAppBundleExecutable(folderPath, scannerFs, platform);
    } catch (err: unknown) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] AppBundleInspector failed for macOS app bundle, falling back to Contents/MacOS resolution:',
        () => ({ folderPath, error: err })
      );
    }
    let validBundleExe = false;
    if (bundleExecutable) {
      const casedBundleExe = bundleExecutable.replace(/\\/g, '/');
      const normalizedBundleExe = normalizePathForPlatform(bundleExecutable, platform);
      if (isSubsumedBy(normalizedBundleExe, folderPath, platform)) {
        let statErr: unknown = null;
        const isRegularFile =
          typeof fsStat === 'function'
            ? await fsStat.call(context.fs, casedBundleExe).then(
                (stat) => Boolean(stat?.isFile?.()),
                (err: unknown) => {
                  statErr = err;
                  return false;
                }
              )
            : false;
        if (isRegularFile) {
          exePath = casedBundleExe;
          validBundleExe = true;
        } else {
          safeLog(
            logger,
            'warn',
            '[SECURITY][MANUAL_ADD] Resolved macOS app bundle executable is missing or not a regular file:',
            () => ({ folderPath, bundleExecutable: casedBundleExe, error: statErr })
          );
        }
      } else {
        safeLog(
          logger,
          'warn',
          '[SECURITY][MANUAL_ADD] Blocked invalid or escaping macOS app bundle executable:',
          () => ({ folderPath, bundleExecutable: casedBundleExe })
        );
      }
    }
    if (!validBundleExe) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] Failed to resolve regular executable binary for macOS app bundle on disk:',
        () => ({ folderPath })
      );
      return { ok: false, error: 'unresolvable-executable' };
    }
  } else {
    exePath = casedTarget;
    if (
      isMacBundle &&
      !isSubsumedBy(
        normalizePathForPlatform(exePath, platform),
        normalizePathForPlatform(folderPath, platform),
        platform
      )
    ) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] Blocked inner macOS executable escaping resolved bundle root:',
        () => ({ folderPath, exePath })
      );
      return { ok: false, error: 'outside-library' };
    }
  }

  const owningLibPath = candidateRoots.find((root) => isSubsumedBy(folderPath, root, platform));
  if (!owningLibPath) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][MANUAL_ADD] Folder path falls outside candidate library roots:',
      () => ({ folderPath, candidateRoots })
    );
    return { ok: false, error: 'outside-library' };
  }
  if (
    normalizePathForPlatform(folderPath, platform) ===
    normalizePathForPlatform(owningLibPath, platform)
  ) {
    safeLog(
      logger,
      'warn',
      '[SECURITY][MANUAL_ADD] Blocked root-level executable without dedicated game folder:',
      () => ({ targetPath, folderPath, owningLibPath })
    );
    return { ok: false, error: 'root-level-executable' };
  }

  const gameKey = buildGameKey(owningLibPath, folderPath, platform);
  if (typeof gameKey !== 'string' || !gameKey.trim() || !isSafeRecordKey(gameKey)) {
    safeLog(logger, 'warn', '[SECURITY][MANUAL_ADD] Blocked unsafe game key:', () => ({
      gameKey,
      folderPath,
    }));
    return { ok: false, error: 'invalid-game-key' };
  }

  let inspectedProfile: (GameEngineProfile & { readonly title?: string }) | null = null;
  try {
    inspectedProfile = (await YumeEngine.inspectExecutable(
      exePath,
      adaptedFs
    )) as (GameEngineProfile & { readonly title?: string }) | null;
  } catch (err: unknown) {
    safeLog(
      logger,
      'warn',
      '[ADD_MANUAL_GAME] Executable inspection failed, falling back to default profile:',
      () => ({ targetPath, error: err })
    );
    inspectedProfile = null;
  }

  const persistTask = async (): Promise<AddManualGameCoreResult> => {
    if (context.isDegraded?.() === true) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
        () => ({ targetPath })
      );
      return { ok: false, error: 'degraded-database' };
    }

    const latestDb = await context.loadDB();
    if (context.isDegraded?.() === true) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
        () => ({ targetPath })
      );
      return { ok: false, error: 'degraded-database' };
    }

    const latestRoots = subsumeLibraryPaths(latestDb.config?.libraryPaths || [], platform);
    const latestOwningLibPath = latestRoots.find((root) =>
      isSubsumedBy(folderPath, root, platform)
    );
    if (!latestOwningLibPath) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] Owning library path removed during binary inspection, aborting persistence:',
        () => ({ folderPath, latestRoots })
      );
      return { ok: false, error: 'outside-library' };
    }
    if (
      normalizePathForPlatform(folderPath, platform) ===
      normalizePathForPlatform(latestOwningLibPath, platform)
    ) {
      safeLog(
        logger,
        'warn',
        '[SECURITY][MANUAL_ADD] Blocked root-level executable without dedicated game folder:',
        () => ({ targetPath, folderPath, latestOwningLibPath })
      );
      return { ok: false, error: 'root-level-executable' };
    }

    const canonicalGameKey = buildGameKey(latestOwningLibPath, folderPath, platform);
    if (
      typeof canonicalGameKey !== 'string' ||
      !canonicalGameKey.trim() ||
      !isSafeRecordKey(canonicalGameKey)
    ) {
      safeLog(logger, 'warn', '[SECURITY][MANUAL_ADD] Blocked unsafe game key:', () => ({
        canonicalGameKey,
        folderPath,
      }));
      return { ok: false, error: 'invalid-game-key' };
    }

    const games = readStoredGames(latestDb);
    const existing =
      Object.prototype.hasOwnProperty.call(games, canonicalGameKey) &&
      isPlainObject(games[canonicalGameKey])
        ? games[canonicalGameKey]
        : undefined;

    const targetPlatformCategory: GamePlatform = isMacBundle
      ? 'macos'
      : cleanTarget.toLowerCase().endsWith('.exe')
        ? 'windows'
        : platform === 'darwin'
          ? 'macos'
          : platform === 'win32'
            ? 'windows'
            : 'linux';

    const normalizedExistingAddons = normalizeGameAddons(existing?.addons);
    const hadExistingEngineExe =
      typeof existing?.engineExePath === 'string' && existing.engineExePath.trim().length > 0;
    const exePathChanged =
      normalizePathForComparison(exePath, platform) !==
      normalizePathForComparison(existing?.exePath || '', platform);
    const resolvedEngine = inspectedProfile
      ? (YumeEngine.formatEngineName(inspectedProfile) ?? null)
      : hadExistingEngineExe || exePathChanged
        ? null
        : (existing?.engine ?? null);

    const updatedRecord: StoredGameRecord = {
      ...(existing || {}),
      folderPath,
      folderName: getFolderBaseName(folderPath),
      exePath,
      gameKey: canonicalGameKey,
      relativePath: canonicalGameKey,
      favorite: existing ? (existing.favorite ?? false) : false,
      playtime: existing ? (existing.playtime ?? 0) : 0,
      lastPlayed: existing ? (existing.lastPlayed ?? 0) : 0,
      dateAdded: existing ? existing.dateAdded || Date.now() : Date.now(),
      engine: resolvedEngine,
      saveFolderOverride: existing ? existing.saveFolderOverride : undefined,
      sizeBytes: typeof existing?.sizeBytes === 'number' ? existing.sizeBytes : undefined,
      sizeMtime: typeof existing?.sizeMtime === 'number' ? existing.sizeMtime : undefined,
      name: existing?.customName
        ? existing.name
        : (typeof inspectedProfile?.title === 'string' && inspectedProfile.title
            ? inspectedProfile.title
            : getFolderBaseName(folderPath)),
      customName: existing ? Boolean(existing.customName) : false,
      manual: true,
      platform: targetPlatformCategory,
    };
    delete updatedRecord.engineExePath;
    if (inspectedProfile) {
      updatedRecord.engineRulesVersion = YumeEngine.ENGINE_RULES_VERSION;
    } else {
      delete updatedRecord.engineRulesVersion;
    }
    if (normalizedExistingAddons) {
      updatedRecord.addons = normalizedExistingAddons;
    } else {
      delete updatedRecord.addons;
    }

    const nextGames: Record<string, StoredGameRecord> = {
      ...games,
      [canonicalGameKey]: updatedRecord,
    };
    const nextDb: LibraryDatabase = {
      ...latestDb,
      games: nextGames,
    };

    try {
      await persistWithFallback(context, nextDb);
    } catch (err: unknown) {
      safeLog(logger, 'error', '[LIBRARY_STATE][MANUAL_ADD] Failed to persist manual game:', () => ({
        targetPath,
        error: err,
      }));
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const recordCopy: StoredGameRecord = { ...updatedRecord };
    const targetGameId = buildLogicalGameId(recordCopy);

    let assignments: Readonly<Record<string, readonly string[]>> = {};
    if (context.categoryState?.isDegraded?.() === true) {
      safeLog(
        logger,
        'warn',
        '[LIBRARY_STATE][MANUAL_ADD] Category state is in DEGRADED state, defaulting to empty categories:',
        () => ({ gameKey: canonicalGameKey })
      );
    } else if (typeof context.categoryState?.loadCategoryState === 'function') {
      try {
        const loadedCat = await context.categoryState.loadCategoryState();
        if (isPlainObject(loadedCat) && isPlainObject(loadedCat.assignments)) {
          assignments = loadedCat.assignments as Readonly<Record<string, readonly string[]>>;
        }
      } catch (err: unknown) {
        safeLog(
          logger,
          'warn',
          '[LIBRARY_STATE][MANUAL_ADD] Failed to load category state, defaulting to empty categories:',
          () => ({ gameKey: canonicalGameKey, error: err })
        );
      }
    }

    const matchingRecords: NormalizedGameRecord[] = [];
    for (const [storedGameKey, record] of Object.entries(nextGames)) {
      if (isSafeRecordKey(storedGameKey) && isPlainObject(record)) {
        const normalized = normalizeGameRecord(storedGameKey, record);
        if (buildLogicalGameId(normalized) === targetGameId) {
          matchingRecords.push(normalized);
        }
      }
    }

    if (!matchingRecords.some((r) => r.gameKey === canonicalGameKey)) {
      matchingRecords.push(normalizeGameRecord(canonicalGameKey, recordCopy));
    }

    const logicalGames = buildLogicalGames(matchingRecords, assignments);
    const matchingLogicalGame =
      logicalGames.find((g) => g.gameId === targetGameId) || logicalGames[0];

    return { ok: true, game: matchingLogicalGame };
  };

  if (typeof context.queue === 'function') {
    return await context.queue(persistTask);
  }
  return await persistTask();
}
