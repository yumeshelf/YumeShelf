import { NodeFileSystemProvider } from '../fs/node-fs-provider.js';
import { baseName, joinPaths } from '../save-resolvers/path-utils.js';
import type {
  EngineLogger,
  IFileSystem,
  SaveMetadataDto,
  SaveMetadataItemDto,
} from '../types.js';
import { safeLog } from './safe-log.js';
import {
  createSafeDict,
  isDangerousKey,
  isPlainObject,
  safeJsonParse,
} from './sanitize.js';

export interface RpgMakerMvMzMetadataPaths {
  readonly dataDir: string;
  readonly langDataDir?: string | null;
}

export interface RpgMakerMvMzMetadataOptions {
  readonly logger?: EngineLogger;
}

/**
 * Loads RPG Maker MV/MZ database metadata (`System.json`, `Items.json`, `Weapons.json`,
 * `Armors.json`) over an `IFileSystem`, honoring `langDataDir` precedence over `dataDir`.
 * Each file is isolated with its own `try/catch` and shape guards so a single malformed
 * file cannot abort loading of subsequent valid metadata files.
 */
export async function loadRpgMakerMvMzMetadata(
  paths: RpgMakerMvMzMetadataPaths,
  fs?: IFileSystem,
  options?: RpgMakerMvMzMetadataOptions
): Promise<SaveMetadataDto> {
  const fileSystem = fs ?? new NodeFileSystemProvider();
  const items = createSafeDict<SaveMetadataItemDto>();
  const weapons = createSafeDict<SaveMetadataItemDto>();
  const armors = createSafeDict<SaveMetadataItemDto>();
  const metadata: SaveMetadataDto = {
    variables: [],
    switches: [],
    items,
    weapons,
    armors,
    gameTitle: '',
  };

  const dataDir = typeof paths?.dataDir === 'string' ? paths.dataDir : '';
  const langDataDir = typeof paths?.langDataDir === 'string' && paths.langDataDir
    ? paths.langDataDir
    : null;

  if (!dataDir && !langDataDir) {
    return metadata;
  }

  async function resolveFilePath(fileName: string): Promise<string | null> {
    if (langDataDir) {
      const lp = joinPaths(langDataDir, fileName);
      if (await fileSystem.exists(lp)) {
        return lp;
      }
    }
    if (dataDir) {
      const dp = joinPaths(dataDir, fileName);
      if (await fileSystem.exists(dp)) {
        return dp;
      }
    }
    return null;
  }

  async function readJsonFile(filePath: string): Promise<unknown> {
    const raw = await fileSystem.readFile(filePath, 'utf8');
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    return safeJsonParse(text);
  }

  // System.json
  try {
    const systemPath = await resolveFilePath('System.json');
    if (systemPath) {
      const system = await readJsonFile(systemPath);
      if (isPlainObject(system)) {
        metadata.variables = Array.isArray(system.variables) ? system.variables : [];
        metadata.switches = Array.isArray(system.switches) ? system.switches : [];
        metadata.gameTitle = typeof system.gameTitle === 'string' ? system.gameTitle : '';
      } else {
        safeLog(
          options?.logger,
          'warn',
          '[rpg-maker-mvmz-metadata] System.json is not a plain object',
          { sourceName: baseName(systemPath) }
        );
      }
    }
  } catch (err: unknown) {
    safeLog(
      options?.logger,
      'warn',
      '[rpg-maker-mvmz-metadata] Failed to parse System.json',
      { sourceName: 'System.json', error: err }
    );
  }

  async function loadItemType(
    fileName: string,
    target: Record<string, SaveMetadataItemDto>
  ): Promise<void> {
    let filePath: string | null = null;
    try {
      filePath = await resolveFilePath(fileName);
      if (!filePath) return;

      const list = await readJsonFile(filePath);
      if (!Array.isArray(list)) {
        safeLog(
          options?.logger,
          'warn',
          `[rpg-maker-mvmz-metadata] ${fileName} is not an array`,
          { sourceName: baseName(filePath) }
        );
        return;
      }

      for (const item of list) {
        if (!isPlainObject(item)) continue;
        const rawId = item.id;
        if (
          (typeof rawId !== 'number' || !Number.isFinite(rawId) || rawId === 0) &&
          typeof rawId !== 'string'
        ) {
          continue;
        }
        const idKey = typeof rawId === 'string' ? rawId.trim() : String(rawId);
        if (!idKey || isDangerousKey(idKey)) continue;
        target[idKey] = {
          name: typeof item.name === 'string' ? item.name : undefined,
          description: typeof item.description === 'string' ? item.description : undefined,
          iconIndex:
            typeof item.iconIndex === 'number' && Number.isFinite(item.iconIndex)
              ? item.iconIndex
              : undefined,
        };
      }
    } catch (err: unknown) {
      safeLog(
        options?.logger,
        'warn',
        `[rpg-maker-mvmz-metadata] Failed to parse ${fileName}`,
        { sourceName: filePath ? baseName(filePath) : fileName, error: err }
      );
    }
  }

  await loadItemType('Items.json', items);
  await loadItemType('Weapons.json', weapons);
  await loadItemType('Armors.json', armors);

  return metadata;
}
