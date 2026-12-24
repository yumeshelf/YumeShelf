import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import type { downloadFile, DownloadFileFs } from '../core/http-download';
import type { PlatformInput } from '../../shared/path-subsumption';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import { ensureDir } from '../core/shared-io';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    compareAppReleaseVersions,
    defaultDeferredInstallLifecycle,
    formatDefaultAppUpdateSummary,
    pickExpectedSha512,
    type AppUpdateSummary,
    type AppUpdateSummaryInput,
    type DeferredInstallPrepareResult,
    type DeferredInstallRunResult
} from './release-utils';
import {
    createNsisUpdaterService,
    type NsisUpdaterAppLike,
    type NsisUpdaterService
} from '../nsis-updater';
import type { FeedRuntimeInfo, PackagedFeedOverride } from './feed-resolver';
import { MacUpdaterStrategyAdapter } from './mac-strategy';

export {
    MacUpdaterStrategyAdapter,
    pickExpectedSha512,
    defaultDeferredInstallLifecycle,
    formatDefaultAppUpdateSummary
};

export interface AppUpdateCheckResult {
    attempted: boolean;
    available: boolean;
    actionState?: 'ready' | 'scheduled' | 'failed' | 'installed';
    artifactFileName?: string;
    artifactUrl?: string;
    canSelfUpdate?: boolean;
    checksumSha256?: string | null;
    checksumSha512?: string | null;
    deferredUntilNextLaunch?: boolean;
    downloadable?: boolean;
    downloadReady?: boolean;
    error?: string | null;
    fallbackReason?: string | null;
    manifest?: unknown;
    offline?: boolean;
    provider?: string;
    releaseName?: string;
    releaseNotes?: string;
    releaseUrl?: string;
    selfApplicable?: boolean;
    source?: string;
    timedOut?: boolean;
    version?: string | null;
}

export interface AppUpdaterActionResult {
    ok: boolean;
    reason?: string;
    error?: string;
    alreadyReady?: boolean;
    installerPath?: string;
    artifactPath?: string;
    update?: AppUpdateSummary;
    [key: string]: any;
}

export interface AppUpdaterReleaseMetadata {
    fromVersion?: string;
    releaseName?: string;
    releaseNotes?: string;
    releaseUrl?: string;
    version?: string | null;
}

export interface AppUpdaterStrategyApp extends NsisUpdaterAppLike {
    getPath(name: 'userData'): string;
}

export interface AppUpdaterStrategyOptions {
    app?: AppUpdaterStrategyApp;
    broadcastStatus?: (status: AppUpdateStatusPayload) => void;
    updateCacheDir?: string;
    feedUrl?: string;
    resolveFeedOverride?: (options: { currentVersion: string; runtime: FeedRuntimeInfo }) => Promise<PackagedFeedOverride | null>;
    compareVersions?: (a: string, b: string) => number;
    execCommand?: (command: string, args: string[], options?: Record<string, unknown>) => Promise<{ stdout: string; stderr: string; exitCode?: number }>;
    downloadTimeoutMs?: number;
    fetch?: typeof fetch;
    downloadFile?: typeof downloadFile;
    httpClient?: Pick<typeof http, 'get'>;
    httpsClient?: Pick<typeof https, 'get'>;
    downloadFs?: DownloadFileFs;
    renameFn?: (src: string, dest: string) => Promise<void>;
    targetPlatform?: PlatformInput;
    appendUpdateLog?: (message: string) => Promise<void> | void;
    ensureDir?: (dirPath: string) => Promise<void>;
    releasePageUrl?: string;
    postUpdateMarkerFile?: string;
}

export interface AppUpdaterStrategy {
    checkForUpdates(): Promise<AppUpdateCheckResult>;
    downloadUpdate(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult>;
    installDownloadedUpdateNow(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult>;
    summarizeUpdateState(update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary;
    scheduleInstallOnNextLaunch?(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult>;
    beginDeferredInstallOnLaunch?(): Promise<DeferredInstallRunResult>;
    prepareDeferredInstallOnLaunch?(): Promise<DeferredInstallPrepareResult>;
    runDeferredInstallOnLaunch?(): Promise<DeferredInstallRunResult>;
    dispose?(): void;
}

export const UNSUPPORTED_ACTION_RESULT: AppUpdaterActionResult = Object.freeze({
    ok: false,
    reason: 'unsupported-platform'
});

export class NoopUpdaterStrategy implements AppUpdaterStrategy {
    async checkForUpdates(): Promise<AppUpdateCheckResult> {
        return {
            attempted: true,
            available: false,
            fallbackReason: 'unsupported-platform'
        };
    }

    async downloadUpdate(_releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        return UNSUPPORTED_ACTION_RESULT;
    }

    async installDownloadedUpdateNow(_releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        return UNSUPPORTED_ACTION_RESULT;
    }

    async scheduleInstallOnNextLaunch(_releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        return UNSUPPORTED_ACTION_RESULT;
    }

    async prepareDeferredInstallOnLaunch(): Promise<DeferredInstallPrepareResult> {
        return defaultDeferredInstallLifecycle.prepareDeferredInstallOnLaunch();
    }

    async beginDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        return defaultDeferredInstallLifecycle.beginDeferredInstallOnLaunch();
    }

    async runDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        return defaultDeferredInstallLifecycle.runDeferredInstallOnLaunch();
    }

    summarizeUpdateState(update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary {
        return formatDefaultAppUpdateSummary(update);
    }

    dispose(): void {
        // Safe no-op cleanup
    }
}

export class NsisUpdaterStrategyAdapter implements AppUpdaterStrategy {
    private readonly service: NsisUpdaterService | undefined;

    constructor(serviceOrOptions?: NsisUpdaterService | AppUpdaterStrategyOptions) {
        if (serviceOrOptions && 'checkForUpdates' in serviceOrOptions && typeof serviceOrOptions.checkForUpdates === 'function') {
            this.service = serviceOrOptions;
        } else if (serviceOrOptions && !('checkForUpdates' in serviceOrOptions) && serviceOrOptions.app) {
            this.service = createNsisUpdaterService({
                app: serviceOrOptions.app,
                appendUpdateLog: serviceOrOptions.appendUpdateLog || (() => {}),
                broadcastStatus: serviceOrOptions.broadcastStatus || (() => {}),
                compareVersions: serviceOrOptions.compareVersions || compareAppReleaseVersions,
                ensureDir: serviceOrOptions.ensureDir || ensureDir,
                releasePageUrl: serviceOrOptions.releasePageUrl || APP_UPDATE_RELEASE_PAGE_URL,
                resolveFeedOverride: serviceOrOptions.resolveFeedOverride,
                updateCacheDir: serviceOrOptions.updateCacheDir || path.join(serviceOrOptions.app.getPath('userData'), 'app-update-cache'),
                postUpdateMarkerFile: serviceOrOptions.postUpdateMarkerFile || path.join(serviceOrOptions.app.getPath('userData'), 'app-update-cache', 'post-update.json'),
                downloadTimeoutMs: serviceOrOptions.downloadTimeoutMs,
                downloadFileImpl: serviceOrOptions.downloadFile,
                httpClient: serviceOrOptions.httpClient,
                httpsClient: serviceOrOptions.httpsClient,
                downloadFs: serviceOrOptions.downloadFs,
                renameFn: serviceOrOptions.renameFn,
                targetPlatform: serviceOrOptions.targetPlatform
            });
        }
    }

    async checkForUpdates(): Promise<AppUpdateCheckResult> {
        if (!this.service) {
            return { attempted: true, available: false, fallbackReason: 'unsupported-platform' };
        }
        const result = await this.service.checkForUpdates();
        return {
            attempted: true,
            available: result.available,
            canSelfUpdate: result.canSelfUpdate,
            deferredUntilNextLaunch: result.deferredUntilNextLaunch,
            downloadable: result.downloadable,
            downloadReady: result.downloadReady,
            provider: result.provider,
            releaseName: result.releaseName,
            releaseNotes: result.releaseNotes,
            releaseUrl: result.releaseUrl,
            selfApplicable: result.selfApplicable,
            version: result.version
        };
    }

    async downloadUpdate(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        if (!this.service) {
            return { ok: false, reason: 'unsupported-platform' };
        }
        return this.service.downloadUpdate(releaseMetadata);
    }

    async installDownloadedUpdateNow(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        if (!this.service) {
            return { ok: false, reason: 'unsupported-platform' };
        }
        return this.service.installDownloadedUpdateNow({
            fromVersion: releaseMetadata?.fromVersion,
            releaseName: releaseMetadata?.releaseName,
            releaseNotes: releaseMetadata?.releaseNotes,
            releaseUrl: releaseMetadata?.releaseUrl,
            version: releaseMetadata?.version ?? undefined
        });
    }

    async scheduleInstallOnNextLaunch(releaseMetadata?: AppUpdaterReleaseMetadata): Promise<AppUpdaterActionResult> {
        if (!this.service) {
            return { ok: false, reason: 'unsupported-platform' };
        }
        return this.service.scheduleInstallOnNextLaunch({
            fromVersion: releaseMetadata?.fromVersion,
            releaseName: releaseMetadata?.releaseName,
            releaseNotes: releaseMetadata?.releaseNotes,
            releaseUrl: releaseMetadata?.releaseUrl,
            version: releaseMetadata?.version ?? undefined
        });
    }

    async prepareDeferredInstallOnLaunch(): Promise<DeferredInstallPrepareResult> {
        if (!this.service || typeof this.service.prepareDeferredInstallOnLaunch !== 'function') {
            return { pending: false };
        }
        return this.service.prepareDeferredInstallOnLaunch();
    }

    async beginDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        if (!this.service || typeof this.service.beginDeferredInstallOnLaunch !== 'function') {
            return { ok: false, reason: 'unsupported' };
        }
        return this.service.beginDeferredInstallOnLaunch();
    }

    async runDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        if (!this.service || typeof this.service.runDeferredInstallOnLaunch !== 'function') {
            return { ok: false, reason: 'unsupported' };
        }
        return this.service.runDeferredInstallOnLaunch();
    }

    summarizeUpdateState(update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary {
        if (this.service && typeof this.service.summarizeUpdateState === 'function') {
            return this.service.summarizeUpdateState(update);
        }
        return formatDefaultAppUpdateSummary(update);
    }

    getService(): NsisUpdaterService | undefined {
        return this.service;
    }

    dispose(): void {
        // Safe no-op cleanup
    }
}

export function createAppUpdaterStrategy(
    options?: AppUpdaterStrategyOptions,
    platform: NodeJS.Platform = process.platform
): AppUpdaterStrategy {
    if (platform === 'win32') {
        return new NsisUpdaterStrategyAdapter(options);
    }
    if (platform === 'darwin') {
        return new MacUpdaterStrategyAdapter(options);
    }
    return new NoopUpdaterStrategy();
}
