import { downloadBuffer } from '../core/http-download';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    compareAppReleaseVersions,
    normalizeRelease,
    readAssetName,
    isPrereleaseVersion,
    type NormalizedRelease
} from './release-utils';

export { APP_UPDATE_RELEASE_PAGE_URL };
export const APP_UPDATE_RELEASES_API_URL = 'https://api.github.com/repos/yumeshelf/YumeShelf/releases?per_page=25';

export interface FeedRuntimeInfo {
    channel?: string;
    provider?: string;
    supported?: boolean;
    usesDevConfig?: boolean;
}

export interface PackagedFeedOverride {
    channel: string;
    provider: string;
    release: NormalizedRelease;
    url: string;
}

export interface FeedResolverOptions {
    startupNetworkTimeoutMs: number;
    appendUpdateLog?: (message: string) => Promise<void>;
    appendVerboseUpdateLog: (message: string) => Promise<void>;
    downloadBufferImpl?: typeof downloadBuffer;
}

export interface ResolveFeedOptions {
    includePrerelease?: boolean;
}

export interface FeedResolver {
    resolveReleaseFeed(options?: ResolveFeedOptions): Promise<NormalizedRelease[]>;
    resolveLatestRelease(options?: ResolveFeedOptions): Promise<NormalizedRelease | null>;
    resolveNewerReleases(fromVersion: string, toVersion?: string | null, options?: ResolveFeedOptions): Promise<NormalizedRelease[]>;
    resolvePackagedFeedOverride(options: { currentVersion: string; runtime: FeedRuntimeInfo }): Promise<PackagedFeedOverride | null>;
}

export function setupFeedResolver({
    startupNetworkTimeoutMs,
    appendUpdateLog,
    appendVerboseUpdateLog,
    downloadBufferImpl
}: FeedResolverOptions): FeedResolver {
    const downloadBufferFn = downloadBufferImpl ?? downloadBuffer;

    async function resolveReleaseFeed(options: ResolveFeedOptions = {}): Promise<NormalizedRelease[]> {
        const includePrerelease = options.includePrerelease === true;
        let releases: NormalizedRelease[] = [];
        try {
            const buffer = await downloadBufferFn(APP_UPDATE_RELEASES_API_URL, {
                timeoutMs: startupNetworkTimeoutMs
            });
            const raw: unknown = JSON.parse(buffer.toString('utf8'));
            releases = Array.isArray(raw)
                ? raw
                    .filter((release: unknown) => {
                        const r = (release && typeof release === 'object' ? release : {}) as { draft?: unknown; prerelease?: unknown };
                        return !r.draft && (includePrerelease || !r.prerelease);
                    })
                    .map((release: unknown) => normalizeRelease(release, APP_UPDATE_RELEASE_PAGE_URL))
                    .filter(release => !!release.version)
                    .sort((left, right) => {
                        const versionDelta = compareAppReleaseVersions(right.version, left.version);
                        if (versionDelta !== 0) return versionDelta;
                        const publishedDelta = new Date(right.publishedAt || 0).getTime() - new Date(left.publishedAt || 0).getTime();
                        if (publishedDelta !== 0) return publishedDelta;
                        return String(right.tagName || '').localeCompare(String(left.tagName || ''));
                    })
                : [];
        } catch (err: unknown) {
            const errObj = typeof err === 'object' && err !== null ? (err as { message?: unknown }) : null;
            await appendVerboseUpdateLog(`resolveReleaseFeed failed: ${String(errObj?.message || err)}`);
            return [];
        }

        await appendVerboseUpdateLog(`resolveReleaseFeed includePrerelease=${includePrerelease} count=${releases.length} tags=${JSON.stringify(releases.slice(0, 5).map(release => ({ tag: release.tagName, version: release.version })))}`);
        return releases;
    }

    async function resolveLatestRelease(options: ResolveFeedOptions = {}): Promise<NormalizedRelease | null> {
        const releases = await resolveReleaseFeed(options);
        return releases[0] || null;
    }

    async function resolveNewerReleases(fromVersion: string, toVersion: string | null = null, options: ResolveFeedOptions = {}): Promise<NormalizedRelease[]> {
        const releases = await resolveReleaseFeed(options);
        return releases.filter((release) => {
            if (compareAppReleaseVersions(release.version, fromVersion) <= 0) {
                return false;
            }
            if (toVersion && compareAppReleaseVersions(release.version, toVersion) > 0) {
                return false;
            }
            return true;
        });
    }

    async function resolvePackagedFeedOverride({ currentVersion, runtime }: { currentVersion: string; runtime: FeedRuntimeInfo }): Promise<PackagedFeedOverride | null> {
        const isDarwin = runtime?.channel === 'mac';
        const isNsis = runtime?.channel === 'nsis';
        if (!isNsis && !isDarwin) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride skip-non-supported current=${currentVersion} runtime=${JSON.stringify(runtime || null)}`);
            return null;
        }
        if (!isPrereleaseVersion(currentVersion)) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride skip-non-prerelease current=${currentVersion}`);
            return null;
        }

        const releases = await resolveReleaseFeed({ includePrerelease: true });
        await appendVerboseUpdateLog(`resolvePackagedFeedOverride candidates current=${currentVersion} releases=${JSON.stringify(releases.slice(0, 5).map(release => ({ tag: release.tagName, version: release.version })))}`);
        const targetRelease = releases.find(release => compareAppReleaseVersions(release.version, currentVersion) > 0);
        if (!targetRelease) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride none current=${currentVersion}`);
            return null;
        }

        const expectedManifest = isDarwin ? 'latest-mac.yml' : 'latest.yml';
        const hasLatestManifest = targetRelease.assets.some(asset => readAssetName(asset).toLowerCase() === expectedManifest);
        if (!hasLatestManifest) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride skip-missing-manifest current=${currentVersion} target=${targetRelease.version} tag=${targetRelease.tagName} manifest=${expectedManifest}`);
            return null;
        }

        const override: PackagedFeedOverride = {
            channel: isDarwin ? 'prerelease-github-mac' : 'prerelease-github-generic',
            provider: 'generic',
            release: targetRelease,
            url: `https://github.com/yumeshelf/YumeShelf/releases/download/${targetRelease.tagName}`
        };
        await appendVerboseUpdateLog(`resolvePackagedFeedOverride selected current=${currentVersion} target=${targetRelease.version} tag=${targetRelease.tagName} url=${override.url}`);
        return override;
    }

    return {
        resolveReleaseFeed,
        resolveLatestRelease,
        resolveNewerReleases,
        resolvePackagedFeedOverride
    };
}
