/**
 * Game Engine Taxonomy & High-Level Save Folder Discovery
 * Replaces legacy host-process save-folder-resolver wrapper.
 */

import type {
  EngineLogger,
  FileSystemProvider,
  GameEngineProfile,
  ResolvedSaveLocation,
} from '../types.js';
import { NodeFileSystemProvider } from '../fs/node-fs-provider.js';
import { YumeEngine } from '../index.js';

export type GameEngineType =
  | 'rpg-mv-mz'
  | 'rpg-vxace'
  | 'renpy'
  | 'unity'
  | 'unreal'
  | 'wolf-rpg'
  | 'flash'
  | 'bakin'
  | 'godot'
  | 'gamemaker'
  | 'tyranobuilder';

export interface ResolvedSaveDirectory {
  path: string | null;
  engine: GameEngineType | 'user-override' | 'unknown' | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  source: 'override' | 'deterministic' | 'heuristic' | 'appdata' | 'none';
  overrideMissing?: boolean;
}

export interface ResolveGameSaveFolderOptions {
  saveFolderOverride?: string | null;
  fileSystem?: FileSystemProvider;
  logger?: EngineLogger;
}

export function profileToEngineType(
  profile: GameEngineProfile | null | undefined
): GameEngineType | null {
  if (!profile) return null;
  switch (profile.family) {
    case 'rpg-maker':
      return profile.variant === 'vx-ace' ||
        profile.variant === 'xp' ||
        profile.variant === '2000-2003'
        ? 'rpg-vxace'
        : 'rpg-mv-mz';
    case 'unity':
      return 'unity';
    case 'renpy':
      return 'renpy';
    case 'wolf-rpg':
      return 'wolf-rpg';
    case 'unreal':
      return 'unreal';
    case 'godot':
      return 'godot';
    case 'flash':
      return 'flash';
    case 'gamemaker':
      return 'gamemaker';
    case 'tyranobuilder':
      return 'tyranobuilder';
    default:
      if (profile.variant === 'bakin') return 'bakin';
      return null;
  }
}

export function mapStrategyToEngineType(
  matchedStrategy?: string,
  engineProfileType?: GameEngineType | null
): GameEngineType | 'unknown' {
  if (engineProfileType) return engineProfileType;
  if (!matchedStrategy) return 'unknown';
  switch (matchedStrategy) {
    case 'rpg-maker-mv-mz':
    case 'rpgmaker-bundle-data':
      return 'rpg-mv-mz';
    case 'rpg-maker-rgss':
      return 'rpg-vxace';
    case 'renpy-pickle':
    case 'renpy-appsupport-saves':
      return 'renpy';
    case 'unity':
    case 'unity-appsupport-playerprefs':
      return 'unity';
    case 'unreal-sav':
      return 'unreal';
    case 'wolf-sav':
      return 'wolf-rpg';
    case 'flash':
      return 'flash';
    case 'bakin-sgs':
      return 'bakin';
    case 'godot':
    case 'godot-appsupport-user':
      return 'godot';
    case 'gamemaker-appdata':
      return 'gamemaker';
    case 'tyranobuilder':
      return 'tyranobuilder';
    default:
      return 'unknown';
  }
}

export async function resolveGameSaveFolder(
  exePath: string,
  options?: ResolveGameSaveFolderOptions
): Promise<ResolvedSaveDirectory> {
  const fs = options?.fileSystem ?? new NodeFileSystemProvider();
  const logger = options?.logger;
  const trimmedOverride =
    typeof options?.saveFolderOverride === 'string'
      ? options.saveFolderOverride.trim()
      : null;

  if (trimmedOverride) {
    try {
      const resolved = await YumeEngine.resolveSaveDirectory(
        undefined,
        exePath,
        fs,
        { saveFolderOverride: trimmedOverride }
      );
      if (resolved) {
        return {
          path: resolved.path,
          engine: 'user-override',
          confidence: resolved.confidence,
          source: 'override',
          ...(resolved.overrideMissing ? { overrideMissing: true } : {}),
        };
      }
    } catch (error) {
      logger?.warn?.('[ERROR]', { error });
    }
    return {
      path: trimmedOverride,
      engine: 'user-override',
      confidence: 'none',
      source: 'override',
      overrideMissing: true,
    };
  }

  let profile: GameEngineProfile | null = null;
  try {
    profile = await YumeEngine.inspectExecutable(exePath, fs);
  } catch (error) {
    logger?.warn?.('[ERROR]', { error });
  }

  const engineType = profileToEngineType(profile);

  try {
    const resolved: ResolvedSaveLocation | null =
      await YumeEngine.resolveSaveDirectory(
        profile ?? undefined,
        exePath,
        fs,
        { saveFolderOverride: undefined }
      );

    if (resolved?.path) {
      const mappedEngine =
        resolved.source === 'override'
          ? 'user-override'
          : engineType || mapStrategyToEngineType(resolved.matchedStrategy, engineType);

      const mappedSource = (
        resolved.source === 'wine' ? 'deterministic' : resolved.source
      ) as ResolvedSaveDirectory['source'];

      logger?.debug?.(
        `[SUCCESS] ${resolved.source} found: ${resolved.path} (Engine: ${mappedEngine})`
      );
      return {
        path: resolved.path,
        engine: mappedEngine,
        confidence: resolved.confidence,
        source: mappedSource,
        ...(resolved.overrideMissing ? { overrideMissing: true } : {}),
      };
    }
  } catch (error) {
    logger?.warn?.('[ERROR]', { error });
  }

  logger?.debug?.(`[FAILED] No save folder found for ${exePath}`);
  return {
    path: null,
    engine: engineType || null,
    confidence: 'none',
    source: 'none',
  };
}
