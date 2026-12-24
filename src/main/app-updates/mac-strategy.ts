import * as path from 'node:path';
import { load } from 'js-yaml';
import { isPlainObject } from '../../shared/object-guards';
import { formatSanitizedErrorForLog, sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import {
    downloadBuffer,
    formatSafeUrlForError,
    formatSafeUrlForLog
} from '../core/http-download';
import { ensureDir, writeAtomicJson } from '../core/shared-io';
import type { PackagedFeedOverride } from './feed-resolver';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    compareAppReleaseVersions,
    defaultDeferredInstallLifecycle,
    formatDefaultAppUpdateSummary,
    getReleaseDisplayName,
    pickExpectedSha512,
    sanitizeHttpsReleaseUrl,
    type AppUpdateSummary,
    type AppUpdateSummaryInput,
    type DeferredInstallPrepareResult,
    type DeferredInstallRunResult
} from './release-utils';
import type {
    AppUpdateCheckResult,
    AppUpdaterActionResult,
    AppUpdaterReleaseMetadata,
    AppUpdaterStrategy,
    AppUpdaterStrategyOptions
} from './updater-strategy';
import { assertSafeArtifactFileName, VerifiedArtifactDownloader } from './verified-downloader';

const DEFAULT_MANIFEST_TIMEOUT_MS = 30000;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const SHA512_HEX_RE = /^[0-9a-fA-F]{128}$/;

export class MacUpdaterStrategyAdapter implements AppUpdaterStrategy {
    private readonly options: AppUpdaterStrategyOptions;
    private readonly abortController: AbortController;
    private latestKnownUpdate: AppUpdateCheckResult | null = null;
    private downloadedArtifactPath: string | null = null;
    private downloadedArtifactSha512: string | null = null;

    constructor(options: AppUpdaterStrategyOptions = {}) {
        this.options = options;
        this.abortController = new AbortController();
    }

    private getCurrentVersion(): string {
        return this.options.app?.getVersion?.() || '0.0.0';
    }

    private emitStatus(payload: AppUpdateStatusPayload): void {
        if (typeof this.options.broadcastStatus === 'function') {
            this.options.broadcastStatus({
                scope: 'app-update',
                timestamp: Date.now(),
                ...payload
            });
        }
    }

    private async log(message: string): Promise<void> {
        if (typeof this.options.appendUpdateLog === 'function') {
            try {
                await this.options.appendUpdateLog(sanitizeUserPaths(message));
            } catch {}
        }
    }

    private async ensureDir(dirPath: string): Promise<void> {
        const fn = this.options.ensureDir ?? ensureDir;
        await fn(dirPath);
    }

    private resolveUpdateCacheDir(): string | null {
        if (typeof this.options.updateCacheDir === 'string' && this.options.updateCacheDir.trim().length > 0) {
            return this.options.updateCacheDir.trim();
        }
        if (typeof this.options.app?.getPath === 'function') {
            const userData = this.options.app.getPath('userData');
            if (typeof userData === 'string' && userData.trim().length > 0) {
                return path.join(userData.trim(), 'app-update-cache');
            }
        }
        return null;
    }

    async checkForUpdates(): Promise<AppUpdateCheckResult> {
        try {
            let feedOverride: PackagedFeedOverride | null = null;
            if (typeof this.options.resolveFeedOverride === 'function') {
                try {
                    feedOverride = await this.options.resolveFeedOverride({
                        currentVersion: this.getCurrentVersion(),
                        runtime: { channel: 'mac' }
                    });
                } catch (error: unknown) {
                    await this.log(`MacUpdaterStrategyAdapter: resolveFeedOverride error=${formatSanitizedErrorForLog(error)}`);
                }
            }

            let manifestUrl = '';
            if (feedOverride?.url) {
                const cleanBaseUrl = feedOverride.url.endsWith('/') ? feedOverride.url.slice(0, -1) : feedOverride.url;
                manifestUrl = feedOverride.url.endsWith('.yml')
                    ? feedOverride.url
                    : `${cleanBaseUrl}/latest-mac.yml`;
            } else if (this.options.feedUrl) {
                manifestUrl = this.options.feedUrl;
            } else {
                manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
            }

            let parsed: URL;
            try {
                parsed = new URL(manifestUrl);
            } catch {
                await this.log(`MacUpdaterStrategyAdapter: rejected invalid feedUrl=${formatSafeUrlForLog(String(manifestUrl ?? ''))}`);
                return {
                    attempted: true,
                    available: false,
                    fallbackReason: 'invalid-feed-url'
                };
            }
            if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
                await this.log(`MacUpdaterStrategyAdapter: rejected insecure feedUrl=${formatSafeUrlForError(parsed)}`);
                return {
                    attempted: true,
                    available: false,
                    fallbackReason: 'insecure-transport'
                };
            }

            const rawTimeoutMs = this.options.downloadTimeoutMs;
            const timeoutMs = rawTimeoutMs === undefined || !Number.isFinite(rawTimeoutMs) || rawTimeoutMs <= 0
                ? DEFAULT_MANIFEST_TIMEOUT_MS
                : rawTimeoutMs;

            let manifestText: string;
            if (typeof this.options.fetch === 'function') {
                const fetchFn = this.options.fetch;
                const requestController = new AbortController();
                const onParentAbort = (): void => {
                    requestController.abort(this.abortController.signal.reason);
                };
                if (this.abortController.signal.aborted) {
                    onParentAbort();
                } else {
                    this.abortController.signal.addEventListener('abort', onParentAbort, { once: true });
                }

                let timeoutTimer: NodeJS.Timeout | null = null;
                const resetTimeout = (): void => {
                    if (timeoutTimer) clearTimeout(timeoutTimer);
                    timeoutTimer = setTimeout(() => {
                        requestController.abort(new Error(`Manifest fetch timed out after ${timeoutMs}ms`));
                    }, timeoutMs);
                    timeoutTimer.unref?.();
                };
                if (!requestController.signal.aborted) {
                    resetTimeout();
                }

                try {
                    const res = await fetchFn(manifestUrl, { signal: requestController.signal });
                    if (!res.ok) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`HTTP ${res.status} ${res.statusText}`);
                    }

                    const rawResUrl = typeof res.url === 'string' ? res.url : '';
                    let parsedResUrl: URL;
                    try {
                        parsedResUrl = new URL(rawResUrl);
                    } catch {
                        await res.body?.cancel?.().catch(() => {});
                        await this.log(`MacUpdaterStrategyAdapter: rejected invalid redirected feedUrl=${formatSafeUrlForLog(rawResUrl)}`);
                        return {
                            attempted: true,
                            available: false,
                            fallbackReason: 'check-failed'
                        };
                    }
                    if (parsedResUrl.protocol !== 'https:' || parsedResUrl.username !== '' || parsedResUrl.password !== '') {
                        await res.body?.cancel?.().catch(() => {});
                        await this.log(`MacUpdaterStrategyAdapter: rejected insecure redirected feedUrl=${formatSafeUrlForLog(rawResUrl)}`);
                        return {
                            attempted: true,
                            available: false,
                            fallbackReason: 'insecure-transport'
                        };
                    }

                    const contentLengthHeader = res.headers?.get?.('content-length');
                    const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : Number.NaN;
                    if (Number.isFinite(contentLength) && contentLength > MAX_MANIFEST_BYTES) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`Manifest exceeded maximum allowed size of ${MAX_MANIFEST_BYTES} bytes`);
                    }

                    if (res.body && typeof res.body.getReader === 'function') {
                        const reader = res.body.getReader();
                        let readerCancelled = false;
                        const cancelReader = async (): Promise<void> => {
                            if (!readerCancelled) {
                                readerCancelled = true;
                                await reader.cancel().catch(() => {});
                            }
                        };
                        const chunks: Uint8Array[] = [];
                        let totalBytes = 0;
                        try {
                            while (true) {
                                if (requestController.signal.aborted) {
                                    await cancelReader();
                                    throw requestController.signal.reason instanceof Error
                                        ? requestController.signal.reason
                                        : new Error('Manifest fetch aborted');
                                }
                                const { done, value } = await reader.read();
                                if (done) break;
                                resetTimeout();
                                if (value && value.byteLength > 0) {
                                    if (totalBytes + value.byteLength > MAX_MANIFEST_BYTES) {
                                        await cancelReader();
                                        throw new Error(`Manifest exceeded maximum allowed size of ${MAX_MANIFEST_BYTES} bytes`);
                                    }
                                    chunks.push(value);
                                    totalBytes += value.byteLength;
                                }
                            }
                        } catch (streamError: unknown) {
                            await cancelReader();
                            throw streamError;
                        } finally {
                            reader.releaseLock();
                        }
                        manifestText = Buffer.concat(chunks, totalBytes).toString('utf8');
                    } else {
                        const text = await res.text();
                        if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
                            throw new Error(`Manifest exceeded maximum allowed size of ${MAX_MANIFEST_BYTES} bytes`);
                        }
                        manifestText = text;
                    }
                } finally {
                    if (timeoutTimer) {
                        clearTimeout(timeoutTimer);
                        timeoutTimer = null;
                    }
                    this.abortController.signal.removeEventListener('abort', onParentAbort);
                }
            } else {
                const buffer = await downloadBuffer(manifestUrl, {
                    requireHttps: true,
                    timeoutMs,
                    maxBytes: MAX_MANIFEST_BYTES,
                    signal: this.abortController.signal,
                    httpsClient: this.options.httpsClient
                });
                manifestText = buffer.toString('utf8');
            }

            const rawManifest: unknown = load(manifestText);
            if (!isPlainObject(rawManifest)) {
                throw new Error('Invalid manifest: expected YAML mapping');
            }
            const version = typeof rawManifest.version === 'string' && rawManifest.version.trim().length > 0
                ? rawManifest.version.trim()
                : '';
            if (!version) {
                throw new Error('Invalid manifest: missing or non-string version property');
            }
            if (rawManifest.path !== undefined && typeof rawManifest.path !== 'string') {
                throw new Error('Invalid manifest: path must be a string');
            }

            const rawPath = typeof rawManifest.path === 'string' ? rawManifest.path.trim() : '';
            const files = (Array.isArray(rawManifest.files) ? rawManifest.files : []).filter(isPlainObject);
            const rawReleaseUrl = typeof rawManifest.releaseUrl === 'string' ? rawManifest.releaseUrl : '';

            const compareFn = this.options.compareVersions ?? compareAppReleaseVersions;
            const isNewer = compareFn(version, this.getCurrentVersion()) > 0;
            const expectedSha512 = pickExpectedSha512(rawManifest);

            const candidateFile = files.find((f) => {
                const rawCandidate = typeof f.url === 'string'
                    ? f.url
                    : typeof f.name === 'string'
                        ? f.name
                        : typeof f.path === 'string'
                            ? f.path
                            : '';
                const name = rawCandidate.toLowerCase();
                return name.endsWith('.dmg') || name.endsWith('.zip');
            }) || files[0];

            const candidatePath = typeof candidateFile?.path === 'string' ? candidateFile.path.trim() : '';
            const candidateUrl = typeof candidateFile?.url === 'string' ? candidateFile.url.trim() : '';
            const candidateName = typeof candidateFile?.name === 'string' ? candidateFile.name.trim() : '';
            const artifactFileName = rawPath || candidateUrl || candidateName || candidatePath || '';

            if (artifactFileName) {
                assertSafeArtifactFileName(artifactFileName);
            } else if (isNewer) {
                throw new Error('Invalid update artifact filename');
            }

            const parsedManifestUrl = parsed;
            const lastSlashIndex = parsedManifestUrl.pathname.lastIndexOf('/');
            const basePath = lastSlashIndex >= 0
                ? parsedManifestUrl.pathname.slice(0, lastSlashIndex).replace(/\/+$/, '')
                : '';
            const baseDownloadUrl = `${parsedManifestUrl.origin}${basePath}`;
            const artifactUrl = artifactFileName
                ? `${baseDownloadUrl}/${encodeURIComponent(artifactFileName)}`
                : '';

            if (isNewer && !expectedSha512) {
                await this.log(`MacUpdaterStrategyAdapter: rejected update version=${version} (missing-checksum)`);
                return {
                    attempted: true,
                    available: false,
                    fallbackReason: 'missing-checksum'
                };
            }

            const rawReleaseName = typeof rawManifest.releaseName === 'string' ? rawManifest.releaseName : '';
            const rawReleaseNotes = typeof rawManifest.releaseNotes === 'string' ? rawManifest.releaseNotes : '';
            const releaseUrl = sanitizeHttpsReleaseUrl(
                rawReleaseUrl || undefined,
                feedOverride?.release?.htmlUrl || this.options.releasePageUrl || APP_UPDATE_RELEASE_PAGE_URL
            );

            const checkResult: AppUpdateCheckResult = {
                attempted: true,
                available: isNewer,
                canSelfUpdate: false,
                checksumSha512: expectedSha512,
                deferredUntilNextLaunch: false,
                downloadable: isNewer && !!artifactUrl,
                downloadReady: false,
                manifest: rawManifest,
                artifactUrl,
                artifactFileName,
                releaseName: rawReleaseName || (feedOverride?.release ? getReleaseDisplayName(feedOverride.release) : `v${version}`),
                releaseNotes: rawReleaseNotes,
                releaseUrl,
                selfApplicable: false,
                source: 'mac',
                version
            };

            this.latestKnownUpdate = checkResult;
            await this.log(`MacUpdaterStrategyAdapter: check completed version=${version} available=${isNewer} artifactUrl=${formatSafeUrlForLog(artifactUrl)}`);
            return checkResult;
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown; stack?: unknown })
                : null;
            await this.log(`MacUpdaterStrategyAdapter: checkForUpdates failed error=${formatSanitizedErrorForLog(error)}`);
            const sanitizedError = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
            return {
                attempted: true,
                available: false,
                error: sanitizedError,
                fallbackReason: errObj?.code === 'INSECURE_TRANSPORT' ? 'insecure-transport' : 'check-failed'
            };
        }
    }

    async downloadUpdate(releaseMetadata?: AppUpdaterReleaseMetadata | Partial<AppUpdateCheckResult>): Promise<AppUpdaterActionResult> {
        let updateInfo: Partial<AppUpdateCheckResult> | null = releaseMetadata
            ? { ...releaseMetadata }
            : this.latestKnownUpdate;
        if (!updateInfo?.artifactUrl) {
            const check = await this.checkForUpdates();
            if (!check.available || !check.artifactUrl) {
                return { ok: false, reason: 'no-update-available' };
            }
            updateInfo = check;
        }

        const artifactUrl = updateInfo.artifactUrl;
        if (!artifactUrl) {
            return { ok: false, reason: 'no-update-available' };
        }
        let parsedArtifactUrl: URL;
        try {
            parsedArtifactUrl = new URL(artifactUrl);
        } catch {
            await this.log(`MacUpdaterStrategyAdapter: download rejected invalid artifactUrl=${formatSafeUrlForLog(String(artifactUrl ?? ''))}`);
            return { ok: false, reason: 'invalid-artifact-url' };
        }
        if (parsedArtifactUrl.protocol !== 'https:' || parsedArtifactUrl.username !== '' || parsedArtifactUrl.password !== '') {
            await this.log(`MacUpdaterStrategyAdapter: download rejected insecure artifactUrl=${formatSafeUrlForError(parsedArtifactUrl)}`);
            return { ok: false, reason: 'insecure-transport' };
        }

        const cacheDir = this.resolveUpdateCacheDir();
        if (!cacheDir) {
            await this.log('MacUpdaterStrategyAdapter: download rejected (missing-cache-dir)');
            return { ok: false, reason: 'missing-cache-dir' };
        }
        await this.ensureDir(cacheDir);

        const fileName = updateInfo.artifactFileName || path.posix.basename(parsedArtifactUrl.pathname) || 'update.dmg';

        this.emitStatus({
            phase: 'download-started',
            update: this.summarizeUpdateState(updateInfo)
        });

        try {
            const downloader = new VerifiedArtifactDownloader({
                downloadFileImpl: this.options.downloadFile,
                httpClient: this.options.httpClient,
                httpsClient: this.options.httpsClient,
                fs: this.options.downloadFs,
                renameFn: this.options.renameFn,
                targetPlatform: this.options.targetPlatform
            });

            const expectedSha512 = updateInfo.checksumSha512 ?? pickExpectedSha512(updateInfo.manifest ?? updateInfo);
            const result = await downloader.download({
                url: artifactUrl,
                fileName,
                cacheDir,
                expectedSha512,
                timeoutMs: this.options.downloadTimeoutMs,
                signal: this.abortController.signal,
                onProgress: (downloaded, total, bytesPerSecond) => {
                    this.emitStatus({
                        phase: 'download-progress',
                        downloaded,
                        total,
                        bytesPerSecond,
                        update: this.summarizeUpdateState(updateInfo)
                    });
                }
            });

            this.downloadedArtifactPath = result.targetPath;
            this.downloadedArtifactSha512 = result.expectedSha512;

            const readyUpdate: AppUpdateCheckResult = {
                attempted: true,
                available: true,
                ...updateInfo,
                canSelfUpdate: false,
                checksumSha512: result.expectedSha512,
                downloadReady: true,
                selfApplicable: false
            };
            this.latestKnownUpdate = readyUpdate;

            await this.log(`MacUpdaterStrategyAdapter: download ready path=${result.targetPath} sha512=${result.expectedSha512}`);
            this.emitStatus({
                phase: 'download-ready',
                update: this.summarizeUpdateState(readyUpdate)
            });

            return { ok: true, artifactPath: result.targetPath };
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown; stack?: unknown })
                : null;
            const code = typeof errObj?.code === 'string' ? errObj.code : '';
            const sanitizedError = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
            let reason: string;
            if (code === 'INSECURE_TRANSPORT') {
                reason = 'insecure-transport';
            } else if (code === 'MISSING_CHECKSUM') {
                reason = 'missing-checksum';
            } else if (code === 'CHECKSUM_MISMATCH') {
                reason = 'checksum-mismatch';
                await this.log(`MacUpdaterStrategyAdapter: SHA-512 checksum mismatch error=${formatSanitizedErrorForLog(error)}`);
            } else {
                reason = 'download-error';
            }
            await this.log(`MacUpdaterStrategyAdapter: download failed reason=${reason} error=${formatSanitizedErrorForLog(error)}`);
            this.emitStatus({
                phase: 'download-failed',
                error: sanitizedError,
                reason,
                update: this.summarizeUpdateState(updateInfo)
            });
            return { ok: false, reason, error: sanitizedError };
        }
    }

    async installDownloadedUpdateNow(
        _releaseMetadata?: AppUpdaterReleaseMetadata | Partial<AppUpdateCheckResult>
    ): Promise<AppUpdaterActionResult> {
        await this.log('MacUpdaterStrategyAdapter: installDownloadedUpdateNow rejected (manual-install-required)');
        return {
            ok: false,
            reason: 'manual-install-required',
            ...(this.downloadedArtifactPath ? { artifactPath: this.downloadedArtifactPath } : {})
        };
    }

    async scheduleInstallOnNextLaunch(
        releaseMetadata?: AppUpdaterReleaseMetadata | Partial<AppUpdateCheckResult>
    ): Promise<AppUpdaterActionResult> {
        const updateInfo: Partial<AppUpdateCheckResult> | null = releaseMetadata
            ? { ...this.latestKnownUpdate, ...releaseMetadata }
            : this.latestKnownUpdate;
        if (!this.downloadedArtifactPath) {
            return { ok: false, reason: 'no-downloaded-update' };
        }

        const cacheDir = this.resolveUpdateCacheDir();
        if (!cacheDir) {
            await this.log('MacUpdaterStrategyAdapter: scheduleInstallOnNextLaunch rejected (missing-cache-dir)');
            return { ok: false, reason: 'missing-cache-dir' };
        }

        const rawExpectedSha512 =
            this.downloadedArtifactSha512 ??
            updateInfo?.checksumSha512 ??
            pickExpectedSha512(updateInfo?.manifest ?? updateInfo) ??
            null;
        const trimmedExpectedSha512 = typeof rawExpectedSha512 === 'string' ? rawExpectedSha512.trim() : null;
        const expectedSha512 =
            trimmedExpectedSha512 && SHA512_HEX_RE.test(trimmedExpectedSha512)
                ? Buffer.from(trimmedExpectedSha512, 'hex').toString('base64')
                : (trimmedExpectedSha512 || null);

        const stagedFilePath = path.join(cacheDir, 'mac-staged-update.json');
        const payload = {
            schemaVersion: 1,
            deferredAt: new Date().toISOString(),
            version: typeof updateInfo?.version === 'string' ? updateInfo.version : '',
            artifactPath: this.downloadedArtifactPath,
            expectedSha512
        };

        try {
            await writeAtomicJson(stagedFilePath, payload);
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { message?: unknown })
                : null;
            const sanitizedError = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
            await this.log(`MacUpdaterStrategyAdapter: failed writing mac-staged-update.json error=${formatSanitizedErrorForLog(error)}`);
            return { ok: false, reason: 'write-failed', error: sanitizedError };
        }

        this.emitStatus({
            phase: 'install-deferred',
            update: this.summarizeUpdateState({
                ...updateInfo,
                canSelfUpdate: false,
                deferredUntilNextLaunch: true,
                downloadReady: true,
                selfApplicable: false
            })
        });

        return { ok: true };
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
        return formatDefaultAppUpdateSummary(update, this.options.releasePageUrl || APP_UPDATE_RELEASE_PAGE_URL);
    }

    getDownloadedArtifactPath(): string | null {
        return this.downloadedArtifactPath;
    }

    dispose(): void {
        try {
            this.abortController.abort();
        } catch {}
    }
}
