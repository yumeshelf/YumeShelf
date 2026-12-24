import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import {
    downloadFile,
    formatSafeUrlForLog,
    type DownloadFileFs
} from '../core/http-download';
import { VerifiedArtifactDownloader } from '../app-updates/verified-downloader';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import { resolvePlatform, type PlatformInput } from '../../shared/path-subsumption';
import { buildDownloadedState, pickReleaseName, pickReleaseNotes } from './update-info';
import { classifyErrorReason } from './runtime';
import { UpdaterState, UpdaterStateFiles } from './state-files';

export interface DownloadUpdateContext {
    releasePageUrl: string;
    updateCacheDir: string;
    state: UpdaterState;
    stateFiles: UpdaterStateFiles;
    emitStatus: (payload: any) => void;
    summarizeUpdateState: (payload: any) => any;
    ensureDir: (dirPath: string) => Promise<void>;
    configureUpdaterFeed: (runtime: any) => Promise<{ updater: any; feedOverride: any }>;
    resolveRuntime: () => any;
    appendUpdateLog: (message: string) => any;
    VERBOSE_UPDATE_LOG?: boolean;
    checkForUpdates: () => Promise<any>;
    downloadFileImpl?: typeof downloadFile;
    httpClient?: Pick<typeof http, 'get'>;
    httpsClient?: Pick<typeof https, 'get'>;
    downloadFs?: DownloadFileFs;
    renameFn?: (src: string, dest: string) => Promise<void>;
    targetPlatform?: PlatformInput;
    downloadTimeoutMs?: number;
}

export async function downloadUpdate(context: DownloadUpdateContext, releaseMetadata: any = {}): Promise<any> {
    const {
        releasePageUrl,
        updateCacheDir,
        state,
        stateFiles,
        emitStatus,
        summarizeUpdateState,
        configureUpdaterFeed,
        resolveRuntime,
        appendUpdateLog,
        VERBOSE_UPDATE_LOG
    } = context;

    const {
        getValidatedDownloadedStateForVersion,
        writeDownloadedState
    } = stateFiles;

    if (state.activeDownloadPromise) return state.activeDownloadPromise;

    const updateState = await context.checkForUpdates();
    if (state.activeDownloadPromise) return state.activeDownloadPromise;
    if (!updateState.available || !updateState.updateInfo) {
        return { ok: false, reason: 'no-update' };
    }

    if (updateState.downloadReady && updateState.downloadedState) {
        const readyUpdate = summarizeUpdateState({
            ...updateState,
            releaseName: releaseMetadata.releaseName || updateState.releaseName,
            releaseNotes: releaseMetadata.releaseNotes || updateState.releaseNotes,
            releaseUrl: releaseMetadata.releaseUrl || updateState.releaseUrl
        });
        emitStatus({
            phase: 'download-ready',
            update: readyUpdate
        });
        return {
            ok: true,
            alreadyReady: true,
            installerPath: updateState.downloadedState.installerPath,
            update: readyUpdate
        };
    }

    if (!updateState.downloadReady || !updateState.downloadedState) {
        const validatedDownloadedState = await getValidatedDownloadedStateForVersion(updateState.updateInfo.version);
        if (state.activeDownloadPromise) return state.activeDownloadPromise;
        if (validatedDownloadedState) {
            const readyUpdate = summarizeUpdateState({
                ...updateState,
                downloadReady: true,
                releaseName: releaseMetadata.releaseName || validatedDownloadedState.releaseName || updateState.releaseName,
                releaseNotes: releaseMetadata.releaseNotes || validatedDownloadedState.releaseNotes || updateState.releaseNotes,
                releaseUrl: releaseMetadata.releaseUrl || validatedDownloadedState.releaseUrl || updateState.releaseUrl
            });
            emitStatus({
                phase: 'download-ready',
                update: readyUpdate
            });
            return {
                ok: true,
                alreadyReady: true,
                installerPath: validatedDownloadedState.installerPath,
                update: readyUpdate
            };
        }
    }

    const readyCandidate = summarizeUpdateState({
        ...updateState,
        releaseName: releaseMetadata.releaseName || updateState.releaseName,
        releaseNotes: releaseMetadata.releaseNotes || updateState.releaseNotes,
        releaseUrl: releaseMetadata.releaseUrl || updateState.releaseUrl
    });

    emitStatus({
        phase: 'download-started',
        update: readyCandidate
    });

    state.activeDownloadPromise = (async () => {
        const abortController = new AbortController();

        try {
            const version = updateState.updateInfo.version;
            const files = Array.isArray(updateState.updateInfo.files) ? updateState.updateInfo.files : [];
            const fileEntry = files.find((entry: any) => {
                const candidate = String(entry?.url || entry?.name || entry?.path || '').toLowerCase();
                return candidate.endsWith('.exe');
            }) || files[0];

            const fileName = fileEntry?.url || fileEntry?.name || fileEntry?.path || `YumeShelf-Setup-${version}.exe`;
            const rawExpectedSha512 = fileEntry?.sha512 || updateState.updateInfo.sha512 || null;

            // SEC-08: Enforce expectedSha512 must be present up-front
            if (!rawExpectedSha512) {
                throw Object.assign(
                    new Error('Security Error: expected SHA-512 metadata is missing. Download rejected.'),
                    { code: 'MISSING_CHECKSUM' }
                );
            }
            const expectedSha512 = String(rawExpectedSha512).trim();

            const runtime = resolveRuntime();
            const { feedOverride } = await configureUpdaterFeed(runtime);

            let downloadUrl = fileName;
            if (!/^https?:\/\//i.test(downloadUrl)) {
                const base = feedOverride?.url || `https://github.com/yumeshelf/YumeShelf/releases/download/v${version}`;
                const encodedFileName = encodeURIComponent(fileName).replaceAll('%2B', '+');
                downloadUrl = `${base.replace(/\/$/, '')}/${encodedFileName}`;
            }

            // URL Protocol Sanitization: Mandate HTTPS scheme
            let parsedUrl: URL;
            try {
                parsedUrl = new URL(downloadUrl);
            } catch {
                throw new Error(`invalid-artifact-url: ${formatSafeUrlForLog(downloadUrl)}`);
            }

            if (parsedUrl.protocol !== 'https:') {
                await appendUpdateLog(`nsis-updater download rejected non-https url=${formatSafeUrlForLog(downloadUrl)}`);
                throw Object.assign(
                    new Error(`insecure-transport: URL scheme must be https, got ${parsedUrl.protocol}`),
                    { code: 'INSECURE_TRANSPORT' }
                );
            }

            const targetFileName = path.posix.basename(parsedUrl.pathname) || `YumeShelf-Setup-${version}.exe`;
            const pathImpl = resolvePlatform(context.targetPlatform) === 'win32' ? path.win32 : path.posix;
            const plannedTargetPath = pathImpl.join(updateCacheDir, targetFileName);

            if (VERBOSE_UPDATE_LOG) {
                await appendUpdateLog(
                    `nsis-updater single-stream started url=${formatSafeUrlForLog(downloadUrl)} target=${sanitizeUserPaths(plannedTargetPath)} sha512=${expectedSha512}`
                );
            }

            const downloader = new VerifiedArtifactDownloader({
                downloadFileImpl: context.downloadFileImpl,
                httpClient: context.httpClient,
                httpsClient: context.httpsClient,
                fs: context.downloadFs,
                renameFn: context.renameFn,
                targetPlatform: context.targetPlatform
            });

            const { targetPath: installerPath } = await downloader.download({
                url: downloadUrl,
                fileName: targetFileName,
                cacheDir: updateCacheDir,
                expectedSha512,
                timeoutMs: context.downloadTimeoutMs ?? 30000,
                signal: abortController.signal,
                onProgress: (downloaded, total, bytesPerSecond) => {
                    emitStatus({
                        phase: 'download-progress',
                        downloaded,
                        total,
                        bytesPerSecond,
                        update: readyCandidate
                    });
                }
            });

            if (VERBOSE_UPDATE_LOG) {
                await appendUpdateLog('nsis-updater single-stream SHA-512 validation passed!');
            }

            // Normalize expectedSha512 to canonical Base64 for state storage
            // To ensure compatibility with getValidatedDeferredInstallState() which uses sha512FileBase64
            const canonicalExpectedSha512 = (/^[0-9a-fA-F]{128}$/.test(expectedSha512))
                ? Buffer.from(expectedSha512, 'hex').toString('base64')
                : expectedSha512;

            const downloadedState = buildDownloadedState(
                updateState.updateInfo,
                installerPath,
                releaseMetadata.releaseUrl || updateState.releaseUrl
            ) as any;
            downloadedState.expectedSha512 = canonicalExpectedSha512;

            if (releaseMetadata.releaseName) {
                downloadedState.releaseName = releaseMetadata.releaseName;
            }
            if (releaseMetadata.releaseNotes) {
                downloadedState.releaseNotes = releaseMetadata.releaseNotes;
            }

            await writeDownloadedState(downloadedState);

            const readyUpdate = summarizeUpdateState({
                available: true,
                canSelfUpdate: true,
                deferredUntilNextLaunch: false,
                downloadable: true,
                downloadReady: true,
                releaseName: downloadedState.releaseName,
                releaseNotes: downloadedState.releaseNotes,
                releaseUrl: downloadedState.releaseUrl || releasePageUrl,
                selfApplicable: true,
                version: downloadedState.version
            });

            emitStatus({
                phase: 'download-ready',
                update: readyUpdate
            });

            if (VERBOSE_UPDATE_LOG) {
                await appendUpdateLog(`nsis-updater ready version=${downloadedState.version} installer=${sanitizeUserPaths(downloadedState.installerPath)}`);
            }

            return {
                ok: true,
                installerPath: downloadedState.installerPath,
                update: readyUpdate
            };
        } catch (error) {
            let effectiveError: any = error;
            if (abortController.signal.aborted && (abortController.signal as any).reason) {
                effectiveError = (abortController.signal as any).reason;
            } else if (String((error as any)?.name || '').toLowerCase() === 'aborterror' || String((error as any)?.message || '').toLowerCase().includes('abort')) {
                effectiveError = new Error('Download timed out or aborted');
            }
            const reason = classifyErrorReason(effectiveError);
            await appendUpdateLog(`nsis-updater download-failed reason=${reason} error=${sanitizeUserPaths(String((effectiveError as any)?.stack || effectiveError || ''))}`);

            const sanitizedErrorMessage = sanitizeUserPaths(String((error as any)?.message || error || ''));

            emitStatus({
                error: sanitizedErrorMessage,
                phase: 'download-failed',
                reason,
                update: summarizeUpdateState({
                    available: true,
                    canSelfUpdate: true,
                    deferredUntilNextLaunch: false,
                    downloadable: true,
                    downloadReady: false,
                    releaseName: releaseMetadata.releaseName || pickReleaseName(updateState.updateInfo),
                    releaseNotes: releaseMetadata.releaseNotes || pickReleaseNotes(updateState.updateInfo),
                    releaseUrl: releaseMetadata.releaseUrl || updateState.releaseUrl,
                    selfApplicable: true,
                    version: updateState.updateInfo?.version || ''
                })
            });
            return {
                ok: false,
                error: sanitizedErrorMessage,
                reason
            };
        } finally {
            state.activeDownloadPromise = null;
        }
    })();

    return state.activeDownloadPromise;
}
