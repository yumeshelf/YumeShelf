import * as fs from 'node:fs/promises';
import { load as loadYaml } from 'js-yaml';
import { downloadBuffer, formatSafeUrlForLog } from '../core/http-download';
import { formatSanitizedErrorForLog } from '../../shared/path-sanitizer';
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

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
    return LOOPBACK_HOSTNAMES.has(String(hostname || '').toLowerCase());
}

export function isAllowedDevLoopbackHttpUrl(parsedUrl: URL): boolean {
    return parsedUrl.protocol === 'http:' && isLoopbackHostname(parsedUrl.hostname);
}

export interface FeedRuntimeInfo {
    channel?: string;
    provider?: string;
    supported?: boolean;
    usesDevConfig?: boolean;
}

export interface FeedOverride {
    channel: string;
    provider: string;
    release?: NormalizedRelease;
    url: string;
}

export interface PackagedFeedOverride extends FeedOverride {
    release: NormalizedRelease;
}

export interface FeedResolverOptions {
    startupNetworkTimeoutMs: number;
    appendUpdateLog?: (message: string) => Promise<void>;
    appendVerboseUpdateLog: (message: string) => Promise<void>;
    downloadBufferImpl?: typeof downloadBuffer;
    isPackaged?: boolean;
    devConfigPaths?: string[];
    devFeedUrlEnv?: string;
    readFileImpl?: (filePath: string, encoding: BufferEncoding) => Promise<string>;
}

export interface ResolveFeedOptions {
    includePrerelease?: boolean;
}

export interface FeedResolver {
    resolveReleaseFeed(options?: ResolveFeedOptions): Promise<NormalizedRelease[]>;
    resolveLatestRelease(options?: ResolveFeedOptions): Promise<NormalizedRelease | null>;
    resolveNewerReleases(fromVersion: string, toVersion?: string | null, options?: ResolveFeedOptions): Promise<NormalizedRelease[]>;
    resolveDevFeedOverride(options: { runtime: FeedRuntimeInfo }): Promise<FeedOverride | null>;
    resolvePackagedFeedOverride(options: { currentVersion: string; runtime: FeedRuntimeInfo }): Promise<PackagedFeedOverride | null>;
    resolveEffectiveFeedOverride(options: { currentVersion: string; runtime: FeedRuntimeInfo }): Promise<FeedOverride | null>;
}

function sanitizeTagForLog(tagName: unknown): string {
    return String(tagName ?? '').split(/[?#]/)[0];
}

export function setupFeedResolver({
    startupNetworkTimeoutMs,
    appendUpdateLog,
    appendVerboseUpdateLog,
    downloadBufferImpl,
    isPackaged,
    devConfigPaths = [],
    devFeedUrlEnv,
    readFileImpl
}: FeedResolverOptions): FeedResolver {
    const downloadBufferFn = downloadBufferImpl ?? downloadBuffer;
    const readFileFn = readFileImpl ?? ((filePath: string, encoding: BufferEncoding) => fs.readFile(filePath, encoding));

    function parseValidatedDevFeedUrl(rawUrl: unknown): string | null {
        const candidate = typeof rawUrl === 'string' ? rawUrl.trim() : '';
        if (!candidate) return null;
        let parsed: URL;
        try {
            parsed = new URL(candidate);
        } catch {
            return null;
        }
        if (parsed.protocol === 'https:' || isAllowedDevLoopbackHttpUrl(parsed)) {
            return parsed.href.replace(/\/$/, '');
        }
        return null;
    }

    async function readDevFeedUrlFromConfigs(): Promise<{ url: string | null; rejectedUrl: string | null }> {
        for (const configPath of devConfigPaths) {
            try {
                const raw = await readFileFn(configPath, 'utf8');
                const parsedYaml = loadYaml(raw);
                const rawUrl = parsedYaml && typeof parsedYaml === 'object'
                    ? (parsedYaml as { url?: unknown }).url
                    : undefined;
                if (typeof rawUrl === 'string' && rawUrl.trim()) {
                    const validated = parseValidatedDevFeedUrl(rawUrl);
                    if (validated) {
                        return { url: validated, rejectedUrl: null };
                    }
                    return { url: null, rejectedUrl: rawUrl.trim() };
                }
            } catch (err: unknown) {
                const code = typeof err === 'object' && err !== null
                    ? (err as { code?: unknown }).code
                    : undefined;
                if (code !== 'ENOENT') {
                    const logFn = appendUpdateLog ?? appendVerboseUpdateLog;
                    await logFn(`resolveDevFeedOverride config-read-error error=${formatSanitizedErrorForLog(err)}`);
                }
            }
        }
        return { url: null, rejectedUrl: null };
    }

    async function resolveDevFeedOverride({ runtime }: { runtime: FeedRuntimeInfo }): Promise<FeedOverride | null> {
        if (isPackaged === true || runtime?.usesDevConfig !== true || runtime?.channel !== 'development') {
            return null;
        }

        const envCandidate = typeof devFeedUrlEnv === 'string' ? devFeedUrlEnv.trim() : '';
        let resolvedUrl: string | null = null;
        let source = 'dev-config';
        if (envCandidate) {
            resolvedUrl = parseValidatedDevFeedUrl(envCandidate);
            source = 'env';
            if (!resolvedUrl) {
                const logFn = appendUpdateLog ?? appendVerboseUpdateLog;
                await logFn(`resolveDevFeedOverride rejected-url source=env url=${formatSafeUrlForLog(envCandidate)}`);
                return null;
            }
        } else {
            const fromConfig = await readDevFeedUrlFromConfigs();
            if (fromConfig.rejectedUrl) {
                const logFn = appendUpdateLog ?? appendVerboseUpdateLog;
                await logFn(`resolveDevFeedOverride rejected-url source=dev-config url=${formatSafeUrlForLog(fromConfig.rejectedUrl)}`);
                return null;
            }
            resolvedUrl = fromConfig.url;
        }

        if (!resolvedUrl) {
            return null;
        }

        await appendVerboseUpdateLog(`resolveDevFeedOverride selected source=${source} url=${formatSafeUrlForLog(resolvedUrl)}`);
        return {
            channel: 'dev-local-feed',
            provider: 'generic',
            url: resolvedUrl
        };
    }

    async function resolveReleaseFeed(options: ResolveFeedOptions = {}): Promise<NormalizedRelease[]> {
        const includePrerelease = options.includePrerelease === true;
        let releases: NormalizedRelease[] = [];
        try {
            const buffer = await downloadBufferFn(APP_UPDATE_RELEASES_API_URL, {
                timeoutMs: startupNetworkTimeoutMs,
                requireHttps: true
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
            const logFn = appendUpdateLog ?? appendVerboseUpdateLog;
            const errObj = typeof err === 'object' && err !== null
                ? (err as { code?: unknown })
                : null;
            const code = errObj?.code ? ` code=${String(errObj.code)}` : '';
            await logFn(`resolveReleaseFeed failed${code} error=${formatSanitizedErrorForLog(err)}`);
            return [];
        }

        await appendVerboseUpdateLog(`resolveReleaseFeed includePrerelease=${includePrerelease} count=${releases.length} tags=${JSON.stringify(releases.slice(0, 5).map(release => ({ tag: sanitizeTagForLog(release.tagName), version: sanitizeTagForLog(release.version) })))}`);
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
        await appendVerboseUpdateLog(`resolvePackagedFeedOverride candidates current=${currentVersion} releases=${JSON.stringify(releases.slice(0, 5).map(release => ({ tag: sanitizeTagForLog(release.tagName), version: sanitizeTagForLog(release.version) })))}`);
        const targetRelease = releases.find(release => compareAppReleaseVersions(release.version, currentVersion) > 0);
        if (!targetRelease) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride none current=${currentVersion}`);
            return null;
        }

        const safeTagName = targetRelease.tagName;
        if (!safeTagName || safeTagName === '.' || safeTagName === '..' || /[/\\?#\x00-\x1f\x7f]/.test(safeTagName)) {
            await appendVerboseUpdateLog(
                `resolvePackagedFeedOverride skip-invalid-tag current=${currentVersion} tag=${JSON.stringify(sanitizeTagForLog(safeTagName))}`
            );
            return null;
        }

        const expectedManifest = isDarwin ? 'latest-mac.yml' : 'latest.yml';
        const hasLatestManifest = targetRelease.assets.some(asset => readAssetName(asset).toLowerCase() === expectedManifest);
        if (!hasLatestManifest) {
            await appendVerboseUpdateLog(`resolvePackagedFeedOverride skip-missing-manifest current=${currentVersion} target=${targetRelease.version} tag=${sanitizeTagForLog(safeTagName)} manifest=${expectedManifest}`);
            return null;
        }

        const override: PackagedFeedOverride = {
            channel: isDarwin ? 'prerelease-github-mac' : 'prerelease-github-generic',
            provider: 'generic',
            release: targetRelease,
            url: `https://github.com/yumeshelf/YumeShelf/releases/download/${encodeURIComponent(safeTagName)}`
        };
        await appendVerboseUpdateLog(`resolvePackagedFeedOverride selected current=${currentVersion} target=${targetRelease.version} tag=${sanitizeTagForLog(safeTagName)} url=${formatSafeUrlForLog(override.url)}`);
        return override;
    }

    async function resolveEffectiveFeedOverride({ currentVersion, runtime }: { currentVersion: string; runtime: FeedRuntimeInfo }): Promise<FeedOverride | null> {
        if (isPackaged !== true && runtime?.usesDevConfig === true) {
            return resolveDevFeedOverride({ runtime });
        }
        return resolvePackagedFeedOverride({ currentVersion, runtime });
    }

    return {
        resolveReleaseFeed,
        resolveLatestRelease,
        resolveNewerReleases,
        resolveDevFeedOverride,
        resolvePackagedFeedOverride,
        resolveEffectiveFeedOverride
    };
}
