import type { EngineCompatibilityResult } from '@yumeshelf/engine';
import type { NormalizedSaveDto, SaveCodecOptions, SaveFieldDto, SaveSchemaOptions, SaveUpdatesPayload } from '@yumeshelf/engine/types';
import type {
    AddonCatalogUpdateSummary,
    AddonCleanOnExitGlobalMode,
    AddonManifest,
    AddonTaskEvent,
    AddonTaskListSnapshot,
    AddonTaskRecord,
    GameAddonCleanOnExitOverride,
    GameAddonConfig,
    GameAddonItemsSnapshot,
    InstalledAddonRecord,
    ManagedItemCategorySnapshot,
    ManagedItemEntry,
} from '@yumeshelf/addons';
import type { SaveEditorTranslationConfig, TranslationErrorCode } from '@yumeshelf/translator/types';
import type { BergamotModelListItem, BergamotModelState } from '@yumeshelf/translator/bergamot';
import type { GameEntry, LibraryConfig } from './game.js';
import type { IpcWireResponse } from '../ipc-error.js';

export interface HiddenGameIpcItem {
    gameKey: string;
    name: string;
    exePath: string;
    folderPath: string;
    hiddenAt: number;
    hiddenReason: 'manual' | 'auto';
}

export interface SaveFolderInfo {
    path: string | null;
    engine: string | null;
    confidence: 'high' | 'medium' | 'low' | 'none';
    source?: 'override' | 'deterministic' | 'heuristic' | 'appdata' | 'none';
    overrideMissing?: boolean;
}

export interface LanguagePackMeta {
    code: string;
    bcp47: string | null;
    englishName: string;
    nativeName: string;
    packVersion: string;
    minAppVersion?: string | null;
    reviewedForAppVersion?: string | null;
    aliases?: readonly string[];
    keywords?: readonly string[];
    source: 'built-in' | 'downloaded' | 'remote';
}

export interface LanguageState {
    repoUrl: string;
    manifestUrl: string;
    appVersion: string;
    builtIn: readonly LanguagePackMeta[];
    installed: readonly LanguagePackMeta[];
    locales: Record<string, unknown>;
}

export interface ManifestPack {
    code: string;
    bcp47: string | null;
    englishName: string;
    nativeName: string;
    packVersion: string;
    minAppVersion?: string | null;
    reviewedForAppVersion?: string | null;
    aliases?: readonly string[];
    keywords?: readonly string[];
    downloadUrl?: string;
    sha256?: string;
}

export interface LanguagePackManifestResponse {
    ok: boolean;
    offline?: boolean;
    source?: string | null;
    error?: string | null;
    repoUrl?: string | null;
    packs: readonly ManifestPack[];
}

export interface InstallLanguagePackResult {
    ok: boolean;
    installedCode?: string;
    error?: string;
    reason?: string;
    state?: LanguageState | null;
    offline?: boolean;
}

export type UpdateLibraryConfigRequest = Omit<Partial<LibraryConfig>, 'libraryPath'>;
export type UpdateLibraryConfigResponse = LibraryConfig;

export interface IpcCategoryNode {
    id: string;
    name: string;
    parentId?: string | null;
    children?: IpcCategoryNode[];
}

export interface IpcIconPayload {
    readonly dataUrl: string;
    readonly fit: 'cover' | 'contain';
    readonly source: string;
    readonly debug: unknown;
}

export interface IpcBootstrapResult {
    config?: LibraryConfig | null;
    libraryConfig?: LibraryConfig | null;
    games?: readonly GameEntry[];
    categoryTree?: readonly IpcCategoryNode[];
    appVersion?: string;
    languageState?: LanguageState | null;
    bootChecks?: Record<string, unknown>;
    postUpdateNotice?: {
        readonly version?: string;
        readonly fromVersion?: string;
        readonly installed?: boolean;
    } | null;
    deferredAppUpdateInstall?: {
        readonly pending: boolean;
        readonly update?: unknown;
        readonly statusText?: string;
    } | null;
}

export interface IpcOkResult {
    ok: boolean;
    error?: string;
    reason?: string;
}

export interface IpcCategoryMutationResult extends IpcOkResult {
    tree?: IpcCategoryNode[];
    categoryTree?: IpcCategoryNode[];
}

export interface IpcLibraryPathMutationResult {
    ok?: boolean;
    canceled?: boolean;
    config?: LibraryConfig;
    games?: GameEntry[];
    error?: string;
    reason?: string;
}

export interface SetAutoLaunchResult {
    success: boolean;
    devMode?: boolean;
    state?: 'off' | 'on' | 'minimized';
    error?: string;
}

export interface AppUpdateSummary {
    readonly available?: boolean;
    readonly canSelfUpdate?: boolean;
    readonly deferredUntilNextLaunch?: boolean;
    readonly downloadable?: boolean;
    readonly downloadReady?: boolean;
    readonly releaseName?: string;
    readonly releaseNotes?: string;
    readonly releaseUrl?: string;
    readonly selfApplicable?: boolean;
    readonly version?: string | null;
}

export interface IpcAppUpdateResult {
    readonly ok?: boolean;
    readonly error?: string;
    readonly reason?: string;
    readonly alreadyReady?: boolean;
    readonly installerPath?: string;
    readonly artifactPath?: string;
    readonly update?: AppUpdateSummary;
    readonly launched?: boolean;
    readonly pending?: boolean;
    readonly pid?: number | null;
    readonly releaseUrl?: string;
}

export interface IpcAppUpdateCheckResult {
    readonly attempted: boolean;
    readonly available: boolean;
    readonly actionState?: 'ready' | 'scheduled' | 'failed' | 'installed';
    readonly artifactFileName?: string;
    readonly artifactUrl?: string;
    readonly canSelfUpdate?: boolean;
    readonly checksumSha256?: string | null;
    readonly checksumSha512?: string | null;
    readonly deferredUntilNextLaunch?: boolean;
    readonly downloadable?: boolean;
    readonly downloadReady?: boolean;
    readonly error?: string | null;
    readonly fallbackReason?: string | null;
    readonly manifest?: unknown;
    readonly offline?: boolean;
    readonly provider?: string;
    readonly releaseName?: string;
    readonly releaseNotes?: string;
    readonly releaseUrl?: string;
    readonly selfApplicable?: boolean;
    readonly source?: string;
    readonly timedOut?: boolean;
    readonly version?: string | null;
}

export interface BootStatusPayload {
    readonly scope?: 'startup';
    readonly timestamp?: number;
    readonly key: string;
    readonly fallbackText: string;
    readonly mode?: 'update';
    readonly showProgress?: boolean;
    readonly titleKey?: string;
    readonly titleText?: string;
}

interface AppUpdateStatusBase {
    readonly scope?: 'app-update';
    readonly timestamp?: number;
    readonly update?: AppUpdateSummary;
}

export type AppUpdateStatusPayload =
    | (AppUpdateStatusBase & { readonly phase: 'update-available' })
    | (AppUpdateStatusBase & { readonly phase: 'download-started' })
    | (AppUpdateStatusBase & {
          readonly phase: 'download-progress';
          readonly progress?: number;
          readonly downloaded?: number;
          readonly total?: number;
          readonly bytesPerSecond?: number;
      })
    | (AppUpdateStatusBase & { readonly phase: 'download-ready' })
    | (AppUpdateStatusBase & {
          readonly phase: 'download-failed';
          readonly error?: string;
          readonly reason?: string;
      })
    | (AppUpdateStatusBase & { readonly phase: 'install-preparing' })
    | (AppUpdateStatusBase & { readonly phase: 'install-deferred' })
    | (AppUpdateStatusBase & { readonly phase: 'install-handoff' });

export interface GameStoppedPayload {
    gameKey?: string;
    exitCode?: number | null;
    elapsedMs?: number;
}

export interface GamePlaytimeUpdatedPayload {
    gameKey?: string;
    accruedMs?: number;
    playtime?: number;
}

export interface SaveLoadProgressPayload {
    readonly gameKey: string;
    readonly fileName: string;
    readonly percent: number;
    readonly current: number;
    readonly total: number;
    readonly unit: string;
    readonly pos?: number;
    readonly totalBytes?: number;
}

export interface BootstrapAppOptions {
    readonly language?: string;
}

export interface SaveEditorTranslateProgressPayload {
    jobId: string;
    completed: number;
    total: number;
    status: 'translating' | 'rate-limited' | 'complete';
    partialTranslations?: Record<string, string>;
    retryAfterMs?: number;
}

export interface SaveEditorTranslationConfigStatus {
    config: SaveEditorTranslationConfig;
    persistenceMode: 'os-keychain' | 'session-memory';
    configured: Record<'azure' | 'deepl' | 'openai', boolean>;
}

export interface UpdateSaveEditorTranslationConfigPayload {
    provider?: SaveEditorTranslationConfig['provider'];
    azure?: SaveEditorTranslationConfig['azure'];
    deepl?: SaveEditorTranslationConfig['deepl'];
    openai?: SaveEditorTranslationConfig['openai'];
    bergamot?: SaveEditorTranslationConfig['bergamot'];
    apiKey?: string;
    clearApiKey?: boolean;
}

export type TestSaveEditorTranslationPayload = UpdateSaveEditorTranslationConfigPayload;

export type TestSaveEditorTranslationResult =
    | { ok: true; latencyMs: number }
    | { ok: false; errorCode: TranslationErrorCode; message: string };

export interface TranslationCacheStats {
    totalEntries: number;
    totalBytes: number;
    languages: Record<string, { entries: number; bytes: number }>;
}

export type { BergamotModelListItem, BergamotModelState };

export type BergamotDownloadProgressEvent =
    | { readonly pairId: string; readonly status: 'downloading' | 'verifying'; readonly downloadedBytes: number; readonly totalBytes: number; readonly percent: number }
    | { readonly pairId: string; readonly status: 'completed'; readonly sizeBytes: number }
    | { readonly pairId: string; readonly status: 'cancelled' }
    | { readonly pairId: string; readonly status: 'error'; readonly message: string };

export interface BergamotRuntimeStatus {
    readonly loaded: boolean;
    readonly loadedPairs: readonly string[];
    readonly idleTimeoutMs: number;
}

export type AddonDocType = 'readme' | 'changelog' | 'license';

export interface UninstallAddonIpcOptions {
    readonly removeData?: boolean;
}

export interface AddonCredentialsStatusIpcResult {
    readonly persistenceMode: 'os-keychain' | 'session-memory';
    readonly configured: Record<string, boolean>;
}

export interface RunAddonTaskIpcInput {
    readonly gameKey: string;
    readonly addonId: string;
    readonly actionId: string;
    readonly inputs?: Readonly<Record<string, string | number | boolean>>;
}

export type {
    AddonCatalogUpdateSummary,
    AddonCleanOnExitGlobalMode,
    AddonTaskEvent,
    AddonTaskListSnapshot,
    AddonTaskRecord,
    GameAddonCleanOnExitOverride,
    GameAddonItemsSnapshot,
    ManagedItemCategorySnapshot,
    ManagedItemEntry,
};

export interface GameAddonItemsDeleteResult {
    readonly snapshot: GameAddonItemsSnapshot;
    readonly updatedAddons?: GameAddonConfig[];
}

export interface AddonCatalogIpcResult {
    readonly addons: readonly AddonManifest[];
    readonly lastSyncedAt: string;
    readonly offline: boolean;
    readonly updateSummary?: AddonCatalogUpdateSummary;
    readonly compatibility?: Readonly<Record<string, EngineCompatibilityResult>>;
}

export interface GameAddonCompatibilityIpcEntry {
    readonly record: InstalledAddonRecord;
    readonly compatibility: EngineCompatibilityResult;
}

export type AddonImportArchiveIpcResult =
    | { readonly canceled: true }
    | { readonly canceled: false; readonly record: InstalledAddonRecord };

export type AddonPickExternalExecutableIpcResult =
    | { readonly cancelled: true }
    | {
          readonly cancelled: false;
          readonly path: string;
          readonly installed: InstalledAddonRecord[];
      };

export type AddonInstallProgressEvent =
    | {
          readonly addonId: string;
          readonly version: string;
          readonly status: 'downloading';
          readonly downloadedBytes: number;
          readonly totalBytes: number | null;
          readonly percent: number | null;
      }
    | {
          readonly addonId: string;
          readonly version: string;
          readonly status: 'installing' | 'completed';
      }
    | {
          readonly addonId: string;
          readonly version: string;
          readonly status: 'error';
          readonly message: string;
      };

export type SentAddonRequestToggleAnswer = 'yes' | 'no' | 'unknown' | boolean | null | undefined;

export interface CreateSentAddonRequestIpcInput {
    readonly toolName: string;
    readonly toolUrl: string;
    readonly targetEngines?: string;
    readonly description?: string;
    readonly questions?: Readonly<Record<string, SentAddonRequestToggleAnswer>>;
}

export interface SentAddonRequestIpcRecord {
    readonly id: string;
    readonly toolName: string;
    readonly toolUrl: string;
    readonly createdAt: string;
    readonly searchIssueUrl: string;
    readonly issueUrl?: string;
}

export interface CreateSentRequestIpcResult {
    readonly record: SentAddonRequestIpcRecord;
    readonly draftIssueUrl: string;
    readonly openedExternal: boolean;
}

/**
 * Canonical IPC invoke wire contract.
 * For preload methods that pack positional arguments into one payload object before calling
 * `ipcRenderer.invoke`, `args` models the single packed wire tuple while `ElectronAPI` /
 * `IpcBridgeAPI` retain the ergonomic multi-argument method signatures.
 */
export interface IpcInvokeChannelMap {
    // App Bootstrap & Configuration
    'bootstrap-app': { readonly args: readonly [options?: BootstrapAppOptions]; readonly result: IpcBootstrapResult };
    'check-config': { readonly args: readonly []; readonly result: LibraryConfig | null };
    'setup-library': { readonly args: readonly [type: 'default' | 'custom']; readonly result: LibraryConfig | boolean | null };
    'update-library-config': { readonly args: readonly [updates: UpdateLibraryConfigRequest]; readonly result: UpdateLibraryConfigResponse };
    'library:set-folder-alias': {
        readonly args: readonly [payload: { readonly folderPath: string; readonly alias: string }];
        readonly result: { ok: boolean; config?: LibraryConfig; error?: string };
    };
    'library:add-path': { readonly args: readonly []; readonly result: LibraryConfig | null };
    'library:remove-path': { readonly args: readonly [path: string]; readonly result: LibraryConfig | null };
    'library:change-path': { readonly args: readonly [oldPath: string]; readonly result: LibraryConfig | null };

    // Library & Games
    'get-games': { readonly args: readonly []; readonly result: GameEntry[] };
    'get-category-tree': { readonly args: readonly []; readonly result: IpcCategoryNode[] };
    'create-category': { readonly args: readonly [payload: { name: string; parentId?: string | null }]; readonly result: IpcCategoryMutationResult };
    'rename-category': { readonly args: readonly [payload: { categoryId: string; name: string }]; readonly result: IpcCategoryMutationResult };
    'delete-category': { readonly args: readonly [categoryId: string]; readonly result: IpcCategoryMutationResult };
    'assign-game-categories': { readonly args: readonly [payload: { gameId: string; categoryIds: string[] }]; readonly result: IpcCategoryMutationResult };
    'remove-game-category': { readonly args: readonly [payload: { gameId: string; categoryId: string }]; readonly result: IpcCategoryMutationResult };

    // Game Actions
    'rename-game': { readonly args: readonly [data: { gameKey: string; newName: string }]; readonly result: boolean };
    'delete-game': { readonly args: readonly [path: string]; readonly result: void | { ok: boolean; error?: string; reason?: string } };
    'library:add-manual-game': {
        readonly args: readonly [data?: { folderPath?: string } | string];
        readonly result: { ok: boolean; game?: GameEntry; canceled?: boolean; error?: string };
    };

    // Settings & Utils
    'get-save-folder': { readonly args: readonly [gameKey: string]; readonly result: SaveFolderInfo };
    'save-folder:open': { readonly args: readonly [gameKey: string]; readonly result: { ok: boolean; path?: string; error?: string } };
    'save-editor:select-directory': { readonly args: readonly []; readonly result: { canceled: boolean; folderPath: string | null } };
    'save-editor:export-json': {
        readonly args: readonly [params: { gameKey: string; defaultFileName: string; content: string }];
        readonly result: { ok: boolean; canceled: boolean; filePath?: string; error?: string };
    };
    'save-editor:set-save-folder-override': {
        readonly args: readonly [params: { gameKey: string; folderPath: string | null }];
        readonly result: { ok: boolean; saveFolderOverride?: string | null; error?: string };
    };
    'toggle-favorite': { readonly args: readonly [gameKey: string, targetFavorite?: boolean]; readonly result: boolean };
    'hide-game': { readonly args: readonly [gameKey: string]; readonly result: { ok: boolean; hiddenCount?: number; error?: string } };
    'unhide-game': { readonly args: readonly [gameKey: string]; readonly result: { ok: boolean; gameKey?: string; error?: string } };
    'list-hidden-games': { readonly args: readonly []; readonly result: HiddenGameIpcItem[] };
    'get-default-path': { readonly args: readonly []; readonly result: string };
    'get-icon': { readonly args: readonly [targetPath: string]; readonly result: IpcIconPayload | null };
    'get-app-version': { readonly args: readonly []; readonly result: string };
    'open-external-url': { readonly args: readonly [url: string]; readonly result: { ok: boolean; reason?: string } | void };

    // App Updates
    'log-app-update-debug': { readonly args: readonly [message: string]; readonly result: IpcOkResult | void };
    'update:check': { readonly args: readonly []; readonly result: IpcAppUpdateCheckResult | void };
    'start-app-update-download': { readonly args: readonly []; readonly result: IpcAppUpdateResult | void };
    'restart-and-install-app-update': { readonly args: readonly []; readonly result: IpcAppUpdateResult | void };
    'schedule-app-update-next-launch': { readonly args: readonly []; readonly result: IpcAppUpdateResult | void };
    'begin-deferred-app-update-install': { readonly args: readonly []; readonly result: IpcAppUpdateResult | void };
    'open-app-update-download-page': { readonly args: readonly []; readonly result: IpcAppUpdateResult | void };

    // Internationalization (i18n)
    'get-language-state': { readonly args: readonly []; readonly result: LanguageState };
    'get-language-pack-manifest': { readonly args: readonly []; readonly result: LanguagePackManifestResponse };
    'install-language-pack': { readonly args: readonly [code: string]; readonly result: InstallLanguagePackResult };

    // Save Editor
    'save-editor:list-files': { readonly args: readonly [gameKey: string]; readonly result: string[] };
    'save-editor:load-data': {
        readonly args: readonly [data: { gameKey: string; fileName: string; earlyExit?: boolean; stalenessTimeoutMs?: number; options?: SaveSchemaOptions & { password?: string } }];
        readonly result: NormalizedSaveDto;
    };
    'save-editor:load-tab': {
        readonly args: readonly [data: { gameKey: string; fileName: string; tabId: string; options?: SaveSchemaOptions & { password?: string } }];
        readonly result: { gameKey: string; fileName: string; tabId: string; fields: SaveFieldDto[]; count: number };
    };
    'save-editor:cancel-load': { readonly args: readonly [params: { gameKey: string; fileName: string }]; readonly result: { cancelled: boolean } };
    'save-editor:write-data': {
        readonly args: readonly [data: { gameKey: string; fileName: string; updates: SaveUpdatesPayload; options?: SaveCodecOptions & { isUpdates?: boolean; createBackup?: boolean; preserveBackup?: boolean; maxBackups?: number; maxBufferSizeBytes?: number; allowLargeSaves?: boolean } }];
        readonly result: { ok: boolean; error?: string; code?: string };
    };
    'save-editor:clear-es3-password': { readonly args: readonly [gameKey: string]; readonly result: { ok: boolean; error?: string } };
    'save-editor:rename-file': {
        readonly args: readonly [data: { gameKey: string; oldFileName: string; newFileName: string; overwrite?: boolean }];
        readonly result: { ok: boolean; error?: string; code?: string; message?: string; renamed?: boolean; fileName?: string };
    };
    'save-editor:delete-file': {
        readonly args: readonly [data: { gameKey: string; fileName: string }];
        readonly result: { ok: boolean; error?: string; code?: string };
    };
    'save-editor:translate-batch': {
        readonly args: readonly [payload: { readonly texts: string[]; readonly targetLang: string; readonly options?: { timeoutMs?: number; maxBatchSize?: number; jobId?: string } }];
        readonly result: Record<string, string>;
    };
    'save-editor:cancel-translate': { readonly args: readonly [params: { jobId: string }]; readonly result: { cancelled: boolean } };
    'save-editor:load-translations': { readonly args: readonly [lang: string]; readonly result: Record<string, string> };
    'save-editor:save-translations': {
        readonly args: readonly [payload: { readonly lang: string; readonly translations: Record<string, string> }];
        readonly result: { ok: boolean; error?: string };
    };
    'save-editor:get-translation-config': { readonly args: readonly []; readonly result: SaveEditorTranslationConfigStatus };
    'save-editor:update-translation-config': {
        readonly args: readonly [payload: UpdateSaveEditorTranslationConfigPayload];
        readonly result: SaveEditorTranslationConfigStatus;
    };
    'save-editor:test-translation-provider': {
        readonly args: readonly [payload?: TestSaveEditorTranslationPayload];
        readonly result: TestSaveEditorTranslationResult;
    };
    'save-editor:get-translation-cache-stats': { readonly args: readonly [lang?: string]; readonly result: TranslationCacheStats };
    'save-editor:clear-translation-cache': {
        readonly args: readonly [lang?: string];
        readonly result: { ok: boolean; clearedEntries?: number; error?: string };
    };
    'save-editor:bergamot-list-models': { readonly args: readonly []; readonly result: BergamotModelListItem[] };
    'save-editor:bergamot-download-model': {
        readonly args: readonly [pairId: string];
        readonly result: { ok: boolean; sizeBytes?: number; cancelled?: boolean };
    };
    'save-editor:bergamot-cancel-download': { readonly args: readonly [pairId: string]; readonly result: { cancelled: boolean } };
    'save-editor:bergamot-delete-model': {
        readonly args: readonly [pairId: string];
        readonly result: { models: BergamotModelListItem[]; runtimeStatus: BergamotRuntimeStatus };
    };
    'save-editor:bergamot-runtime-status': { readonly args: readonly []; readonly result: BergamotRuntimeStatus };
    'save-editor:bergamot-unload': { readonly args: readonly []; readonly result: BergamotRuntimeStatus };

    // System Startup & Tray Settings
    'is-dev': { readonly args: readonly []; readonly result: boolean };
    'set-auto-launch': {
        readonly args: readonly [enabled: boolean | 'off' | 'on' | 'minimized'];
        readonly result: SetAutoLaunchResult | boolean;
    };
    'get-auto-launch': { readonly args: readonly []; readonly result: 'off' | 'on' | 'minimized' | boolean };

    // Add-ons Platform
    'addons:list-catalog': { readonly args: readonly [gameKey?: string]; readonly result: AddonCatalogIpcResult };
    'addons:list-installed': { readonly args: readonly []; readonly result: InstalledAddonRecord[] };
    'addons:list-for-game': { readonly args: readonly [gameKey: string]; readonly result: GameAddonCompatibilityIpcEntry[] };
    'addons:install': { readonly args: readonly [addonId: string]; readonly result: InstalledAddonRecord };
    'addons:import-archive': { readonly args: readonly []; readonly result: AddonImportArchiveIpcResult };
    'addons:has-data': { readonly args: readonly [addonId: string]; readonly result: boolean };
    'addons:uninstall': {
        readonly args: readonly [addonId: string, options?: UninstallAddonIpcOptions];
        readonly result: { ok: true };
    };
    'addons:set-pin': {
        readonly args: readonly [payload: { readonly addonId: string; readonly pinned: boolean }];
        readonly result: InstalledAddonRecord[];
    };
    'addons:set-auto-update': {
        readonly args: readonly [payload: { readonly addonId: string; readonly autoUpdate: boolean }];
        readonly result: InstalledAddonRecord[];
    };
    'addons:pick-external-executable': { readonly args: readonly [addonId: string]; readonly result: AddonPickExternalExecutableIpcResult };
    'addons:clear-external-executable': { readonly args: readonly [addonId: string]; readonly result: InstalledAddonRecord[] };
    'addons:set-game-config': {
        readonly args: readonly [payload: { readonly gameKey: string; readonly config: GameAddonConfig }];
        readonly result: GameAddonConfig[];
    };
    'addons:remove-game-config': {
        readonly args: readonly [payload: { readonly gameKey: string; readonly addonId: string }];
        readonly result: GameAddonConfig[];
    };
    'addons:get-doc': { readonly args: readonly [addonId: string, docType: AddonDocType]; readonly result: string | null };
    'sent-requests:list': { readonly args: readonly []; readonly result: SentAddonRequestIpcRecord[] };
    'sent-requests:create': { readonly args: readonly [input: CreateSentAddonRequestIpcInput]; readonly result: CreateSentRequestIpcResult };
    'sent-requests:update-issue-url': {
        readonly args: readonly [payload: { readonly id: string; readonly issueUrl: string | null }];
        readonly result: SentAddonRequestIpcRecord;
    };
    'sent-requests:delete': { readonly args: readonly [id: string]; readonly result: { deleted: boolean } };
    'addons:credentials-status': { readonly args: readonly [addonId: string]; readonly result: AddonCredentialsStatusIpcResult };
    'addons:credentials-set': {
        readonly args: readonly [payload: { readonly addonId: string; readonly key: string; readonly value: string }];
        readonly result: void;
    };
    'addons:credentials-delete': {
        readonly args: readonly [payload: { readonly addonId: string; readonly key: string }];
        readonly result: void;
    };
    'addons:task-run': { readonly args: readonly [params: RunAddonTaskIpcInput]; readonly result: AddonTaskRecord };
    'addons:task-cancel': { readonly args: readonly [payload: { readonly taskId: string }]; readonly result: boolean };
    'addons:task-list': { readonly args: readonly []; readonly result: AddonTaskListSnapshot };
    'addons:list-items': {
        readonly args: readonly [payload: { readonly gameKey: string; readonly addonId: string }];
        readonly result: GameAddonItemsSnapshot;
    };
    'addons:delete-item': {
        readonly args: readonly [payload: { readonly gameKey: string; readonly addonId: string; readonly categoryId: string; readonly itemId: string }];
        readonly result: GameAddonItemsDeleteResult;
    };
    'addons:clean-deployed': {
        readonly args: readonly [payload: { readonly gameKey: string; readonly addonId: string }];
        readonly result: GameAddonItemsSnapshot;
    };
}

export interface IpcSendChannelMap {
    'launch-yume': readonly [data: { readonly gameKey: string; readonly exePath?: string }];
    'reveal-game': readonly [path: string];
    'open-path': readonly [path: string];
    'open-folder': readonly [];
    'save-editor:open-window': readonly [gameKey: string];
    'set-minimize-to-tray': readonly [enabled: boolean];
}

export interface IpcEventChannelMap {
    'boot-status': BootStatusPayload;
    'app-update-status': AppUpdateStatusPayload;
    'game-stopped': GameStoppedPayload;
    'game-playtime-updated': GamePlaytimeUpdatedPayload;
    'save-editor:load-progress': SaveLoadProgressPayload;
    'save-editor:translate-progress': SaveEditorTranslateProgressPayload;
    'save-editor:bergamot-download-progress': BergamotDownloadProgressEvent;
    'addons:install-progress': AddonInstallProgressEvent;
    'addons:task-event': AddonTaskEvent;
}

type InvokeMethod<K extends keyof IpcInvokeChannelMap> = (
    ...args: IpcInvokeChannelMap[K]['args']
) => Promise<IpcInvokeChannelMap[K]['result']>;

type SendMethod<K extends keyof IpcSendChannelMap> = (
    ...args: IpcSendChannelMap[K]
) => void;

type EventListenerMethod<K extends keyof IpcEventChannelMap> = (
    callback: (payload: IpcEventChannelMap[K]) => void
) => () => void;

export interface ElectronAPI {
    // App Bootstrap & Configuration
    bootstrapApp: InvokeMethod<'bootstrap-app'>;
    checkConfig: InvokeMethod<'check-config'>;
    setupLibrary: InvokeMethod<'setup-library'>;
    updateLibraryConfig: InvokeMethod<'update-library-config'>;
    setFolderAlias: (
        folderPath: IpcInvokeChannelMap['library:set-folder-alias']['args'][0]['folderPath'],
        alias: IpcInvokeChannelMap['library:set-folder-alias']['args'][0]['alias']
    ) => Promise<IpcInvokeChannelMap['library:set-folder-alias']['result']>;
    addLibraryPath: InvokeMethod<'library:add-path'>;
    removeLibraryPath: InvokeMethod<'library:remove-path'>;
    changeLibraryPath: InvokeMethod<'library:change-path'>;

    // Library & Games
    getGames: InvokeMethod<'get-games'>;
    getCategoryTree: InvokeMethod<'get-category-tree'>;
    createCategory: InvokeMethod<'create-category'>;
    renameCategory: InvokeMethod<'rename-category'>;
    deleteCategory: InvokeMethod<'delete-category'>;
    assignGameCategories: InvokeMethod<'assign-game-categories'>;
    removeGameCategory: InvokeMethod<'remove-game-category'>;

    // Game Actions
    launchYume: SendMethod<'launch-yume'>;
    renameGame: InvokeMethod<'rename-game'>;
    revealGame: SendMethod<'reveal-game'>;
    openPath: SendMethod<'open-path'>;
    deleteGame: InvokeMethod<'delete-game'>;
    addManualGame: InvokeMethod<'library:add-manual-game'>;

    // Settings & Utils
    getSaveFolder: InvokeMethod<'get-save-folder'>;
    openSaveFolder: InvokeMethod<'save-folder:open'>;
    selectSaveFolder: InvokeMethod<'save-editor:select-directory'>;
    exportSaveJson?: InvokeMethod<'save-editor:export-json'>;
    setSaveFolderOverride: InvokeMethod<'save-editor:set-save-folder-override'>;
    toggleFavorite: InvokeMethod<'toggle-favorite'>;
    hideGame: InvokeMethod<'hide-game'>;
    unhideGame: InvokeMethod<'unhide-game'>;
    listHiddenGames: InvokeMethod<'list-hidden-games'>;
    openFolder: SendMethod<'open-folder'>;
    getDefaultPath: InvokeMethod<'get-default-path'>;
    getIcon: InvokeMethod<'get-icon'>;
    getAppVersion: InvokeMethod<'get-app-version'>;
    openExternalUrl: InvokeMethod<'open-external-url'>;

    // App Updates
    logAppUpdateDebug: InvokeMethod<'log-app-update-debug'>;
    checkForAppUpdate: InvokeMethod<'update:check'>;
    startAppUpdateDownload: InvokeMethod<'start-app-update-download'>;
    restartAndInstallAppUpdate: InvokeMethod<'restart-and-install-app-update'>;
    scheduleAppUpdateNextLaunch: InvokeMethod<'schedule-app-update-next-launch'>;
    beginDeferredAppUpdateInstall: InvokeMethod<'begin-deferred-app-update-install'>;
    openAppUpdateDownloadPage: InvokeMethod<'open-app-update-download-page'>;

    // Internationalization (i18n)
    getLanguageState: InvokeMethod<'get-language-state'>;
    getLanguagePackManifest: InvokeMethod<'get-language-pack-manifest'>;
    installLanguagePack: InvokeMethod<'install-language-pack'>;

    // Save Editor
    listSaveFiles: InvokeMethod<'save-editor:list-files'>;
    loadSaveData: InvokeMethod<'save-editor:load-data'>;
    loadSaveTab: InvokeMethod<'save-editor:load-tab'>;
    cancelLoadSaveData: InvokeMethod<'save-editor:cancel-load'>;
    onSaveLoadProgress: EventListenerMethod<'save-editor:load-progress'>;
    writeSaveData: InvokeMethod<'save-editor:write-data'>;
    clearSaveEs3Password: InvokeMethod<'save-editor:clear-es3-password'>;
    renameSaveFile: InvokeMethod<'save-editor:rename-file'>;
    deleteSaveFile: InvokeMethod<'save-editor:delete-file'>;
    openSaveEditorWindow: (...args: IpcSendChannelMap['save-editor:open-window']) => Promise<void>;
    translateBatch: (
        texts: IpcInvokeChannelMap['save-editor:translate-batch']['args'][0]['texts'],
        targetLang: IpcInvokeChannelMap['save-editor:translate-batch']['args'][0]['targetLang'],
        options?: IpcInvokeChannelMap['save-editor:translate-batch']['args'][0]['options']
    ) => Promise<IpcInvokeChannelMap['save-editor:translate-batch']['result']>;
    cancelTranslateBatch: InvokeMethod<'save-editor:cancel-translate'>;
    onTranslateProgress: EventListenerMethod<'save-editor:translate-progress'>;
    loadTranslations: InvokeMethod<'save-editor:load-translations'>;
    saveTranslations: (
        lang: IpcInvokeChannelMap['save-editor:save-translations']['args'][0]['lang'],
        translations: IpcInvokeChannelMap['save-editor:save-translations']['args'][0]['translations']
    ) => Promise<IpcInvokeChannelMap['save-editor:save-translations']['result']>;
    getTranslationConfig: InvokeMethod<'save-editor:get-translation-config'>;
    updateTranslationConfig: InvokeMethod<'save-editor:update-translation-config'>;
    testTranslationProvider: InvokeMethod<'save-editor:test-translation-provider'>;
    getTranslationCacheStats: InvokeMethod<'save-editor:get-translation-cache-stats'>;
    clearTranslationCache: InvokeMethod<'save-editor:clear-translation-cache'>;
    listBergamotModels: InvokeMethod<'save-editor:bergamot-list-models'>;
    downloadBergamotModel: InvokeMethod<'save-editor:bergamot-download-model'>;
    cancelBergamotDownload: InvokeMethod<'save-editor:bergamot-cancel-download'>;
    deleteBergamotModel: InvokeMethod<'save-editor:bergamot-delete-model'>;
    getBergamotRuntimeStatus: InvokeMethod<'save-editor:bergamot-runtime-status'>;
    unloadBergamotWorker: InvokeMethod<'save-editor:bergamot-unload'>;
    onBergamotDownloadProgress: EventListenerMethod<'save-editor:bergamot-download-progress'>;

    // System Startup & Tray Settings
    isDev: InvokeMethod<'is-dev'>;
    setAutoLaunch: InvokeMethod<'set-auto-launch'>;
    getAutoLaunch: InvokeMethod<'get-auto-launch'>;
    setMinimizeToTray: SendMethod<'set-minimize-to-tray'>;

    // Add-ons Platform
    listAddonCatalog: InvokeMethod<'addons:list-catalog'>;
    listInstalledAddons: InvokeMethod<'addons:list-installed'>;
    listAddonsForGame: InvokeMethod<'addons:list-for-game'>;
    installAddon: InvokeMethod<'addons:install'>;
    importAddonArchive: InvokeMethod<'addons:import-archive'>;
    hasAddonData: InvokeMethod<'addons:has-data'>;
    uninstallAddon: InvokeMethod<'addons:uninstall'>;
    setAddonPinned: (
        addonId: IpcInvokeChannelMap['addons:set-pin']['args'][0]['addonId'],
        pinned: IpcInvokeChannelMap['addons:set-pin']['args'][0]['pinned']
    ) => Promise<IpcInvokeChannelMap['addons:set-pin']['result']>;
    setAddonAutoUpdate: (
        addonId: IpcInvokeChannelMap['addons:set-auto-update']['args'][0]['addonId'],
        autoUpdate: IpcInvokeChannelMap['addons:set-auto-update']['args'][0]['autoUpdate']
    ) => Promise<IpcInvokeChannelMap['addons:set-auto-update']['result']>;
    pickAddonExternalExecutable: InvokeMethod<'addons:pick-external-executable'>;
    clearAddonExternalExecutable: InvokeMethod<'addons:clear-external-executable'>;
    setGameAddonConfig: (
        gameKey: IpcInvokeChannelMap['addons:set-game-config']['args'][0]['gameKey'],
        config: IpcInvokeChannelMap['addons:set-game-config']['args'][0]['config']
    ) => Promise<IpcInvokeChannelMap['addons:set-game-config']['result']>;
    removeGameAddonConfig: (
        gameKey: IpcInvokeChannelMap['addons:remove-game-config']['args'][0]['gameKey'],
        addonId: IpcInvokeChannelMap['addons:remove-game-config']['args'][0]['addonId']
    ) => Promise<IpcInvokeChannelMap['addons:remove-game-config']['result']>;
    getAddonDoc: InvokeMethod<'addons:get-doc'>;
    onAddonInstallProgress: EventListenerMethod<'addons:install-progress'>;
    listSentAddonRequests: InvokeMethod<'sent-requests:list'>;
    createSentAddonRequest: InvokeMethod<'sent-requests:create'>;
    updateSentAddonRequestIssueUrl: (
        id: IpcInvokeChannelMap['sent-requests:update-issue-url']['args'][0]['id'],
        issueUrl: IpcInvokeChannelMap['sent-requests:update-issue-url']['args'][0]['issueUrl']
    ) => Promise<IpcInvokeChannelMap['sent-requests:update-issue-url']['result']>;
    deleteSentAddonRequest: InvokeMethod<'sent-requests:delete'>;
    getAddonCredentialsStatus: InvokeMethod<'addons:credentials-status'>;
    setAddonCredential: (
        addonId: IpcInvokeChannelMap['addons:credentials-set']['args'][0]['addonId'],
        key: IpcInvokeChannelMap['addons:credentials-set']['args'][0]['key'],
        value: IpcInvokeChannelMap['addons:credentials-set']['args'][0]['value']
    ) => Promise<IpcInvokeChannelMap['addons:credentials-set']['result']>;
    deleteAddonCredential: (
        addonId: IpcInvokeChannelMap['addons:credentials-delete']['args'][0]['addonId'],
        key: IpcInvokeChannelMap['addons:credentials-delete']['args'][0]['key']
    ) => Promise<IpcInvokeChannelMap['addons:credentials-delete']['result']>;
    runAddonTask: InvokeMethod<'addons:task-run'>;
    cancelAddonTask: (
        taskId: IpcInvokeChannelMap['addons:task-cancel']['args'][0]['taskId']
    ) => Promise<IpcInvokeChannelMap['addons:task-cancel']['result']>;
    listAddonTasks: InvokeMethod<'addons:task-list'>;
    onAddonTaskEvent: EventListenerMethod<'addons:task-event'>;
    listGameAddonItems: (
        gameKey: IpcInvokeChannelMap['addons:list-items']['args'][0]['gameKey'],
        addonId: IpcInvokeChannelMap['addons:list-items']['args'][0]['addonId']
    ) => Promise<IpcInvokeChannelMap['addons:list-items']['result']>;
    deleteGameAddonItem: (
        gameKey: IpcInvokeChannelMap['addons:delete-item']['args'][0]['gameKey'],
        addonId: IpcInvokeChannelMap['addons:delete-item']['args'][0]['addonId'],
        categoryId: IpcInvokeChannelMap['addons:delete-item']['args'][0]['categoryId'],
        itemId: IpcInvokeChannelMap['addons:delete-item']['args'][0]['itemId']
    ) => Promise<IpcInvokeChannelMap['addons:delete-item']['result']>;
    cleanGameAddonDeployment: (
        gameKey: IpcInvokeChannelMap['addons:clean-deployed']['args'][0]['gameKey'],
        addonId: IpcInvokeChannelMap['addons:clean-deployed']['args'][0]['addonId']
    ) => Promise<IpcInvokeChannelMap['addons:clean-deployed']['result']>;

    // Event Listeners (Callbacks)
    onBootStatus: EventListenerMethod<'boot-status'>;
    onAppUpdateStatus: EventListenerMethod<'app-update-status'>;
    onGameStopped: EventListenerMethod<'game-stopped'>;
    onGamePlaytimeUpdated: EventListenerMethod<'game-playtime-updated'>;
}

export type IpcBridgeAPI = {
    [K in keyof ElectronAPI]: K extends 'openSaveEditorWindow'
        ? ElectronAPI[K]
        : ElectronAPI[K] extends (...args: infer A) => Promise<infer R>
            ? (...args: A) => Promise<IpcWireResponse<R>>
            : ElectronAPI[K];
};

declare global {
    interface Window {
        electronAPI: ElectronAPI;
        __yumeshelfBridge?: IpcBridgeAPI;
    }
}
