import {
    I18nError,
    LanguagePackManager,
    parseLanguageCode,
    type I18nErrorCode,
    type I18nLogger,
    type LanguageCode,
    type LanguageManifest,
    type LanguagePack,
    type LanguagePackMeta,
    type LanguagePackRequestOptions,
    type LanguagePackUpdateCandidate,
    type LanguagePackUpdateSummary,
    type LanguageState,
    type ManifestPack,
} from '@yumeshelf/i18n';
import { NodeI18nFileSystem } from '@yumeshelf/i18n/node';
import { DANGEROUS_RECORD_KEYS } from '../../shared/object-guards';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';
import { compareNumericVersions } from '../../shared/version-utils';
import {
    downloadBuffer,
    isNetworkLikeError,
    sha256Hex,
    type HttpDownloadOptions,
} from '../core/http-download';

export type {
    LanguageManifest,
    LanguagePack,
    LanguagePackMeta,
    LanguagePackRequestOptions,
    LanguagePackUpdateCandidate,
    LanguagePackUpdateSummary,
    LanguageState,
    ManifestPack,
};

const LANGUAGE_PACK_REPO_URL = 'https://github.com/yumeshelf/YumeShelf/blob/main/TRANSLATION.md';
const LANGUAGE_PACK_MANIFEST_URL =
    'https://raw.githubusercontent.com/yumeshelf/YumeShelf/main/language-packs/manifest.json';
const LANGUAGE_PACK_TIMEOUT_MS = 8000;

const LOCAL_FS_ERROR_CODES = new Set([
    'EACCES',
    'EPERM',
    'ENOSPC',
    'EROFS',
    'EISDIR',
    'ENOTDIR',
    'ENOENT',
    'EIO',
    'EBUSY',
    'EXDEV',
    'ELOOP',
    'EMFILE',
    'ENFILE',
    'ENAMETOOLONG',
    'EEXIST',
]);

export interface AppInterface {
    getVersion(): string;
}

export interface PathsInterface {
    isDev: boolean;
    builtInLocalesDir: string;
    userLocalesDir: string;
    languagePackManifestCacheFile: string;
    localLanguagePackManifestFile: string | null;
    localLanguagePacksDir: string | null;
}

export interface LanguagePackServicesOptions {
    app: AppInterface;
    paths: PathsInterface;
    downloadBuffer?: (urlString: string, options?: HttpDownloadOptions) => Promise<Buffer>;
}

export interface HostLanguageManifestFetchResult {
    ok: boolean;
    offline: boolean;
    source: 'local' | 'remote' | 'cache' | 'none';
    manifest: LanguageManifest | null;
    error: string | null;
}

export interface HostInstallLanguagePackResult {
    ok: boolean;
    installedCode?: string;
    error?: string;
    reason?: string;
    state?: LanguageState | null;
    offline?: boolean;
}

export type HostLanguagePackUpdateFailure = Partial<LanguagePackUpdateSummary> & {
    readonly offline: boolean;
    readonly error: string;
    readonly reason: string;
};

export interface HostApplyLanguagePackUpdatesResult {
    installed: LanguagePackUpdateSummary[];
    failed: HostLanguagePackUpdateFailure[];
    state: LanguageState | null;
}

export interface LanguagePackServices {
    applyLanguagePackUpdates(
        candidates: readonly LanguagePackUpdateCandidate[],
        options?: LanguagePackRequestOptions
    ): Promise<HostApplyLanguagePackUpdatesResult>;
    buildLanguageState(): Promise<LanguageState>;
    fetchLanguageManifest(
        options?: LanguagePackRequestOptions
    ): Promise<HostLanguageManifestFetchResult>;
    getLanguagePackUpdateCandidates(
        languageState: LanguageState | null | undefined,
        manifest: LanguageManifest | null | undefined
    ): LanguagePackUpdateCandidate[];
    installLanguagePack(
        code: string,
        options?: LanguagePackRequestOptions
    ): Promise<HostInstallLanguagePackResult>;
    isNetworkLikeError: typeof isNetworkLikeError;
    repoUrl: string;
}

function toSafeErrorMessage(err: unknown): string {
    return sanitizeUserPaths(err instanceof Error ? err.message : err);
}

function getErrorCode(err: unknown): string | undefined {
    if (typeof err !== 'object' || err === null || !('code' in err)) {
        return undefined;
    }
    const rawCode = (err as { code?: unknown }).code;
    return typeof rawCode === 'string' && rawCode.length > 0
        ? sanitizeUserPaths(rawCode)
        : undefined;
}

function isOfflineNonI18nError(err: unknown): boolean {
    const code =
        typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code).toUpperCase()
            : '';
    if (LOCAL_FS_ERROR_CODES.has(code)) {
        return false;
    }
    return isNetworkLikeError(err);
}

function mapI18nErrorCodeToReason(code: I18nErrorCode, offline: boolean): string {
    switch (code) {
        case 'INVALID_LANGUAGE_CODE':
            return 'invalid-code';
        case 'MIN_APP_VERSION_UNMET':
            return 'not-compatible';
        case 'CHECKSUM_MISMATCH':
            return 'checksum';
        case 'INVALID_PACK_PAYLOAD':
            return 'schema';
        case 'INVALID_MANIFEST':
            return 'manifest';
        case 'PACK_NOT_FOUND':
            return 'not-found';
        case 'NETWORK_ERROR':
            return offline ? 'offline' : 'download';
        default: {
            const exhaustive: never = code;
            return exhaustive;
        }
    }
}

function sanitizeLogValue(value: unknown, seen: WeakSet<object>): unknown {
    if (typeof value === 'string') {
        return sanitizeUserPaths(value);
    }
    if (value instanceof Error) {
        return extractSanitizedCauseChain(value);
    }
    if (Array.isArray(value)) {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        try {
            return value.map((item) => sanitizeLogValue(item, seen));
        } finally {
            seen.delete(value);
        }
    }
    if (value !== null && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        try {
            const sanitized: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(value)) {
                if (DANGEROUS_RECORD_KEYS.has(k)) continue;
                if (k === 'error' || v instanceof Error) {
                    sanitized[k === 'error' ? 'errorChain' : k] = extractSanitizedCauseChain(v);
                } else {
                    sanitized[k] = sanitizeLogValue(v, seen);
                }
            }
            return sanitized;
        } finally {
            seen.delete(value);
        }
    }
    return value;
}

function sanitizeLogMeta(
    meta?: Readonly<Record<string, unknown>>
): Record<string, unknown> | undefined {
    if (!meta) return undefined;
    const seen = new WeakSet<object>([meta]);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(meta)) {
        if (DANGEROUS_RECORD_KEYS.has(key)) continue;
        if (key === 'error' || value instanceof Error) {
            out[key === 'error' ? 'errorChain' : key] = extractSanitizedCauseChain(value);
        } else {
            out[key] = sanitizeLogValue(value, seen);
        }
    }
    return out;
}

export function createLanguagePackServices({
    app,
    paths,
    downloadBuffer: downloadBufferImpl = downloadBuffer,
}: LanguagePackServicesOptions): LanguagePackServices {
    const logger: I18nLogger = {
        warn: (message, meta) => {
            const safeMsg = `[MAIN][I18N] ${sanitizeUserPaths(message)}`;
            const safeMeta = sanitizeLogMeta(meta);
            if (safeMeta !== undefined) {
                console.warn(safeMsg, safeMeta);
            } else {
                console.warn(safeMsg);
            }
        },
    };

    const manager = new LanguagePackManager({
        appVersion: app.getVersion(),
        isDev: paths.isDev,
        builtInLocalesDir: paths.builtInLocalesDir,
        userLocalesDir: paths.userLocalesDir,
        manifestCacheFile: paths.languagePackManifestCacheFile,
        localManifestFile: paths.localLanguagePackManifestFile,
        localLanguagePacksDir: paths.localLanguagePacksDir,
        repoUrl: LANGUAGE_PACK_REPO_URL,
        manifestUrl: LANGUAGE_PACK_MANIFEST_URL,
        defaultTimeoutMs: LANGUAGE_PACK_TIMEOUT_MS,
        fs: new NodeI18nFileSystem(),
        downloadBytes: async (url, reqOptions) =>
            downloadBufferImpl(url, {
                timeoutMs: reqOptions.timeoutMs,
                signal: reqOptions.signal,
                userAgentVersion: app.getVersion(),
                ...(reqOptions.maxBytes !== undefined ? { maxBytes: reqOptions.maxBytes } : {}),
            }),
        sha256Hex: (bytes) =>
            sha256Hex(
                Buffer.isBuffer(bytes)
                    ? bytes
                    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            ),
        isNetworkLikeError: isOfflineNonI18nError,
        compareVersions: compareNumericVersions,
        logger,
    });

    async function buildLanguageState(): Promise<LanguageState> {
        return manager.buildLanguageState();
    }

    async function fetchLanguageManifest(
        options?: LanguagePackRequestOptions
    ): Promise<HostLanguageManifestFetchResult> {
        try {
            const result = await manager.fetchLanguageManifest(options);
            return result.error !== null
                ? { ...result, error: sanitizeUserPaths(result.error) }
                : result;
        } catch (err: unknown) {
            if (options?.signal?.aborted) {
                return {
                    ok: false,
                    offline: false,
                    source: 'none',
                    manifest: null,
                    error: toSafeErrorMessage(err),
                };
            }
            if (err instanceof I18nError) {
                return {
                    ok: false,
                    offline: Boolean(err.offline),
                    source: 'none',
                    manifest: null,
                    error: toSafeErrorMessage(err),
                };
            }
            const errCode = getErrorCode(err);
            logger.warn?.('Unexpected error fetching language manifest:', {
                ...(errCode ? { errCode } : {}),
                errorChain: extractSanitizedCauseChain(err),
            });
            return {
                ok: false,
                offline: isOfflineNonI18nError(err),
                source: 'none',
                manifest: null,
                error: toSafeErrorMessage(err),
            };
        }
    }

    async function installLanguagePack(
        code: string,
        options?: LanguagePackRequestOptions
    ): Promise<HostInstallLanguagePackResult> {
        let validatedCode: LanguageCode | undefined;
        try {
            validatedCode = parseLanguageCode(code);
            const result = await manager.installLanguagePack(validatedCode, options);
            return {
                ok: true,
                installedCode: result.installedCode,
                state: result.state,
            };
        } catch (err: unknown) {
            if (options?.signal?.aborted) {
                return {
                    ok: false,
                    reason: 'download',
                    error: toSafeErrorMessage(err),
                    offline: false,
                };
            }
            if (err instanceof I18nError) {
                const offline = Boolean(err.offline);
                return {
                    ok: false,
                    reason: mapI18nErrorCodeToReason(err.code, offline),
                    error: toSafeErrorMessage(err),
                    offline,
                };
            }
            const errCode = getErrorCode(err);
            logger.warn?.('Unexpected error installing language pack:', {
                ...(validatedCode ? { code: validatedCode } : {}),
                ...(errCode ? { errCode } : {}),
                errorChain: extractSanitizedCauseChain(err),
            });
            const offline = isOfflineNonI18nError(err);
            return {
                ok: false,
                reason: offline ? 'offline' : 'download',
                error: toSafeErrorMessage(err),
                offline,
            };
        }
    }

    async function applyLanguagePackUpdates(
        candidates: readonly LanguagePackUpdateCandidate[],
        options?: LanguagePackRequestOptions
    ): Promise<HostApplyLanguagePackUpdatesResult> {
        try {
            const result = await manager.applyLanguagePackUpdates(candidates, options);
            const failed: HostLanguagePackUpdateFailure[] = result.failed.map((failure) => {
                const { code: errorCode, languageCode, offline, error, ...summaryFields } = failure;
                return {
                    ...summaryFields,
                    code: languageCode,
                    offline: Boolean(offline),
                    error: sanitizeUserPaths(error),
                    reason: mapI18nErrorCodeToReason(errorCode, Boolean(offline)),
                };
            });
            return {
                installed: result.installed,
                failed,
                state: result.state,
            };
        } catch (err: unknown) {
            if (options?.signal?.aborted) {
                return {
                    installed: [],
                    failed: [],
                    state: null,
                };
            }
            const errCode = getErrorCode(err);
            const offline = isOfflineNonI18nError(err);
            logger.warn?.('Unexpected error applying language pack updates:', {
                ...(errCode ? { errCode } : {}),
                errorChain: extractSanitizedCauseChain(err),
            });
            return {
                installed: [],
                failed: [
                    {
                        offline,
                        error: toSafeErrorMessage(err),
                        reason: offline ? 'offline' : 'download',
                    },
                ],
                state: null,
            };
        }
    }

    function getLanguagePackUpdateCandidates(
        languageState: LanguageState | null | undefined,
        manifest: LanguageManifest | null | undefined
    ): LanguagePackUpdateCandidate[] {
        return manager.getLanguagePackUpdateCandidates(languageState, manifest);
    }

    return {
        applyLanguagePackUpdates,
        buildLanguageState,
        fetchLanguageManifest,
        getLanguagePackUpdateCandidates,
        installLanguagePack,
        isNetworkLikeError,
        repoUrl: manager.repoUrl,
    };
}
