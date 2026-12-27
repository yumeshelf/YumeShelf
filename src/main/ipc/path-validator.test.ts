import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPathWithinLibrary, resolveValidatedLibraryPath } from './path-validator';

describe('path-validator', () => {
  it('accepts a legitimate path inside a symlinked library root', async () => {
    const symlinkMap: Record<string, string> = {
      [path.resolve('/link-games/GameA/game.exe')]: '/mnt/storage/Games/GameA/game.exe',
      [path.resolve('/link-games')]: '/mnt/storage/Games',
    };
    const res = await resolveValidatedLibraryPath('/link-games/GameA/game.exe', ['/link-games'], {
      platform: 'linux',
      realpath: async (p) => {
        if (symlinkMap[p]) return symlinkMap[p];
        throw new Error(`ENOENT: ${p}`);
      },
    });
    expect(res).toBe('/mnt/storage/Games/GameA/game.exe');
  });

  it('rejects a symlink inside root that escapes outside realRoot', async () => {
    const symlinkMap: Record<string, string> = {
      [path.resolve('/Games/escape')]: '/etc/passwd',
      [path.resolve('/Games')]: '/Games',
    };
    const res = await resolveValidatedLibraryPath('/Games/escape', ['/Games'], {
      platform: 'linux',
      realpath: async (p) => {
        if (symlinkMap[p]) return symlinkMap[p];
        throw new Error(`ENOENT: ${p}`);
      },
    });
    expect(res).toBeNull();
  });

  it('skips dead roots on partial realpath failure and accepts valid root', async () => {
    const symlinkMap: Record<string, string> = {
      [path.resolve('/valid/GameA')]: '/valid/GameA',
      [path.resolve('/valid')]: '/valid',
    };
    const res = await resolveValidatedLibraryPath('/valid/GameA', ['/dead', '/valid'], {
      platform: 'linux',
      realpath: async (p) => {
        if (symlinkMap[p]) return symlinkMap[p];
        throw new Error(`ENOENT: ${p}`);
      },
    });
    expect(res).toBe('/valid/GameA');
  });

  it('returns null when target realpath throws or contains null bytes', async () => {
    const res = await resolveValidatedLibraryPath('/missing/file', ['/valid'], {
      platform: 'linux',
      realpath: async () => {
        throw new Error('ENOENT');
      },
    });
    expect(res).toBeNull();

    expect(
      await resolveValidatedLibraryPath('/valid/a\0b', ['/valid'], {
        platform: 'linux',
        realpath: async (p) => p,
      })
    ).toBeNull();
  });

  it('blocks sibling-prefix bypass and honors POSIX case sensitivity vs Windows case insensitivity', async () => {
    expect(
      await resolveValidatedLibraryPath('/Games2/GameA', ['/Games'], {
        platform: 'linux',
        realpath: async (p) => p,
      })
    ).toBeNull();

    expect(isPathWithinLibrary('/games/GameA', ['/Games'], 'linux')).toBe(false);
    expect(isPathWithinLibrary('/games/GameA', ['/Games'], 'win32')).toBe(true);
  });

  it('handles Windows extended-length paths and UNC isolation via realpath', async () => {
    const winMap = new Map<string, string>([
      [path.resolve('C:\\Games\\GameA'), '\\\\?\\C:\\Games\\GameA'],
      [path.resolve('C:\\Games'), 'C:\\Games'],
    ]);
    expect(
      await resolveValidatedLibraryPath('C:\\Games\\GameA', ['C:\\Games'], {
        platform: 'win32',
        realpath: async (p) => winMap.get(p) ?? p,
      })
    ).toBe('\\\\?\\C:\\Games\\GameA');

    // Extended UNC uppercase and lowercase against standard UNC root
    expect(
      await resolveValidatedLibraryPath('ignored-target', ['ignored-root'], {
        platform: 'win32',
        realpath: async (p) =>
          p === path.resolve('ignored-target')
            ? '\\\\?\\UNC\\server\\share\\Games\\GameA'
            : '\\\\server\\share\\Games',
      })
    ).toBe('\\\\?\\UNC\\server\\share\\Games\\GameA');

    expect(
      await resolveValidatedLibraryPath('ignored-target', ['ignored-root'], {
        platform: 'win32',
        realpath: async (p) =>
          p === path.resolve('ignored-target')
            ? '\\\\?\\unc\\server\\share\\Games\\GameA'
            : '\\\\server\\share\\Games',
      })
    ).toBe('\\\\?\\unc\\server\\share\\Games\\GameA');

    // UNC must not match POSIX-like /server/share/Games root
    expect(
      await resolveValidatedLibraryPath('ignored-target', ['ignored-root'], {
        platform: 'win32',
        realpath: async (p) =>
          p === path.resolve('ignored-target')
            ? '\\\\server\\share\\Games\\GameA'
            : '/server/share/Games',
      })
    ).toBeNull();
  });
});
