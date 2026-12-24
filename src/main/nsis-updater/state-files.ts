import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isPlainObject } from '../../shared/object-guards';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';
import {
    isSubsumedBy,
    normalizePathForPlatform,
    type PlatformInput
} from '../../shared/path-subsumption';
import type { NsisUpdater } from 'electron-updater';
import type { AppUpdateSummary } from '../app-updates/release-utils';
import type { UpdaterRuntimeInfo } from './runtime';
import type { NsisUpdateInfoLike } from './update-info';
import { quarantineCorruptFile, writeAtomicJson } from '../core/shared-io';

export interface FeedOverride {
    channel: string;
    provider: string;
    release?: {
        version?: string;
        tagName?: string;
        htmlUrl?: string;
        name?: string;
        body?: string;
        publishedAt?: string | null;
    };
    url: string;
}

export interface NsisUpdaterWithRuntime extends NsisUpdater {
    __yumeshelfRuntime?: UpdaterRuntimeInfo;
}

export interface DownloadUpdateActionResult {
    ok: boolean;
    reason?: string;
    error?: string;
    alreadyReady?: boolean;
    installerPath?: string;
    update?: AppUpdateSummary;
}

export interface UpdaterState {
    updater: NsisUpdaterWithRuntime | null;
    latestUpdateInfo: NsisUpdateInfoLike | null;
    latestDownloadedEvent: unknown;
    activeDownloadPromise: Promise<DownloadUpdateActionResult> | null;
    updaterFeedKey: string | null;
}

export interface UpdaterStateFiles {
    clearDeferredInstallState: () => Promise<void>;
    clearDownloadedState: () => Promise<void>;
    getValidatedDeferredInstallState: () => Promise<DownloadedState | null>;
    getValidatedDownloadedStateForVersion: (version: string) => Promise<DownloadedState | null>;
    readDeferredInstallState: () => Promise<DownloadedState | null>;
    readDownloadedState: () => Promise<DownloadedState | null>;
    writeDeferredInstallState: (state: DownloadedState) => Promise<void>;
    writeDownloadedState: (state: DownloadedState) => Promise<void>;
}

export interface DownloadedState {
    schemaVersion: 1;
    downloadedAt: string | null;
    expectedSha512: string | null;
    installerPath: string;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    version: string;
}

export interface StateFilesConfig {
    appendUpdateLog: (message: string) => Promise<void> | void;
    normalizeDownloadedState: (raw: unknown) => DownloadedState | null;
    readFile?: (filePath: string, encoding: BufferEncoding) => Promise<string>;
    targetPlatform?: PlatformInput;
    updateCacheDir: string;
    verifyInstallerHash: (filePath: string) => Promise<string>;
}

function getErrorCode(error: unknown): string {
    if (typeof error !== 'object' || error === null) return '';
    return String((error as { code?: unknown }).code ?? '');
}

function getErrorMessage(error: unknown): string {
    const chain = extractSanitizedCauseChain(error);
    if (chain.length > 0 && chain[0]?.message) {
        return chain[0].message;
    }
    const errObj = typeof error === 'object' && error !== null
        ? (error as { message?: unknown })
        : null;
    return sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
}

function isContainedInCacheDir(installerPath: string, cacheDir: string, platform?: PlatformInput): boolean {
    return (
        isSubsumedBy(installerPath, cacheDir, platform) &&
        normalizePathForPlatform(installerPath, platform) !== normalizePathForPlatform(cacheDir, platform)
    );
}

export function createStateFiles({
    appendUpdateLog,
    normalizeDownloadedState,
    readFile,
    targetPlatform,
    updateCacheDir,
    verifyInstallerHash
}: StateFilesConfig) {
    const downloadedStateFile = path.join(updateCacheDir, 'nsis-downloaded-state.json');
    const deferredInstallStateFile = path.join(updateCacheDir, 'nsis-deferred-install.json');
    const readFileFn = readFile ?? ((p: string, enc: BufferEncoding) => fs.readFile(p, enc));

    async function readStateJson(filePath: string): Promise<unknown> {
        let rawText: string;
        try {
            rawText = await readFileFn(filePath, 'utf8');
        } catch (error: unknown) {
            const code = getErrorCode(error);
            if (code === 'ENOENT') {
                return null;
            }
            await appendUpdateLog(
                `state-file read-failed path=${sanitizeUserPaths(filePath)} code=${code || 'unknown'} error=${getErrorMessage(error)}`
            );
            return null;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
        } catch (error: unknown) {
            if (error instanceof SyntaxError) {
                await appendUpdateLog(
                    `state-file corrupt-json path=${sanitizeUserPaths(filePath)} error=${getErrorMessage(error)}`
                );
                await quarantineCorruptFile(filePath);
                return null;
            }
            const code = getErrorCode(error);
            await appendUpdateLog(
                `state-file read-failed path=${sanitizeUserPaths(filePath)} code=${code || 'unknown'} error=${getErrorMessage(error)}`
            );
            return null;
        }

        if (!isPlainObject(parsed)) {
            await appendUpdateLog(`state-file invalid-root path=${sanitizeUserPaths(filePath)}`);
            await quarantineCorruptFile(filePath);
            return null;
        }
        return parsed;
    }

    async function readNormalizedStateFile(
        filePath: string,
        logPrefix: 'downloaded-state' | 'deferred-install'
    ): Promise<DownloadedState | null> {
        const raw = await readStateJson(filePath);
        if (!raw) return null;
        if (isPlainObject(raw) && raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
            await appendUpdateLog(
                `${logPrefix} unsupported-schema-version path=${sanitizeUserPaths(filePath)} version=${String(raw.schemaVersion)}`
            );
            return null;
        }
        return normalizeDownloadedState(raw);
    }

    async function removeStateFile(
        filePath: string,
        logPrefix: 'downloaded-state' | 'deferred-install'
    ): Promise<void> {
        try {
            await fs.unlink(filePath);
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown })
                : null;
            const code = String(errObj?.code ?? '');
            if (code !== 'ENOENT') {
                await appendUpdateLog(
                    `${logPrefix} clear-failed path=${sanitizeUserPaths(filePath)} code=${code || 'unknown'} error=${sanitizeUserPaths(String(errObj?.message ?? error ?? ''))}`
                );
            }
        }
    }

    async function validateInstallerState(
        state: DownloadedState,
        logPrefix: 'downloaded-state' | 'deferred-install',
        clearState: () => Promise<void>
    ): Promise<DownloadedState | null> {
        const safePath = sanitizeUserPaths(state.installerPath);
        if (!isContainedInCacheDir(state.installerPath, updateCacheDir, targetPlatform)) {
            await appendUpdateLog(`${logPrefix} stale-path-outside-cache path=${safePath}`);
            await clearState();
            return null;
        }
        if (!state.expectedSha512) {
            await appendUpdateLog(`${logPrefix} stale-missing-checksum path=${safePath}`);
            await clearState();
            return null;
        }
        try {
            await fs.access(state.installerPath);
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown })
                : null;
            const code = String(errObj?.code ?? '');
            if (code === 'ENOENT') {
                await appendUpdateLog(`${logPrefix} stale-missing-installer path=${safePath}`);
            } else {
                await appendUpdateLog(
                    `${logPrefix} stale-access-error path=${safePath} code=${code || 'unknown'} error=${sanitizeUserPaths(String(errObj?.message ?? error ?? ''))}`
                );
            }
            await clearState();
            return null;
        }
        let digest: string;
        try {
            digest = await verifyInstallerHash(state.installerPath);
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown })
                : null;
            const code = String(errObj?.code ?? '');
            if (code === 'ENOENT') {
                await appendUpdateLog(`${logPrefix} stale-missing-installer path=${safePath}`);
            } else {
                await appendUpdateLog(
                    `${logPrefix} stale-hash-error path=${safePath} code=${code || 'unknown'} error=${sanitizeUserPaths(String(errObj?.message ?? error ?? ''))}`
                );
            }
            await clearState();
            return null;
        }
        if (digest !== state.expectedSha512) {
            await appendUpdateLog(`${logPrefix} stale-signature-mismatch path=${safePath}`);
            await clearState();
            return null;
        }
        return state;
    }

    async function readDownloadedState(): Promise<DownloadedState | null> {
        return readNormalizedStateFile(downloadedStateFile, 'downloaded-state');
    }

    async function writeDownloadedState(state: DownloadedState): Promise<void> {
        await writeAtomicJson(downloadedStateFile, state);
    }

    async function clearDownloadedState(): Promise<void> {
        await removeStateFile(downloadedStateFile, 'downloaded-state');
    }

    async function readDeferredInstallState(): Promise<DownloadedState | null> {
        return readNormalizedStateFile(deferredInstallStateFile, 'deferred-install');
    }

    async function writeDeferredInstallState(state: DownloadedState): Promise<void> {
        await writeAtomicJson(deferredInstallStateFile, state);
    }

    async function clearDeferredInstallState(): Promise<void> {
        await removeStateFile(deferredInstallStateFile, 'deferred-install');
    }

    async function getValidatedDownloadedStateForVersion(version: string): Promise<DownloadedState | null> {
        const state = await readDownloadedState();
        if (!state) return null;
        if (state.version !== version) {
            await clearDownloadedState();
            return null;
        }
        return validateInstallerState(state, 'downloaded-state', clearDownloadedState);
    }

    async function getValidatedDeferredInstallState(): Promise<DownloadedState | null> {
        const state = await readDeferredInstallState();
        if (!state) return null;
        return validateInstallerState(state, 'deferred-install', clearDeferredInstallState);
    }

    return {
        clearDeferredInstallState,
        clearDownloadedState,
        getValidatedDeferredInstallState,
        getValidatedDownloadedStateForVersion,
        readDeferredInstallState,
        readDownloadedState,
        writeDeferredInstallState,
        writeDownloadedState
    };
}
