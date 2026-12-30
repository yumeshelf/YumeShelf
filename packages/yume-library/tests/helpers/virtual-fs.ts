import { vi } from 'vitest';
import type { ILibraryFileSystem, LibraryDirEntry, LibraryFileStat } from '../../src/vfs.js';

export interface VirtualFsEntry {
  isDir?: boolean;
  content?: string;
  mtimeMs?: number;
  birthtimeMs?: number;
}

export function createVirtualFs(files: Record<string, VirtualFsEntry>) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

  const normalizedMap = new Map<string, VirtualFsEntry>();
  for (const [k, v] of Object.entries(files)) {
    normalizedMap.set(norm(k), v);
  }

  const hasEntry = (p: string): boolean => {
    const np = norm(p);
    if (normalizedMap.has(np)) return true;
    for (const k of normalizedMap.keys()) {
      if (k.startsWith(`${np}/`)) return true;
    }
    return false;
  };

  const getEntry = (p: string): VirtualFsEntry | null => {
    const np = norm(p);
    if (normalizedMap.has(np)) return normalizedMap.get(np)!;
    if (hasEntry(np)) return { isDir: true, mtimeMs: 1000, birthtimeMs: 1000 };
    return null;
  };

  const stat = vi.fn(async (p: string): Promise<LibraryFileStat> => {
    const entry = getEntry(p);
    if (!entry) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${p}'`), {
        code: 'ENOENT',
      });
    }
    return {
      isFile: () => !entry.isDir,
      isDirectory: () => Boolean(entry.isDir),
      mtimeMs: entry.mtimeMs ?? 1000,
      birthtimeMs: entry.birthtimeMs ?? 1000,
      size: entry.content ? entry.content.length : 0,
    };
  });

  const readdir = vi.fn(
    async (
      dir: string,
      opts?: { withFileTypes?: boolean }
    ): Promise<readonly (string | LibraryDirEntry)[]> => {
      const ndir = norm(dir);
      const prefix = ndir ? `${ndir}/` : '';
      const dirFlags = new Map<string, boolean>();

      for (const [k, v] of normalizedMap.entries()) {
        if (k.startsWith(prefix) && k !== ndir) {
          const rest = prefix ? k.slice(prefix.length) : k.replace(/^\/+/, '');
          const seg = rest.split('/')[0];
          if (seg) {
            const isDir = rest.includes('/') || Boolean(v.isDir);
            dirFlags.set(seg, (dirFlags.get(seg) ?? false) || isDir);
          }
        }
      }

      if (opts?.withFileTypes) {
        return Array.from(dirFlags.entries()).map(
          ([name, isDir]): LibraryDirEntry => ({
            name,
            isFile: () => !isDir,
            isDirectory: () => isDir,
          })
        );
      }
      return Array.from(dirFlags.keys());
    }
  );

  const readFile = vi.fn(
    async (p: string, encoding?: BufferEncoding): Promise<string | Buffer> => {
      const entry = getEntry(p);
      if (!entry || entry.isDir) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), {
          code: 'ENOENT',
        });
      }
      const content = entry.content ?? '';
      return encoding ? content : Buffer.from(content);
    }
  );

  const exists = vi.fn(async (p: string) => hasEntry(p));
  const writeFile = vi.fn(async () => {});

  const fs: ILibraryFileSystem & {
    stat: typeof stat;
    readdir: typeof readdir;
    readFile: typeof readFile;
    exists: typeof exists;
    writeFile: typeof writeFile;
  } = {
    writeFile,
    stat,
    readdir,
    readFile: readFile as unknown as ILibraryFileSystem['readFile'] & typeof readFile,
    exists,
  };

  return { fs, stat, readdir, readFile, exists, writeFile, normalizedMap };
}
