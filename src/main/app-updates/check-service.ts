import { resolveRuntimeUpdateStrategy, type RuntimeUpdateStrategy } from './runtime-strategy';
import { isFakeVersionRun, type NsisUpdaterService } from '../nsis-updater';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    sanitizeHttpsReleaseUrl,
    type AppUpdateSummary,
    type AppUpdateSummaryInput
} from './release-utils';
import { formatSanitizedErrorForLog, sanitizeUserPaths } from '../../shared/path-sanitizer';
import { isNetworkLikeError } from '../core/http-download';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import type { AppUpdateCheckResult, AppUpdaterStrategy } from './updater-strategy';
import { getEffectiveUpdaterStrategy } from './helpers';

export interface AppUpdateCheckContext {
    app: { isPackaged: boolean; getVersion(): string };
    latestKnownUpdate: AppUpdateCheckResult | null;
    platform?: NodeJS.Platform;
    appendUpdateLog(message: string): Promise<void>;
    nsisUpdaterService?: NsisUpdaterService | AppUpdaterStrategy | null;
    updaterStrategy?: AppUpdaterStrategy;
    enrichUpdateInfo(update: AppUpdateCheckResult, runtimeStrategy: RuntimeUpdateStrategy): Promise<AppUpdateCheckResult>;
    summarizeAppUpdate(update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary;
    broadcastStatus?: (payload: AppUpdateStatusPayload) => void;
}

export async function checkForAppUpdate(context: AppUpdateCheckContext): Promise<AppUpdateCheckResult> {
    const initial: AppUpdateCheckResult = {
        attempted: true,
        available: false,
        canSelfUpdate: false,
        checksumSha256: null,
        deferredUntilNextLaunch: false,
        downloadable: false,
        downloadReady: false,
        error: null,
        fallbackReason: null,
        offline: false,
        releaseName: '',
        releaseNotes: '',
        releaseUrl: APP_UPDATE_RELEASE_PAGE_URL,
        selfApplicable: false,
        source: 'unsupported',
        timedOut: false,
        version: null
    };

    try {
        const runtimeStrategy = resolveRuntimeUpdateStrategy(context.app, isFakeVersionRun);
        if (!runtimeStrategy.supportsUpdater) {
            context.latestKnownUpdate = {
                ...initial,
                fallbackReason: runtimeStrategy.manualFallbackReason,
                source: runtimeStrategy.channel
            };
            await context.appendUpdateLog(`checkForAppUpdate unsupported strategy=${JSON.stringify(runtimeStrategy)}`);
            return context.latestKnownUpdate;
        }

        const updater = getEffectiveUpdaterStrategy(context);
        const update = await updater.checkForUpdates();
        if (!update.available) {
            context.latestKnownUpdate = {
                ...initial,
                canSelfUpdate: !!update.canSelfUpdate,
                deferredUntilNextLaunch: !!update.deferredUntilNextLaunch,
                downloadable: !!update.downloadable,
                downloadReady: !!update.downloadReady,
                fallbackReason: update.fallbackReason || null,
                releaseName: update.releaseName || '',
                releaseNotes: update.releaseNotes || '',
                releaseUrl: sanitizeHttpsReleaseUrl(update.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL),
                selfApplicable: !!update.selfApplicable,
                source: update.provider === 'github' ? 'github' : runtimeStrategy.channel,
                version: update.version || null
            };
            await context.appendUpdateLog(`checkForAppUpdate no-update strategy=${JSON.stringify(runtimeStrategy)} result=${JSON.stringify(context.summarizeAppUpdate(context.latestKnownUpdate))}`);
            return context.latestKnownUpdate;
        }

        context.latestKnownUpdate = {
            ...initial,
            ...update,
            source: update.provider === 'github' ? 'github' : runtimeStrategy.channel
        };
        context.broadcastStatus?.({
            phase: 'update-available',
            update: context.latestKnownUpdate
        });

        context.latestKnownUpdate = await context.enrichUpdateInfo(context.latestKnownUpdate, runtimeStrategy);
        context.broadcastStatus?.({
            phase: 'update-available',
            update: context.latestKnownUpdate
        });
        await context.appendUpdateLog(`checkForAppUpdate available strategy=${JSON.stringify(runtimeStrategy)} result=${JSON.stringify(context.summarizeAppUpdate(context.latestKnownUpdate))}`);
        return context.latestKnownUpdate;
    } catch (error: unknown) {
        const offline = isNetworkLikeError(error);
        const errObj = typeof error === 'object' && error !== null ? (error as { message?: unknown }) : null;
        context.latestKnownUpdate = {
            ...initial,
            error: sanitizeUserPaths(String(errObj?.message || error || '')),
            fallbackReason: offline ? 'offline' : 'error',
            offline,
            source: offline ? 'offline' : 'error'
        };
        await context.appendUpdateLog(`checkForAppUpdate error=${formatSanitizedErrorForLog(error)}`);
        return context.latestKnownUpdate;
    }
}
