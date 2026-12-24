/// <reference types="node" />
import * as path from 'node:path';
import { safeLog } from '../save-codecs/safe-log.js';
import type { EngineLogger, IWritableFileSystem } from '../types.js';

export async function sweepOrphanedTmpFiles(
  saveDir: string,
  maxAgeMs = 24 * 60 * 60 * 1000,
  now: (() => number) | null | undefined = Date.now,
  fileSystem: IWritableFileSystem,
  logger?: EngineLogger
): Promise<void> {
  const nowFn = typeof now === 'function' ? now : Date.now;
  let entries: string[];
  try {
    entries = await fileSystem.readdir(saveDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    throw err;
  }

  const nowMs = nowFn();
  for (const file of entries) {
    if (!file.includes('.tmp.')) continue;
    const entryPath = path.join(saveDir, file);
    try {
      const stat = await fileSystem.stat(entryPath);
      if (
        stat.isFile() &&
        typeof stat.mtimeMs === 'number' &&
        nowMs - stat.mtimeMs > maxAgeMs
      ) {
        try {
          await fileSystem.unlink(entryPath);
        } catch (unlinkErr: unknown) {
          if ((unlinkErr as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
            safeLog(
              logger,
              'warn',
              '[sweepOrphanedTmpFiles] Failed to unlink expired temp file:',
              {
                path: entryPath,
                error: unlinkErr,
              }
            );
          }
        }
      }
    } catch (statErr: unknown) {
      // Ignore ENOENT if file was concurrently removed or renamed by active save pipeline
      if ((statErr as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
        safeLog(
          logger,
          'warn',
          '[sweepOrphanedTmpFiles] Failed to stat temp file entry:',
          {
            path: entryPath,
            error: statErr,
          }
        );
      }
    }
  }
}
