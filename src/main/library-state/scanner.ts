import { normalizeSaveEditorTranslationConfig } from '@yumeshelf/translator';
import type { SaveEditorTranslationConfig } from '@yumeshelf/translator/types';
import type { AddonCleanOnExitGlobalMode } from '@yumeshelf/addons';
import {
    WRAPPER_DIRECTORY_NAMES,
    adaptFileSystem,
    collectGameCandidatesDetailed as engineCollectGameCandidatesDetailed,
    dedupeCandidates,
    isAutoHiddenExecutable,
    isBlacklistedExecutableName,
    isDescendantPath,
    isRecognizedExecutable,
    normalizePathForComparison,
    pickPreferredExecutable,
    resolveAppBundleExecutable,
    resolveEffectiveEngineExePath,
    shouldPromoteWrapperDirectory,
    type CandidateGame,
    type DetailedScanResult,
    type EngineLogger,
    type ExecutableCandidate,
    type ScanOptions,
    type ScannerDirEntry,
    type ScannerFileSystem
} from '@yumeshelf/engine';
import {
    type PlatformInput,
    normalizePathForPlatform,
    buildGameKey,
    getFolderBaseName,
    getFolderBaseName as getLeafFolderName
} from '../../shared/path-subsumption';
import {
    DANGEROUS_RECORD_KEYS,
    isSafeRecordKey,
    isPlainObject
} from '../../shared/object-guards';

export {
    buildGameKey,
    getFolderBaseName,
    getLeafFolderName,
    DANGEROUS_RECORD_KEYS,
    DANGEROUS_RECORD_KEYS as DANGEROUS_KEYS,
    isSafeRecordKey,
    isPlainObject,
    WRAPPER_DIRECTORY_NAMES,
    adaptFileSystem,
    dedupeCandidates,
    isAutoHiddenExecutable,
    isBlacklistedExecutableName,
    isDescendantPath,
    isRecognizedExecutable,
    normalizePathForComparison,
    pickPreferredExecutable,
    resolveAppBundleExecutable,
    resolveEffectiveEngineExePath,
    shouldPromoteWrapperDirectory,
    type CandidateGame,
    type DetailedScanResult,
    type ExecutableCandidate,
    type SaveEditorTranslationConfig,
    type ScanOptions,
    type ScannerDirEntry,
    type ScannerFileSystem
};

export const DEFAULT_LIBRARY_MAX_DEPTH = 5;
export const MIN_LIBRARY_MAX_DEPTH = 0;
export const MAX_LIBRARY_MAX_DEPTH = 12;

export interface LibraryConfig {
    libraryPaths: string[];
    libraryPath: string;
    maxDepth: number;
    autoLaunch: boolean | 'minimized';
    minimizeToTray: boolean;
    telemetryEnabled?: boolean;
    exposeBetaOptions?: boolean;
    titleDisplayMode?: 'metadata' | 'legacy_folder';
    displayProductCodes?: boolean;
    autoAllowLargeSaves?: boolean;
    preferredLocale?: string;
    folderAliases?: Record<string, string>;
    saveEditorTranslation?: SaveEditorTranslationConfig;
    addonCleanOnExitMode?: AddonCleanOnExitGlobalMode;
    addonMarketplaceAutoFilterByEngine?: boolean;
    addonShowIncompatibleByDefault?: boolean;
}

export function clampLibraryMaxDepth(value: any): number {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    if (!Number.isFinite(parsed)) return DEFAULT_LIBRARY_MAX_DEPTH;
    return Math.min(MAX_LIBRARY_MAX_DEPTH, Math.max(MIN_LIBRARY_MAX_DEPTH, parsed));
}

export function normalizeLibraryConfigShape(config: any, targetPlatform?: PlatformInput): LibraryConfig {
    const base = isPlainObject(config) ? config : {};
    const rawPaths = base.libraryPaths || (base.libraryPath ? [base.libraryPath] : []);
    const incomingPaths = Array.isArray(rawPaths) ? rawPaths : [];

    const libraryPaths: string[] = [];
    const seen = new Set<string>();

    for (const p of incomingPaths) {
        if (typeof p !== 'string' || p.trim() === '') {
            continue;
        }
        if (/\0|\r|\n/.test(p)) {
            console.warn('[SECURITY][CONFIG_PATH_INJECTION] Omitted invalid library path containing illegal characters:', { path: p });
            continue;
        }
        const canonicalPath = normalizePathForPlatform(p, targetPlatform);
        if (!canonicalPath) {
            continue;
        }
        if (canonicalPath === '/' || /^[A-Za-z]:\/?$/.test(canonicalPath)) {
            console.warn('[SECURITY][CONFIG] Blocked configuration of filesystem root as library path:', { targetPath: p });
            continue;
        }
        if (!seen.has(canonicalPath)) {
            seen.add(canonicalPath);
            libraryPaths.push(p.trim().replace(/[\\/]+$/, ''));
        }
    }

    const folderAliases: Record<string, string> = {};
    if (isPlainObject(base.folderAliases)) {
        for (const key of Object.keys(base.folderAliases)) {
            if (typeof key !== 'string' || !key.trim()) {
                continue;
            }
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                continue;
            }
            if (/\0|\r|\n/.test(key)) {
                continue;
            }
            const canonicalKey = normalizePathForPlatform(key, targetPlatform);
            if (!canonicalKey || canonicalKey === '__proto__' || canonicalKey === 'constructor' || canonicalKey === 'prototype') {
                continue;
            }
            const val = (base.folderAliases as any)[key];
            if (typeof val !== 'string') {
                continue;
            }
            const sanitizedVal = val.replace(/[\r\n\t\x00-\x1f]/g, '').trim().slice(0, 255);
            if (!sanitizedVal) {
                continue;
            }
            folderAliases[canonicalKey] = sanitizedVal;
        }
    }

    const rawLocale = typeof base.preferredLocale === 'string' ? base.preferredLocale.trim() : undefined;
    return {
        libraryPaths,
        libraryPath: libraryPaths[0] || '',
        folderAliases,
        maxDepth: clampLibraryMaxDepth(base.maxDepth),
        autoLaunch: (base.autoLaunch === 'minimized')
            ? 'minimized'
            : (base.autoLaunch === 'on' || base.autoLaunch === 'true' || base.autoLaunch === true),
        minimizeToTray: typeof base.minimizeToTray === 'boolean' ? base.minimizeToTray : false,
        telemetryEnabled: typeof base.telemetryEnabled === 'boolean' ? base.telemetryEnabled : undefined,
        exposeBetaOptions: typeof base.exposeBetaOptions === 'boolean' ? base.exposeBetaOptions : false,
        titleDisplayMode: (base.titleDisplayMode === 'legacy_folder') ? 'legacy_folder' : 'metadata',
        displayProductCodes: typeof base.displayProductCodes === 'boolean' ? base.displayProductCodes : false,
        autoAllowLargeSaves: typeof base.autoAllowLargeSaves === 'boolean' ? base.autoAllowLargeSaves : false,
        preferredLocale: rawLocale ? rawLocale : undefined,
        saveEditorTranslation: normalizeSaveEditorTranslationConfig(base.saveEditorTranslation),
        addonCleanOnExitMode:
            base.addonCleanOnExitMode === 'always' || base.addonCleanOnExitMode === 'never'
                ? base.addonCleanOnExitMode
                : 'default',
        addonMarketplaceAutoFilterByEngine:
            typeof base.addonMarketplaceAutoFilterByEngine === 'boolean'
                ? base.addonMarketplaceAutoFilterByEngine
                : false,
        addonShowIncompatibleByDefault:
            typeof base.addonShowIncompatibleByDefault === 'boolean'
                ? base.addonShowIncompatibleByDefault
                : false
    };
}

export function normalizeRelativeGameKey(relativePath: string): string {
    let str = String(relativePath || '')
        .replace(/[\\/]+/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+/, '');
    while (str.endsWith('/')) {
        str = str.slice(0, -1);
    }
    return str;
}

const defaultScannerLogger: EngineLogger = {
    warn: (message: string) => {
        console.warn(message);
    }
};

export async function collectGameCandidatesDetailed(
    fs: ScannerFileSystem,
    libraryPath: string,
    currentPath: string,
    depth: number,
    maxDepth: number,
    targetPlatform: NodeJS.Platform = process.platform,
    options?: ScanOptions
): Promise<DetailedScanResult> {
    return engineCollectGameCandidatesDetailed(
        fs,
        libraryPath,
        currentPath,
        depth,
        maxDepth,
        targetPlatform,
        {
            logger: defaultScannerLogger,
            ...options
        }
    );
}

export async function collectGameCandidates(
    fs: ScannerFileSystem,
    libraryPath: string,
    currentPath: string,
    depth: number,
    maxDepth: number,
    targetPlatform: NodeJS.Platform = process.platform,
    options?: ScanOptions
): Promise<CandidateGame[]> {
    return (
        await collectGameCandidatesDetailed(
            fs,
            libraryPath,
            currentPath,
            depth,
            maxDepth,
            targetPlatform,
            options
        )
    ).candidates;
}
