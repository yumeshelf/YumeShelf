import * as fs from 'node:fs/promises';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    sanitizeHttpsReleaseUrl,
    shouldIncludePrereleaseReleases,
    getReleaseDisplayName,
    formatStackedReleaseNotes,
    normalizeReleaseNotesForReview
} from './release-utils';
import type { FeedResolver } from './feed-resolver';

export interface PostUpdateNotice {
    actionState: 'installed';
    available: false;
    deferredUntilNextLaunch: false;
    fromVersion: string;
    installed: true;
    installedAt: string | null;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    selfApplicable: true;
    version: string;
}

export interface PostUpdateMarkerOptions {
    app: { getVersion(): string };
    postUpdateMarkerFile: string;
    compareVersions: (left: string, right: string) => number;
    resolver: Pick<FeedResolver, 'resolveNewerReleases' | 'resolveLatestRelease'>;
    appendUpdateLog: (message: string) => Promise<void>;
    appendVerboseUpdateLog: (message: string) => Promise<void>;
}

export interface PostUpdateMarkerService {
    consumePostUpdateMarker(): Promise<PostUpdateNotice | null>;
}

export function setupPostUpdateMarker({
    app,
    postUpdateMarkerFile,
    compareVersions,
    resolver,
    appendUpdateLog,
    appendVerboseUpdateLog
}: PostUpdateMarkerOptions): PostUpdateMarkerService {
    async function consumePostUpdateMarker(): Promise<PostUpdateNotice | null> {
        const markerExists = await fs.access(postUpdateMarkerFile).then(() => true).catch(() => false);
        await appendVerboseUpdateLog(`consumePostUpdateMarker begin exists=${markerExists}`);
        if (!markerExists) {
            return null;
        }

        let marker: unknown = null;
        try {
            const rawText = await fs.readFile(postUpdateMarkerFile, 'utf8');
            const sanitizedText = rawText.replace(/^\uFEFF/, '');
            const hasBom = rawText.codePointAt(0) === 0xFEFF;
            await appendVerboseUpdateLog(`consumePostUpdateMarker raw length=${rawText.length} hasBom=${hasBom}`);
            marker = JSON.parse(sanitizedText);
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null ? (error as { stack?: unknown }) : null;
            await appendUpdateLog(`consumePostUpdateMarker parse-failed error=${String(errObj?.stack || error || '')}`);
        }

        try {
            await fs.unlink(postUpdateMarkerFile);
            await appendVerboseUpdateLog('consumePostUpdateMarker deleted-marker-file');
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null ? (error as { message?: unknown }) : null;
            await appendUpdateLog(`consumePostUpdateMarker delete-failed error=${String(errObj?.message || error || '')}`);
        }

        if (!marker || typeof marker !== 'object') {
            await appendUpdateLog('consumePostUpdateMarker invalid-marker');
            return null;
        }

        const record = marker as Record<string, unknown>;
        const rawVersion = record.toVersion || record.version;
        const notice: PostUpdateNotice = {
            actionState: 'installed',
            available: false,
            deferredUntilNextLaunch: false,
            fromVersion: record.fromVersion ? String(record.fromVersion) : '',
            installed: true,
            installedAt: record.installedAt ? String(record.installedAt) : null,
            releaseName: record.releaseName ? String(record.releaseName) : '',
            releaseNotes: normalizeReleaseNotesForReview(String(record.releaseNotes || '')),
            releaseUrl: sanitizeHttpsReleaseUrl(record.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL),
            selfApplicable: true,
            version: rawVersion ? String(rawVersion) : ''
        };

        if (!notice.version) {
            await appendUpdateLog('consumePostUpdateMarker missing-version');
            return null;
        }

        const currentVersion = app.getVersion();
        if (compareVersions(currentVersion, notice.version) !== 0) {
            await appendUpdateLog(`consumePostUpdateMarker version-mismatch current=${currentVersion} marker=${notice.version}`);
            return null;
        }

        try {
            const includePrerelease = shouldIncludePrereleaseReleases(notice.fromVersion, notice.version);
            const newReleases = notice.fromVersion
                ? await resolver.resolveNewerReleases(notice.fromVersion, notice.version, { includePrerelease })
                : [];
            if (newReleases.length > 0) {
                notice.releaseName = getReleaseDisplayName(newReleases[0]);
                notice.releaseNotes = formatStackedReleaseNotes(newReleases);
                notice.releaseUrl = sanitizeHttpsReleaseUrl(newReleases[0].htmlUrl, notice.releaseUrl);
            } else {
                const latestRelease = await resolver.resolveLatestRelease({ includePrerelease });
                if (latestRelease?.version === notice.version) {
                    notice.releaseName = getReleaseDisplayName(latestRelease);
                    notice.releaseNotes = formatStackedReleaseNotes([latestRelease]);
                    notice.releaseUrl = sanitizeHttpsReleaseUrl(latestRelease.htmlUrl, notice.releaseUrl);
                }
            }
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null ? (error as { stack?: unknown }) : null;
            await appendUpdateLog(`consumePostUpdateMarker refresh-failed error=${String(errObj?.stack || error || '')}`);
        }

        await appendVerboseUpdateLog(`consumePostUpdateMarker notice=${JSON.stringify({
            fromVersion: notice.fromVersion,
            installedAt: notice.installedAt,
            releaseUrl: notice.releaseUrl,
            version: notice.version
        })}`);

        return notice;
    }

    return {
        consumePostUpdateMarker
    };
}
