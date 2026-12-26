import * as path from 'node:path';
import type { AppUpdateStatusPayload } from '../shared/types/ipc';
import { ensureDir } from './core/shared-io';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    compareAppReleaseVersions,
    sanitizeHttpsReleaseUrl,
    type AppUpdateSummary,
    type AppUpdateSummaryInput,
    type DeferredInstallPrepareResult,
    type DeferredInstallRunResult
} from './app-updates/release-utils';
import { setupFeedResolver, type FeedResolver } from './app-updates/feed-resolver';
import { pruneUpdateCacheDir } from './app-updates/cache-cleanup';
import { setupPostUpdateMarker, type PostUpdateNotice } from './app-updates/post-update';
import {
    appendUpdateLog,
    appendVerboseUpdateLog,
    logDebug,
    summarizeAppUpdate,
    enrichUpdateInfo
} from './app-updates/helpers';
import { checkForAppUpdate, type AppUpdateCheckContext } from './app-updates/check-service';
import {
    startBackgroundDownload,
    restartAndInstallDownloadedUpdate,
    scheduleInstallOnNextLaunch
} from './app-updates/download-install';
import {
    createAppUpdaterStrategy,
    type AppUpdateCheckResult,
    type AppUpdaterActionResult,
    type AppUpdaterStrategy,
    type AppUpdaterStrategyApp,
    type AppUpdaterStrategyOptions
} from './app-updates/updater-strategy';
import type { RuntimeUpdateStrategy } from './app-updates/runtime-strategy';

export type {
    AppUpdateCheckResult,
    AppUpdaterActionResult,
    AppUpdaterStrategy,
    AppUpdaterStrategyOptions
} from './app-updates/updater-strategy';

export {
    createAppUpdaterStrategy,
    MacUpdaterStrategyAdapter,
    NoopUpdaterStrategy,
    NsisUpdaterStrategyAdapter
} from './app-updates/updater-strategy';

export interface AppUpdateServicesOptions {
    app: AppUpdaterStrategyApp;
    broadcastStatus: (payload: AppUpdateStatusPayload) => void;
    compareVersions: (left: string, right: string) => number;
    openExternalUrl: (url: string) => Promise<void> | void;
    startupNetworkTimeoutMs: number;
    updaterStrategy?: AppUpdaterStrategy;
    updaterOptions?: AppUpdaterStrategyOptions;
    installHandoffMarkerFile?: string;
    platform?: NodeJS.Platform;
}

export interface AppUpdateServices {
    beginDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult>;
    checkForAppUpdate(): Promise<AppUpdateCheckResult>;
    consumePostUpdateMarker(): Promise<PostUpdateNotice | null>;
    dispose(): void;
    logDebug(message: string): Promise<void>;
    openAppUpdateDownloadPage(): Promise<{ ok: boolean; releaseUrl: string }>;
    prepareDeferredInstallOnLaunch(): Promise<DeferredInstallPrepareResult>;
    restartAndInstallDownloadedUpdate(): Promise<AppUpdaterActionResult>;
    runDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult>;
    scheduleInstallOnNextLaunch(): Promise<AppUpdaterActionResult>;
    startBackgroundDownload(): Promise<AppUpdaterActionResult>;
}

interface AppUpdateContext extends AppUpdateCheckContext {
    app: AppUpdaterStrategyApp;
    broadcastStatus: (payload: AppUpdateStatusPayload) => void;
    compareVersions: (left: string, right: string) => number;
    openExternalUrl: (url: string) => Promise<void> | void;
    startupNetworkTimeoutMs: number;
    updateCacheDir: string;
    postUpdateMarkerFile: string;
    updateLogFile: string;
    resolver: FeedResolver;
    updaterStrategy: AppUpdaterStrategy;
    consumePostUpdateMarker: () => Promise<PostUpdateNotice | null>;
    appendVerboseUpdateLog: (message: string) => Promise<void>;
    logDebug: (message: string) => Promise<void>;
    checkForAppUpdate: () => Promise<AppUpdateCheckResult>;
}

export function createAppUpdateServices(options: AppUpdateServicesOptions): AppUpdateServices {
    const {
        app,
        broadcastStatus,
        compareVersions,
        openExternalUrl,
        startupNetworkTimeoutMs,
        platform = process.platform
    } = options;

    const updateCacheDir = path.join(app.getPath('userData'), 'app-update-cache');
    const postUpdateMarkerFile = path.join(updateCacheDir, 'post-update.json');
    const updateLogFile = path.join(updateCacheDir, 'portable-update.log');

    const logContext = { updateCacheDir, updateLogFile };
    const appendLog = (message: string) => appendUpdateLog(logContext, message);
    const appendVerboseLog = (message: string) => appendVerboseUpdateLog(logContext, message);
    const writeDebugLog = (message: string) => logDebug(logContext, message);

    const appPath = typeof app.getAppPath === 'function'
        ? app.getAppPath()
        : process.cwd();
    const devConfigPaths = app.isPackaged
        ? []
        : [
            path.join(appPath, 'dev-app-update.yml'),
            path.join(appPath, '..', 'dev-app-update.yml')
        ];

    const resolver = setupFeedResolver({
        startupNetworkTimeoutMs,
        appendUpdateLog: appendLog,
        appendVerboseUpdateLog: appendVerboseLog,
        isPackaged: app.isPackaged,
        devConfigPaths,
        devFeedUrlEnv: app.isPackaged ? undefined : process.env.YUMESHELF_DEV_UPDATE_FEED_URL
    });

    const { consumePostUpdateMarker } = setupPostUpdateMarker({
        app,
        postUpdateMarkerFile,
        compareVersions,
        resolver,
        appendUpdateLog: appendLog,
        appendVerboseUpdateLog: appendVerboseLog
    });

    const defaultUpdaterOptions: AppUpdaterStrategyOptions = {
        app,
        appendUpdateLog: appendLog,
        broadcastStatus,
        compareVersions: compareAppReleaseVersions,
        ensureDir,
        releasePageUrl: APP_UPDATE_RELEASE_PAGE_URL,
        resolveFeedOverride: resolver.resolveEffectiveFeedOverride,
        updateCacheDir,
        postUpdateMarkerFile,
        installHandoffMarkerFile: options.installHandoffMarkerFile,
        ...options.updaterOptions
    };

    const updater: AppUpdaterStrategy = options.updaterStrategy || createAppUpdaterStrategy(defaultUpdaterOptions, platform);

    const context: AppUpdateContext = {
        app,
        broadcastStatus,
        compareVersions,
        openExternalUrl,
        startupNetworkTimeoutMs,
        updateCacheDir,
        postUpdateMarkerFile,
        updateLogFile,
        platform,
        latestKnownUpdate: null,
        resolver,
        updaterStrategy: updater,
        consumePostUpdateMarker,
        appendUpdateLog: appendLog,
        appendVerboseUpdateLog: appendVerboseLog,
        logDebug: writeDebugLog,
        summarizeAppUpdate: (update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary => summarizeAppUpdate(context, update),
        enrichUpdateInfo: (update: AppUpdateCheckResult, runtimeStrategy: RuntimeUpdateStrategy) => enrichUpdateInfo(context, update, runtimeStrategy),
        checkForAppUpdate: () => checkForAppUpdate(context)
    };

    async function openAppUpdateDownloadPage(): Promise<{ ok: boolean; releaseUrl: string }> {
        const releaseUrl = sanitizeHttpsReleaseUrl(context.latestKnownUpdate?.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
        await openExternalUrl(releaseUrl);
        return { ok: true, releaseUrl };
    }

    return {
        beginDeferredInstallOnLaunch: () => typeof updater.beginDeferredInstallOnLaunch === 'function' ? updater.beginDeferredInstallOnLaunch() : Promise.resolve({ ok: false, reason: 'unsupported' }),
        checkForAppUpdate: () => context.checkForAppUpdate(),
        consumePostUpdateMarker: context.consumePostUpdateMarker,
        dispose: () => {
            if (typeof updater.dispose === 'function') {
                updater.dispose();
            }
        },
        logDebug: context.logDebug,
        openAppUpdateDownloadPage,
        prepareDeferredInstallOnLaunch: async () => {
            const result = typeof updater.prepareDeferredInstallOnLaunch === 'function'
                ? await updater.prepareDeferredInstallOnLaunch()
                : { pending: false };
            if (!result.pending) {
                await pruneUpdateCacheDir({
                    updateCacheDir,
                    appendUpdateLog: appendLog,
                    targetPlatform:
                        platform === 'win32' || platform === 'darwin' || platform === 'linux'
                            ? platform
                            : undefined
                });
            }
            return result;
        },
        restartAndInstallDownloadedUpdate: () => restartAndInstallDownloadedUpdate(context),
        runDeferredInstallOnLaunch: () => typeof updater.runDeferredInstallOnLaunch === 'function' ? updater.runDeferredInstallOnLaunch() : Promise.resolve({ ok: false, reason: 'unsupported' }),
        scheduleInstallOnNextLaunch: () => scheduleInstallOnNextLaunch(context),
        startBackgroundDownload: () => startBackgroundDownload(context)
    };
}
