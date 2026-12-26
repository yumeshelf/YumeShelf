/// <reference types="node" />
import * as path from 'node:path';
import { isDescendantPath } from '../scanner/executable-scanner.js';
import type { EngineLogger, IFileSystem } from '../types.js';
import type { TitleResolverFileSystem } from './types.js';

export function resolveTitlePlatform(
  targetPlatform: NodeJS.Platform | undefined,
  ...paths: Array<string | undefined>
): NodeJS.Platform {
  if (targetPlatform) return targetPlatform;
  for (const p of paths) {
    if (typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\'))) {
      return 'win32';
    }
  }
  return process.platform;
}

/**
 * Dynamic Directory Explorer
 * Collects candidate directories around exePath and folderPath without hardcoded folder names.
 * Traverses:
 * 1. Directory of exePath (the execution anchor)
 * 2. Ancestor chain climbing from exePath up to folderPath (only when exePath is inside folderPath)
 * 3. folderPath (the package root)
 * 4. Immediate non-symlink child directories of folderPath (depth 1)
 */
export async function collectCandidateDirectories(
  folderPath: string,
  exePath: string | undefined,
  fs: TitleResolverFileSystem | IFileSystem,
  targetPlatform?: NodeJS.Platform,
  logger?: EngineLogger
): Promise<string[]> {
  const resolvedPlatform = resolveTitlePlatform(targetPlatform, folderPath, exePath);
  const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
  const dirs = new Set<string>();
  const normalize = (p: string): string => {
    const resolved = pathImpl.resolve(p).replace(/[\\/]+/g, '/');
    if (resolvedPlatform === 'darwin') {
      return resolved.normalize('NFC').toLowerCase();
    }
    if (resolvedPlatform === 'win32') {
      return resolved.toLowerCase();
    }
    return resolved;
  };

  if (exePath) {
    const exeDir = pathImpl.dirname(exePath);
    const normExeDir = normalize(exeDir);
    const normRoot = folderPath ? normalize(folderPath) : null;
    if (
      !normRoot ||
      (!isDescendantPath(folderPath, exePath, resolvedPlatform) && normExeDir !== normRoot)
    ) {
      dirs.add(normExeDir);
    } else {
      let current = exeDir;
      while (current) {
        dirs.add(normalize(current));
        if (!isDescendantPath(folderPath, current, resolvedPlatform)) break;
        const parent = pathImpl.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
  }

  if (folderPath) {
    const normFolder = normalize(folderPath);
    dirs.add(normFolder);
    try {
      const entries = await fs.readdir(folderPath, { withFileTypes: true });
      if (Array.isArray(entries)) {
        const hasRealpath = typeof fs.realpath === 'function';
        let realFolderPath: string | null = null;
        const resolveRealFolderPath = async (): Promise<string> => {
          if (realFolderPath !== null) return realFolderPath;
          if (!hasRealpath || typeof fs.realpath !== 'function') {
            realFolderPath = folderPath;
            return realFolderPath;
          }
          try {
            realFolderPath = await fs.realpath(folderPath);
          } catch {
            realFolderPath = folderPath;
          }
          return realFolderPath;
        };

        for (const entry of entries) {
          const isObj = typeof entry === 'object' && entry !== null;
          const name = typeof entry === 'string' ? entry : isObj ? entry.name : '';
          if (!name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
            logger?.debug?.('skipped_candidate_dir_entry', { reason: 'invalid-entry-name' });
            continue;
          }

          const candidateDir = pathImpl.join(folderPath, name);

          if (isObj && typeof entry.isDirectory === 'function') {
            const isSymlink = typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink();
            if (isSymlink) {
              if (!hasRealpath || typeof fs.realpath !== 'function') {
                logger?.debug?.('skipped_candidate_dir_entry', { reason: 'symlink' });
                continue;
              }
              try {
                const baseReal = await resolveRealFolderPath();
                const resolvedTarget = await fs.realpath(candidateDir);
                if (!isDescendantPath(baseReal, resolvedTarget, resolvedPlatform)) {
                  logger?.debug?.('skipped_candidate_dir_entry', { reason: 'symlink-escape' });
                  continue;
                }
                dirs.add(normalize(resolvedTarget));
              } catch {
                logger?.debug?.('skipped_candidate_dir_entry', { reason: 'symlink-realpath-failed' });
              }
              continue;
            }
            if (!entry.isDirectory()) {
              continue;
            }
          }

          if (!isDescendantPath(folderPath, candidateDir, resolvedPlatform)) {
            logger?.debug?.('skipped_candidate_dir_entry', { reason: 'outside-folder' });
            continue;
          }
          dirs.add(normalize(candidateDir));
        }
      }
    } catch {
      // Ignore if directory readdir fails
    }
  }

  return Array.from(dirs);
}
