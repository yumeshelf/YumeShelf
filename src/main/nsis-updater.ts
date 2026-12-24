import * as http from 'node:http';
import * as https from 'node:https';
import { NsisUpdater } from 'electron-updater';
import type { downloadFile, DownloadFileFs } from './core/http-download';
import type { PlatformInput } from '../shared/path-subsumption';
import {
    sanitizeHttpsReleaseUrl,
    type AppUpdateSummary,
    type AppUpdateSummaryInput,
    type DeferredInstallPrepareResult,
    type DeferredInstallRunResult
} from './app-updates/release-utils';
import type { AppUpdateStatusPayload } from '../shared/types/ipc';
import type { CheckUpdateResult } from './nsis-updater/check';
import type { DownloadReleaseMetadata } from './nsis-updater/download';
import type { InstallActionResult, ScheduleInstallResult } from './nsis-updater/install';
import { createInstallerHandoff, type ReleaseMetadataOverride } from './nsis-updater/installer-handoff';
import {
    resolveUpdaterRuntime,
    delay,
    isFakeVersionRun,
    normalizeText,
    toBoolean,
    type UpdaterRuntimeInfo
} from './nsis-updater/runtime';
import {
    createStateFiles,
    type DownloadedState,
    type DownloadUpdateActionResult,
    type FeedOverride,
    type NsisUpdaterWithRuntime,
    type UpdaterState
} from './nsis-updater/state-files';
import { normalizeDownloadedState, sha512FileBase64, type NsisUpdateInfoLike } from './nsis-updater/update-info';
import { attachUpdaterEventLogging } from './nsis-updater/updater-events';
import { setupUpdateFlow } from './nsis-updater/update-flow';

export { isFakeVersionRun };

const VERBOSE_UPDATE_LOG = process.env.YUMESHELF_UPDATE_DEBUG === '1';

export interface NsisUpdaterAppLike extends Pick<Electron.App, 'getVersion' | 'quit'> {
    isPackaged: boolean;
}

export interface NsisUpdaterServiceConfig {
    app: NsisUpdaterAppLike;
    appendUpdateLog: (message: string) => Promise<void> | void;
    broadcastStatus: (payload: AppUpdateStatusPayload) => void;
    compareVersions: (a: string, b: string) => number;
    ensureDir: (dirPath: string) => Promise<void>;
    releasePageUrl: string;
    resolveFeedOverride?: (options: { currentVersion: string; runtime: UpdaterRuntimeInfo }) => Promise<FeedOverride | null>;
    updateCacheDir: string;
    postUpdateMarkerFile: string;
    downloadFileImpl?: typeof downloadFile;
    httpClient?: Pick<typeof http, 'get'>;
    httpsClient?: Pick<typeof https, 'get'>;
    downloadFs?: DownloadFileFs;
    renameFn?: (src: string, dest: string) => Promise<void>;
    targetPlatform?: PlatformInput;
    downloadTimeoutMs?: number;
}

export interface NsisUpdaterService {
    beginDeferredInstallOnLaunch: () => Promise<DeferredInstallRunResult>;
    checkForUpdates: () => Promise<CheckUpdateResult>;
    clearDeferredInstallState: () => Promise<void>;
    createUpdater: () => NsisUpdaterWithRuntime;
    downloadUpdate: (releaseMetadata?: DownloadReleaseMetadata) => Promise<DownloadUpdateActionResult>;
    installDownloadedUpdateNow: (releaseMetadata?: ReleaseMetadataOverride) => Promise<InstallActionResult>;
    prepareDeferredInstallOnLaunch: () => Promise<DeferredInstallPrepareResult>;
    readDeferredInstallState: () => Promise<DownloadedState | null>;
    resolveRuntime: () => UpdaterRuntimeInfo;
    runDeferredInstallOnLaunch: () => Promise<DeferredInstallRunResult>;
    scheduleInstallOnNextLaunch: (releaseMetadata?: ReleaseMetadataOverride) => Promise<ScheduleInstallResult>;
    summarizeUpdateState: (updateState?: AppUpdateSummaryInput | null) => AppUpdateSummary;
}

export function createNsisUpdaterService({
    app,
    appendUpdateLog,
    broadcastStatus,
    compareVersions,
    ensureDir,
    releasePageUrl,
    resolveFeedOverride,
    updateCacheDir,
    postUpdateMarkerFile,
    downloadFileImpl,
    httpClient,
    httpsClient,
    downloadFs,
    renameFn,
    targetPlatform,
    downloadTimeoutMs
}: NsisUpdaterServiceConfig): NsisUpdaterService {
    // Shared State Contract
    const state: UpdaterState = {
        updater: null,
        latestUpdateInfo: null,
        latestDownloadedEvent: null,
        activeDownloadPromise: null,
        updaterFeedKey: null
    };

    function resolveRuntime(): UpdaterRuntimeInfo {
        return resolveUpdaterRuntime(app, isFakeVersionRun);
    }

    function forward(level: string, message: unknown): void {
        if (level === 'debug' && !VERBOSE_UPDATE_LOG) return;
        const text = normalizeText(message, '');
        if (!text) return;
        void appendUpdateLog(`nsis-updater:${level} ${text}`);
    }

    function createUpdaterLogger() {
        return {
            debug(message: unknown) {
                forward('debug', message);
            },
            error(message: unknown) {
                forward('error', message);
            },
            info(message: unknown) {
                forward('info', message);
            },
            warn(message: unknown) {
                forward('warn', message);
            }
        };
    }

    function summarizeUpdateState(updateState: AppUpdateSummaryInput | null = {}): AppUpdateSummary {
        const s = updateState ?? {};
        return {
            available: toBoolean(s.available),
            canSelfUpdate: toBoolean(s.canSelfUpdate),
            deferredUntilNextLaunch: toBoolean(s.deferredUntilNextLaunch),
            downloadable: toBoolean(s.downloadable),
            downloadReady: toBoolean(s.downloadReady),
            releaseName: normalizeText(s.releaseName, ''),
            releaseNotes: normalizeText(s.releaseNotes, ''),
            releaseUrl: sanitizeHttpsReleaseUrl(s.releaseUrl, releasePageUrl),
            selfApplicable: toBoolean(s.selfApplicable),
            version: normalizeText(s.version, '')
        };
    }

    function emitStatus(payload: AppUpdateStatusPayload): void {
        if (typeof broadcastStatus === 'function') {
            broadcastStatus({
                scope: 'app-update',
                timestamp: Date.now(),
                ...payload
            });
        }
    }

    const stateFiles = createStateFiles({
        appendUpdateLog,
        normalizeDownloadedState,
        targetPlatform,
        updateCacheDir,
        verifyInstallerHash: sha512FileBase64
    });

    const {
        clearDeferredInstallState,
        readDeferredInstallState
    } = stateFiles;

    function summarizeReadyUpdateFromState(stateObj: DownloadedState, patch: Partial<AppUpdateSummary> = {}): AppUpdateSummary {
        return summarizeUpdateState({
            available: true,
            canSelfUpdate: true,
            deferredUntilNextLaunch: !!patch.deferredUntilNextLaunch,
            downloadable: true,
            downloadReady: true,
            releaseName: stateObj.releaseName,
            releaseNotes: stateObj.releaseNotes,
            releaseUrl: stateObj.releaseUrl || releasePageUrl,
            selfApplicable: true,
            version: stateObj.version,
            ...patch
        });
    }

    const installerHandoff = createInstallerHandoff({
        app,
        appendUpdateLog,
        delay,
        emitStatus,
        postUpdateMarkerFile,
        releasePageUrl
    });

    function createUpdater(): NsisUpdaterWithRuntime {
        if (state.updater) return state.updater;

        const updater: NsisUpdaterWithRuntime = new NsisUpdater();
        state.updater = updater;
        updater.logger = createUpdaterLogger();
        updater.autoDownload = false;
        updater.autoInstallOnAppQuit = false;
        updater.autoRunAppAfterInstall = true;
        updater.allowPrerelease = String(app.getVersion() || '').includes('-');
        updater.disableWebInstaller = true;

        const runtime = resolveUpdaterRuntime(app, isFakeVersionRun);
        if (runtime.usesDevConfig) {
            updater.forceDevUpdateConfig = true;
        }
        updater.__yumeshelfRuntime = runtime;

        if (VERBOSE_UPDATE_LOG) {
            void appendUpdateLog(`nsis-updater created current=${app.getVersion()} allowPrerelease=${updater.allowPrerelease}`);
        }
        attachUpdaterEventLogging({
            appendUpdateLog,
            latestDownloadedEventRef: {
                get: () => state.latestDownloadedEvent,
                set: (value: unknown) => {
                    state.latestDownloadedEvent = value;
                }
            },
            latestUpdateInfoRef: {
                get: () => state.latestUpdateInfo,
                set: (value: NsisUpdateInfoLike | null) => {
                    state.latestUpdateInfo = value;
                }
            },
            updater
        });

        return updater;
    }

    async function configureUpdaterFeed(runtime: UpdaterRuntimeInfo): Promise<{
        feedOverride: FeedOverride | null;
        updater: NsisUpdaterWithRuntime;
    }> {
        const nsisUpdater = createUpdater();
        let feedOverride: FeedOverride | null = null;

        if (typeof resolveFeedOverride === 'function') {
            try {
                feedOverride = await resolveFeedOverride({
                    currentVersion: app.getVersion(),
                    runtime
                });
            } catch (error: unknown) {
                const errObj = typeof error === 'object' && error !== null ? (error as { stack?: unknown }) : null;
                await appendUpdateLog(`nsis-updater feed-override-error error=${String(errObj?.stack || error || '')}`);
            }
        }

        if (feedOverride?.provider === 'generic' && feedOverride?.url) {
            const desiredFeedKey = `generic:${feedOverride.url}`;
            if (state.updaterFeedKey !== desiredFeedKey) {
                nsisUpdater.setFeedURL({
                    provider: 'generic',
                    url: feedOverride.url,
                    useMultipleRangeRequest: false
                });
                state.updaterFeedKey = desiredFeedKey;
            }

            if (VERBOSE_UPDATE_LOG) {
                await appendUpdateLog(`nsis-updater feed-config current=${app.getVersion()} runtime=${runtime.channel} provider=generic url=${feedOverride.url} target=${normalizeText(feedOverride.release?.version, '')} tag=${normalizeText(feedOverride.release?.tagName, '')}`);
            }
            return {
                feedOverride,
                updater: nsisUpdater
            };
        }

        state.updaterFeedKey ??= runtime.usesDevConfig ? 'dev-config' : `publish:${runtime.provider}`;
        if (VERBOSE_UPDATE_LOG) {
            await appendUpdateLog(`nsis-updater feed-config current=${app.getVersion()} runtime=${runtime.channel} provider=${runtime.provider} mode=${runtime.usesDevConfig ? 'dev-config' : 'publish-config'}`);
        }
        return {
            feedOverride: null,
            updater: nsisUpdater
        };
    }

    // Initialize Flow Submodule
    const flow = setupUpdateFlow({
        app,
        compareVersions,
        ensureDir,
        releasePageUrl,
        postUpdateMarkerFile,
        updateCacheDir,
        state,
        stateFiles,
        installerHandoff,
        emitStatus,
        summarizeUpdateState,
        summarizeReadyUpdateFromState,
        createUpdater,
        configureUpdaterFeed,
        resolveRuntime,
        appendUpdateLog,
        VERBOSE_UPDATE_LOG,
        downloadFileImpl,
        httpClient,
        httpsClient,
        downloadFs,
        renameFn,
        targetPlatform,
        downloadTimeoutMs
    });

    async function checkForUpdates() {
        return flow.checkForUpdates();
    }

    async function downloadUpdate(releaseMetadata: DownloadReleaseMetadata = {}) {
        return flow.downloadUpdate(releaseMetadata);
    }

    async function installDownloadedUpdateNow(releaseMetadata: ReleaseMetadataOverride = {}) {
        return flow.installDownloadedUpdateNow(releaseMetadata);
    }

    async function scheduleInstallOnNextLaunch(releaseMetadata: ReleaseMetadataOverride = {}) {
        return flow.scheduleInstallOnNextLaunch(releaseMetadata);
    }

    async function prepareDeferredInstallOnLaunch() {
        return flow.prepareDeferredInstallOnLaunch();
    }

    async function beginDeferredInstallOnLaunch() {
        return flow.beginDeferredInstallOnLaunch();
    }

    async function runDeferredInstallOnLaunch() {
        return flow.beginDeferredInstallOnLaunch();
    }

    return {
        beginDeferredInstallOnLaunch,
        checkForUpdates,
        clearDeferredInstallState,
        createUpdater,
        downloadUpdate,
        installDownloadedUpdateNow,
        prepareDeferredInstallOnLaunch,
        readDeferredInstallState,
        resolveRuntime,
        runDeferredInstallOnLaunch,
        scheduleInstallOnNextLaunch,
        summarizeUpdateState
    };
}
