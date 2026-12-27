import { redactSecrets } from '@yumeshelf/translator';
import { appendRotatingLogLine } from '../core/shared-io';
import { formatSanitizedErrorForLog, sanitizeUserPaths } from '../../shared/path-sanitizer';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    formatStackedReleaseNotes,
    getReleaseDisplayName,
    normalizeReleaseNotesForReview,
    sanitizeHttpsReleaseUrl,
    shouldIncludePrereleaseReleases,
    type AppUpdateSummary,
    type AppUpdateSummaryInput
} from './release-utils';
import type { FeedResolver } from './feed-resolver';
import type { RuntimeUpdateStrategy } from './runtime-strategy';
import type { AppUpdateCheckResult, AppUpdaterStrategy } from './updater-strategy';
import { NoopUpdaterStrategy } from './updater-strategy';

export const VERBOSE_UPDATE_LOG = process.env.YUMESHELF_UPDATE_DEBUG === '1';

export interface AppUpdateLogContext {
    updateCacheDir: string;
    updateLogFile: string;
    maxLogBytes?: number;
}

export interface AppUpdateStrategyHolder {
    updaterStrategy?: AppUpdaterStrategy | null;
}

export interface AppUpdateEnrichContext {
    app: { getVersion(): string };
    resolver: Pick<FeedResolver, 'resolveNewerReleases'>;
    updateCacheDir: string;
    updateLogFile: string;
}

export async function appendUpdateLog(context: AppUpdateLogContext, message: string): Promise<void> {
    try {
        const line = `[${new Date().toISOString()}] ${sanitizeUserPaths(redactSecrets(message))}\n`;
        await appendRotatingLogLine(context.updateLogFile, line, {
            dirPath: context.updateCacheDir,
            maxBytes: context.maxLogBytes
        });
    } catch {
        // Non-blocking diagnostic sink: log I/O failures must not abort updater flows.
    }
}

export async function appendVerboseUpdateLog(context: AppUpdateLogContext, message: string): Promise<void> {
    if (!VERBOSE_UPDATE_LOG) return;
    await appendUpdateLog(context, message);
}

export async function logDebug(context: AppUpdateLogContext, message: string): Promise<void> {
    await appendVerboseUpdateLog(context, `debug ${message}`);
}

export function getEffectiveUpdaterStrategy(context: AppUpdateStrategyHolder | null | undefined): AppUpdaterStrategy {
    if (!context?.updaterStrategy) return new NoopUpdaterStrategy();
    return context.updaterStrategy;
}

export function summarizeAppUpdate(context: AppUpdateStrategyHolder, update: AppUpdateSummaryInput | null | undefined): AppUpdateSummary {
    const updater = getEffectiveUpdaterStrategy(context);
    return updater.summarizeUpdateState({
        available: !!update?.available,
        canSelfUpdate: !!update?.canSelfUpdate,
        deferredUntilNextLaunch: !!update?.deferredUntilNextLaunch,
        downloadable: !!update?.downloadable,
        downloadReady: !!update?.downloadReady,
        releaseName: update?.releaseName ? String(update.releaseName) : '',
        releaseNotes: normalizeReleaseNotesForReview(update?.releaseNotes || ''),
        releaseUrl: sanitizeHttpsReleaseUrl(update?.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL),
        selfApplicable: !!update?.selfApplicable,
        version: update?.version ? String(update.version) : ''
    });
}

export async function enrichUpdateInfo(
    context: AppUpdateEnrichContext,
    update: AppUpdateCheckResult,
    runtimeStrategy: Pick<RuntimeUpdateStrategy, 'channel'>
): Promise<AppUpdateCheckResult> {
    const enriched: AppUpdateCheckResult = {
        ...update,
        available: !!update?.available,
        canSelfUpdate: !!update?.canSelfUpdate,
        deferredUntilNextLaunch: !!update?.deferredUntilNextLaunch,
        downloadable: !!update?.downloadable,
        downloadReady: !!update?.downloadReady,
        fallbackReason: update?.fallbackReason ? String(update.fallbackReason) : null,
        releaseName: update?.releaseName ? String(update.releaseName) : '',
        releaseNotes: normalizeReleaseNotesForReview(update?.releaseNotes || ''),
        releaseUrl: sanitizeHttpsReleaseUrl(update?.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL),
        selfApplicable: !!update?.selfApplicable,
        source: update?.source ? String(update.source) : runtimeStrategy.channel,
        version: update?.version ? String(update.version) : null
    };

    if (!enriched.available || !enriched.version) {
        return enriched;
    }

    if (runtimeStrategy.channel === 'nsis' || runtimeStrategy.channel === 'mac') {
        try {
            const newerReleases = await context.resolver.resolveNewerReleases(
                context.app.getVersion(),
                enriched.version,
                { includePrerelease: shouldIncludePrereleaseReleases(context.app.getVersion(), enriched.version) }
            );
            if (newerReleases.length > 0) {
                enriched.releaseName = getReleaseDisplayName(newerReleases[0]);
                enriched.releaseNotes = formatStackedReleaseNotes(newerReleases);
                enriched.releaseUrl = sanitizeHttpsReleaseUrl(newerReleases[0].htmlUrl, enriched.releaseUrl);
            }
        } catch (error: unknown) {
            await appendUpdateLog(context, `enrichUpdateInfo release-refresh-failed error=${formatSanitizedErrorForLog(error)}`);
        }
    }

    return enriched;
}
