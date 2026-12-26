/// <reference types="node" />
import * as path from 'node:path';
import { isDescendantPath } from '../scanner/executable-scanner.js';
import type { EngineLogger, IFileSystem } from '../types.js';
import { isGenericOrEmptyTitle } from './blocklist.js';
import { resolveTitlePlatform } from './directory-explorer.js';
import type { TitleResolverFileSystem } from './types.js';

export async function resolveUnityTitle(
  candidateFolders: string[],
  fs: TitleResolverFileSystem | IFileSystem,
  targetPlatform?: NodeJS.Platform,
  logger?: EngineLogger
): Promise<string | null> {
  if (!Array.isArray(candidateFolders) || candidateFolders.length === 0) return null;

  for (const targetDir of candidateFolders) {
    const resolvedPlatform = resolveTitlePlatform(targetPlatform, targetDir);
    const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
    try {
      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      if (!Array.isArray(entries)) continue;
      const dataDirEntry = entries.find((entry) => {
        const isObj = typeof entry === 'object' && entry !== null;
        if (isObj && typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) {
          logger?.debug?.('skipped_unity_dir_entry', { reason: 'symlink' });
          return false;
        }
        if (isObj && typeof entry.isDirectory === 'function' && !entry.isDirectory()) {
          return false;
        }
        const name = typeof entry === 'string' ? entry : isObj ? entry.name : '';
        if (!name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
          logger?.debug?.('skipped_unity_dir_entry', { reason: 'invalid-entry-name' });
          return false;
        }
        const lower = name.toLowerCase();
        return lower.endsWith('_data') && lower !== 'data';
      });
      if (!dataDirEntry) continue;

      const dirNameStr = typeof dataDirEntry === 'string' ? dataDirEntry : dataDirEntry.name;
      const appInfoPath = pathImpl.join(targetDir, dirNameStr, 'app.info');
      if (!isDescendantPath(targetDir, appInfoPath, resolvedPlatform)) {
        logger?.debug?.('skipped_unity_dir_entry', { reason: 'outside-target-dir' });
        continue;
      }

      const content = await fs.readFile(appInfoPath, 'utf8');
      const text = typeof content === 'string' ? content : content.toString('utf8');
      const lines = text
        .split(/\r?\n/)
        .map((l: string) => l.trim())
        .filter(Boolean);

      if (lines.length >= 2) {
        const productName = lines[1];
        if (!isGenericOrEmptyTitle(productName)) {
          return productName;
        }
      }
      if (lines.length >= 1 && !isGenericOrEmptyTitle(lines[0])) {
        return lines[0];
      }
    } catch {
      // Directory does not exist or cannot be read, continue
    }
  }

  return null;
}
