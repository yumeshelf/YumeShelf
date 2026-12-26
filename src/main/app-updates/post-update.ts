import * as fs from 'node:fs/promises';
import { resolveLocaleStringsFromState, type LocaleStateInput } from '@yumeshelf/i18n';
import { quarantineCorruptFile } from '../core/shared-io';
import { isPlainObject } from '../../shared/object-guards';
import { formatSanitizedErrorForLog } from '../../shared/path-sanitizer';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    sanitizeHttpsReleaseUrl,
    shouldIncludePrereleaseReleases,
    getReleaseDisplayName,
    formatStackedReleaseNotes,
    normalizeReleaseNotesForReview
} from './release-utils';
import type { FeedResolver } from './feed-resolver';

export type PostUpdateReleaseResolver = Pick<
    FeedResolver,
    'resolveNewerReleases' | 'resolveLatestRelease'
>;

export interface PostUpdateMarkerFs {
    readFile?: (filePath: string, encoding: BufferEncoding) => Promise<string>;
    unlink?: (filePath: string) => Promise<void>;
    rename?: (oldPath: string, newPath: string) => Promise<void>;
    writeFile?: (filePath: string, data: string) => Promise<void>;
}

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
    app: Pick<Electron.App, 'getVersion'>;
    postUpdateMarkerFile: string;
    compareVersions: (left: string, right: string) => number;
    resolver: PostUpdateReleaseResolver;
    appendUpdateLog: (message: string) => Promise<void>;
    appendVerboseUpdateLog: (message: string) => Promise<void>;
    fs?: PostUpdateMarkerFs;
    quarantineFile?: (filePath: string) => Promise<string | null>;
}

export interface PostUpdateMarkerService {
    consumePostUpdateMarker(): Promise<PostUpdateNotice | null>;
}

const DEFAULT_POST_UPDATE_NOTIFICATION_STRINGS = {
    post_update_notification_title: 'YumeShelf Updated to v{version}',
    post_update_os_notification_body: 'Update complete. Click to open YumeShelf.',
} as const;

export interface PostUpdateNotificationCopyInput {
    readonly languageState: LocaleStateInput | null | undefined;
    readonly version: string;
    readonly preferredLanguage?: string | null;
    readonly osLocale?: string | null;
}

export interface PostUpdateNotificationCopy {
    readonly title: string;
    readonly body: string;
}

function readNonEmptyString(
    record: Record<string, unknown>,
    key: keyof typeof DEFAULT_POST_UPDATE_NOTIFICATION_STRINGS
): string {
    if (Object.hasOwn(record, key)) {
        const value = record[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value;
        }
    }
    return DEFAULT_POST_UPDATE_NOTIFICATION_STRINGS[key];
}

export function resolvePostUpdateNotificationCopy({
    languageState,
    version,
    preferredLanguage,
    osLocale,
}: PostUpdateNotificationCopyInput): PostUpdateNotificationCopy {
    const trimmedPreferred = typeof preferredLanguage === 'string' ? preferredLanguage.trim() : '';
    const trimmedOsLocale = typeof osLocale === 'string' ? osLocale.trim() : '';
    const requestedLocale = trimmedPreferred || trimmedOsLocale || 'en';
    const safeVersion = typeof version === 'string' ? version.trim() : '';

    const resolvedStrings = resolveLocaleStringsFromState(
        languageState,
        requestedLocale,
        DEFAULT_POST_UPDATE_NOTIFICATION_STRINGS
    );

    const titleTemplate = readNonEmptyString(resolvedStrings, 'post_update_notification_title');
    const bodyTemplate = readNonEmptyString(resolvedStrings, 'post_update_os_notification_body');

    return {
        title: titleTemplate.replaceAll('{version}', () => safeVersion),
        body: bodyTemplate.replaceAll('{version}', () => safeVersion),
    };
}

export function setupPostUpdateMarker({
    app,
    postUpdateMarkerFile,
    compareVersions,
    resolver,
    appendUpdateLog,
    appendVerboseUpdateLog,
    fs: fsOverride,
    quarantineFile
}: PostUpdateMarkerOptions): PostUpdateMarkerService {
    const readFileFn = fsOverride?.readFile ?? ((p: string, enc: BufferEncoding) => fs.readFile(p, enc));
    const unlinkFn = fsOverride?.unlink ?? ((p: string) => fs.unlink(p));
    const quarantineFn = quarantineFile ?? ((p: string) =>
        quarantineCorruptFile(
            p,
            fsOverride
                ? {
                    fs: {
                        readFile: fsOverride.readFile,
                        unlink: fsOverride.unlink,
                        rename: fsOverride.rename,
                        writeFile: fsOverride.writeFile ?? (async () => {
                            throw new Error('PostUpdateMarkerFs.writeFile not implemented for quarantine fallback');
                        }),
                    },
                }
                : undefined
        ));

    async function consumePostUpdateMarker(): Promise<PostUpdateNotice | null> {
        let rawText: string;
        try {
            rawText = await readFileFn(postUpdateMarkerFile, 'utf8');
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; stack?: unknown; message?: unknown })
                : null;
            if (errObj?.code === 'ENOENT') {
                return null;
            }
            await appendUpdateLog(`consumePostUpdateMarker read-failed code=${String(errObj?.code ?? 'unknown')} error=${formatSanitizedErrorForLog(error)}`);
            return null;
        }

        const sanitizedText = rawText.replace(/^\uFEFF/, '');
        const hasBom = rawText.codePointAt(0) === 0xFEFF;
        await appendVerboseUpdateLog(`consumePostUpdateMarker raw length=${rawText.length} hasBom=${hasBom}`);

        let marker: unknown = null;
        try {
            marker = JSON.parse(sanitizedText);
        } catch (error: unknown) {
            await appendUpdateLog(`consumePostUpdateMarker parse-failed error=${formatSanitizedErrorForLog(error)}`);
            await quarantineFn(postUpdateMarkerFile);
            return null;
        }

        if (!isPlainObject(marker)) {
            await appendUpdateLog('consumePostUpdateMarker invalid-marker');
            await quarantineFn(postUpdateMarkerFile);
            return null;
        }

        const record = marker as Record<string, unknown>;
        const schemaVersion = record.schemaVersion === undefined ? 1 : record.schemaVersion;
        if (schemaVersion !== 1) {
            await appendUpdateLog(`consumePostUpdateMarker unsupported-schema-version version=${String(schemaVersion)}`);
            return null;
        }

        if ('deferredAt' in record && !record.toVersion && !record.installedAt) {
            await appendUpdateLog('consumePostUpdateMarker legacy-deferred-marker');
            await unlinkFn(postUpdateMarkerFile).catch((error: unknown) => {
                const errCode = typeof error === 'object' && error !== null && (error as { code?: unknown }).code
                    ? String((error as { code?: unknown }).code)
                    : 'unknown';
                return appendUpdateLog(`consumePostUpdateMarker delete-failed code=${errCode} error=${formatSanitizedErrorForLog(error)}`);
            });
            return null;
        }

        try {
            await unlinkFn(postUpdateMarkerFile);
            await appendVerboseUpdateLog('consumePostUpdateMarker deleted-marker-file');
        } catch (error: unknown) {
            const errCode = typeof error === 'object' && error !== null && (error as { code?: unknown }).code
                ? String((error as { code?: unknown }).code)
                : 'unknown';
            await appendUpdateLog(`consumePostUpdateMarker delete-failed code=${errCode} error=${formatSanitizedErrorForLog(error)}`);
        }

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
            await appendUpdateLog(`consumePostUpdateMarker refresh-failed error=${formatSanitizedErrorForLog(error)}`);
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
