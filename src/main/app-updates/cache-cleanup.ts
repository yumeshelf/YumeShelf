import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isPlainObject } from '../../shared/object-guards';
import { formatSanitizedErrorForLog, sanitizeUserPaths } from '../../shared/path-sanitizer';
import { normalizePathForPlatform, resolvePlatform, type PlatformInput } from '../../shared/path-subsumption';

const STATE_FILES = [
    { fileName: 'nsis-downloaded-state.json', pathKey: 'installerPath' },
    { fileName: 'nsis-deferred-install.json', pathKey: 'installerPath' },
    { fileName: 'mac-staged-update.json', pathKey: 'artifactPath' }
] as const;

const INSTALLER_ARTIFACT_RE = /^(?:YumeShelf-Setup-.*\.exe|YumeShelf-.*\.(?:dmg|zip|AppImage|tar\.gz|blockmap))$/i;
const ORPHAN_TEMP_RE = /(?:\.download\.\d+|\.tmp\.[a-f0-9-]+|\.tmp\.\d+.*)$/i;

export interface UpdateCacheCleanupFs {
    readdir(dirPath: string): Promise<string[]>;
    readFile(filePath: string, encoding: BufferEncoding): Promise<string>;
    lstat(filePath: string): Promise<{ isSymbolicLink(): boolean; isFile(): boolean }>;
    unlink(filePath: string): Promise<void>;
}

export interface PruneUpdateCacheOptions {
    updateCacheDir: string;
    appendUpdateLog?: (message: string) => Promise<void> | void;
    targetPlatform?: PlatformInput;
    fs?: UpdateCacheCleanupFs;
}

export interface PruneUpdateCacheResult {
    deleted: string[];
    skipped: string[];
    errors: Array<{ file: string; error: string }>;
}

const defaultFs: UpdateCacheCleanupFs = {
    readdir: (dirPath) => fs.readdir(dirPath),
    readFile: (filePath, encoding) => fs.readFile(filePath, encoding),
    lstat: (filePath) => fs.lstat(filePath),
    unlink: (filePath) => fs.unlink(filePath)
};

function getErrorCode(error: unknown): string {
    if (typeof error !== 'object' || error === null) return '';
    return String((error as { code?: unknown }).code ?? '');
}

function isCandidateForCleanup(fileName: string): boolean {
    return INSTALLER_ARTIFACT_RE.test(fileName) || ORPHAN_TEMP_RE.test(fileName);
}

async function collectReferencedPaths(
    updateCacheDir: string,
    fsImpl: UpdateCacheCleanupFs,
    pathImpl: typeof path.win32 | typeof path.posix,
    platform: PlatformInput
): Promise<Set<string>> {
    const keep = new Set<string>();
    for (const entry of STATE_FILES) {
        const statePath = pathImpl.join(updateCacheDir, entry.fileName);
        try {
            const raw = await fsImpl.readFile(statePath, 'utf8');
            const cleaned = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
            const parsed: unknown = JSON.parse(cleaned);
            if (!isPlainObject(parsed)) continue;
            const candidate = parsed[entry.pathKey];
            if (typeof candidate === 'string' && candidate.trim().length > 0) {
                keep.add(normalizePathForPlatform(candidate.trim(), platform));
            }
        } catch {
            // Missing or unreadable state files are handled by their own validators.
        }
    }
    return keep;
}

export async function pruneUpdateCacheDir(
    options: PruneUpdateCacheOptions
): Promise<PruneUpdateCacheResult> {
    const {
        updateCacheDir,
        appendUpdateLog,
        targetPlatform,
        fs: fsImpl = defaultFs
    } = options;

    const deleted: string[] = [];
    const skipped: string[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    const resolvedPlatform = resolvePlatform(targetPlatform);
    const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;

    const safeLog = async (message: string): Promise<void> => {
        if (!appendUpdateLog) return;
        try {
            await appendUpdateLog(sanitizeUserPaths(message));
        } catch {
            // Best-effort logging only.
        }
    };

    let entries: string[];
    try {
        entries = await fsImpl.readdir(updateCacheDir);
    } catch (error: unknown) {
        if (getErrorCode(error) === 'ENOENT') {
            return { deleted, skipped, errors };
        }
        const message = formatSanitizedErrorForLog(error);
        await safeLog(`cache-cleanup readdir-failed dir=${updateCacheDir} error=${message}`);
        errors.push({ file: updateCacheDir, error: message });
        return { deleted, skipped, errors };
    }

    const keepPaths = await collectReferencedPaths(updateCacheDir, fsImpl, pathImpl, resolvedPlatform);

    for (const fileName of entries) {
        if (!isCandidateForCleanup(fileName)) {
            skipped.push(fileName);
            continue;
        }

        const fullPath = pathImpl.join(updateCacheDir, fileName);
        if (keepPaths.has(normalizePathForPlatform(fullPath, resolvedPlatform))) {
            skipped.push(fileName);
            continue;
        }

        try {
            const stat = await fsImpl.lstat(fullPath);
            if (stat.isSymbolicLink() || !stat.isFile()) {
                skipped.push(fileName);
                continue;
            }
            await fsImpl.unlink(fullPath);
            deleted.push(fileName);
        } catch (error: unknown) {
            if (getErrorCode(error) === 'ENOENT') {
                skipped.push(fileName);
                continue;
            }
            const message = formatSanitizedErrorForLog(error);
            await safeLog(`cache-cleanup unlink-failed file=${fullPath} error=${message}`);
            errors.push({ file: fullPath, error: message });
        }
    }

    if (deleted.length > 0) {
        await safeLog(`cache-cleanup pruned count=${deleted.length} files=${deleted.join(', ')}`);
    }

    return { deleted, skipped, errors };
}
