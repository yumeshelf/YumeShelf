/**
 * Headless Save Folder Resolver
 * Deterministic, multi-OS save discovery using IFileSystem and IEnvironmentPaths
 */

import type {
  FileSystemProvider,
  GameEngineProfile,
  ResolvedSaveLocation,
} from '../types.js';
import { dirName, getExeStem, normalizePath } from './path-utils.js';
import { resolveBundleRoot } from '../bundle/app-bundle-inspector.js';
import {
  hasRealSaveFiles,
  heuristicSaveScan,
  appDataFuzzyMatch,
  scanDirectoryForSaveFiles,
  isDirectory,
} from './heuristics.js';
import {
  resolveRpgMakerSave,
  resolveRenPySave,
  resolveUnitySave,
  resolveUnrealSave,
  resolveWolfRpgSave,
  resolveGodotSave,
  resolveFlashSave,
  resolveGameMakerSave,
  resolveTyranoBuilderSave,
  resolveBakinSave,
  resolveKirikiriSave,
  resolveUserProfileSave,
} from './engine-save-resolvers.js';

export * from './path-utils.js';
export {
  collectAppDataRoots,
  type OsRootKind,
  type OsRootEntry,
  type CollectAppDataRootsOptions,
} from './os-roots.js';
export {
  MAX_GODOT_CONFIG_BYTES,
  MAX_PCK_FILE_COUNT,
  MAX_PCK_PATH_BYTES,
  MAX_PCK_DIR_BYTES,
  PCK_DIR_CHUNK_BYTES,
  parseProjectGodotText,
  parseGodotProjectBinary,
  readGodotProjectMetadata,
  type GodotProjectMetadata,
} from './godot-metadata.js';
export {
  SAVE_DIR_NAMES,
  GENERIC_SAVE_EXTENSIONS,
  hasRealSaveFiles,
  type SaveCandidate,
  isDirectory,
  scanDirectoryForSaveFiles,
  deepenSaveFolder,
  rankSaveCandidates,
  heuristicSaveScan,
  appDataFuzzyMatch,
} from './heuristics.js';
export * from './engine-save-resolvers.js';
export {
  type GameEngineType,
  type ResolvedSaveDirectory,
  type ResolveGameSaveFolderOptions,
  profileToEngineType,
  mapStrategyToEngineType,
  resolveGameSaveFolder,
} from './engine-taxonomy.js';

export interface ResolveSaveOptions {
  saveFolderOverride?: string | null;
}

export async function resolveSaveDirectory(
  profile: GameEngineProfile | undefined,
  exePath: string,
  fs: FileSystemProvider,
  options?: ResolveSaveOptions
): Promise<ResolvedSaveLocation | null> {
  const rawOverride = typeof options?.saveFolderOverride === 'string' ? options.saveFolderOverride.trim() : null;
  if (rawOverride) {
    const normalizedOverride = normalizePath(rawOverride);
    try {
      const exists = await fs.exists(normalizedOverride);
      const isDir = exists ? await isDirectory(normalizedOverride, fs) : false;
      if (exists && isDir) {
        const files = await scanDirectoryForSaveFiles(normalizedOverride, fs);
        return {
          path: normalizedOverride,
          confidence: 'high',
          source: 'override',
          matchedStrategy: profile?.saveStrategy || 'custom',
          files,
        };
      }
    } catch (err) {
      // Handle unmounted volumes, permission errors, or unreadable paths
    }
    return {
      path: normalizedOverride,
      confidence: 'none',
      source: 'override',
      matchedStrategy: profile?.saveStrategy || 'custom',
      overrideMissing: true,
      files: [],
    };
  }

  const bundleRoot = resolveBundleRoot(exePath);
  const effectiveDir = bundleRoot || dirName(exePath);
  const exeStem = getExeStem(exePath, bundleRoot);
  const best: { result: ResolvedSaveLocation | null; emptyFallback: ResolvedSaveLocation | null } = {
    result: null,
    emptyFallback: null,
  };

  const acceptCandidate = (candidate: ResolvedSaveLocation | null): void => {
    if (!candidate?.path) return;
    if (hasRealSaveFiles(candidate.files)) {
      best.result = candidate;
    } else if (!best.emptyFallback) {
      best.emptyFallback = candidate;
    }
  };

  // 2. Deterministic Resolution by Engine Family / Save Strategy
  const family = profile?.family;
  const strategy = profile?.saveStrategy;

  if (family === 'rpg-maker' || strategy === 'rpg-maker-mv-mz' || strategy === 'rpg-maker-rgss' || strategy === 'rpgmaker-bundle-data') {
    acceptCandidate(await resolveRpgMakerSave(effectiveDir, profile, fs));
  } else if (family === 'renpy' || strategy === 'renpy-pickle' || strategy === 'renpy-appsupport-saves') {
    acceptCandidate(await resolveRenPySave(effectiveDir, exeStem, fs));
  } else if (family === 'unity' || strategy === 'unity-appsupport-playerprefs') {
    acceptCandidate(await resolveUnitySave(effectiveDir, exeStem, fs));
  } else if (family === 'unreal' || strategy === 'unreal-sav') {
    acceptCandidate(await resolveUnrealSave(effectiveDir, exeStem, fs));
  } else if (family === 'wolf-rpg' || strategy === 'wolf-sav') {
    acceptCandidate(await resolveWolfRpgSave(effectiveDir, fs));
  } else if (family === 'godot' || strategy === 'godot' || strategy === 'godot-appsupport-user') {
    acceptCandidate(await resolveGodotSave(effectiveDir, exeStem, fs, exePath));
  } else if (family === 'flash') {
    acceptCandidate(await resolveFlashSave(effectiveDir, exeStem, fs));
  } else if (family === 'gamemaker' || strategy === 'gamemaker-appdata') {
    acceptCandidate(await resolveGameMakerSave(effectiveDir, exeStem, fs));
  } else if (family === 'tyranobuilder') {
    acceptCandidate(await resolveTyranoBuilderSave(effectiveDir, fs));
  } else if (family === 'kirikiri') {
    acceptCandidate(await resolveKirikiriSave(effectiveDir, exeStem, fs));
  } else if (family === 'html-webgl' || profile?.runtime === 'nwjs') {
    acceptCandidate((await resolveRpgMakerSave(effectiveDir, profile, fs)) || (await resolveTyranoBuilderSave(effectiveDir, fs)));
  }

  // 3. Check User Profile / Documents / Saved Games
  if (!best.result && exeStem && exeStem.length >= 3) {
    acceptCandidate(await resolveUserProfileSave(effectiveDir, exeStem, fs));
  }

  // 4. Heuristic File System Scan in Game Directory Fallback
  if (!best.result) {
    acceptCandidate(await heuristicSaveScan(effectiveDir, fs, 0));
  }

  // 5. AppData Fuzzy Matching Fallback
  if (!best.result) {
    acceptCandidate(await appDataFuzzyMatch(effectiveDir, exeStem, fs));
  }

  const finalResult = best.result ?? best.emptyFallback;
  if (finalResult?.path) {
    return finalResult;
  }

  return {
    path: null,
    confidence: 'none',
    source: 'none',
    matchedStrategy: profile?.saveStrategy,
    files: [],
  };
}
