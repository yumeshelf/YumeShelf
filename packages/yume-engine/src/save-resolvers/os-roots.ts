import type { FileSystemProvider } from '../types.js';
import { isStrictlyContained, joinPaths, normalizePath } from './path-utils.js';

export type OsRootKind = 'windows' | 'macos' | 'linux-xdg' | 'wine';

export interface OsRootEntry {
  readonly path: string;
  readonly source: 'appdata' | 'wine';
  readonly kind: OsRootKind;
}

export interface CollectAppDataRootsOptions {
  readonly includeUnscopedWineRoaming?: boolean;
}

function rootDedupKey(normPath: string): string {
  return /^[a-zA-Z]:(?:\/|$)/.test(normPath) || normPath.startsWith('//')
    ? normPath.toLowerCase()
    : normPath;
}

function hasDotOrDotDotSegment(normPath: string): boolean {
  const withoutPrefix = normPath.startsWith('//') ? normPath.slice(2) : normPath;
  return withoutPrefix.split('/').some((seg) => seg === '.' || seg === '..');
}

function createRootCollector(cachesDirLower: string) {
  const entries: OsRootEntry[] = [];
  const indexByKey = new Map<string, number>();

  return {
    add(rawPath: string | undefined | null, source: 'appdata' | 'wine', kind: OsRootKind, checkCachesDir: boolean): void {
      if (!rawPath) return;
      const normPath = normalizePath(rawPath);
      if (!normPath) return;
      if (checkCachesDir && cachesDirLower && normPath.toLowerCase() === cachesDirLower) {
        return;
      }

      const key = `${source === 'wine' ? 'wine:' : 'appdata:'}${rootDedupKey(normPath)}`;
      const existingIdx = indexByKey.get(key);
      if (existingIdx !== undefined) {
        const existing = entries[existingIdx];
        if (source === 'appdata' && existing.kind === 'windows' && (kind === 'macos' || kind === 'linux-xdg')) {
          entries[existingIdx] = { path: existing.path, source: existing.source, kind };
        }
        return;
      }

      indexByKey.set(key, entries.length);
      entries.push({ path: normPath, source, kind });
    },
    entries,
  };
}

/**
 * Collects normalized, deduplicated OS app-data roots across Windows, macOS, Linux XDG, and Wine/Proton.
 * Pure string operations only (zero Node `fs`/`path` imports).
 */
export async function collectAppDataRoots(
  exeDir: string,
  fs: FileSystemProvider,
  options?: CollectAppDataRootsOptions
): Promise<{ unity: OsRootEntry[]; unreal: OsRootEntry[]; roaming: OsRootEntry[] }> {
  const cachesDir = normalizePath(fs.getCachesDir?.() ?? '');
  const cachesDirLower = cachesDir ? cachesDir.toLowerCase() : '';

  const unity = createRootCollector(cachesDirLower);
  const unreal = createRootCollector(cachesDirLower);
  const roaming = createRootCollector(cachesDirLower);

  const userProfile = fs.getUserProfilePath();
  const appData = fs.getAppDataPath();
  const localAppData = fs.getLocalAppDataPath();
  const xdgConfigHome = fs.getXdgConfigHome?.();
  const xdgDataHome = fs.getXdgDataHome?.();
  const macAppSupport = fs.getMacApplicationSupportHome?.();

  // macOS roots
  if (macAppSupport) {
    roaming.add(macAppSupport, 'appdata', 'macos', true);
    unreal.add(joinPaths(macAppSupport, 'Epic'), 'appdata', 'macos', true);
  }

  // Windows roots
  if (userProfile) {
    unity.add(joinPaths(userProfile, 'AppData', 'LocalLow'), 'appdata', 'windows', false);
  }
  if (localAppData) {
    unreal.add(localAppData, 'appdata', 'windows', true);
  }
  if (appData) {
    roaming.add(appData, 'appdata', 'windows', true);
  }

  // Linux XDG roots (upgrades colliding 'windows' entries in place)
  if (xdgConfigHome) {
    unity.add(joinPaths(xdgConfigHome, 'unity3d'), 'appdata', 'linux-xdg', false);
    unreal.add(joinPaths(xdgConfigHome, 'Epic'), 'appdata', 'linux-xdg', true);
  }
  if (userProfile) {
    unity.add(joinPaths(userProfile, '.config', 'unity3d'), 'appdata', 'linux-xdg', false);
  }
  if (xdgDataHome) {
    unreal.add(xdgDataHome, 'appdata', 'linux-xdg', true);
    roaming.add(xdgDataHome, 'appdata', 'linux-xdg', true);
  }
  if (xdgConfigHome) {
    roaming.add(xdgConfigHome, 'appdata', 'linux-xdg', true);
  }
  if (userProfile) {
    roaming.add(joinPaths(userProfile, '.local', 'share'), 'appdata', 'linux-xdg', true);
  }

  // Wine / Proton prefixes
  if (fs.getWinePrefixRoots && fs.getWineAppDataPaths) {
    try {
      const normExeDir = normalizePath(exeDir);
      const inWineDriveC = normExeDir.toLowerCase().includes('/drive_c/');
      const includeWineRoamingUnscoped = options?.includeUnscopedWineRoaming === true;
      const winePrefixes = await fs.getWinePrefixRoots(exeDir);

      for (const prefix of winePrefixes) {
        if (!prefix) continue;
        const normPrefix = normalizePath(prefix);
        const cleanPrefix = normPrefix.replace(/\/drive_c$/i, '');
        if (!cleanPrefix || cleanPrefix === '/' || cleanPrefix === '//' || hasDotOrDotDotSegment(cleanPrefix)) {
          continue;
        }
        if (inWineDriveC && !isStrictlyContained(normExeDir, `${cleanPrefix}/drive_c`, [], false)) {
          continue;
        }

        const localLowPaths = await fs.getWineAppDataPaths(cleanPrefix, 'LocalLow');
        for (const p of localLowPaths) {
          unity.add(p, 'wine', 'wine', false);
        }

        const localPaths = await fs.getWineAppDataPaths(cleanPrefix, 'Local');
        for (const p of localPaths) {
          unreal.add(p, 'wine', 'wine', true);
        }

        if (inWineDriveC || includeWineRoamingUnscoped) {
          const roamingPaths = await fs.getWineAppDataPaths(cleanPrefix, 'Roaming');
          for (const p of roamingPaths) {
            roaming.add(p, 'wine', 'wine', true);
          }
        }
      }
    } catch {
      // ignore prefix discovery errors
    }
  }

  return {
    unity: unity.entries,
    unreal: unreal.entries,
    roaming: roaming.entries,
  };
}
