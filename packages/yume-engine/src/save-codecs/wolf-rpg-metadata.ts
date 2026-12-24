import { NodeFileSystemProvider } from '../fs/node-fs-provider.js';
import { baseName, joinPaths } from '../save-resolvers/path-utils.js';
import type { EngineLogger, IFileSystem, SaveMetadataDto } from '../types.js';
import { safeLog } from './safe-log.js';

export interface WolfRpgMetadataPaths {
  readonly exeDir?: string;
  readonly gameTitle?: string;
}

export interface WolfRpgMetadataOptions {
  readonly logger?: EngineLogger;
}

export interface WolfRpgMetadataWithSource {
  metadata: SaveMetadataDto;
  sourcePath: string | null;
  mtimeMs: number | null;
}

const WOLF_SYS_DB_CANDIDATES = [
  'SysDatabase.project',
  'SysDataBase.project',
  'SysDatabase.dat',
  'SysDataBase.dat',
] as const;

const NORMAL_VAR_MARKER = '通常変数名';
const MAX_WOLF_VAR_NAMES = 800;

/**
 * Extracts Wolf RPG variable names from `Data/BasicData/SysDatabase.project`
 * (with fallback casing and `.dat` variants) over an `IFileSystem`.
 * Returns `{ metadata, sourcePath, mtimeMs }` matching `RpgMakerRgssMetadataWithSource`
 * so callers can share a single instance-scoped bounded metadata cache.
 */
export async function loadWolfRpgMetadataWithSource(
  paths: WolfRpgMetadataPaths,
  fs?: IFileSystem,
  options?: WolfRpgMetadataOptions
): Promise<WolfRpgMetadataWithSource> {
  const fileSystem = fs ?? new NodeFileSystemProvider();
  const metadata: SaveMetadataDto = {
    variables: {},
    switches: {},
    items: {},
    weapons: {},
    armors: {},
    gameTitle: paths?.gameTitle || 'WOLF RPG Game',
  };

  if (!paths?.exeDir) {
    return { metadata, sourcePath: null, mtimeMs: null };
  }

  const dataDir = joinPaths(paths.exeDir, 'Data', 'BasicData');
  let dbFile: string | null = null;
  let mtimeMs: number | null = null;

  for (const candidateName of WOLF_SYS_DB_CANDIDATES) {
    const candidatePath = joinPaths(dataDir, candidateName);
    try {
      const stat = await fileSystem.stat(candidatePath);
      if (!stat.isFile()) {
        continue;
      }
      dbFile = candidatePath;
      mtimeMs = typeof stat.mtimeMs === 'number' ? stat.mtimeMs : null;
      break;
    } catch {
      continue;
    }
  }

  if (!dbFile) {
    return { metadata, sourcePath: null, mtimeMs: null };
  }

  try {
    const raw = await fileSystem.readFile(dbFile);
    const buffer = typeof raw === 'string' ? Buffer.from(raw, 'latin1') : raw;

    const strings: string[] = [];
    let currentStr: number[] = [];

    const flushCurrent = (): void => {
      if (currentStr.length >= 2) {
        try {
          const s = Buffer.from(currentStr).toString('utf8');
          if (/[^\x00-\x7F]/.test(s) || /[a-zA-Z0-9]/.test(s)) {
            strings.push(s);
          }
        } catch {
          // ignore malformed sequence
        }
      }
      currentStr = [];
    };

    for (const b of buffer) {
      if ((b >= 0x20 && b <= 0x7e) || b >= 0x80) {
        currentStr.push(b);
      } else {
        flushCurrent();
      }
    }
    flushCurrent();

    const customNames: Record<number, string> = {};
    const markerIndex = strings.findIndex((s) => s.includes(NORMAL_VAR_MARKER));
    if (markerIndex !== -1) {
      for (let i = 0; i < MAX_WOLF_VAR_NAMES; i += 1) {
        if (markerIndex + 1 + i < strings.length) {
          const name = strings[markerIndex + 1 + i];
          if (name && !name.includes('<なし>') && !name.includes('<変化なし>')) {
            customNames[i] = name.replaceAll('\0', '').trim();
          }
        }
      }
    }

    metadata.variables = customNames;
    return {
      metadata,
      sourcePath: dbFile,
      mtimeMs,
    };
  } catch (e: unknown) {
    safeLog(
      options?.logger,
      'warn',
      '[wolf-rpg-metadata] Failed to parse WOLF RPG SysDatabase',
      {
        sourcePath: dbFile ? baseName(dbFile) : undefined,
        error: e,
      }
    );
    return {
      metadata,
      sourcePath: null,
      mtimeMs: null,
    };
  }
}
