import {
    DEFAULT_LIBRARY_MAX_DEPTH,
    MIN_LIBRARY_MAX_DEPTH,
    MAX_LIBRARY_MAX_DEPTH,
    clampLibraryMaxDepth,
    normalizeLibraryConfigShape as libraryNormalizeLibraryConfigShape,
    normalizeRelativeGameKey,
    type LibraryConfig,
    type LibraryLogger
} from '@yumeshelf/library';
import type { SaveEditorTranslationConfig } from '@yumeshelf/translator/types';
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
    DEFAULT_LIBRARY_MAX_DEPTH,
    MIN_LIBRARY_MAX_DEPTH,
    MAX_LIBRARY_MAX_DEPTH,
    clampLibraryMaxDepth,
    normalizeRelativeGameKey,
    type LibraryConfig,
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

const defaultScannerLogger: EngineLogger = {
    warn: (message: string) => {
        console.warn(message);
    }
};

const defaultConfigLogger: LibraryLogger = {
    warn: (message: string, context?: Readonly<Record<string, unknown>>) => {
        if (context !== undefined) {
            console.warn(message, context);
        } else {
            console.warn(message);
        }
    }
};

export function normalizeLibraryConfigShape(
    config: unknown,
    targetPlatform?: PlatformInput,
    logger: LibraryLogger = defaultConfigLogger
): LibraryConfig {
    return libraryNormalizeLibraryConfigShape(config, targetPlatform, logger);
}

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
