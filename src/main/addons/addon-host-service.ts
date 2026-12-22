import {
  AddonCatalogCoordinator,
  AddonDocFetcher,
  AddonError,
  AddonLifecycleEngine,
  AddonRegistryClient,
  AddonSessionCoordinator,
  CompanionSupervisor,
  InstalledAddonStore,
  ManagedItemsService,
  NodeAddonFileSystem,
  SSRFValidator,
  SentRequestsStore,
  TaskRunnerService,
  buildCanonicalFolderKey,
  resolveDefaultAddonDataDir,
  resolveRegistryUrlFromEnv,
  type AddonCredentialField,
  type AddonDocType,
  type AddonInstallProgressEvent,
  type AddonInstaller,
  type AddonLogger,
  type AddonManifest,
  type AddonTaskEvent,
  type AddonTaskListSnapshot,
  type AddonTaskRecord,
  type CreateSentRequestInput,
  type CreateSentRequestResult,
  type EnqueueAddonTaskParams,
  type GameAddonCompatibilityEntry,
  type GameAddonConfig,
  type GameAddonItemsSnapshot,
  type GameFolderEntry,
  type IAddonFileSystem,
  type IAddonSessionGamePort,
  type InstalledAddonRecord,
  type KillTreeFn,
  type ListCatalogResult,
  type LocalArchiveImporter,
  type SentRequestRecord,
  type SessionGameRecordView,
  type TaskSpawnFn,
} from '@yumeshelf/addons';
import type { GameAddonItemsDeleteResult } from '../../shared/types/ipc';
import type { GameEngineProfile } from '@yumeshelf/engine';
import { buildLogicalGameId } from '../library-state/continuity';
import type { StoredGameRecord } from '../library-state/migrations';
import { isSafeRecordKey } from '../../shared/object-guards';
import type { PlaytimeSessionManager } from '../playtime-session-manager';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';
import {
  AddonCredentialVault,
  type AddonCredentialStatus,
} from './addon-credential-vault';

export {
  MAX_ADDON_DOC_BYTES,
  MAX_AUTO_UPDATE_CONCURRENCY,
  MAX_RECOVERY_CONCURRENCY,
  MIGRATED_AUTO_INSTALL_ALLOWLIST,
  normalizeGameDirPath,
  type AddonDocType,
  type AddonInstallProgressEvent,
  type EnqueueAddonTaskParams,
  type GameAddonCompatibilityEntry,
  type GameVariantProfile,
  type ListCatalogResult,
  type SyncCatalogResult,
} from '@yumeshelf/addons';

const SENSITIVE_LOG_KEYS = new Set([
  'apikey',
  'key',
  'secret',
  'token',
  'password',
  'usedpassword',
  'es3password',
  'authorization',
  'cookie',
  'credential',
]);

export interface AddonHostServiceOptions {
  readonly addonsDir: string;
  readonly addonDataDir?: string;
  readonly appVersion: string;
  readonly libraryState: Pick<
    ReturnType<typeof import('../library-state/index').createLibraryState>,
    'loadDB' | 'getGameRecord' | 'pruneAddonFromAllGames' | 'setGameAddonConfig' | 'removeGameAddonConfig'
  > &
    Partial<
      Pick<
        ReturnType<typeof import('../library-state/index').createLibraryState>,
        'getPendingMigratedAddons' | 'clearPendingMigratedAddon' | 'resolveLibraryConfig'
      >
    >;
  readonly playtimeSessionManager: Pick<PlaytimeSessionManager, 'registerSessionLifecycleHook' | 'isGameActive'>;
  readonly sentRequestsStore?: SentRequestsStore;
  readonly logger?: AddonLogger;
  readonly fs?: IAddonFileSystem;
  readonly fetchFn?: typeof fetch;
  readonly ssrfValidator?: SSRFValidator;
  readonly nowFn?: () => number;
  readonly registryClient?: AddonRegistryClient;
  readonly installedStore?: InstalledAddonStore;
  readonly installer?: AddonInstaller;
  readonly localArchiveImporter?: LocalArchiveImporter;
  readonly localArchiveMaxUncompressedBytes?: number;
  readonly lifecycleEngine?: AddonLifecycleEngine;
  readonly companionSupervisor?: CompanionSupervisor;
  readonly taskRunner?: TaskRunnerService;
  readonly nodeExecutablePath?: string;
  readonly taskSpawnFn?: TaskSpawnFn;
  readonly taskKillTreeFn?: KillTreeFn;
  readonly getBaseEnv?: () => Readonly<Record<string, string | undefined>>;
  readonly credentialVault?: AddonCredentialVault;
  readonly docFetchTimeoutMs?: number;
  readonly targetPlatform?: NodeJS.Platform;
  readonly targetArch?: 'x64' | 'arm64' | 'x86';
  readonly legacyTranslatorDirs?: readonly string[];
  readonly sharedModelsDir?: string;
  readonly inspectExecutable?: (
    exePath: string
  ) => Promise<Pick<GameEngineProfile, 'variant' | 'arch'>>;
}

function createAbortError(message = 'AddonHostService operation aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isSensitiveLogKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (SENSITIVE_LOG_KEYS.has(lower)) {
    return true;
  }
  const compact = lower.replace(/[_-]/g, '');
  return SENSITIVE_LOG_KEYS.has(compact);
}

export function sanitizeLoggerContext(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return sanitizeUserPaths(value);
  }
  if (value instanceof Error) {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    return {
      name: value.name,
      message: sanitizeUserPaths(value.message),
      stack: value.stack ? sanitizeUserPaths(value.stack) : undefined,
      causeChain: extractSanitizedCauseChain(value),
    };
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    return value.map((item) => sanitizeLoggerContext(item, seen));
  }
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isSensitiveLogKey(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLoggerContext(v, seen);
      }
    }
    return out;
  }
  return value;
}

export function createSanitizedAddonLogger(sink?: AddonLogger): Required<AddonLogger> {
  const target = (sink ?? console) as unknown as Record<string, unknown>;

  const emit = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Readonly<Record<string, unknown>>
  ): void => {
    const fn = target[level];
    if (typeof fn !== 'function') {
      return;
    }
    const safeMsg = sanitizeUserPaths(message);
    if (meta !== undefined) {
      (fn as (msg: string, ctx: unknown) => void).call(target, safeMsg, sanitizeLoggerContext(meta));
    } else {
      (fn as (msg: string) => void).call(target, safeMsg);
    }
  };

  return {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
  };
}

function assertValidAddonId(addonId: unknown): asserts addonId is string {
  if (
    typeof addonId !== 'string' ||
    addonId.trim().length === 0 ||
    !isSafeRecordKey(addonId) ||
    !isSafeRecordKey(addonId.trim())
  ) {
    throw new Error(`Invalid addonId: ${sanitizeUserPaths(addonId)}`);
  }
}

function assertValidGameKey(gameKey: unknown): asserts gameKey is string {
  if (
    typeof gameKey !== 'string' ||
    gameKey.trim().length === 0 ||
    !isSafeRecordKey(gameKey) ||
    !isSafeRecordKey(gameKey.trim())
  ) {
    throw new Error(`Invalid gameKey: ${sanitizeUserPaths(gameKey)}`);
  }
}

export class AddonHostService {
  private readonly libraryState: AddonHostServiceOptions['libraryState'];
  private readonly playtimeSessionManager: AddonHostServiceOptions['playtimeSessionManager'];
  private readonly fs: IAddonFileSystem;
  private readonly fetchFn: typeof fetch;
  private readonly ssrfValidator: SSRFValidator;
  private readonly nowFn: () => number;
  private readonly logger: Required<AddonLogger>;
  private readonly targetPlatform: NodeJS.Platform;
  private readonly targetArch: 'x64' | 'arm64' | 'x86';

  public readonly sentRequestsStore: SentRequestsStore;
  private readonly registryClient: AddonRegistryClient;
  private readonly installedStore: InstalledAddonStore;
  private readonly lifecycleEngine: AddonLifecycleEngine;
  private readonly companionSupervisor: CompanionSupervisor;
  private readonly taskRunner: TaskRunnerService;
  private readonly credentialVault: AddonCredentialVault;

  private readonly catalogCoordinator: AddonCatalogCoordinator;
  private readonly docFetcher: AddonDocFetcher;
  private readonly managedItemsService: ManagedItemsService;
  private readonly sessionCoordinator: AddonSessionCoordinator;

  private readonly disposeAbortController = new AbortController();
  private disposePromise: Promise<void> | null = null;
  private unsubscribeSessionHook: (() => void) | null = null;

  constructor(options: AddonHostServiceOptions) {
    this.libraryState = options.libraryState;
    this.playtimeSessionManager = options.playtimeSessionManager;
    this.fs = options.fs ?? new NodeAddonFileSystem();
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.ssrfValidator = options.ssrfValidator ?? new SSRFValidator();
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.logger = createSanitizedAddonLogger(options.logger);
    this.targetPlatform = options.targetPlatform ?? process.platform;
    this.targetArch =
      options.targetArch ??
      (process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x64');

    const normAddonsDir = options.addonsDir.replace(/\\/g, '/').replace(/\/+$/, '');
    const addonDataDir = options.addonDataDir
      ? options.addonDataDir.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
      : resolveDefaultAddonDataDir(normAddonsDir);
    const registryCachePath = `${normAddonsDir}/registry-cache.json`;
    const installedStorePath = `${normAddonsDir}/installed.json`;

    this.sentRequestsStore =
      options.sentRequestsStore ??
      new SentRequestsStore({
        filePath: `${normAddonsDir}/sent-requests.json`,
        fs: this.fs,
        nowFn: this.nowFn,
        logger: this.logger,
      });

    this.registryClient =
      options.registryClient ??
      new AddonRegistryClient(this.fs, {
        registryUrl: resolveRegistryUrlFromEnv(process.env),
        fetchFn: this.fetchFn,
        ssrfValidator: this.ssrfValidator,
        nowFn: this.nowFn,
        logger: this.logger,
      });

    this.installedStore =
      options.installedStore ??
      new InstalledAddonStore(installedStorePath, this.fs, {
        nowFn: this.nowFn,
        logger: this.logger,
      });

    this.lifecycleEngine =
      options.lifecycleEngine ??
      new AddonLifecycleEngine(this.fs, {
        logger: this.logger,
        targetPlatform: this.targetPlatform,
        ...(options.legacyTranslatorDirs !== undefined
          ? { legacySymlinkTargetPrefixes: options.legacyTranslatorDirs }
          : {}),
      });

    this.companionSupervisor =
      options.companionSupervisor ??
      new CompanionSupervisor({
        fs: this.fs,
        logger: this.logger,
      });

    this.taskRunner =
      options.taskRunner ??
      new TaskRunnerService({
        fs: this.fs,
        targetPlatform: this.targetPlatform,
        nowFn: this.nowFn,
        logger: this.logger,
        redactOutput: (line) => sanitizeUserPaths(line),
        ...(options.nodeExecutablePath !== undefined
          ? { nodeExecutablePath: options.nodeExecutablePath }
          : {}),
        ...(options.taskSpawnFn !== undefined ? { spawnFn: options.taskSpawnFn } : {}),
        ...(options.taskKillTreeFn !== undefined ? { killTreeFn: options.taskKillTreeFn } : {}),
        ...(options.getBaseEnv !== undefined ? { getBaseEnv: options.getBaseEnv } : {}),
      });

    this.credentialVault =
      options.credentialVault ??
      new AddonCredentialVault({
        safeStorage: {
          isEncryptionAvailable: () => false,
          encryptString: () => {
            throw new Error('SafeStorage encryption is unavailable');
          },
          decryptString: () => {
            throw new Error('SafeStorage decryption is unavailable');
          },
        },
        credentialsFilePath: `${normAddonsDir}/credentials.enc`,
        nowProvider: this.nowFn,
      });

    this.catalogCoordinator = new AddonCatalogCoordinator({
      addonsDir: options.addonsDir,
      addonDataDir,
      appVersion: options.appVersion,
      fs: this.fs,
      fetchFn: this.fetchFn,
      ssrfValidator: this.ssrfValidator,
      nowFn: this.nowFn,
      logger: this.logger,
      registryCachePath,
      registryClient: this.registryClient,
      installedStore: this.installedStore,
      ...(options.installer !== undefined ? { installer: options.installer } : {}),
      ...(options.localArchiveImporter !== undefined
        ? { localArchiveImporter: options.localArchiveImporter }
        : {}),
      ...(options.localArchiveMaxUncompressedBytes !== undefined
        ? { localArchiveMaxUncompressedBytes: options.localArchiveMaxUncompressedBytes }
        : {}),
      targetPlatform: this.targetPlatform,
      targetArch: this.targetArch,
      signal: this.disposeAbortController.signal,
      sanitizeErrorMessage: (msg) => sanitizeUserPaths(msg),
      gameLibrary: {
        getGameEngine: async (gameKey) => {
          const gameRecord = await this.libraryState.getGameRecord(gameKey);
          return typeof gameRecord?.engine === 'string' ? gameRecord.engine : null;
        },
        isAddonUsedByActiveGame: (addonId) => this.isAddonUsedByActiveGame(addonId),
        pruneAddonFromAllGames: async (addonId) => {
          await this.libraryState.pruneAddonFromAllGames(addonId);
        },
        ...(this.libraryState.getPendingMigratedAddons
          ? {
              getPendingMigratedAddons: () => this.libraryState.getPendingMigratedAddons!(),
            }
          : {}),
        ...(this.libraryState.clearPendingMigratedAddon
          ? {
              clearPendingMigratedAddon: (addonId: string) =>
                this.libraryState.clearPendingMigratedAddon!(addonId),
            }
          : {}),
      },
      credentials: {
        clearAddonCredentials: async (addonId) => {
          try {
            await this.credentialVault.clearAddonCredentials(addonId);
          } catch (credErr) {
            if (credErr instanceof Error && credErr.message === 'FUTURE_SCHEMA_VERSION') {
              this.logger.warn('[ADDONS][UNINSTALL] Skipping credential clear in future-schema mode', {
                addonId: sanitizeUserPaths(addonId),
              });
              return;
            }
            throw credErr;
          }
        },
      },
      taskControl: {
        hasTaskForAddon: (addonId) => this.taskRunner.hasTaskForAddon(addonId),
        cancelByAddon: async (addonId) => {
          await this.taskRunner.cancelByAddon(addonId);
          return 0;
        },
      },
      onBeforeUninstall: (addonId) => this.managedItemsService.revertAllPersistedForAddon(addonId),
    });

    this.docFetcher = new AddonDocFetcher({
      addonsDir: options.addonsDir,
      fs: this.fs,
      installedStore: this.installedStore,
      registryClient: this.registryClient,
      registryCachePath,
      fetchFn: this.fetchFn,
      ssrfValidator: this.ssrfValidator,
      ...(options.docFetchTimeoutMs !== undefined
        ? { docFetchTimeoutMs: options.docFetchTimeoutMs }
        : {}),
      signal: this.disposeAbortController.signal,
      logger: this.logger,
      getLastKnownCatalog: () => this.catalogCoordinator.getLastKnownCatalog(),
      setLastKnownCatalog: (addons) => this.catalogCoordinator.setLastKnownCatalog(addons),
    });

    const gamePort: IAddonSessionGamePort = {
      getGameRecord: async (gameKey): Promise<SessionGameRecordView | null> => {
        const record = (await this.libraryState.getGameRecord(gameKey)) as StoredGameRecord | null;
        return record ?? null;
      },
      listAllGameFolderPaths: async () => {
        const db = await this.libraryState.loadDB();
        const allRecords: unknown[] = [
          ...Object.values(db?.games ?? {}),
          ...Object.values(db?.archivedGames ?? {}),
        ];
        const folderPaths: string[] = [];
        for (const rec of allRecords) {
          const folderPath =
            rec !== null && typeof rec === 'object'
              ? (rec as { folderPath?: unknown }).folderPath
              : undefined;
          if (typeof folderPath === 'string' && folderPath.trim().length > 0) {
            folderPaths.push(folderPath);
          }
        }
        return folderPaths;
      },
      listAllGameFolderEntries: async (): Promise<readonly GameFolderEntry[]> => {
        const db = await this.libraryState.loadDB();
        const entries: GameFolderEntry[] = [];
        const sources = [
          ...Object.entries(db?.games ?? {}),
          ...Object.entries(db?.archivedGames ?? {}),
        ];
        for (const [gameKey, rawRec] of sources) {
          if (!isSafeRecordKey(gameKey) || !rawRec || typeof rawRec !== 'object') {
            continue;
          }
          const rec = rawRec as StoredGameRecord;
          if (typeof rec.folderPath !== 'string' || rec.folderPath.trim().length === 0) {
            continue;
          }
          const logicalGameId = buildLogicalGameId({ ...rec, gameKey });
          entries.push({
            gameKey,
            folderPath: rec.folderPath,
            ...(logicalGameId ? { logicalGameId } : {}),
          });
        }
        return entries;
      },
      isGameActive: (gameKey) => this.playtimeSessionManager.isGameActive(gameKey),
    };

    this.managedItemsService = new ManagedItemsService({
      fs: this.fs,
      addonDataDir,
      installedStore: this.installedStore,
      lifecycleEngine: this.lifecycleEngine,
      gamePort,
      hasBlockingTaskForGame: (k) => this.taskRunner.hasBlockingTaskForGame(k),
      hasTaskForAddon: (id) => this.taskRunner.hasTaskForAddon(id),
      isGameLaunching: (k) => this.sessionCoordinator.isGameLaunching(k),
      withGameMutationLock: (k, fn) => this.sessionCoordinator.withGameMutationLock(k, fn),
      targetPlatform: this.targetPlatform,
      logger: this.logger,
    });

    this.sessionCoordinator = new AddonSessionCoordinator({
      addonsDir: options.addonsDir,
      addonDataDir,
      ...(options.sharedModelsDir !== undefined
        ? { sharedModelsDir: options.sharedModelsDir }
        : {}),
      fs: this.fs,
      installedStore: this.installedStore,
      lifecycleEngine: this.lifecycleEngine,
      companionSupervisor: this.companionSupervisor,
      taskRunner: this.taskRunner,
      targetPlatform: this.targetPlatform,
      targetArch: this.targetArch,
      ...(options.inspectExecutable !== undefined
        ? { inspectExecutable: options.inspectExecutable }
        : {}),
      ...(options.getBaseEnv !== undefined ? { getBaseEnv: options.getBaseEnv } : {}),
      signal: this.disposeAbortController.signal,
      logger: this.logger,
      getGlobalCleanOnExitMode: async () =>
        (await this.libraryState.resolveLibraryConfig?.())?.addonCleanOnExitMode ?? 'default',
      managedItems: this.managedItemsService,
      gamePort,
      credentials: {
        getStatus: (addonId, schema) => this.credentialVault.getStatus(addonId, schema),
        resolveEnvForAddon: (addonId, schema) =>
          this.credentialVault.resolveEnvForAddon(addonId, schema),
      },
    });

    if (typeof this.playtimeSessionManager.registerSessionLifecycleHook === 'function') {
      this.unsubscribeSessionHook = this.playtimeSessionManager.registerSessionLifecycleHook({
        onBeforeLaunch: (ctx) => this.sessionCoordinator.prepareGameLaunch(ctx),
        onSessionTerminated: (ctx) => this.sessionCoordinator.terminateGameSession(ctx),
      });
    }
  }

  public getPendingAddonQueueCount(): number {
    return this.catalogCoordinator.getPendingQueueCount();
  }

  public onInstallProgress(listener: (event: AddonInstallProgressEvent) => void): () => void {
    return this.catalogCoordinator.onInstallProgress(listener);
  }

  public async recoverOnStartup(): Promise<void> {
    return this.sessionCoordinator.recoverCrashedSessions();
  }

  public async processPendingMigratedAddons(): Promise<void> {
    return this.catalogCoordinator.processPendingMigratedAddons();
  }

  public async dispose(): Promise<void> {
    this.disposeAbortController.abort(createAbortError('AddonHostService disposed'));

    if (this.disposePromise) {
      return this.disposePromise;
    }

    this.disposePromise = (async () => {
      const unsubscribe = this.unsubscribeSessionHook;
      this.unsubscribeSessionHook = null;
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          // Ignore unsubscribe errors during shutdown
        }
      }

      try {
        await this.taskRunner.dispose();
      } catch (err) {
        console.error('[ADDONS][DISPOSE] Task runner teardown failed:', {
          errorChain: extractSanitizedCauseChain(err),
        });
      }

      try {
        await this.companionSupervisor.dispose();
      } catch (err) {
        console.error('[ADDONS][DISPOSE] Companion supervisor teardown failed:', {
          errorChain: extractSanitizedCauseChain(err),
        });
      }
    })();

    return this.disposePromise;
  }

  private async isAddonUsedByActiveGame(addonId: string): Promise<boolean> {
    const db = await this.libraryState.loadDB();
    const games = db?.games;
    if (!games || typeof games !== 'object') {
      return false;
    }

    for (const [gameKey, rawRecord] of Object.entries(games)) {
      if (!isSafeRecordKey(gameKey) || !rawRecord || typeof rawRecord !== 'object') {
        continue;
      }
      const record = rawRecord as StoredGameRecord;
      if (!Array.isArray(record.addons)) {
        continue;
      }
      const usesAddon = record.addons.some(
        (entry) => entry && entry.addonId === addonId && entry.enabled === true
      );
      if (!usesAddon) {
        continue;
      }
      const logicalId = buildLogicalGameId({ ...record, gameKey });
      if (
        this.playtimeSessionManager.isGameActive(gameKey) ||
        (Boolean(logicalId) && this.playtimeSessionManager.isGameActive(logicalId))
      ) {
        return true;
      }
    }

    return false;
  }

  public async install(
    target: string | AddonManifest,
    options?: { readonly onProgress?: (event: AddonInstallProgressEvent) => void }
  ): Promise<InstalledAddonRecord> {
    return this.catalogCoordinator.install(target, options);
  }

  public async importLocalArchive(archivePath: string): Promise<InstalledAddonRecord> {
    return this.catalogCoordinator.importLocalArchive(archivePath);
  }

  public async hasAddonData(addonId: string): Promise<boolean> {
    return this.catalogCoordinator.hasAddonData(addonId);
  }

  public async uninstall(
    addonId: string,
    options?: { readonly removeData?: boolean }
  ): Promise<void> {
    return this.catalogCoordinator.uninstall(addonId, options);
  }

  public async setPinned(addonId: string, pinned: boolean): Promise<InstalledAddonRecord[]> {
    return this.catalogCoordinator.setPinned(addonId, pinned);
  }

  public async setAutoUpdate(
    addonId: string,
    autoUpdate: boolean
  ): Promise<InstalledAddonRecord[]> {
    return this.catalogCoordinator.setAutoUpdate(addonId, autoUpdate);
  }

  public async setExternalExecutable(
    addonId: string,
    exePath: string | null
  ): Promise<InstalledAddonRecord[]> {
    return this.catalogCoordinator.setExternalExecutable(addonId, exePath);
  }

  private async isGameLogicalGroupActive(gameKey: string): Promise<boolean> {
    if (this.playtimeSessionManager.isGameActive(gameKey)) {
      return true;
    }
    const db = await this.libraryState.loadDB();
    const games = db?.games && typeof db.games === 'object' ? db.games : undefined;
    const archivedGames =
      db?.archivedGames && typeof db.archivedGames === 'object' ? db.archivedGames : undefined;

    let record: StoredGameRecord | undefined;
    if (isSafeRecordKey(gameKey)) {
      if (games && Object.prototype.hasOwnProperty.call(games, gameKey)) {
        const raw = games[gameKey];
        if (raw && typeof raw === 'object') {
          record = raw as StoredGameRecord;
        }
      }
      if (!record && archivedGames && Object.prototype.hasOwnProperty.call(archivedGames, gameKey)) {
        const raw = archivedGames[gameKey];
        if (raw && typeof raw === 'object') {
          record = raw as StoredGameRecord;
        }
      }
    }

    const logicalId = record
      ? buildLogicalGameId({ ...record, gameKey })
      : gameKey.startsWith('game:') || gameKey.startsWith('path:')
        ? gameKey
        : '';

    const folderKeys = new Set<string>();
    if (typeof record?.folderPath === 'string' && record.folderPath.trim().length > 0) {
      folderKeys.add(buildCanonicalFolderKey(record.folderPath, this.targetPlatform));
    }

    const sources: Array<[string, unknown]> = [
      ...(games ? Object.entries(games) : []),
      ...(archivedGames ? Object.entries(archivedGames) : []),
    ];

    if (!record && logicalId) {
      for (const [k, rawRec] of sources) {
        if (!isSafeRecordKey(k) || !rawRec || typeof rawRec !== 'object') {
          continue;
        }
        const rec = rawRec as StoredGameRecord;
        if (buildLogicalGameId({ ...rec, gameKey: k }) === logicalId) {
          if (typeof rec.folderPath === 'string' && rec.folderPath.trim().length > 0) {
            folderKeys.add(buildCanonicalFolderKey(rec.folderPath, this.targetPlatform));
          }
        }
      }
    }

    if (logicalId && this.playtimeSessionManager.isGameActive(logicalId)) {
      return true;
    }

    for (const [k, rawRec] of sources) {
      if (!isSafeRecordKey(k) || !rawRec || typeof rawRec !== 'object') {
        continue;
      }
      const rec = rawRec as StoredGameRecord;
      const recLogicalId = buildLogicalGameId({ ...rec, gameKey: k });
      const recFolderKey =
        typeof rec.folderPath === 'string' && rec.folderPath.trim().length > 0
          ? buildCanonicalFolderKey(rec.folderPath, this.targetPlatform)
          : '';
      const matchesLogical = Boolean(logicalId && recLogicalId === logicalId);
      const matchesFolder = Boolean(recFolderKey && folderKeys.has(recFolderKey));
      if (!matchesLogical && !matchesFolder) {
        continue;
      }
      if (
        this.playtimeSessionManager.isGameActive(k) ||
        (Boolean(recLogicalId) && this.playtimeSessionManager.isGameActive(recLogicalId))
      ) {
        return true;
      }
    }

    return false;
  }

  public async setGameAddonConfig(
    gameKey: string,
    config: GameAddonConfig
  ): Promise<GameAddonConfig[]> {
    assertValidGameKey(gameKey);
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Invalid GameAddonConfig payload');
    }
    assertValidAddonId(config.addonId);

    if (await this.isGameLogicalGroupActive(gameKey)) {
      throw new Error(`Cannot modify add-on configuration while game "${gameKey}" is active`);
    }

    return this.catalogCoordinator.enqueueForAddon(config.addonId, async () => {
      if (await this.isGameLogicalGroupActive(gameKey)) {
        throw new Error(`Cannot modify add-on configuration while game "${gameKey}" is active`);
      }
      return this.libraryState.setGameAddonConfig(gameKey, config);
    });
  }

  public async removeGameAddonConfig(
    gameKey: string,
    addonId: string
  ): Promise<GameAddonConfig[]> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    if (await this.isGameLogicalGroupActive(gameKey)) {
      throw new Error(`Cannot remove add-on configuration while game "${gameKey}" is active`);
    }

    return this.catalogCoordinator.enqueueForAddon(addonId, async () => {
      if (await this.isGameLogicalGroupActive(gameKey)) {
        throw new Error(`Cannot remove add-on configuration while game "${gameKey}" is active`);
      }
      return this.libraryState.removeGameAddonConfig(gameKey, addonId);
    });
  }

  public async listGameAddonItems(
    gameKey: string,
    addonId: string
  ): Promise<GameAddonItemsSnapshot> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);
    return this.managedItemsService.listItemsForGameAddon(gameKey, addonId);
  }

  public async deleteGameAddonItem(
    gameKey: string,
    addonId: string,
    categoryId: string,
    itemId: string
  ): Promise<GameAddonItemsDeleteResult> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    return this.catalogCoordinator.enqueueForAddon(addonId, async () => {
      const result = await this.managedItemsService.deleteItem(
        gameKey,
        addonId,
        categoryId,
        itemId
      );

      let updatedAddons: GameAddonConfig[] | undefined;
      if (result.clearedSettingKey && result.clearedSettingValue !== undefined) {
        const gameRecord = (await this.libraryState.getGameRecord(
          gameKey
        )) as StoredGameRecord | null;
        const existingAddonCfg = Array.isArray(gameRecord?.addons)
          ? gameRecord.addons.find((entry) => entry && entry.addonId === addonId)
          : undefined;
        if (
          existingAddonCfg?.settings !== undefined &&
          Object.prototype.hasOwnProperty.call(existingAddonCfg.settings, result.clearedSettingKey) &&
          existingAddonCfg.settings[result.clearedSettingKey] === result.clearedSettingValue
        ) {
          const nextSettings = { ...existingAddonCfg.settings };
          delete nextSettings[result.clearedSettingKey];
          updatedAddons = await this.libraryState.setGameAddonConfig(gameKey, {
            addonId,
            enabled: existingAddonCfg.enabled,
            settings: nextSettings,
            ...(existingAddonCfg.cleanOnExit !== undefined
              ? { cleanOnExit: existingAddonCfg.cleanOnExit }
              : {}),
          });
        }
      }

      const snapshot = await this.managedItemsService.listItemsForGameAddon(gameKey, addonId);
      return {
        snapshot,
        ...(updatedAddons !== undefined ? { updatedAddons } : {}),
      };
    });
  }

  public async cleanGameAddonDeployment(
    gameKey: string,
    addonId: string
  ): Promise<GameAddonItemsSnapshot> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    return this.catalogCoordinator.enqueueForAddon(addonId, async () => {
      await this.managedItemsService.cleanPersistedDeployment(gameKey, addonId);
      return this.managedItemsService.listItemsForGameAddon(gameKey, addonId);
    });
  }

  public async listInstalled(): Promise<InstalledAddonRecord[]> {
    return this.catalogCoordinator.listInstalled();
  }

  public async listForGame(gameKey: string): Promise<GameAddonCompatibilityEntry[]> {
    return this.catalogCoordinator.listForGame(gameKey);
  }

  public async listCatalog(gameKey?: string): Promise<ListCatalogResult> {
    return this.catalogCoordinator.listCatalog(gameKey);
  }

  public async getDoc(addonId: string, docType: AddonDocType): Promise<string | null> {
    return this.docFetcher.getDoc(addonId, docType);
  }

  public async listSentRequests(): Promise<SentRequestRecord[]> {
    return this.sentRequestsStore.list();
  }

  public async createSentRequest(input: CreateSentRequestInput): Promise<CreateSentRequestResult> {
    return this.sentRequestsStore.create(input);
  }

  public async updateSentRequestIssueUrl(
    id: string,
    issueUrl: string | null
  ): Promise<SentRequestRecord> {
    return this.sentRequestsStore.updateIssueUrl(id, issueUrl);
  }

  public async deleteSentRequest(id: string): Promise<boolean> {
    return this.sentRequestsStore.delete(id);
  }

  public async enqueueAddonTask(params: EnqueueAddonTaskParams): Promise<AddonTaskRecord> {
    return this.sessionCoordinator.enqueueTask(params);
  }

  private async requireInstalledCredentialsSchema(
    addonId: string
  ): Promise<readonly AddonCredentialField[]> {
    const installed = (await this.installedStore.load()).addons.find(
      (entry) => entry.id === addonId
    );
    if (
      !installed ||
      !installed.manifest ||
      !Array.isArray(installed.manifest.credentialsSchema) ||
      installed.manifest.credentialsSchema.length === 0
    ) {
      throw new AddonError(
        'CREDENTIAL_INVALID_KEY',
        `Add-on "${addonId}" is not installed or does not declare credentialsSchema`,
        { addonId }
      );
    }
    return installed.manifest.credentialsSchema;
  }

  public async getAddonCredentialsStatus(addonId: string): Promise<AddonCredentialStatus> {
    assertValidAddonId(addonId);
    const schema = await this.requireInstalledCredentialsSchema(addonId);
    return this.credentialVault.getStatus(addonId, schema);
  }

  public async setAddonCredential(addonId: string, key: string, value: string): Promise<void> {
    assertValidAddonId(addonId);
    const schema = await this.requireInstalledCredentialsSchema(addonId);
    if (!schema.some((field) => field.key === key)) {
      throw new AddonError(
        'CREDENTIAL_INVALID_KEY',
        `Undeclared credential key "${key}" for add-on "${addonId}"`,
        { addonId, key }
      );
    }
    await this.credentialVault.setCredential(addonId, key, value);
  }

  public async deleteAddonCredential(addonId: string, key: string): Promise<void> {
    assertValidAddonId(addonId);
    const schema = await this.requireInstalledCredentialsSchema(addonId);
    if (!schema.some((field) => field.key === key)) {
      throw new AddonError(
        'CREDENTIAL_INVALID_KEY',
        `Undeclared credential key "${key}" for add-on "${addonId}"`,
        { addonId, key }
      );
    }
    await this.credentialVault.deleteCredential(addonId, key);
  }

  public async cancelAddonTask(taskId: string): Promise<boolean> {
    return this.taskRunner.cancel(taskId);
  }

  public listAddonTasks(): AddonTaskListSnapshot {
    return this.taskRunner.listTasks();
  }

  public onTaskEvent(listener: (event: AddonTaskEvent) => void): () => void {
    return this.taskRunner.onTaskEvent(listener);
  }
}
