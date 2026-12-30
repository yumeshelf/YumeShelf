import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SaveCodecError,
  SaveWorkspaceEngine,
  createNodeWritableFileSystem,
  isDangerousKey,
  isPlainObject,
  normalizeSaveEngineFamily,
  resolveEffectiveEngineExePath,
  safeJsonParse,
  sweepOrphanedTmpFiles,
  type EngineLogger,
  type SaveFormatOverride,
  type SaveUpdatesPayload,
  type SaveWorkspaceGamePaths,
  type SaveWorkspaceLoadOptions,
  type SaveWorkspaceWriteOptions,
} from '@yumeshelf/engine';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';
import { resilientRename } from '../core/resilient-rename';
import { FileTranslationCache, createNodeTranslationCacheFs } from '@yumeshelf/translator/file-cache';
import type { TranslationLogger } from '@yumeshelf/translator/types';

export type { SaveFormatOverride, SaveWorkspaceLoadOptions, SaveWorkspaceWriteOptions };

export interface SaveEditorGameRecord {
  exePath?: string | null;
  engineExePath?: string | null;
  saveFolderOverride?: string | null;
  engine?: string | null;
  es3Password?: string | null;
}

export interface SaveEditorLibraryState {
  getGameRecord(gameKey: string): Promise<SaveEditorGameRecord | null | undefined>;
  setGameEs3Password?(gameKey: string, password: string | null): Promise<unknown>;
}

export interface SaveEditorFolderInfo {
  path?: string | null;
  overrideMissing?: boolean;
  engine?: string | null;
}

export interface SaveEditorFolderResolver {
  resolveSaveFolder(
    exePath: string,
    saveFolderOverride?: string | null
  ): Promise<SaveEditorFolderInfo | null | undefined>;
}

export interface WriteSaveDataPayload {
  gameKey: string;
  fileName: string;
  updates?: SaveUpdatesPayload | Record<string, unknown> | Buffer;
  data?: Record<string, unknown> | Buffer;
  options?: SaveWorkspaceWriteOptions;
}

export interface SaveEditorService {
  listSaveFiles(gameKey: string): Promise<string[]>;
  loadSaveData(
    gameKey: string,
    fileName: string,
    options?: SaveWorkspaceLoadOptions
  ): Promise<Awaited<ReturnType<SaveWorkspaceEngine['loadSave']>>>;
  loadSaveTab(
    gameKey: string,
    fileName: string,
    tabId: string,
    options?: SaveWorkspaceLoadOptions
  ): Promise<Awaited<ReturnType<SaveWorkspaceEngine['loadSaveTab']>>>;
  evictCachedSave?(gameKey?: string): void;
  writeSaveData(
    gameKeyOrPayload: string | WriteSaveDataPayload,
    fileName?: string,
    updatesOrData?: SaveUpdatesPayload | Record<string, unknown> | Buffer,
    options?: SaveWorkspaceWriteOptions
  ): Promise<{ ok: boolean; error?: string; code?: string; bytesWritten?: number }>;
  renameSaveFile(
    gameKey: string,
    oldFileName: string,
    newFileName: string,
    overwrite?: boolean
  ): Promise<{ ok: boolean; renamed?: boolean; fileName?: string; error?: string; message?: string }>;
  deleteSaveFile(gameKey: string, fileName: string): Promise<{ ok: boolean; error?: string; code?: string }>;
  clearEs3Password(gameKey: string): Promise<{ ok: boolean; error?: string }>;
  loadTranslations(lang?: string): Promise<Record<string, string>>;
  saveTranslations(lang?: string, translations?: Record<string, string>): Promise<{ ok: boolean; error?: string }>;
}

export interface SaveEditorServiceConfig {
  libraryState: SaveEditorLibraryState;
  saveFolderResolver: SaveEditorFolderResolver;
  customMappingDir?: string;
  translationsDir?: string;
  translationCache?: FileTranslationCache;
  nowProvider?: () => number;
  fsPromises?: typeof fs | typeof fs.promises;
  fs?: typeof fs;
  platform?: NodeJS.Platform;
}

const SENSITIVE_LOG_KEYS = new Set([
  'password',
  'manualpassword',
  'usedpassword',
  'es3password',
  'keyhex',
  'ivhex',
  'outerkey',
  'outeriv',
  'innerkey',
  'inneriv',
  'utagecryptkey',
]);

export function sanitizeLoggerContext(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return sanitizeUserPaths(value);
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeUserPaths(value.message),
      stack: value.stack ? sanitizeUserPaths(value.stack) : undefined,
      ...(value.cause !== undefined ? { causeChain: extractSanitizedCauseChain(value.cause) } : {}),
    };
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => sanitizeLoggerContext(item, seen));
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isDangerousKey(k)) continue;
      if (SENSITIVE_LOG_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLoggerContext(v, seen);
      }
    }
    return out;
  }
  return value;
}

function resolveFsPromisesImpl(overrideFs?: typeof fs | typeof fs.promises): typeof fs.promises {
  const raw = overrideFs ?? fs;
  if ('promises' in raw && raw.promises) {
    return raw.promises;
  }
  return raw as typeof fs.promises;
}

async function exists(p: string, fsImpl: typeof fs.promises): Promise<boolean> {
  try {
    await fsImpl.access(p);
    return true;
  } catch {
    return false;
  }
}

export function resolveEffectiveSaveEngine(
  saveInfoEngine: string | null | undefined,
  recordEngine: unknown
): string | undefined {
  if (normalizeSaveEngineFamily(saveInfoEngine) !== null) {
    return saveInfoEngine ?? undefined;
  }
  if (typeof recordEngine === 'string' && recordEngine.trim()) {
    const trimmed = recordEngine.trim();
    const family = normalizeSaveEngineFamily(trimmed);
    if (family === null) {
      return saveInfoEngine ?? undefined;
    }
    return family !== 'other' ? family : trimmed;
  }
  return saveInfoEngine ?? undefined;
}

export async function resolveCandidateDataDir(
  exeDir: string,
  saveDir: string,
  fsImpl: Pick<typeof fs.promises, 'access'>
): Promise<string> {
  const parentOfSave = path.dirname(saveDir);
  const candidateDataDirs = [
    path.join(parentOfSave, 'data'),
    path.join(parentOfSave, 'Data'),
    path.join(exeDir, 'www', 'data'),
    path.join(exeDir, 'data'),
    path.join(exeDir, 'Data'),
    path.join(exeDir, 'bin', 'www', 'data'),
    path.join(exeDir, 'bin', 'data'),
  ];
  let dataDir = path.join(exeDir, 'www', 'data');
  for (const cand of candidateDataDirs) {
    try {
      await fsImpl.access(cand);
      dataDir = cand;
      break;
    } catch {
      // Try next candidate
    }
  }
  return dataDir;
}

export function createSaveEditorService(config: SaveEditorServiceConfig): SaveEditorService {
  const { libraryState, saveFolderResolver } = config;
  const fsImpl = resolveFsPromisesImpl(config.fsPromises ?? config.fs);

  const engineLogger: EngineLogger & TranslationLogger = {
    warn(message: string, context?: Readonly<Record<string, unknown>>) {
      const safeMsg = sanitizeUserPaths(message);
      if (context !== undefined) {
        console.warn(safeMsg, sanitizeLoggerContext(context));
      } else {
        console.warn(safeMsg);
      }
    },
    error(message: string, context?: Readonly<Record<string, unknown>>) {
      const safeMsg = sanitizeUserPaths(message);
      if (context !== undefined) {
        console.error(safeMsg, sanitizeLoggerContext(context));
      } else {
        console.error(safeMsg);
      }
    },
  };

  const translationsDir =
    config.translationsDir ?? path.join(os.tmpdir(), 'yumeshelf', 'userData');
  const customMappingDir =
    config.customMappingDir ?? path.join(translationsDir, 'save-mappings');

  const writableFs = createNodeWritableFileSystem(fsImpl, (src, dest) =>
    resilientRename(src, dest, undefined, undefined, { promises: fsImpl })
  );

  // Non-blocking startup tmp sweep with sanitized error boundary
  void sweepOrphanedTmpFiles(
    translationsDir,
    24 * 60 * 60 * 1000,
    config.nowProvider,
    writableFs,
    engineLogger
  ).catch((sweepErr: unknown) => {
    console.warn('[SAVE-EDITOR] Startup translation temp sweep failed:', {
      translationsDir: sanitizeUserPaths(translationsDir),
      error: sanitizeUserPaths(sweepErr instanceof Error ? sweepErr.message : String(sweepErr)),
    });
  });

  async function getGamePaths(gameKey: string): Promise<SaveWorkspaceGamePaths | null> {
    const record = await libraryState.getGameRecord(gameKey);
    if (!record?.exePath) return null;

    const engineExePath = resolveEffectiveEngineExePath({
      exePath: record.exePath,
      engineExePath: record.engineExePath ?? undefined,
    });
    const exeDir = path.dirname(engineExePath);
    const saveInfo = await saveFolderResolver.resolveSaveFolder(engineExePath, record.saveFolderOverride);

    if (!saveInfo?.path || saveInfo.overrideMissing) return null;

    const dataDir = await resolveCandidateDataDir(exeDir, saveInfo.path, fsImpl);

    let langDataDir: string | null = null;
    const langConfigPath = path.join(exeDir, 'www', 'language_config.json');
    if (await exists(langConfigPath, fsImpl)) {
      try {
        const langConfig = safeJsonParse(await fsImpl.readFile(langConfigPath, 'utf8'));
        const rawLang = isPlainObject(langConfig) ? langConfig.lang : undefined;
        if (
          typeof rawLang === 'string' &&
          rawLang.length > 0 &&
          rawLang.trim() === rawLang &&
          rawLang !== '.' &&
          rawLang !== '..' &&
          !/[\\/:\x00-\x1f\x7f]/.test(rawLang) &&
          !isDangerousKey(rawLang)
        ) {
          const langPacksRoot = path.resolve(exeDir, 'www', 'lang_packs');
          const potentialPath = path.resolve(langPacksRoot, rawLang, 'data');
          if (
            potentialPath.startsWith(langPacksRoot + path.sep) &&
            (await exists(potentialPath, fsImpl))
          ) {
            langDataDir = potentialPath;
          }
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn('[SAVE-EDITOR] Failed to read language_config.json:', sanitizeUserPaths(msg));
      }
    }

    const resolvedEngine = resolveEffectiveSaveEngine(saveInfo.engine, record.engine);

    return {
      exeDir,
      saveDir: saveInfo.path,
      dataDir,
      langDataDir,
      ...(engineExePath !== undefined ? { exePath: engineExePath } : {}),
      ...(resolvedEngine !== undefined ? { engine: resolvedEngine } : {}),
    };
  }

  const workspaceEngine = new SaveWorkspaceEngine({
    getGamePaths,
    customMappingDir,
    fileSystem: writableFs,
    onPersistEs3Password: async (gameKey, password) => {
      await libraryState.setGameEs3Password?.(gameKey, password);
    },
    logger: engineLogger,
    nowProvider: config.nowProvider,
    platform: config.platform,
  });

  const translationCache =
    config.translationCache ??
    new FileTranslationCache({
      translationsDir,
      fileSystem: createNodeTranslationCacheFs(fsImpl, (src, dest) =>
        resilientRename(src, dest, 5, 50, { promises: fsImpl })
      ),
      logger: engineLogger,
      sanitizeErrorMessage: sanitizeUserPaths,
      nowProvider: config.nowProvider,
    });

  async function loadTranslations(lang = 'en'): Promise<Record<string, string>> {
    return translationCache.getAll(lang);
  }

  async function saveTranslations(
    lang = 'en',
    translations: Record<string, string> = {}
  ): Promise<{ ok: boolean; error?: string }> {
    const toDelete: string[] = [];
    const toUpdate = new Map<string, string>();
    for (const [k, v] of Object.entries(translations)) {
      if (isDangerousKey(k)) continue;
      if (typeof v === 'string') {
        if (k === v) {
          toDelete.push(k);
        } else {
          toUpdate.set(k, v);
        }
      }
    }
    if (toDelete.length > 0) {
      await translationCache.deleteMany(lang, toDelete);
    }
    if (toUpdate.size > 0) {
      await translationCache.setMany(lang, toUpdate);
    }
    return translationCache.flush(lang);
  }

  async function listSaveFiles(gameKey: string): Promise<string[]> {
    try {
      return await workspaceEngine.listSaveFiles(gameKey);
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error listing save files:', {
        gameKey: sanitizeUserPaths(gameKey),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      throw err;
    }
  }

  async function loadSaveData(
    gameKey: string,
    fileName: string,
    options?: SaveWorkspaceLoadOptions
  ) {
    const record = await libraryState.getGameRecord(gameKey);
    const hasExplicitPassword = typeof options?.password === 'string';
    const manualPassword = typeof record?.es3Password === 'string' ? record.es3Password : undefined;
    const engineExePath = record?.exePath
      ? resolveEffectiveEngineExePath({
          exePath: record.exePath,
          engineExePath: record.engineExePath ?? undefined,
        })
      : undefined;

    try {
      return await workspaceEngine.loadSave(gameKey, fileName, {
        ...options,
        manualPassword,
        ...(engineExePath !== undefined ? { exePath: engineExePath } : {}),
        logger: options?.logger ?? engineLogger,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        console.error('[SAVE-EDITOR] Error loading save data:', {
          gameKey: sanitizeUserPaths(gameKey),
          fileName: sanitizeUserPaths(fileName),
          error: sanitizeUserPaths(err.message),
          stack: err.stack ? sanitizeUserPaths(err.stack) : undefined,
          causeChain: err.cause ? extractSanitizedCauseChain(err.cause) : undefined,
        });
        throw err;
      }

      if (
        err instanceof SaveCodecError &&
        (err.code === 'ES3_KEY_REQUIRED' || err.code === 'ES3_KEY_INVALID')
      ) {
        const code = hasExplicitPassword || manualPassword !== undefined ? 'ES3_KEY_INVALID' : 'ES3_KEY_REQUIRED';
        const baseMessage =
          err.message || (code === 'ES3_KEY_INVALID' ? 'Invalid ES3 password' : 'ES3 password required');
        const wrappedErr = new SaveCodecError(sanitizeUserPaths(baseMessage), code, { cause: err });
        console.error('[SAVE-EDITOR] Error loading save data:', {
          gameKey: sanitizeUserPaths(gameKey),
          fileName: sanitizeUserPaths(fileName),
          error: sanitizeUserPaths(wrappedErr.message),
          stack: wrappedErr.stack ? sanitizeUserPaths(wrappedErr.stack) : undefined,
          causeChain: wrappedErr.cause ? extractSanitizedCauseChain(wrappedErr.cause) : undefined,
        });
        throw wrappedErr;
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error loading save data:', {
        gameKey: sanitizeUserPaths(gameKey),
        fileName: sanitizeUserPaths(fileName),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        causeChain: err instanceof Error && err.cause ? extractSanitizedCauseChain(err.cause) : undefined,
      });
      throw err;
    }
  }

  async function loadSaveTab(
    gameKey: string,
    fileName: string,
    tabId: string,
    options?: SaveWorkspaceLoadOptions
  ) {
    const record = await libraryState.getGameRecord(gameKey);
    const hasExplicitPassword = typeof options?.password === 'string';
    const manualPassword = typeof record?.es3Password === 'string' ? record.es3Password : undefined;
    const engineExePath = record?.exePath
      ? resolveEffectiveEngineExePath({
          exePath: record.exePath,
          engineExePath: record.engineExePath ?? undefined,
        })
      : undefined;

    try {
      return await workspaceEngine.loadSaveTab(gameKey, fileName, tabId, {
        ...options,
        manualPassword,
        ...(engineExePath !== undefined ? { exePath: engineExePath } : {}),
        logger: options?.logger ?? engineLogger,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        console.error('[SAVE-EDITOR] Error loading save tab:', {
          gameKey: sanitizeUserPaths(gameKey),
          fileName: sanitizeUserPaths(fileName),
          tabId: sanitizeUserPaths(tabId),
          error: sanitizeUserPaths(err.message),
          stack: err.stack ? sanitizeUserPaths(err.stack) : undefined,
          causeChain: err.cause ? extractSanitizedCauseChain(err.cause) : undefined,
        });
        throw err;
      }

      if (
        err instanceof SaveCodecError &&
        (err.code === 'ES3_KEY_REQUIRED' || err.code === 'ES3_KEY_INVALID')
      ) {
        const code = hasExplicitPassword || manualPassword !== undefined ? 'ES3_KEY_INVALID' : 'ES3_KEY_REQUIRED';
        const baseMessage =
          err.message || (code === 'ES3_KEY_INVALID' ? 'Invalid ES3 password' : 'ES3 password required');
        const wrappedErr = new SaveCodecError(sanitizeUserPaths(baseMessage), code, { cause: err });
        console.error('[SAVE-EDITOR] Error loading save tab:', {
          gameKey: sanitizeUserPaths(gameKey),
          fileName: sanitizeUserPaths(fileName),
          tabId: sanitizeUserPaths(tabId),
          error: sanitizeUserPaths(wrappedErr.message),
          stack: wrappedErr.stack ? sanitizeUserPaths(wrappedErr.stack) : undefined,
          causeChain: wrappedErr.cause ? extractSanitizedCauseChain(wrappedErr.cause) : undefined,
        });
        throw wrappedErr;
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error loading save tab:', {
        gameKey: sanitizeUserPaths(gameKey),
        fileName: sanitizeUserPaths(fileName),
        tabId: sanitizeUserPaths(tabId),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        causeChain: err instanceof Error && err.cause ? extractSanitizedCauseChain(err.cause) : undefined,
      });
      throw err;
    }
  }

  function evictCachedSave(gameKey?: string): void {
    workspaceEngine.evictCachedSave(gameKey);
  }

  async function writeSaveData(
    gameKeyOrPayload: string | WriteSaveDataPayload,
    fileName?: string,
    updatesOrData?: SaveUpdatesPayload | Record<string, unknown> | Buffer,
    options?: SaveWorkspaceWriteOptions
  ): Promise<{ ok: boolean; error?: string; code?: string; bytesWritten?: number }> {
    let gameKey: string;
    let resolvedFileName: string;
    let resolvedUpdatesOrData: SaveUpdatesPayload | Record<string, unknown> | Buffer;
    let normalizedOptions: SaveWorkspaceWriteOptions | undefined;

    if (typeof gameKeyOrPayload === 'object' && gameKeyOrPayload !== null) {
      gameKey = gameKeyOrPayload.gameKey;
      resolvedFileName = gameKeyOrPayload.fileName;
      resolvedUpdatesOrData = (gameKeyOrPayload.updates ?? gameKeyOrPayload.data)!;
      normalizedOptions = gameKeyOrPayload.options ?? options;
    } else {
      gameKey = gameKeyOrPayload;
      resolvedFileName = fileName!;
      resolvedUpdatesOrData = updatesOrData!;
      normalizedOptions = options;
    }

    const rawOptions = (normalizedOptions ?? {}) as SaveWorkspaceWriteOptions & { password?: unknown };
    const { password: _ignoredPassword, ...safeWriteOptions } = rawOptions;

    try {
      const record = await libraryState.getGameRecord(gameKey);
      const manualPassword = typeof record?.es3Password === 'string' ? record.es3Password : undefined;
      const engineExePath = record?.exePath
        ? resolveEffectiveEngineExePath({
            exePath: record.exePath,
            engineExePath: record.engineExePath ?? undefined,
          })
        : undefined;

      return await workspaceEngine.writeSave(gameKey, resolvedFileName, resolvedUpdatesOrData, {
        ...safeWriteOptions,
        manualPassword,
        ...(engineExePath !== undefined ? { exePath: engineExePath } : {}),
        logger: safeWriteOptions.logger ?? engineLogger,
      });
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error writing save data:', {
        gameKey: sanitizeUserPaths(gameKey),
        fileName: sanitizeUserPaths(resolvedFileName),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        causeChain: err instanceof Error && err.cause ? extractSanitizedCauseChain(err.cause) : undefined,
      });
      throw err;
    }
  }

  async function renameSaveFile(
    gameKey: string,
    oldFileName: string,
    newFileName: string,
    overwrite = false
  ) {
    try {
      return await workspaceEngine.renameSave(gameKey, oldFileName, newFileName, overwrite);
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error renaming save file:', {
        gameKey: sanitizeUserPaths(gameKey),
        oldFileName: sanitizeUserPaths(oldFileName),
        newFileName: sanitizeUserPaths(newFileName),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      throw err;
    }
  }

  async function deleteSaveFile(gameKey: string, fileName: string) {
    try {
      return await workspaceEngine.deleteSave(gameKey, fileName);
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[SAVE-EDITOR] Error deleting save file:', {
        gameKey: sanitizeUserPaths(gameKey),
        fileName: sanitizeUserPaths(fileName),
        error: sanitizeUserPaths(rawMsg),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      throw err;
    }
  }

  async function clearEs3Password(gameKey: string): Promise<{ ok: boolean; error?: string }> {
    workspaceEngine.clearEs3Password(gameKey);
    await libraryState.setGameEs3Password?.(gameKey, null);
    return { ok: true };
  }

  return {
    listSaveFiles,
    loadSaveData,
    loadSaveTab,
    evictCachedSave,
    writeSaveData,
    renameSaveFile,
    deleteSaveFile,
    clearEs3Password,
    loadTranslations,
    saveTranslations,
  };
}
