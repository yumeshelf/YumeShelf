/// <reference types="node" />
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { formatSaveTooLargeCodecMessage, SaveCodecError } from '../saves/errors.js';
import {
  NRBF_WIRE_META,
  UNITY_AES_JSON_WIRE_META,
  applySaveUpdates,
  decodeSaveFile,
  detectSaveStrategy,
  discoverGenericJsonTabs,
  encodeSaveFile,
  extractGenericJsonTab,
  extractSaveSchema,
  extractUnityEs3PasswordCandidates,
  isCandidateSaveFile,
  isHikariSkyFinfoMagic,
  isSupportedSaveFile,
  isUnitySniffableSaveName,
  loadRpgMakerMvMzMetadata,
  loadRpgMakerRgssMetadataWithSource,
  loadWolfRpgMetadataWithSource,
  normalizeSaveEngineFamily,
  normalizeSaveStrategy,
  resolveJsonSchemaDialect,
  resolveMaxGenericJsonVisits,
  type UnityAesKeyDescriptor,
} from '../save-codecs/index.js';
import { readSafeDialectId } from '../save-codecs/schema/dialects/index.js';
import { createSaveFieldCollector, TAB_LABELS } from '../save-codecs/schema/index.js';
import { isDotNetBinaryFormatterMagic } from '../save-codecs/binary-magic.js';
import { isDangerousKey, isPlainObject } from '../save-codecs/sanitize.js';
import { safeLog } from '../save-codecs/safe-log.js';
import {
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  type CanonicalSaveStrategy,
  type EngineLogger,
  type GenericJsonDeltaOptions,
  type IFileHandle,
  type IWritableFileHandle,
  type IWritableFileSystem,
  type JsonSchemaDialect,
  type SaveCodecOptions,
  type SaveFieldDto,
  type SaveFormatOverride,
  type SaveMetadataDto,
  type SaveTabDto,
  type SaveUpdatesPayload,
  type SaveWorkspaceGamePaths,
  type SaveWorkspaceLoadOptions,
  type SlotDescriptor,
} from '../types.js';
import { DecodedSaveSessionCache } from './decoded-save-session-cache.js';
import { recoverFromEs3KeyFailure, throwIfCancelled } from './es3-recovery.js';
import { SaveMappingLoader } from './mapping-loader.js';
import { sweepOrphanedTmpFiles } from './sweep-tmp.js';

export interface SaveWorkspaceEngineConfig {
  readonly getGamePaths: (gameKey: string) => Promise<SaveWorkspaceGamePaths | null>;
  readonly customMappingDir: string;
  readonly fileSystem: IWritableFileSystem;
  readonly strategyOverrides?: Readonly<Partial<Record<CanonicalSaveStrategy, SaveFormatOverride>>>;
  readonly onPersistEs3Password?: (gameKey: string, password: string) => Promise<void>;
  readonly logger?: EngineLogger;
  readonly nowProvider?: () => number;
  readonly platform?: NodeJS.Platform;
}

export type SaveWorkspaceWriteOptions = Omit<SaveCodecOptions, 'password'> & {
  readonly manualPassword?: string;
  readonly isUpdates?: boolean;
  readonly createBackup?: boolean;
  readonly preserveBackup?: boolean;
  readonly maxBackups?: number;
  readonly resolveEs3Candidates?: (signal?: AbortSignal) => Promise<string[]>;
  readonly onEs3CandidateMatched?: (password: string) => void;
  readonly shouldCancel?: () => boolean;
};

interface MetadataCacheEntry {
  readonly metadata: SaveMetadataDto;
  readonly sourcePath: string;
  readonly mtimeMs: number;
}

interface AutoKeyCacheEntry {
  readonly password: string;
  readonly exeMtimeMs: number | null;
}

interface UnityAesKeyCacheEntry {
  readonly descriptor: UnityAesKeyDescriptor;
  readonly exeMtimeMs: number | null;
}

const NOOP_LOGGER: EngineLogger = {};
const MAX_METADATA_CACHE_ENTRIES = 16;
const BACKUP_SUBDIR_NAME = '.yumeshelf-backups';
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

function getBackupPath(saveDir: string, fileName: string): string {
  return path.join(saveDir, BACKUP_SUBDIR_NAME, `${fileName}.bak`);
}

function resolveMaxBufferSizeBytes(raw?: unknown, allowLargeSaves?: boolean): number | undefined {
  if (allowLargeSaves === true || raw === Number.POSITIVE_INFINITY) {
    return undefined;
  }
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.trunc(raw)
    : DEFAULT_MAX_DECOMPRESSED_BYTES;
}

function isUnityEngine(engine?: string | null): boolean {
  return normalizeSaveEngineFamily(engine) === 'unity';
}

function normalizeGamePathsForContext(paths: SaveWorkspaceGamePaths): {
  safePaths: Omit<SaveWorkspaceGamePaths, 'engine'> & { engine?: string };
  codecPaths: NonNullable<SaveCodecOptions['paths']>;
} {
  const { engine: pathsEngine, ...restPaths } = paths;
  const safePaths =
    normalizeSaveEngineFamily(pathsEngine) !== null
      ? { ...restPaths, engine: pathsEngine }
      : restPaths;
  const codecPaths: NonNullable<SaveCodecOptions['paths']> = {
    exeDir: restPaths.exeDir,
    saveDir: restPaths.saveDir,
    dataDir: restPaths.dataDir,
    langDataDir: restPaths.langDataDir ?? undefined,
  };
  return { safePaths, codecPaths };
}

function snapshotDialectArray(
  raw: readonly JsonSchemaDialect[]
): readonly JsonSchemaDialect[] {
  const len = raw.length;
  const copy = new Array<JsonSchemaDialect>(len);
  for (let i = 0; i < len; i += 1) {
    if (Object.hasOwn(raw, i)) {
      copy[i] = raw[i];
    }
  }
  return copy;
}

function toBuffer(data: string | Buffer): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

function isEnoentError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return true;
  return err instanceof Error && /^ENOENT[:\s]/.test(err.message);
}

function isJsonDialectStrategy(strategy: CanonicalSaveStrategy | 'generic'): boolean {
  switch (strategy) {
    case 'unity-aes-json':
    case 'pure-json':
    case 'keyed-json':
    case 'unity-binary-formatter':
    case 'generic':
      return true;
    default:
      return false;
  }
}

export class SaveWorkspaceEngine {
  readonly #autoKeyCache = new Map<string, AutoKeyCacheEntry>();
  readonly #unityAesKeyCache = new Map<string, UnityAesKeyCacheEntry>();
  readonly #staleManualGames = new Set<string>();
  readonly #sessionCache: DecodedSaveSessionCache;
  #globalEvictionEpoch = 0;
  readonly #gameEvictionEpoch = new Map<string, number>();

  private readonly getGamePaths: (gameKey: string) => Promise<SaveWorkspaceGamePaths | null>;
  private readonly customMappingDir: string;
  private readonly fileSystem: IWritableFileSystem;
  private readonly strategyOverrides: Readonly<Partial<Record<CanonicalSaveStrategy, SaveFormatOverride>>>;
  private readonly onPersistEs3Password?: (gameKey: string, password: string) => Promise<void>;
  private readonly logger: EngineLogger;
  private readonly nowProvider?: () => number;
  private readonly platform?: NodeJS.Platform;
  private readonly metadataCache = new Map<string, MetadataCacheEntry>();
  private readonly writeQueues = new Map<string, Promise<unknown>>();
  private tempCounter = 0;

  public lastSweepPromise: Promise<void> | null = null;

  constructor(config: SaveWorkspaceEngineConfig) {
    if (!config.customMappingDir || typeof config.customMappingDir !== 'string' || !config.customMappingDir.trim()) {
      throw new Error('SaveWorkspaceEngine requires a non-empty customMappingDir');
    }
    this.getGamePaths = config.getGamePaths;
    this.customMappingDir = config.customMappingDir;
    this.fileSystem = config.fileSystem;
    this.strategyOverrides = { ...(config.strategyOverrides ?? {}) };
    this.onPersistEs3Password = config.onPersistEs3Password;
    this.logger = config.logger ?? NOOP_LOGGER;
    this.nowProvider = config.nowProvider;
    this.platform = config.platform;
    this.#sessionCache = new DecodedSaveSessionCache({
      now: this.nowProvider ?? (() => performance.now()),
      logger: this.logger,
    });
  }

  #captureEvictionEpoch(gameKey: string): { readonly global: number; readonly game: number } {
    return {
      global: this.#globalEvictionEpoch,
      game: this.#gameEvictionEpoch.get(gameKey) ?? 0,
    };
  }

  #isEvictionEpochCurrent(
    gameKey: string,
    snapshot: { readonly global: number; readonly game: number }
  ): boolean {
    return (
      this.#globalEvictionEpoch === snapshot.global &&
      (this.#gameEvictionEpoch.get(gameKey) ?? 0) === snapshot.game
    );
  }

  evictCachedSave(gameKey?: string): void {
    if (typeof gameKey === 'string' && gameKey.length > 0) {
      this.#gameEvictionEpoch.set(gameKey, (this.#gameEvictionEpoch.get(gameKey) ?? 0) + 1);
      this.#sessionCache.evictGame(gameKey);
      return;
    }
    this.#globalEvictionEpoch += 1;
    this.#gameEvictionEpoch.clear();
    this.#sessionCache.clear();
  }

  clearEs3Password(gameKey: string): void {
    this.#autoKeyCache.delete(gameKey);
    this.#staleManualGames.delete(gameKey);
  }

  async #safeGetExeMtimeMs(exePath: string): Promise<number | null> {
    try {
      const st = await this.fileSystem.stat(exePath);
      return typeof st?.mtimeMs === 'number' && Number.isFinite(st.mtimeMs) ? st.mtimeMs : null;
    } catch {
      return null;
    }
  }

  private normalizeMutexKey(p: string): string {
    const resolved = path.resolve(p);
    const targetPlatform = this.platform ?? process.platform;
    return targetPlatform === 'win32' || targetPlatform === 'darwin'
      ? resolved.toLowerCase()
      : resolved;
  }

  private queueWrite<T>(savePath: string, task: () => Promise<T>): Promise<T> {
    const key = this.normalizeMutexKey(savePath);
    const prev = this.writeQueues.get(key) ?? Promise.resolve();
    const current = prev
      .catch((prevErr: unknown) => {
        if (prevErr && typeof this.logger?.debug === 'function') {
          safeLog(
            this.logger,
            'debug',
            '[Mutex] Predecessor queue task rejected; isolating pipeline queue:',
            {
              key,
              error: prevErr,
              cause: prevErr instanceof Error ? prevErr.cause : undefined,
            }
          );
        }
      })
      .then(async () => task());
    this.writeQueues.set(key, current);

    return current.finally(() => {
      if (this.writeQueues.get(key) === current) {
        this.writeQueues.delete(key);
      }
    }) as Promise<T>;
  }

  private findFormatWithStrategy(
    fileName: string,
    rawData?: Buffer,
    jsonData?: unknown,
    options?: SaveCodecOptions
  ): { override?: SaveFormatOverride; strategy: CanonicalSaveStrategy | null } {
    const strategy = detectSaveStrategy(fileName, rawData, jsonData, options);
    if (!strategy) {
      throw new Error(`Unsupported save file format for file: ${fileName}`);
    }
    return { override: this.strategyOverrides[strategy], strategy };
  }

  private buildMetadataCacheKey(
    strategy: CanonicalSaveStrategy,
    paths: SaveWorkspaceGamePaths,
    fileName: string
  ): string {
    const ext = path.extname(fileName ?? '').toLowerCase();
    return `${strategy}::${paths.exeDir ?? ''}::${paths.dataDir ?? ''}::${paths.saveDir ?? ''}::${ext}`;
  }

  private async loadStrategyMetadata(
    strategy: CanonicalSaveStrategy | null,
    override: SaveFormatOverride | undefined,
    decodedData: unknown,
    paths: SaveWorkspaceGamePaths,
    fileName: string,
    options: SaveWorkspaceLoadOptions
  ): Promise<SaveMetadataDto> {
    if (typeof override?.metadata === 'function') {
      return override.metadata(decodedData, paths, fileName, options);
    }

    const activeLogger = options?.logger ?? this.logger;

    if (strategy === 'rpg-maker-mv' || strategy === 'rpg-maker-mz') {
      return loadRpgMakerMvMzMetadata(
        { dataDir: paths.dataDir, langDataDir: paths.langDataDir },
        this.fileSystem,
        { logger: activeLogger }
      );
    }

    if (strategy === 'rpg-maker-rgss' || strategy === 'wolf-sav') {
      const cacheKey = this.buildMetadataCacheKey(strategy, paths, fileName);
      const cached = this.metadataCache.get(cacheKey);
      if (cached) {
        try {
          const stat = await this.fileSystem.stat(cached.sourcePath);
          if (stat.mtimeMs === cached.mtimeMs) {
            this.metadataCache.delete(cacheKey);
            this.metadataCache.set(cacheKey, cached);
            return cached.metadata;
          }
        } catch {
          // Stale or inaccessible sourcePath; evict and reload below
        }
        this.metadataCache.delete(cacheKey);
      }

      const result =
        strategy === 'rpg-maker-rgss'
          ? await loadRpgMakerRgssMetadataWithSource(
              {
                exeDir: paths.exeDir,
                dataDir: paths.dataDir,
                saveDir: paths.saveDir,
                saveFileName: fileName,
              },
              this.fileSystem,
              { logger: activeLogger }
            )
          : await loadWolfRpgMetadataWithSource(
              {
                exeDir: paths.exeDir,
                gameTitle:
                  decodedData && typeof decodedData === 'object' && 'gameTitle' in decodedData
                    ? String((decodedData as Record<string, unknown>).gameTitle ?? '')
                    : undefined,
              },
              this.fileSystem,
              { logger: activeLogger }
            );

      if (
        typeof result.sourcePath === 'string' &&
        result.sourcePath.length > 0 &&
        typeof result.mtimeMs === 'number'
      ) {
        if (this.metadataCache.has(cacheKey)) {
          this.metadataCache.delete(cacheKey);
        } else if (this.metadataCache.size >= MAX_METADATA_CACHE_ENTRIES) {
          const oldestKey = this.metadataCache.keys().next().value;
          if (oldestKey !== undefined) {
            this.metadataCache.delete(oldestKey);
          }
        }
        this.metadataCache.set(cacheKey, {
          metadata: result.metadata,
          sourcePath: result.sourcePath,
          mtimeMs: result.mtimeMs,
        });
      }

      return result.metadata;
    }

    return {};
  }

  private async decodeWithStrategy(
    strategy: CanonicalSaveStrategy | null,
    override: SaveFormatOverride | undefined,
    rawData: Buffer,
    paths: SaveWorkspaceGamePaths,
    decodeContext: SaveCodecOptions,
    fileName: string
  ): Promise<unknown> {
    if (override) {
      const overridePaths: SaveWorkspaceGamePaths = {
        ...decodeContext,
        ...paths,
        ...(decodeContext.engine !== undefined ? { engine: decodeContext.engine } : {}),
      } as SaveWorkspaceGamePaths;
      return override.decode(rawData, overridePaths, fileName);
    }
    if (!strategy) {
      throw new Error(`Unsupported save file format for file: ${fileName}`);
    }
    const decoded = await decodeSaveFile(strategy, rawData, {
      fileName,
      options: decodeContext,
    });
    if (strategy === 'wolf-sav' && decoded && typeof decoded === 'object') {
      (decoded as Record<string, unknown>).fileName = fileName;
    }
    return decoded;
  }

  private async encodeWithStrategy(
    strategy: CanonicalSaveStrategy | null,
    override: SaveFormatOverride | undefined,
    cleanData: unknown,
    paths: SaveWorkspaceGamePaths,
    encodeContext: SaveCodecOptions,
    fileName: string
  ): Promise<Buffer> {
    if (override) {
      const overridePaths: SaveWorkspaceGamePaths = {
        ...encodeContext,
        ...paths,
        ...(encodeContext.engine !== undefined ? { engine: encodeContext.engine } : {}),
      } as SaveWorkspaceGamePaths;
      return override.encode(cleanData, overridePaths, fileName);
    }
    if (!strategy) {
      throw new Error(`Unsupported save file format for file: ${fileName}`);
    }
    return encodeSaveFile(strategy, cleanData, {
      fileName,
      options: encodeContext,
    });
  }

  async listSaveFiles(gameKey: string): Promise<string[]> {
    const paths = await this.getGamePaths(gameKey);
    if (!paths || !(await this.fileSystem.exists(paths.saveDir))) return [];

    const entries = this.fileSystem.readdirWithTypes
      ? await this.fileSystem.readdirWithTypes(paths.saveDir)
      : await this.fileSystem.readdir(paths.saveDir);
    const files: string[] = [];

    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name;
      if (name.includes('.tmp.') || name.includes('.corrupt.')) {
        continue;
      }

      if (typeof entry !== 'string') {
        if (entry.isFile()) {
          // regular file
        } else if (typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) {
          try {
            const linkStat = await this.fileSystem.stat(path.join(paths.saveDir, name));
            if (!linkStat.isFile()) continue;
          } catch {
            // Exclude broken or dangling symlinks cleanly
            continue;
          }
        } else {
          continue;
        }
      }

      if (isSupportedSaveFile(name)) {
        files.push(name);
        continue;
      }

      if (isUnityEngine(paths.engine) && isUnitySniffableSaveName(name)) {
        const fullPath = path.join(paths.saveDir, name);
        try {
          const stat = await this.fileSystem.stat(fullPath);
          if (!stat.isFile() || stat.size === 0) {
            continue;
          }
          const toRead = Math.min(stat.size, 4096);
          let handle: IFileHandle | null = null;
          let headerSlice: Buffer;
          try {
            handle = await this.fileSystem.open(fullPath);
            headerSlice = await handle.read(0, toRead);
          } finally {
            await handle?.close().catch(() => {});
          }
          if (isCandidateSaveFile(name, headerSlice, { engine: paths.engine, byteLength: stat.size })) {
            files.push(name);
          }
        } catch (err: unknown) {
          if (!isEnoentError(err)) {
            const code = (err as NodeJS.ErrnoException)?.code;
            safeLog(this.logger, 'warn', '[SaveDataEngine] Failed to sniff Unity save candidate:', {
              fileName: name,
              code: code ?? 'UNKNOWN',
              error: err,
            });
          }
          continue;
        }
      }
    }

    this.lastSweepPromise = sweepOrphanedTmpFiles(
      paths.saveDir,
      24 * 60 * 60 * 1000,
      this.nowProvider,
      this.fileSystem,
      this.logger
    ).catch((sweepErr: unknown) => {
      safeLog(this.logger, 'warn', '[SaveDataEngine] Background temp file sweep failed:', {
        saveDir: paths.saveDir,
        error: sweepErr,
      });
    });

    return files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }

  async loadSave(gameKey: string, fileName: string, options?: SaveWorkspaceLoadOptions) {
    const evictionEpoch = this.#captureEvictionEpoch(gameKey);
    const activeLogger = options?.logger ?? this.logger;
    const rawDialects = options?.dialects;
    const snapshotDialects: readonly JsonSchemaDialect[] | undefined = Array.isArray(rawDialects)
      ? snapshotDialectArray(rawDialects)
      : undefined;
    if (rawDialects !== undefined && !Array.isArray(rawDialects)) {
      safeLog(
        activeLogger,
        'warn',
        '[SaveDataEngine] Ignoring non-array options.dialects; falling back to default dialects',
        { rawType: rawDialects === null ? 'null' : typeof rawDialects }
      );
    }

    const paths = await this.getGamePaths(gameKey);
    if (!paths) throw new Error('Could not resolve game paths');

    const savePath = this.resolveSafePath(paths.saveDir, fileName);

    return this.queueWrite(savePath, async () => {
      try {
      const {
        resolveEs3Candidates: callerResolveEs3Candidates,
        onEs3CandidateMatched: callerOnEs3CandidateMatched,
        onUnityAesKeyMatched: callerOnUnityAesKeyMatched,
        manualPassword,
        maxDecompressedBytes,
        dialects: _rawDialects,
        ...restOptions
      } = options ?? {};

      const hasExplicitPassword = typeof restOptions.password === 'string';
      const explicitPassword = hasExplicitPassword ? restOptions.password : undefined;
      const engineExePath = restOptions.exePath ?? paths.exePath;
      const currentExeMtimeMs = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;

      const cachedEntry = this.#autoKeyCache.get(gameKey);
      let validCachedAutoPassword: string | undefined;
      if (cachedEntry) {
        if (cachedEntry.exeMtimeMs !== null && cachedEntry.exeMtimeMs === currentExeMtimeMs) {
          validCachedAutoPassword = cachedEntry.password;
        } else {
          this.#autoKeyCache.delete(gameKey);
        }
      }

      let effectivePassword: string | undefined;
      if (hasExplicitPassword) {
        effectivePassword = explicitPassword;
      } else if (
        manualPassword !== undefined &&
        !(this.#staleManualGames.has(gameKey) && validCachedAutoPassword !== undefined)
      ) {
        effectivePassword = manualPassword;
      } else if (validCachedAutoPassword !== undefined) {
        effectivePassword = validCachedAutoPassword;
      }

      const cachedUnityAes = this.#unityAesKeyCache.get(gameKey);
      let validCachedUnityAesKey: UnityAesKeyDescriptor | undefined;
      if (cachedUnityAes) {
        if (cachedUnityAes.exeMtimeMs !== null && cachedUnityAes.exeMtimeMs === currentExeMtimeMs) {
          validCachedUnityAesKey = cachedUnityAes.descriptor;
        } else {
          this.#unityAesKeyCache.delete(gameKey);
        }
      }

      let matchedAutoCandidate: string | undefined;
      let matchedUnityAesKey: UnityAesKeyDescriptor | undefined;

      const onEs3CandidateMatched = !hasExplicitPassword
        ? (candidate: string) => {
            matchedAutoCandidate = candidate;
            callerOnEs3CandidateMatched?.(candidate);
          }
        : undefined;

      const onUnityAesKeyMatched = (descriptor: UnityAesKeyDescriptor) => {
        matchedUnityAesKey = descriptor;
        callerOnUnityAesKeyMatched?.(descriptor);
      };

      const resolveEs3Candidates = !hasExplicitPassword
        ? callerResolveEs3Candidates ??
          (engineExePath
            ? async (sig?: AbortSignal) =>
                extractUnityEs3PasswordCandidates(engineExePath, this.fileSystem, {
                  signal: sig,
                  logger: activeLogger,
                })
            : undefined)
        : undefined;

      const signal = restOptions.signal;
      const shouldCancel = restOptions.shouldCancel;
      const stat = await this.fileSystem.stat(savePath);
      if (!stat.isFile()) {
        throw new Error(`Target save path is not a regular file: ${fileName}`);
      }
      if (stat.size === 0) {
        throw new Error(`Target save file is empty (0 bytes): ${fileName}`);
      }

      const maxBytes = resolveMaxBufferSizeBytes(
        maxDecompressedBytes ?? restOptions.maxBufferSizeBytes,
        restOptions.allowLargeSaves
      );
      if (maxBytes !== undefined && stat.size > maxBytes) {
        throw new Error(formatSaveTooLargeCodecMessage(stat.size, maxBytes, 'Save file'));
      }

      const rawData = toBuffer(await this.fileSystem.readFile(savePath));
      if (rawData.length === 0) {
        throw new Error(`Target save file is empty (0 bytes): ${fileName}`);
      }

      const { safePaths } = normalizeGamePathsForContext(paths);
      const decodeContext: SaveCodecOptions = {
        ...restOptions,
        ...safePaths,
        langDataDir: safePaths.langDataDir ?? undefined,
        password: effectivePassword,
        exePath: engineExePath,
        fileSystem: restOptions.fileSystem ?? this.fileSystem,
        unityAesKey: restOptions.unityAesKey ?? validCachedUnityAesKey,
        onUnityAesKeyMatched,
        logger: activeLogger,
      };
      let { override: activeOverride, strategy: activeStrategy } = this.findFormatWithStrategy(
        fileName,
        rawData,
        undefined,
        decodeContext
      );

      let decodedData: unknown;
      try {
        decodedData = await this.decodeWithStrategy(
          activeStrategy,
          activeOverride,
          rawData,
          paths,
          decodeContext,
          fileName
        );
      } catch (initialErr: unknown) {
        const recovered = await recoverFromEs3KeyFailure({
          operation: 'loadSave',
          gameKey,
          fileName,
          rawBuffer: rawData,
          activeStrategy: activeStrategy ?? undefined,
          initialErr,
          resolveEs3Candidates,
          onEs3CandidateMatched,
          signal,
          shouldCancel,
          logger: activeLogger,
          aesFallbackOptions: {
            ...decodeContext,
            langDataDir: paths.langDataDir ?? undefined,
            engine: 'unity',
          },
          retryEs3WithPassword: (candidate) =>
            this.decodeWithStrategy(
              activeStrategy,
              activeOverride,
              rawData,
              paths,
              { ...decodeContext, password: candidate },
              fileName
            ),
          tryUnityAesFallback: (aesOpts) =>
            decodeSaveFile('unity-aes-json', rawData, { fileName, options: aesOpts }),
        });
        decodedData = recovered.value;
        if (recovered.recoveredAs === 'unity-aes-json') {
          activeStrategy = 'unity-aes-json';
          activeOverride = this.strategyOverrides['unity-aes-json'];
        }
      }

      // Inject user variable mappings over async IWritableFileSystem
      const mappingLoader = new SaveMappingLoader(gameKey, {
        fileSystem: this.fileSystem,
        customMappingDir: this.customMappingDir,
        nowProvider: this.nowProvider,
        logger: activeLogger,
      });
      const loadedMappings = await mappingLoader.load();

      if (decodedData && typeof decodedData === 'object') {
        (decodedData as Record<string, unknown>)._userMappings = loadedMappings.variables;
        if (loadedMappings.variables.length > 0 && typeof activeLogger?.debug === 'function') {
          safeLog(
            activeLogger,
            'debug',
            '[SaveDataEngine] Injected user variable mappings into save schema extraction',
            {
              gameKey,
              count: loadedMappings.variables.length,
            }
          );
        }
      }

      const metadata = await this.loadStrategyMetadata(
        activeStrategy,
        activeOverride,
        decodedData,
        paths,
        fileName,
        {
          ...decodeContext,
          langDataDir: decodeContext.langDataDir ?? undefined,
        }
      );

      const detected =
        activeStrategy ||
        detectSaveStrategy(fileName, rawData, decodedData, decodeContext);
      const resolvedStrategy = normalizeSaveStrategy(detected || fileName);
      const maxNodeVisits = resolveMaxGenericJsonVisits(restOptions);
      const dialectOptions: GenericJsonDeltaOptions = {
        maxNodeVisits,
        ...(restOptions.allowLargeSaves !== undefined
          ? { allowLargeSaves: restOptions.allowLargeSaves }
          : {}),
      };

      const isJsonDialect = isJsonDialectStrategy(resolvedStrategy);
      let resolvedDialectId: string | undefined;
      let discoveredSlotDescriptors: Map<string, SlotDescriptor> | undefined;
      let lazyResult: {
        tabs: SaveTabDto[];
        fields: SaveFieldDto[];
      } | null = null;

      if (isJsonDialect && isPlainObject(decodedData)) {
        const dialect = resolveJsonSchemaDialect(
          decodedData,
          snapshotDialects,
          activeLogger,
          dialectOptions
        );
        resolvedDialectId = readSafeDialectId(dialect);
        if (resolvedDialectId === 'generic-json') {
          const discovered = discoverGenericJsonTabs(decodedData);
          discoveredSlotDescriptors = discovered.slotDescriptors;
          if (discovered.shouldUseLazyTabs && discovered.tabs.length > 0) {
            const initialTab = discovered.tabs[0];
            const collector = createSaveFieldCollector({
              metadata,
              userMappings: decodedData._userMappings,
              shouldCancel,
              logger: activeLogger,
            });
            const slotReservedIds =
              discovered.slotDescriptors.size > 0
                ? new Set<string>(discovered.slotDescriptors.keys())
                : undefined;
            extractGenericJsonTab(
              decodedData,
              initialTab.id,
              discovered.slotDescriptors.get(initialTab.id),
              collector.addField,
              shouldCancel,
              {
                maxNodeVisits,
                ...(restOptions.allowLargeSaves !== undefined
                  ? { allowLargeSaves: restOptions.allowLargeSaves }
                  : {}),
                ...(slotReservedIds ? { reservedTabIds: slotReservedIds } : {}),
                ...(discovered.slotDescriptors.size > 0
                  ? { slotDescriptors: discovered.slotDescriptors }
                  : {}),
              }
            );

            throwIfCancelled(signal, shouldCancel);

            const fields = collector.fields;
            const tabs: SaveTabDto[] = discovered.tabs.map((tab, idx) =>
              idx === 0
                ? { ...tab, loaded: true, count: fields.length }
                : { ...tab, loaded: false, count: undefined }
            );

            restOptions.onProgress?.({
              current: fields.length,
              total: fields.length,
              percent: 100,
              unit: 'items',
            });

            safeLog(activeLogger, 'info', 'Completed lazy save schema extraction', {
              strategy: resolvedStrategy,
              tabCount: tabs.length,
              loadedTabId: initialTab.id,
              fieldCount: fields.length,
              lazyTabs: true,
              ...(resolvedDialectId ? { dialectId: resolvedDialectId } : {}),
            });

            lazyResult = { tabs, fields };
          }
        }
      }

      const normalizedDto = lazyResult
        ? {
            gameKey,
            fileName,
            strategy: resolvedStrategy,
            tabs: lazyResult.tabs,
            fields: lazyResult.fields,
            lazyTabs: true as const,
          }
        : extractSaveSchema(resolvedStrategy, decodedData, {
            ...(restOptions.stalenessTimeoutMs !== undefined
              ? { stalenessTimeoutMs: restOptions.stalenessTimeoutMs }
              : {}),
            ...(restOptions.stalenessTracker !== undefined
              ? { stalenessTracker: restOptions.stalenessTracker }
              : {}),
            ...(restOptions.earlyExit !== undefined ? { earlyExit: restOptions.earlyExit } : {}),
            ...(restOptions.earlyExitRoots !== undefined
              ? { earlyExitRoots: restOptions.earlyExitRoots }
              : {}),
            ...(restOptions.onProgress !== undefined ? { onProgress: restOptions.onProgress } : {}),
            ...(shouldCancel !== undefined ? { shouldCancel } : {}),
            logger: activeLogger,
            ...(restOptions.maxBufferSizeBytes !== undefined
              ? { maxBufferSizeBytes: restOptions.maxBufferSizeBytes }
              : {}),
            ...(restOptions.allowLargeSaves !== undefined
              ? { allowLargeSaves: restOptions.allowLargeSaves }
              : {}),
            maxNodeVisits,
            ...(snapshotDialects !== undefined ? { dialects: snapshotDialects } : {}),
            gameKey,
            fileName,
            metadata,
          });

      throwIfCancelled(signal, shouldCancel);

      if (
        this.#isEvictionEpochCurrent(gameKey, evictionEpoch) &&
        typeof stat.mtimeMs === 'number' &&
        Number.isFinite(stat.mtimeMs)
      ) {
        this.#sessionCache.evictOtherFilesForGame(gameKey, fileName);
        this.#sessionCache.set(gameKey, fileName, {
          strategy: resolvedStrategy,
          decodedData,
          metadata,
          fileSize: stat.size,
          mtimeMs: stat.mtimeMs,
          allowLargeSaves: restOptions.allowLargeSaves === true,
          slotDescriptors: discoveredSlotDescriptors ?? new Map<string, SlotDescriptor>(),
          tabs: normalizedDto.tabs,
        });
      }

      if (matchedUnityAesKey !== undefined) {
        const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
        if (mtimeAfter !== null) {
          this.#unityAesKeyCache.set(gameKey, {
            descriptor: matchedUnityAesKey,
            exeMtimeMs: mtimeAfter,
          });
        }
      }

      if (matchedAutoCandidate !== undefined) {
        const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
        if (mtimeAfter !== null) {
          this.#autoKeyCache.set(gameKey, {
            password: matchedAutoCandidate,
            exeMtimeMs: mtimeAfter,
          });
        }
        if (manualPassword !== undefined) {
          this.#staleManualGames.add(gameKey);
        }
      } else if (hasExplicitPassword && normalizedDto.strategy === 'unity-es3' && explicitPassword !== undefined) {
        await this.onPersistEs3Password?.(gameKey, explicitPassword);
        this.#staleManualGames.delete(gameKey);
      }

      return { ...normalizedDto, data: decodedData, metadata };
      } catch (err) {
        this.#sessionCache.evictFile(gameKey, fileName);
        throw err;
      }
    });
  }

  async loadSaveTab(
    gameKey: string,
    fileName: string,
    tabId: string,
    options?: SaveWorkspaceLoadOptions
  ): Promise<{
    gameKey: string;
    fileName: string;
    tabId: string;
    fields: SaveFieldDto[];
    count: number;
  }> {
    if (
      typeof tabId !== 'string' ||
      !tabId ||
      tabId === '$type' ||
      tabId === '_userMappings' ||
      isDangerousKey(tabId)
    ) {
      throw new Error(`Invalid save tab id: ${String(tabId)}`);
    }

    const evictionEpoch = this.#captureEvictionEpoch(gameKey);
    const activeLogger = options?.logger ?? this.logger;
    const rawDialects = options?.dialects;
    const snapshotDialects: readonly JsonSchemaDialect[] | undefined = Array.isArray(rawDialects)
      ? snapshotDialectArray(rawDialects)
      : undefined;

    const paths = await this.getGamePaths(gameKey);
    if (!paths) throw new Error('Could not resolve game paths');

    const savePath = this.resolveSafePath(paths.saveDir, fileName);

    return this.queueWrite(savePath, async () => {
      const {
        resolveEs3Candidates: callerResolveEs3Candidates,
        onEs3CandidateMatched: callerOnEs3CandidateMatched,
        onUnityAesKeyMatched: callerOnUnityAesKeyMatched,
        manualPassword,
        maxDecompressedBytes,
        dialects: _rawDialects,
        ...restOptions
      } = options ?? {};

      const signal = restOptions.signal;
      const shouldCancel = restOptions.shouldCancel;
      const maxNodeVisits = resolveMaxGenericJsonVisits(restOptions);
      const dialectOptions: GenericJsonDeltaOptions = {
        maxNodeVisits,
        ...(restOptions.allowLargeSaves !== undefined
          ? { allowLargeSaves: restOptions.allowLargeSaves }
          : {}),
      };

      const stat = await this.fileSystem.stat(savePath);
      if (!stat.isFile()) {
        throw new Error(`Target save path is not a regular file: ${fileName}`);
      }
      if (stat.size === 0) {
        throw new Error(`Target save file is empty (0 bytes): ${fileName}`);
      }
      const maxBytes = resolveMaxBufferSizeBytes(
        maxDecompressedBytes ?? restOptions.maxBufferSizeBytes,
        restOptions.allowLargeSaves
      );
      if (maxBytes !== undefined && stat.size > maxBytes) {
        throw new Error(formatSaveTooLargeCodecMessage(stat.size, maxBytes, 'Save file'));
      }

      let cached = this.#sessionCache.get(gameKey, fileName, stat);
      let resolvedStrategy: CanonicalSaveStrategy | 'generic';
      let decodedData: unknown;
      let metadata: SaveMetadataDto;
      let slotDescriptors: ReadonlyMap<string, SlotDescriptor>;

      if (cached !== null) {
        resolvedStrategy = cached.strategy;
        decodedData = cached.decodedData;
        metadata = cached.metadata;
        slotDescriptors = cached.slotDescriptors;
      } else {
        try {
          const hasExplicitPassword = typeof restOptions.password === 'string';
          const explicitPassword = hasExplicitPassword ? restOptions.password : undefined;
          const engineExePath = restOptions.exePath ?? paths.exePath;
          const currentExeMtimeMs = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;

          const cachedEntry = this.#autoKeyCache.get(gameKey);
          let validCachedAutoPassword: string | undefined;
          if (cachedEntry) {
            if (cachedEntry.exeMtimeMs !== null && cachedEntry.exeMtimeMs === currentExeMtimeMs) {
              validCachedAutoPassword = cachedEntry.password;
            } else {
              this.#autoKeyCache.delete(gameKey);
            }
          }

          let effectivePassword: string | undefined;
          if (hasExplicitPassword) {
            effectivePassword = explicitPassword;
          } else if (
            manualPassword !== undefined &&
            !(this.#staleManualGames.has(gameKey) && validCachedAutoPassword !== undefined)
          ) {
            effectivePassword = manualPassword;
          } else if (validCachedAutoPassword !== undefined) {
            effectivePassword = validCachedAutoPassword;
          }

          const cachedUnityAes = this.#unityAesKeyCache.get(gameKey);
          let validCachedUnityAesKey: UnityAesKeyDescriptor | undefined;
          if (cachedUnityAes) {
            if (cachedUnityAes.exeMtimeMs !== null && cachedUnityAes.exeMtimeMs === currentExeMtimeMs) {
              validCachedUnityAesKey = cachedUnityAes.descriptor;
            } else {
              this.#unityAesKeyCache.delete(gameKey);
            }
          }

          let matchedAutoCandidate: string | undefined;
          let matchedUnityAesKey: UnityAesKeyDescriptor | undefined;

          const onEs3CandidateMatched = !hasExplicitPassword
            ? (candidate: string) => {
                matchedAutoCandidate = candidate;
                callerOnEs3CandidateMatched?.(candidate);
              }
            : undefined;
          const onUnityAesKeyMatched = (descriptor: UnityAesKeyDescriptor) => {
            matchedUnityAesKey = descriptor;
            callerOnUnityAesKeyMatched?.(descriptor);
          };
          const resolveEs3Candidates = !hasExplicitPassword
            ? callerResolveEs3Candidates ??
              (engineExePath
                ? async (sig?: AbortSignal) =>
                    extractUnityEs3PasswordCandidates(engineExePath, this.fileSystem, {
                      signal: sig,
                      logger: activeLogger,
                    })
                : undefined)
            : undefined;

          const rawData = toBuffer(await this.fileSystem.readFile(savePath));
          if (rawData.length === 0) {
            throw new Error(`Target save file is empty (0 bytes): ${fileName}`);
          }

          const { safePaths } = normalizeGamePathsForContext(paths);
          const decodeContext: SaveCodecOptions = {
            ...restOptions,
            ...safePaths,
            langDataDir: safePaths.langDataDir ?? undefined,
            password: effectivePassword,
            exePath: engineExePath,
            fileSystem: restOptions.fileSystem ?? this.fileSystem,
            unityAesKey: restOptions.unityAesKey ?? validCachedUnityAesKey,
            onUnityAesKeyMatched,
            logger: activeLogger,
          };
          let { override: activeOverride, strategy: activeStrategy } = this.findFormatWithStrategy(
            fileName,
            rawData,
            undefined,
            decodeContext
          );

          try {
            decodedData = await this.decodeWithStrategy(
              activeStrategy,
              activeOverride,
              rawData,
              paths,
              decodeContext,
              fileName
            );
          } catch (initialErr: unknown) {
            const recovered = await recoverFromEs3KeyFailure({
              operation: 'loadSaveTab',
              gameKey,
              fileName,
              rawBuffer: rawData,
              activeStrategy: activeStrategy ?? undefined,
              initialErr,
              resolveEs3Candidates,
              onEs3CandidateMatched,
              signal,
              shouldCancel,
              logger: activeLogger,
              aesFallbackOptions: {
                ...decodeContext,
                langDataDir: paths.langDataDir ?? undefined,
                engine: 'unity',
              },
              retryEs3WithPassword: (candidate) =>
                this.decodeWithStrategy(
                  activeStrategy,
                  activeOverride,
                  rawData,
                  paths,
                  { ...decodeContext, password: candidate },
                  fileName
                ),
              tryUnityAesFallback: (aesOpts) =>
                decodeSaveFile('unity-aes-json', rawData, { fileName, options: aesOpts }),
            });
            decodedData = recovered.value;
            if (recovered.recoveredAs === 'unity-aes-json') {
              activeStrategy = 'unity-aes-json';
              activeOverride = this.strategyOverrides['unity-aes-json'];
            }
          }

          const mappingLoader = new SaveMappingLoader(gameKey, {
            fileSystem: this.fileSystem,
            customMappingDir: this.customMappingDir,
            nowProvider: this.nowProvider,
            logger: activeLogger,
          });
          const loadedMappings = await mappingLoader.load();
          if (decodedData && typeof decodedData === 'object') {
            (decodedData as Record<string, unknown>)._userMappings = loadedMappings.variables;
          }

          metadata = await this.loadStrategyMetadata(
            activeStrategy,
            activeOverride,
            decodedData,
            paths,
            fileName,
            {
              ...decodeContext,
              langDataDir: decodeContext.langDataDir ?? undefined,
            }
          );

          const detected =
            activeStrategy ||
            detectSaveStrategy(fileName, rawData, decodedData, decodeContext);
          resolvedStrategy = normalizeSaveStrategy(detected || fileName);

          let discoveredTabs: SaveTabDto[] = [];
          slotDescriptors = new Map<string, SlotDescriptor>();
          if (isJsonDialectStrategy(resolvedStrategy) && isPlainObject(decodedData)) {
            const dialect = resolveJsonSchemaDialect(
              decodedData,
              snapshotDialects,
              activeLogger,
              dialectOptions
            );
            if (readSafeDialectId(dialect) === 'generic-json') {
              const discovered = discoverGenericJsonTabs(decodedData);
              slotDescriptors = discovered.slotDescriptors;
              discoveredTabs = discovered.tabs;
            }
          }

          throwIfCancelled(signal, shouldCancel);

          if (
            this.#isEvictionEpochCurrent(gameKey, evictionEpoch) &&
            typeof stat.mtimeMs === 'number' &&
            Number.isFinite(stat.mtimeMs)
          ) {
            this.#sessionCache.evictOtherFilesForGame(gameKey, fileName);
            this.#sessionCache.set(gameKey, fileName, {
              strategy: resolvedStrategy,
              decodedData,
              metadata,
              fileSize: stat.size,
              mtimeMs: stat.mtimeMs,
              allowLargeSaves: restOptions.allowLargeSaves === true,
              slotDescriptors,
              tabs: discoveredTabs,
            });
          }

          if (matchedUnityAesKey !== undefined) {
            const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
            if (mtimeAfter !== null) {
              this.#unityAesKeyCache.set(gameKey, {
                descriptor: matchedUnityAesKey,
                exeMtimeMs: mtimeAfter,
              });
            }
          }

          if (matchedAutoCandidate !== undefined) {
            const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
            if (mtimeAfter !== null) {
              this.#autoKeyCache.set(gameKey, {
                password: matchedAutoCandidate,
                exeMtimeMs: mtimeAfter,
              });
            }
            if (manualPassword !== undefined) {
              this.#staleManualGames.add(gameKey);
            }
          } else if (hasExplicitPassword && resolvedStrategy === 'unity-es3' && explicitPassword !== undefined) {
            await this.onPersistEs3Password?.(gameKey, explicitPassword);
            this.#staleManualGames.delete(gameKey);
          }
        } catch (err) {
          this.#sessionCache.evictFile(gameKey, fileName);
          throw err;
        }
      }

      throwIfCancelled(signal, shouldCancel);

      let fields: SaveFieldDto[];
      if (isJsonDialectStrategy(resolvedStrategy) && isPlainObject(decodedData)) {
        const dialect =
          slotDescriptors.size > 0
            ? undefined
            : resolveJsonSchemaDialect(decodedData, snapshotDialects, activeLogger, dialectOptions);
        const isGenericJson =
          slotDescriptors.size > 0 || readSafeDialectId(dialect) === 'generic-json';
        if (isGenericJson) {
          const collector = createSaveFieldCollector({
            metadata,
            userMappings: decodedData._userMappings,
            shouldCancel,
            logger: activeLogger,
          });
          const slotReservedIds =
            slotDescriptors.size > 0 ? new Set<string>(slotDescriptors.keys()) : undefined;
          extractGenericJsonTab(
            decodedData,
            tabId,
            slotDescriptors.get(tabId),
            collector.addField,
            shouldCancel,
            {
              maxNodeVisits,
              ...(restOptions.allowLargeSaves !== undefined
                ? { allowLargeSaves: restOptions.allowLargeSaves }
                : {}),
              ...(slotReservedIds ? { reservedTabIds: slotReservedIds } : {}),
              ...(slotDescriptors.size > 0 ? { slotDescriptors } : {}),
            }
          );
          fields = collector.fields;
        } else {
          const fullDto = extractSaveSchema(resolvedStrategy, decodedData, {
            ...(shouldCancel !== undefined ? { shouldCancel } : {}),
            logger: activeLogger,
            ...(restOptions.allowLargeSaves !== undefined
              ? { allowLargeSaves: restOptions.allowLargeSaves }
              : {}),
            maxNodeVisits,
            ...(snapshotDialects !== undefined ? { dialects: snapshotDialects } : {}),
            gameKey,
            fileName,
            metadata,
          });
          fields = fullDto.fields.filter((f) => f.tabId === tabId);
        }
      } else {
        const fullDto = extractSaveSchema(resolvedStrategy, decodedData, {
          ...(shouldCancel !== undefined ? { shouldCancel } : {}),
          logger: activeLogger,
          ...(restOptions.allowLargeSaves !== undefined
            ? { allowLargeSaves: restOptions.allowLargeSaves }
            : {}),
          maxNodeVisits,
          ...(snapshotDialects !== undefined ? { dialects: snapshotDialects } : {}),
          gameKey,
          fileName,
          metadata,
        });
        fields = fullDto.fields.filter((f) => f.tabId === tabId);
      }

      throwIfCancelled(signal, shouldCancel);

      const resolvedLabel = Object.hasOwn(TAB_LABELS, tabId) ? TAB_LABELS[tabId] : tabId;
      safeLog(activeLogger, 'debug', 'Completed lazy save tab extraction', {
        strategy: resolvedStrategy,
        tabId,
        tabLabel: resolvedLabel,
        fieldCount: fields.length,
      });

      return {
        gameKey,
        fileName,
        tabId,
        fields,
        count: fields.length,
      };
    });
  }

  async writeSave(
    gameKey: string,
    fileName: string,
    updatesOrData: Record<string, unknown> | Buffer,
    options?: SaveWorkspaceWriteOptions
  ): Promise<{ ok: boolean; error?: string }> {
    // Immediate guard against invalid zero-byte buffer inputs before acquiring locks
    if (Buffer.isBuffer(updatesOrData) && updatesOrData.length === 0) {
      throw new Error('Cannot write zero-byte save buffer');
    }

    if (options?.isUpdates === true) {
      if (
        !updatesOrData ||
        typeof updatesOrData !== 'object' ||
        Buffer.isBuffer(updatesOrData) ||
        Array.isArray(updatesOrData)
      ) {
        throw new Error('isUpdates option requires a plain object record');
      }
    }

    // Immediate entry guard: empty update objects, null, or undefined resolve as a safe no-op
    if (
      !updatesOrData ||
      (typeof updatesOrData === 'object' &&
        !Buffer.isBuffer(updatesOrData) &&
        Object.keys(updatesOrData).length === 0)
    ) {
      return { ok: true };
    }

    const activeLogger = options?.logger ?? this.logger;
    const rawDialects = options?.dialects;
    const snapshotDialects: readonly JsonSchemaDialect[] | undefined = Array.isArray(rawDialects)
      ? snapshotDialectArray(rawDialects)
      : undefined;
    if (rawDialects !== undefined && !Array.isArray(rawDialects)) {
      safeLog(
        activeLogger,
        'warn',
        '[SaveDataEngine] Ignoring non-array options.dialects; falling back to default dialects',
        { rawType: rawDialects === null ? 'null' : typeof rawDialects }
      );
    }

    const paths = await this.getGamePaths(gameKey);
    if (!paths) throw new Error('Could not resolve game paths');
    const savePath = this.resolveSafePath(paths.saveDir, fileName);

    return this.queueWrite(savePath, async () => {
      try {
      // Defensively strip any runtime `password` passed by untyped/JS callers
      const {
        password: _ignoredPassword,
        resolveEs3Candidates: callerResolveEs3Candidates,
        onEs3CandidateMatched: callerOnEs3CandidateMatched,
        onUnityAesKeyMatched: callerOnUnityAesKeyMatched,
        manualPassword,
        dialects: _rawDialects,
        ...safeWriteOptions
      } = (options ?? {}) as SaveWorkspaceWriteOptions & { password?: unknown };

      const signal = safeWriteOptions.signal;
      const shouldCancel = safeWriteOptions.shouldCancel;
      const engineExePath = safeWriteOptions.exePath ?? paths.exePath;
      const currentExeMtimeMs = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;

      const cachedEntry = this.#autoKeyCache.get(gameKey);
      let validCachedAutoPassword: string | undefined;
      if (cachedEntry) {
        if (cachedEntry.exeMtimeMs !== null && cachedEntry.exeMtimeMs === currentExeMtimeMs) {
          validCachedAutoPassword = cachedEntry.password;
        } else {
          this.#autoKeyCache.delete(gameKey);
        }
      }

      const resolvedPassword =
        manualPassword !== undefined &&
        !(this.#staleManualGames.has(gameKey) && validCachedAutoPassword !== undefined)
          ? manualPassword
          : validCachedAutoPassword;

      const cachedUnityAes = this.#unityAesKeyCache.get(gameKey);
      let validCachedUnityAesKey: UnityAesKeyDescriptor | undefined;
      if (cachedUnityAes) {
        if (cachedUnityAes.exeMtimeMs !== null && cachedUnityAes.exeMtimeMs === currentExeMtimeMs) {
          validCachedUnityAesKey = cachedUnityAes.descriptor;
        } else {
          this.#unityAesKeyCache.delete(gameKey);
        }
      }

      let matchedAutoCandidate: string | undefined;
      let matchedUnityAesKey: UnityAesKeyDescriptor | undefined;

      const onEs3CandidateMatched = (candidate: string) => {
        matchedAutoCandidate = candidate;
        callerOnEs3CandidateMatched?.(candidate);
      };

      const onUnityAesKeyMatched = (descriptor: UnityAesKeyDescriptor) => {
        matchedUnityAesKey = descriptor;
        callerOnUnityAesKeyMatched?.(descriptor);
      };

      const resolveEs3Candidates = engineExePath
        ? async (sig?: AbortSignal) => {
            const mtimeNow = await this.#safeGetExeMtimeMs(engineExePath);
            const cached = this.#autoKeyCache.get(gameKey);
            if (cached && cached.exeMtimeMs !== null && cached.exeMtimeMs === mtimeNow) {
              return [cached.password];
            } else if (cached) {
              this.#autoKeyCache.delete(gameKey);
            }
            if (callerResolveEs3Candidates) {
              return callerResolveEs3Candidates(sig);
            }
            return extractUnityEs3PasswordCandidates(engineExePath, this.fileSystem, {
              signal: sig,
              logger: activeLogger,
            });
          }
        : callerResolveEs3Candidates;

      const isSurgicalUpdates =
        typeof safeWriteOptions.isUpdates === 'boolean'
          ? safeWriteOptions.isUpdates
          : updatesOrData !== null &&
            typeof updatesOrData === 'object' &&
            !Buffer.isBuffer(updatesOrData) &&
            Object.keys(updatesOrData).some((k) => k.includes(':'));

      const { safePaths, codecPaths } = normalizeGamePathsForContext(paths);
      let outputBuffer: Buffer;

      if (isSurgicalUpdates) {
        const stat = await this.fileSystem.stat(savePath);
        if (!stat.isFile()) {
          throw new Error(`Target save path is not a regular file: ${fileName}`);
        }
        const maxBytes = resolveMaxBufferSizeBytes(
          safeWriteOptions.maxBufferSizeBytes,
          safeWriteOptions.allowLargeSaves
        );
        if (maxBytes !== undefined && stat.size > maxBytes) {
          throw new Error(formatSaveTooLargeCodecMessage(stat.size, maxBytes, 'Save file'));
        }
        const rawBuffer = toBuffer(await this.fileSystem.readFile(savePath));
        if (rawBuffer.length === 0) {
          throw new Error(`Target save file on disk is empty (0 bytes): ${fileName}`);
        }
        const encodeContext: SaveCodecOptions = {
          ...safeWriteOptions,
          ...safePaths,
          langDataDir: safePaths.langDataDir ?? undefined,
          password: resolvedPassword,
          exePath: engineExePath,
          fileSystem: safeWriteOptions.fileSystem ?? this.fileSystem,
          unityAesKey: safeWriteOptions.unityAesKey ?? validCachedUnityAesKey,
          onUnityAesKeyMatched,
          logger: activeLogger,
        };
        const { strategy: activeStrategy } = this.findFormatWithStrategy(
          fileName,
          rawBuffer,
          undefined,
          encodeContext
        );
        const detectedStrategy =
          activeStrategy ||
          detectSaveStrategy(fileName, rawBuffer, undefined, encodeContext) ||
          fileName;
        const resolvedStrategy = normalizeSaveStrategy(detectedStrategy);

        const cachedForDescriptors = this.#sessionCache.get(gameKey, fileName, stat);
        const codecOptions: SaveCodecOptions = {
          ...encodeContext,
          ...(snapshotDialects !== undefined ? { dialects: snapshotDialects } : {}),
          ...(cachedForDescriptors && cachedForDescriptors.slotDescriptors.size > 0
            ? { slotDescriptors: cachedForDescriptors.slotDescriptors }
            : {}),
          paths: codecPaths,
          fileName,
          savePath,
        };

        try {
          outputBuffer = await applySaveUpdates(
            resolvedStrategy,
            rawBuffer,
            updatesOrData as SaveUpdatesPayload,
            codecOptions
          );
        } catch (initialErr: unknown) {
          const recovered = await recoverFromEs3KeyFailure({
            operation: 'writeSave',
            gameKey,
            fileName,
            rawBuffer,
            activeStrategy: activeStrategy ?? undefined,
            initialErr,
            resolveEs3Candidates,
            onEs3CandidateMatched,
            signal,
            shouldCancel,
            logger: activeLogger,
            aesFallbackOptions: {
              ...codecOptions,
              engine: 'unity',
            },
            retryEs3WithPassword: (candidate) =>
              applySaveUpdates(
                resolvedStrategy,
                rawBuffer,
                updatesOrData as SaveUpdatesPayload,
                { ...codecOptions, password: candidate }
              ),
            tryUnityAesFallback: (aesOpts) =>
              applySaveUpdates(
                'unity-aes-json',
                rawBuffer,
                updatesOrData as SaveUpdatesPayload,
                aesOpts
              ),
          });
          outputBuffer = recovered.value;
        }
      } else {
        const encodeContext: SaveCodecOptions = {
          ...safeWriteOptions,
          ...safePaths,
          langDataDir: safePaths.langDataDir ?? undefined,
          password: resolvedPassword,
          exePath: engineExePath,
          fileSystem: safeWriteOptions.fileSystem ?? this.fileSystem,
          unityAesKey: safeWriteOptions.unityAesKey ?? validCachedUnityAesKey,
          onUnityAesKeyMatched,
          logger: activeLogger,
        };
        const hasNrbfWireMeta =
          updatesOrData !== null &&
          typeof updatesOrData === 'object' &&
          Boolean((updatesOrData as Record<PropertyKey, unknown>)[NRBF_WIRE_META]);
        const hasUnityAesJsonWireMeta =
          updatesOrData !== null &&
          typeof updatesOrData === 'object' &&
          Boolean((updatesOrData as Record<PropertyKey, unknown>)[UNITY_AES_JSON_WIRE_META]);
        const hasOriginalBuffer =
          Buffer.isBuffer(encodeContext.originalBuffer) && encodeContext.originalBuffer.length > 0;
        let strategy = detectSaveStrategy(fileName, undefined, updatesOrData, encodeContext);
        const isBufferlessAesFallback =
          strategy === 'unity-aes-json' && !hasUnityAesJsonWireMeta && Boolean(encodeContext.unityAesKey);
        let existingStat:
          | { size: number; isDirectory(): boolean; isFile(): boolean; mtimeMs?: number }
          | undefined;

        if (
          hasOriginalBuffer &&
          (strategy === null || isBufferlessAesFallback) &&
          (isDotNetBinaryFormatterMagic(encodeContext.originalBuffer!) ||
            isHikariSkyFinfoMagic(encodeContext.originalBuffer!))
        ) {
          strategy = 'unity-binary-formatter';
        } else if (
          (strategy === null || (!hasNrbfWireMeta && !hasOriginalBuffer && isBufferlessAesFallback)) &&
          (await this.fileSystem.exists(savePath))
        ) {
          existingStat = await this.fileSystem.stat(savePath);
          if (!existingStat.isFile()) {
            throw new Error(`Target save path is not a regular file: ${fileName}`);
          }
          if (existingStat.size >= 8) {
            const toRead = Math.min(existingStat.size, 4096);
            let handle: IFileHandle | null = null;
            let headerSlice: Buffer = Buffer.alloc(0);
            try {
              handle = await this.fileSystem.open(savePath);
              headerSlice = await handle.read(0, toRead);
            } finally {
              await handle?.close().catch(() => {});
            }
            if (
              isDotNetBinaryFormatterMagic(headerSlice) ||
              isHikariSkyFinfoMagic(headerSlice, existingStat.size)
            ) {
              strategy = 'unity-binary-formatter';
            }
          }
        }

        if (
          strategy === 'unity-binary-formatter' &&
          !hasNrbfWireMeta &&
          !hasOriginalBuffer &&
          (existingStat !== undefined || (await this.fileSystem.exists(savePath)))
        ) {
          const stat = existingStat ?? (await this.fileSystem.stat(savePath));
          if (!stat.isFile()) {
            throw new Error(`Target save path is not a regular file: ${fileName}`);
          }
          const maxBytes = resolveMaxBufferSizeBytes(
            safeWriteOptions.maxBufferSizeBytes,
            safeWriteOptions.allowLargeSaves
          );
          if (maxBytes !== undefined && stat.size > maxBytes) {
            throw new Error(formatSaveTooLargeCodecMessage(stat.size, maxBytes, 'Save file'));
          }
          const rawBufferForFallback = toBuffer(await this.fileSystem.readFile(savePath));
          if (maxBytes !== undefined && rawBufferForFallback.length > maxBytes) {
            throw new Error(
              formatSaveTooLargeCodecMessage(rawBufferForFallback.length, maxBytes, 'Save file')
            );
          }
          if (rawBufferForFallback.length > 0) {
            encodeContext.originalBuffer = rawBufferForFallback;
          }
        }

        if (!strategy) {
          throw new Error(`Unsupported save file format for file: ${fileName}`);
        }
        const override = this.strategyOverrides[strategy];
        const cleanData = this.sanitizeSaveData(updatesOrData);
        outputBuffer = await this.encodeWithStrategy(
          strategy,
          override,
          cleanData,
          paths,
          encodeContext,
          fileName
        );
      }

      if (!outputBuffer || outputBuffer.length === 0) {
        throw new Error('Engine generated zero-byte save buffer; aborting write');
      }

      const nowMs = this.nowProvider ? this.nowProvider() : Date.now();
      const tempPath = `${savePath}.tmp.${nowMs}_${process.pid}_${++this.tempCounter}_${crypto.randomBytes(4).toString('hex')}`;
      let handle: IWritableFileHandle | null = null;

      await this.fileSystem.mkdir(path.dirname(savePath), { recursive: true });

      try {
        try {
          handle = await this.fileSystem.openWrite(tempPath, 'w');
          await handle.writeFile(outputBuffer);
          await handle.sync();
        } finally {
          if (handle !== null) {
            const openHandle = handle;
            handle = null;
            await openHandle.close().catch(() => {});
          }
        }

        // Post-cancellation gate (a): before backup creation
        throwIfCancelled(signal, shouldCancel);

        // Backup creation before atomic replacement (stored inside .yumeshelf-backups/ subfolder):
        if (safeWriteOptions.createBackup !== false && (await this.fileSystem.exists(savePath))) {
          const bakPath = getBackupPath(paths.saveDir, fileName);
          try {
            await this.fileSystem.mkdir(path.dirname(bakPath), { recursive: true });
            await this.fileSystem.copyFile(savePath, bakPath);
          } catch (err: unknown) {
            safeLog(activeLogger, 'warn', '[SaveDataEngine] Failed to create backup file:', {
              bakPath,
              error: err,
            });
          }
        }

        // Post-cancellation gate (a): strictly before committing atomic rename
        throwIfCancelled(signal, shouldCancel);

        await this.fileSystem.rename(tempPath, savePath);
      } catch (err) {
        await this.fileSystem.unlink(tempPath).catch(() => {});
        throw err;
      }

      // Post-cancellation gate (b): strictly before mutating #private key caches
      throwIfCancelled(signal, shouldCancel);

      if (matchedUnityAesKey !== undefined) {
        const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
        if (mtimeAfter !== null) {
          this.#unityAesKeyCache.set(gameKey, {
            descriptor: matchedUnityAesKey,
            exeMtimeMs: mtimeAfter,
          });
        }
      }

      if (matchedAutoCandidate !== undefined) {
        const mtimeAfter = engineExePath ? await this.#safeGetExeMtimeMs(engineExePath) : null;
        if (mtimeAfter !== null) {
          this.#autoKeyCache.set(gameKey, {
            password: matchedAutoCandidate,
            exeMtimeMs: mtimeAfter,
          });
        }
        if (manualPassword !== undefined) {
          this.#staleManualGames.add(gameKey);
        }
      }

      return { ok: true };
      } finally {
        this.#sessionCache.evictFile(gameKey, fileName);
      }
    });
  }

  async renameSave(
    gameKey: string,
    oldFileName: string,
    newFileName: string,
    overwrite = false
  ): Promise<{ ok: boolean; renamed?: boolean; fileName?: string; error?: string; message?: string }> {
    if (!newFileName || typeof newFileName !== 'string') {
      throw new Error('New save file name cannot be empty');
    }
    const trimmedNewName = newFileName.trim();
    if (!trimmedNewName) {
      throw new Error('New save file name cannot be empty');
    }

    const paths = await this.getGamePaths(gameKey);
    if (!paths) throw new Error('Could not resolve game paths');

    const oldPath = this.resolveSafePath(paths.saveDir, oldFileName);
    const newPath = this.resolveSafePath(paths.saveDir, trimmedNewName);

    if (!(isUnityEngine(paths.engine) && isUnitySniffableSaveName(trimmedNewName))) {
      this.findFormatWithStrategy(trimmedNewName);
    }

    // Same-name identity no-op (preserves legacy test expectation: renamed: false)
    if (oldPath === newPath) {
      return { ok: true, renamed: false, fileName: trimmedNewName };
    }

    const normOld = this.normalizeMutexKey(oldPath);
    const normNew = this.normalizeMutexKey(newPath);
    const isCaseOnlyRename = normOld === normNew;

    const oldBak = getBackupPath(paths.saveDir, oldFileName);
    const newBak = getBackupPath(paths.saveDir, trimmedNewName);
    const legacyOldBak = `${oldPath}.bak`;
    const legacyNewBak = `${newPath}.bak`;

    const migrateBackup = async () => {
      const sourceBak = (await this.fileSystem.exists(oldBak))
        ? oldBak
        : (await this.fileSystem.exists(legacyOldBak))
          ? legacyOldBak
          : null;
      if (!sourceBak) return;
      try {
        await this.fileSystem.mkdir(path.dirname(newBak), { recursive: true });
        await this.fileSystem.rename(sourceBak, newBak);
      } catch (err: unknown) {
        safeLog(this.logger, 'warn', '[SaveDataEngine] Failed to migrate backup file:', {
          source: sourceBak,
          dest: newBak,
          error: err,
        });
      }
    };

    if (isCaseOnlyRename) {
      // Single mutex lock acquisition for case-only rename to prevent self-deadlock
      return this.queueWrite(oldPath, async () => {
        try {
          if (!(await this.fileSystem.exists(oldPath))) {
            throw new Error(`Original save file does not exist: ${oldFileName}`);
          }
          await this.assertUnitySniffedCandidate(oldPath, trimmedNewName, paths.engine);
          await this.fileSystem.rename(oldPath, newPath);
          await migrateBackup();
          return { ok: true, renamed: true, fileName: trimmedNewName };
        } finally {
          this.#sessionCache.evictFile(gameKey, oldFileName);
          this.#sessionCache.evictFile(gameKey, trimmedNewName);
        }
      });
    }

    // Distinct path rename: establish deterministic total lock ordering lexicographically
    const [firstPath, secondPath] = [oldPath, newPath].sort((a, b) =>
      this.normalizeMutexKey(a).localeCompare(this.normalizeMutexKey(b))
    );

    return this.queueWrite(firstPath, () =>
      this.queueWrite(secondPath, async () => {
        try {
          if (!(await this.fileSystem.exists(oldPath))) {
            throw new Error(`Original save file does not exist: ${oldFileName}`);
          }
          await this.assertUnitySniffedCandidate(oldPath, trimmedNewName, paths.engine);
          const targetExists = await this.fileSystem.exists(newPath);
          if (targetExists && !overwrite) {
            return {
              ok: false,
              error: 'FILE_EXISTS',
              message: `Target save file already exists: ${trimmedNewName}`,
            };
          }
          await this.fileSystem.rename(oldPath, newPath);
          if (targetExists && overwrite) {
            const hasSourceBak =
              (await this.fileSystem.exists(oldBak)) || (await this.fileSystem.exists(legacyOldBak));
            if (!hasSourceBak) {
              if (await this.fileSystem.exists(newBak)) {
                await this.fileSystem.unlink(newBak).catch(() => {});
              }
            }
            if (await this.fileSystem.exists(legacyNewBak)) {
              await this.fileSystem.unlink(legacyNewBak).catch(() => {});
            }
          }
          await migrateBackup();
          return { ok: true, renamed: true, fileName: trimmedNewName };
        } finally {
          this.#sessionCache.evictFile(gameKey, oldFileName);
          this.#sessionCache.evictFile(gameKey, trimmedNewName);
        }
      })
    );
  }

  async deleteSave(gameKey: string, fileName: string): Promise<{ ok: boolean }> {
    const paths = await this.getGamePaths(gameKey);
    if (!paths) throw new Error('Could not resolve game paths');

    const savePath = this.resolveSafePath(paths.saveDir, fileName);

    return this.queueWrite(savePath, async () => {
      try {
        if (await this.fileSystem.exists(savePath)) {
          await this.fileSystem.unlink(savePath);
        }

        for (const bakPath of [getBackupPath(paths.saveDir, fileName), `${savePath}.bak`]) {
          try {
            if (await this.fileSystem.exists(bakPath)) {
              await this.fileSystem.unlink(bakPath);
            }
          } catch (err: unknown) {
            safeLog(this.logger, 'warn', '[SaveDataEngine] Failed to unlink backup file:', {
              bakPath,
              error: err,
            });
          }
        }

        return { ok: true };
      } finally {
        this.#sessionCache.evictFile(gameKey, fileName);
      }
    });
  }

  sanitizeSaveData(data: unknown): unknown {
    if (Buffer.isBuffer(data)) return data;
    if (!data || typeof data !== 'object') return data;
    const clean: Record<PropertyKey, unknown> = { ...(data as Record<PropertyKey, unknown>) };
    for (const sym of Object.getOwnPropertySymbols(data)) {
      const desc = Object.getOwnPropertyDescriptor(data, sym);
      if (desc) {
        Object.defineProperty(clean, sym, desc);
      }
    }
    delete clean._userMappings;
    return clean;
  }

  private async assertUnitySniffedCandidate(
    filePath: string,
    targetName: string,
    engine: string | undefined
  ): Promise<void> {
    if (!isUnityEngine(engine) || !isUnitySniffableSaveName(targetName)) {
      return;
    }
    const stat = await this.fileSystem.stat(filePath);
    const toRead = Math.min(stat.size, 4096);
    let handle: IFileHandle | null = null;
    let headerSlice: Buffer = Buffer.alloc(0);
    try {
      handle = await this.fileSystem.open(filePath);
      if (toRead > 0) {
        headerSlice = await handle.read(0, toRead);
      }
    } finally {
      await handle?.close().catch(() => {});
    }
    if (!isCandidateSaveFile(targetName, headerSlice, { engine, byteLength: stat.size })) {
      throw new Error(`Unsupported save file format for file: ${targetName}`);
    }
  }

  private resolveSafePath(baseDir: string, fileName: string): string {
    if (
      !fileName ||
      fileName === '.' ||
      fileName === '..' ||
      CONTROL_CHAR_REGEX.test(fileName) ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      path.basename(fileName) !== fileName
    ) {
      throw new Error('Invalid save file path: Path traversal detected');
    }
    const targetPath = path.join(baseDir, fileName);
    const resolvedPath = path.resolve(targetPath);
    const resolvedBase = path.resolve(baseDir);

    if (!resolvedPath.startsWith(resolvedBase + path.sep) || resolvedPath === resolvedBase) {
      throw new Error('Invalid save file path: Path traversal detected');
    }
    return targetPath;
  }
}
