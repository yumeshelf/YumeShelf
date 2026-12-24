export const APP_UPDATE_RELEASE_PAGE_URL = 'https://github.com/yumeshelf/YumeShelf/releases/latest';

export interface AppUpdateSummaryInput extends Omit<Partial<AppUpdateSummary>, 'version'> {
    version?: string | null;
}

export interface AppUpdateSummary {
    available: boolean;
    canSelfUpdate: boolean;
    deferredUntilNextLaunch: boolean;
    downloadable: boolean;
    downloadReady: boolean;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    selfApplicable: boolean;
    version: string;
}

export interface DeferredInstallPrepareResult {
    pending: boolean;
    reason?: string;
    update?: AppUpdateSummary;
}

export interface DeferredInstallRunResult {
    launched?: boolean;
    pending?: boolean;
    pid?: number | null;
    ok?: boolean;
    reason?: string;
    error?: string;
}

export interface ReleaseAsset {
    name: string;
    label: string;
    browserDownloadUrl: string;
}

export interface NormalizedRelease {
    assets: ReleaseAsset[];
    body: string;
    htmlUrl: string;
    name: string;
    publishedAt: string | null;
    tagName: string;
    version: string;
}

export function extractVersion(tagName: string | null | undefined): string {
    const value = String(tagName || '').trim();
    return value.replace(/^v/i, '');
}

export function isNumericVersionIdentifier(value: string | null | undefined): boolean {
    return /^\d+$/.test(String(value || '').trim());
}

export function parseAppReleaseVersion(value: string | null | undefined): { core: number[]; prerelease: (string | number)[] } {
    const normalized = extractVersion(value);
    const [corePart, ...prereleaseParts] = String(normalized || '0').split('-');
    const core = corePart
        .split('.')
        .map(part => Number.parseInt(part, 10))
        .map(part => Number.isFinite(part) ? part : 0);
    const prerelease = prereleaseParts
        .join('-')
        .split('.')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => isNumericVersionIdentifier(part) ? Number(part) : part.toLowerCase());
    return {
        core,
        prerelease
    };
}

export function compareAppReleaseVersions(left: string, right: string): number {
    const a = parseAppReleaseVersion(left);
    const b = parseAppReleaseVersion(right);
    const coreLength = Math.max(a.core.length, b.core.length);
    for (let index = 0; index < coreLength; index += 1) {
        const delta = (a.core[index] || 0) - (b.core[index] || 0);
        if (delta !== 0) return delta;
    }

    const aHasPrerelease = a.prerelease.length > 0;
    const bHasPrerelease = b.prerelease.length > 0;
    if (!aHasPrerelease && !bHasPrerelease) return 0;
    if (!aHasPrerelease) return 1;
    if (!bHasPrerelease) return -1;

    const prereleaseLength = Math.max(a.prerelease.length, b.prerelease.length);
    for (let index = 0; index < prereleaseLength; index += 1) {
        const leftPart = a.prerelease[index];
        const rightPart = b.prerelease[index];
        if (leftPart === undefined) return -1;
        if (rightPart === undefined) return 1;
        if (leftPart === rightPart) continue;

        const leftIsNumber = typeof leftPart === 'number';
        const rightIsNumber = typeof rightPart === 'number';
        if (leftIsNumber && rightIsNumber) return (leftPart as number) - (rightPart as number);
        if (leftIsNumber) return -1;
        if (rightIsNumber) return 1;

        const delta = String(leftPart).localeCompare(String(rightPart));
        if (delta !== 0) return delta;
    }

    return 0;
}

export function isPrereleaseVersion(value: string | null | undefined): boolean {
    return String(extractVersion(value || '')).includes('-');
}

export function shouldIncludePrereleaseReleases(...versions: string[]): boolean {
    return versions.some(version => isPrereleaseVersion(version));
}

export interface ReleaseAssetLike {
    name?: string | null;
    label?: string | null;
}

export function readAssetLabel(asset: ReleaseAssetLike | null | undefined): string {
    return String(asset?.label || asset?.name || '').trim();
}

export function readAssetName(asset: ReleaseAssetLike | null | undefined): string {
    return String(asset?.name || asset?.label || '').trim();
}

export function decodeHtmlEntities(value: string | null | undefined): string {
    return String(value || '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'");
}

export function normalizeInlineHtmlToMarkdown(value: string | null | undefined): string {
    return String(value || '')
        .replace(/<a[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/gi, (_match, href, text) => `[${normalizeInlineHtmlToMarkdown(text).trim()}](${href.trim()})`)
        .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag, text) => `**${normalizeInlineHtmlToMarkdown(text).trim()}**`)
        .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag, text) => `*${normalizeInlineHtmlToMarkdown(text).trim()}*`)
        .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_match, text) => `\`${decodeHtmlEntities(text).trim()}\``)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n');
}

export function normalizeReleaseNotesForReview(value: string | null | undefined): string {
    const raw = String(value || '').replace(/\r\n?/g, '\n').trim();
    if (!raw) return '';
    if (!/<[a-z][\s\S]*>/i.test(raw)) {
        return decodeHtmlEntities(raw);
    }

    let normalized = raw;
    normalized = normalized.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level, text) => {
        const headingLevel = Math.min(3, Math.max(1, Number(level) || 1));
        return `\n\n${'#'.repeat(headingLevel)} ${normalizeInlineHtmlToMarkdown(text).trim()}\n\n`;
    });
    normalized = normalized.replace(/<(ul|ol)[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag, inner: string) => {
        const items = Array.from(inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
            .map((entry: RegExpMatchArray) => `- ${normalizeInlineHtmlToMarkdown(entry[1]).trim()}`)
            .filter(Boolean);
        return items.length > 0 ? `\n${items.join('\n')}\n` : '\n';
    });
    normalized = normalized.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_match, text) => `\n\n${normalizeInlineHtmlToMarkdown(text).trim()}\n\n`);
    normalized = normalized.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
    normalized = normalized.replace(/<br\s*\/?>/gi, '\n');
    normalized = normalizeInlineHtmlToMarkdown(normalized);
    normalized = decodeHtmlEntities(normalized)
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return normalized;
}

export function normalizeRelease(raw: unknown, fallbackReleasePageUrl: string): NormalizedRelease {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const tagName = String(r.tag_name || r.tagName || '').trim();
    const version = extractVersion(tagName);
    const rawAssets = Array.isArray(r.assets) ? r.assets : [];
    const assets: ReleaseAsset[] = rawAssets.map((asset: unknown) => {
        const a = (asset && typeof asset === 'object' ? asset : {}) as Record<string, unknown>;
        return {
            name: readAssetName({ name: typeof a.name === 'string' ? a.name : null, label: typeof a.label === 'string' ? a.label : null }),
            label: readAssetLabel({ name: typeof a.name === 'string' ? a.name : null, label: typeof a.label === 'string' ? a.label : null }),
            browserDownloadUrl: String(a.browser_download_url || a.url || '').trim()
        };
    });

    return {
        assets,
        body: normalizeReleaseNotesForReview(String(r.body || r.releaseNotes || '')),
        htmlUrl: sanitizeHttpsReleaseUrl(r.html_url || r.url, fallbackReleasePageUrl),
        name: String(r.name || '').trim(),
        publishedAt: r.published_at ? String(r.published_at) : null,
        tagName,
        version
    };
}

export function getReleaseDisplayName(release: { name?: string | null; version?: string | null } | null | undefined): string {
    return String(release?.name || '').trim() || `YumeShelf v${String(release?.version || '').trim()}`;
}

function parseHttpsUrl(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') return null;
        if (parsed.username !== '' || parsed.password !== '') return null;
        return trimmed;
    } catch {
        return null;
    }
}

export function sanitizeHttpsReleaseUrl(
    candidate: unknown,
    fallback: string = APP_UPDATE_RELEASE_PAGE_URL
): string {
    return parseHttpsUrl(candidate) ?? parseHttpsUrl(fallback) ?? APP_UPDATE_RELEASE_PAGE_URL;
}

export function pickExpectedSha512(updateInfo: unknown): string | null {
    if (!updateInfo || typeof updateInfo !== 'object') return null;
    const info = updateInfo as { files?: unknown; sha512?: unknown };
    const files = Array.isArray(info.files) ? info.files : [];
    const fileEntry = files.find((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return false;
        const e = entry as { url?: unknown; name?: unknown; path?: unknown };
        const candidate = String(e.url || e.name || e.path || '').toLowerCase();
        return candidate.endsWith('.exe') || candidate.endsWith('.dmg') || candidate.endsWith('.zip');
    }) || files[0];
    const entrySha = fileEntry && typeof fileEntry === 'object'
        ? (fileEntry as { sha512?: unknown }).sha512
        : undefined;
    const sha = entrySha || info.sha512;
    return typeof sha === 'string' && sha.trim() ? sha.trim() : null;
}

export const defaultDeferredInstallLifecycle = {
    async prepareDeferredInstallOnLaunch(): Promise<DeferredInstallPrepareResult> {
        return { pending: false };
    },
    async beginDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        return { ok: false, reason: 'unsupported' };
    },
    async runDeferredInstallOnLaunch(): Promise<DeferredInstallRunResult> {
        return { ok: false, reason: 'unsupported' };
    }
};

export function formatDefaultAppUpdateSummary(
    update: AppUpdateSummaryInput | null | undefined,
    defaultReleaseUrl: string = ''
): AppUpdateSummary {
    return {
        available: !!update?.available,
        canSelfUpdate: !!update?.canSelfUpdate,
        deferredUntilNextLaunch: !!update?.deferredUntilNextLaunch,
        downloadable: !!update?.downloadable,
        downloadReady: !!update?.downloadReady,
        releaseName: String(update?.releaseName || ''),
        releaseNotes: String(update?.releaseNotes || ''),
        releaseUrl: sanitizeHttpsReleaseUrl(update?.releaseUrl, defaultReleaseUrl || undefined),
        selfApplicable: !!update?.selfApplicable,
        version: String(update?.version || '')
    };
}

export function formatStackedReleaseNotes(releases: NormalizedRelease[]): string {
    return releases
        .filter(release => release?.version)
        .map((release) => {
            const body = String(release.body || '').trim() || '_No release notes were published for this version._';
            return `## ${getReleaseDisplayName(release)}\n\n${body}`;
        })
        .join('\n\n---\n\n');
}
