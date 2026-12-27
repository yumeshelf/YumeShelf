import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { isSubsumedBy, type PlatformInput } from '@yumeshelf/library/identity';

function toPlatformInput(platform?: NodeJS.Platform): PlatformInput | undefined {
  if (!platform) return undefined;
  if (platform === 'win32') return 'win32';
  if (platform === 'darwin') return 'darwin';
  return 'linux';
}

export interface ResolveValidatedLibraryPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly realpath?: (targetPath: string) => Promise<string>;
}

/**
 * Validates whether the targetPath is strictly inside any of the provided libraryPaths
 * using MultiOS segment-boundary containment (`isSubsumedBy`).
 */
export function isPathWithinLibrary(
  targetPath: string,
  libraryPaths: string | readonly string[],
  targetPlatform?: NodeJS.Platform
): boolean {
  if (!targetPath || !libraryPaths || targetPath.includes('\0')) return false;
  const paths = Array.isArray(libraryPaths) ? libraryPaths : [libraryPaths];
  const resolvedTarget = path.resolve(targetPath);
  return paths.some((libraryPath) => {
    if (!libraryPath || libraryPath.includes('\0')) return false;
    try {
      return isSubsumedBy(resolvedTarget, path.resolve(libraryPath), toPlatformInput(targetPlatform));
    } catch {
      return false;
    }
  });
}

/**
 * Resolves symlinks on BOTH `targetPath` and each candidate `libraryPaths` root via
 * standard `fs.promises.realpath` (not `realpath.native`), returning the authentic
 * resolved `realTarget` only when contained within at least one valid `realRoot`.
 */
export async function resolveValidatedLibraryPath(
  targetPath: string,
  libraryPaths: string | readonly string[],
  options: ResolveValidatedLibraryPathOptions = {}
): Promise<string | null> {
  if (!targetPath || targetPath.includes('\0')) return null;
  const roots = Array.isArray(libraryPaths) ? libraryPaths : [libraryPaths];
  if (roots.length === 0) return null;

  const realpath = options.realpath ?? fsPromises.realpath;
  const targetPlatform = options.platform;
  const resolvedTarget = path.resolve(targetPath);

  let realTarget: string;
  try {
    realTarget = await realpath(resolvedTarget);
  } catch {
    return null;
  }

  for (const libRoot of roots) {
    if (!libRoot || libRoot.includes('\0')) continue;
    let realRoot: string;
    try {
      realRoot = await realpath(path.resolve(libRoot));
    } catch {
      continue;
    }
    if (isSubsumedBy(realTarget, realRoot, toPlatformInput(targetPlatform))) {
      return realTarget;
    }
  }
  return null;
}
