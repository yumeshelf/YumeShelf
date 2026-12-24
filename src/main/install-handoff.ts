import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readInstallerContract } from './core/installer-contract-io';
import { appendRotatingLogLine } from './core/shared-io';
import { sanitizeUserPaths } from '../shared/path-sanitizer';
import {
    normalizePathForPlatform,
    resolvePlatform,
    type PlatformInput
} from '../shared/path-subsumption';

const INSTALLER_BASENAME_RE = /^(yumeshelf).*\.(exe|dmg|appimage|deb|rpm|zip)$/i;
const WINDOWS_LOCAL_DRIVE_RE = /^[A-Za-z]:[\\/]/;

function toBoolean(value: unknown, fallback = false): boolean {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
    return fallback;
}

export interface InstallHandoffFs {
    mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<string | undefined | void>;
    appendFile(filePath: string, data: string, encoding: BufferEncoding): Promise<void>;
    unlink(filePath: string): Promise<void>;
    readFile(path: string, encoding: BufferEncoding): Promise<string>;
    lstat(filePath: string): Promise<{ isSymbolicLink(): boolean; isFile(): boolean }>;
    stat?(filePath: string): Promise<{ isFile(): boolean; size: number }>;
    rename?(oldPath: string, newPath: string): Promise<void>;
}

export interface InstallHandoffServiceOptions {
    app: Pick<Electron.App, 'getPath'>;
    markerFile: string;
    fallbackMarkerFiles?: string[];
    logFile?: string;
    maxLogBytes?: number;
    targetPlatform?: PlatformInput;
    fs?: InstallHandoffFs;
    delayFn?: (ms: number) => Promise<void>;
}

export interface InstallHandoffResult {
    cleaned: boolean;
    markerPath: string;
    installerPath: string;
    shouldDeleteSetupFile: boolean;
    error?: string;
}

export interface InstallHandoffService {
    consumeManualInstallHandoff(): Promise<InstallHandoffResult | null>;
}

const defaultFs: InstallHandoffFs = {
    mkdir: (dirPath, options) => fs.mkdir(dirPath, options),
    appendFile: (filePath, data, encoding) => fs.appendFile(filePath, data, encoding),
    unlink: (filePath) => fs.unlink(filePath),
    readFile: (filePath, encoding) => fs.readFile(filePath, encoding),
    lstat: (filePath) => fs.lstat(filePath),
    stat: (filePath) => fs.stat(filePath),
    rename: (oldPath, newPath) => fs.rename(oldPath, newPath)
};

export function createInstallHandoffService({
    app,
    markerFile,
    fallbackMarkerFiles = [],
    logFile = '',
    maxLogBytes,
    targetPlatform,
    fs: fsOverride,
    delayFn = (ms: number) => delay(ms)
}: InstallHandoffServiceOptions): InstallHandoffService {
    const fsImpl = fsOverride ?? defaultFs;
    const resolvedPlatform = resolvePlatform(targetPlatform);

    const seenMarkerKeys = new Set<string>();
    const markerCandidates: string[] = [];
    for (const value of [markerFile, ...fallbackMarkerFiles]) {
        const trimmed = String(value ?? '').trim();
        if (!trimmed) continue;
        const dedupeKey = normalizePathForPlatform(trimmed, resolvedPlatform);
        if (!dedupeKey || seenMarkerKeys.has(dedupeKey)) continue;
        seenMarkerKeys.add(dedupeKey);
        markerCandidates.push(trimmed);
    }

    async function writeLog(message: string): Promise<void> {
        if (!logFile) return;
        try {
            const line = `[${new Date().toISOString()}] ${sanitizeUserPaths(message)}\n`;
            await appendRotatingLogLine(logFile, line, {
                dirPath: path.dirname(logFile),
                maxBytes: maxLogBytes,
                fs: fsImpl
            });
        } catch {}
    }

    async function readAvailableContract(): Promise<{ contract: Record<string, Record<string, string>>; markerPath: string } | null> {
        for (const candidate of markerCandidates) {
            try {
                const contract = await readInstallerContract(candidate, { fs: fsImpl });
                await writeLog(`marker_read_success path=${candidate}`);
                return { contract, markerPath: candidate };
            } catch (error: unknown) {
                const errObj = typeof error === 'object' && error !== null
                    ? (error as { code?: unknown; message?: unknown })
                    : null;
                const code = String(errObj?.code ?? '');
                const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
                await writeLog(`marker_read_miss path=${candidate} code=${code || 'unknown'} error=${errorMessage}`);
            }
        }
        return null;
    }

    async function deleteMarkerFiles(): Promise<void> {
        for (const candidate of markerCandidates) {
            try {
                await fsImpl.unlink(candidate);
                await writeLog(`marker_deleted path=${candidate}`);
            } catch (error: unknown) {
                const errObj = typeof error === 'object' && error !== null
                    ? (error as { code?: unknown; message?: unknown })
                    : null;
                const code = String(errObj?.code ?? '');
                if (code !== 'ENOENT') {
                    const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
                    await writeLog(`marker_delete_failed path=${candidate} code=${code || 'unknown'} error=${errorMessage}`);
                }
            }
        }
    }

    async function consumeManualInstallHandoff(): Promise<InstallHandoffResult | null> {
        await writeLog(`consume_begin markerFile=${markerFile} appData=${app.getPath('appData')} userData=${app.getPath('userData')} exe=${app.getPath('exe')}`);
        const markerPayload = await readAvailableContract();
        if (!markerPayload) {
            await writeLog(`consume_no_marker candidates=${markerCandidates.join(' | ')}`);
            return null;
        }

        const { contract, markerPath } = markerPayload;
        await deleteMarkerFiles();

        const install = contract.install || {};
        const installerPath = String(install.source || '').trim();
        const shouldDeleteSetupFile = toBoolean(install.deleteSetupFile, false);
        await writeLog(`consume_contract markerPath=${markerPath} installerPath=${installerPath || '<empty>'} deleteSetupFile=${shouldDeleteSetupFile}`);
        if (!installerPath || !shouldDeleteSetupFile) {
            return {
                cleaned: false,
                markerPath,
                installerPath,
                shouldDeleteSetupFile
            };
        }

        const currentExePath = app.getPath('exe');
        if (normalizePathForPlatform(installerPath, resolvedPlatform) === normalizePathForPlatform(currentExePath, resolvedPlatform)) {
            await writeLog(`cleanup_skipped_same_exe installerPath=${installerPath}`);
            return {
                cleaned: false,
                markerPath,
                installerPath,
                shouldDeleteSetupFile
            };
        }

        const p = resolvedPlatform === 'win32' ? path.win32 : path.posix;
        const normalized = p.normalize(installerPath);
        const hasControlChars = /[\0\r\n]/.test(installerPath);
        const hasTrailingSeparator = /[\\/]$/.test(installerPath);
        const isAbsolute = resolvedPlatform === 'win32'
            ? WINDOWS_LOCAL_DRIVE_RE.test(installerPath) && p.isAbsolute(installerPath)
            : p.isAbsolute(installerPath);
        const isRoot = p.parse(normalized).root === normalized;
        const isAllowedInstallerName = INSTALLER_BASENAME_RE.test(p.basename(installerPath));

        if (hasControlChars || hasTrailingSeparator || !isAbsolute || isRoot || !isAllowedInstallerName) {
            await writeLog(`cleanup_skipped_invalid_path installerPath=${installerPath}`);
            return {
                cleaned: false,
                markerPath,
                installerPath,
                shouldDeleteSetupFile
            };
        }

        try {
            const stat = await fsImpl.lstat(installerPath);
            if (stat.isSymbolicLink() || !stat.isFile()) {
                await writeLog(`cleanup_skipped_non_regular_file installerPath=${installerPath}`);
                return { cleaned: false, markerPath, installerPath, shouldDeleteSetupFile };
            }
        } catch (error: unknown) {
            const errObj = typeof error === 'object' && error !== null
                ? (error as { code?: unknown; message?: unknown })
                : null;
            const code = String(errObj?.code ?? '');
            if (code === 'ENOENT') {
                await writeLog(`cleanup_already_missing installerPath=${installerPath}`);
                return { cleaned: true, markerPath, installerPath, shouldDeleteSetupFile };
            }
            const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
            await writeLog(`cleanup_lstat_failed installerPath=${installerPath} code=${code || 'unknown'} error=${errorMessage}`);
            return { cleaned: false, error: errorMessage, markerPath, installerPath, shouldDeleteSetupFile };
        }

        const retryDelaysMs = [0, 400, 1200, 3000, 7000];
        for (let index = 0; index < retryDelaysMs.length; index += 1) {
            const waitMs = retryDelaysMs[index];
            if (waitMs > 0) {
                await delayFn(waitMs);
            }
            try {
                await fsImpl.unlink(installerPath);
                await writeLog(`cleanup_success installerPath=${installerPath} attempt=${index + 1}`);
                console.log(sanitizeUserPaths(`[INSTALL-HANDOFF] removed installer source ${installerPath}`));
                return {
                    cleaned: true,
                    markerPath,
                    installerPath,
                    shouldDeleteSetupFile
                };
            } catch (error: unknown) {
                const errObj = typeof error === 'object' && error !== null
                    ? (error as { code?: unknown; message?: unknown })
                    : null;
                const errorCode = String(errObj?.code ?? '');
                const errorMessage = sanitizeUserPaths(String(errObj?.message ?? error ?? ''));
                if (errorCode === 'ENOENT') {
                    await writeLog(`cleanup_already_missing installerPath=${installerPath} attempt=${index + 1}`);
                    return {
                        cleaned: true,
                        markerPath,
                        installerPath,
                        shouldDeleteSetupFile
                    };
                }
                await writeLog(`cleanup_retry installerPath=${installerPath} attempt=${index + 1} waitMs=${waitMs} code=${errorCode || 'unknown'} error=${errorMessage}`);
                if (index === retryDelaysMs.length - 1) {
                    console.warn(sanitizeUserPaths(`[INSTALL-HANDOFF] failed to remove installer source ${installerPath}: ${errorMessage}`));
                    return {
                        cleaned: false,
                        error: errorMessage,
                        markerPath,
                        installerPath,
                        shouldDeleteSetupFile
                    };
                }
            }
        }

        return {
            cleaned: false,
            markerPath,
            installerPath,
            shouldDeleteSetupFile
        };
    }

    return {
        consumeManualInstallHandoff
    };
}
