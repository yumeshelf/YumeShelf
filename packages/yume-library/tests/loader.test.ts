import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  YumeEngine,
  isAutoHiddenExecutable,
  resolveGameTitle,
} from '@yumeshelf/engine';
import {
  buildArchiveRestoreMap,
  loadGamesForConfig,
  normalizeGameRecord,
  type ArchivedGameRecord,
  type ILibraryFileSystem,
  type LibraryConfig,
  type LibraryDatabase,
  type LibraryDirEntry,
  type LibraryFileStat,
  type LibraryLoaderContext,
} from '@yumeshelf/library';
import {
  buildContinuitySignature,
  normalizeComparableText,
} from '@yumeshelf/library/identity';
import { createRecordingLogger } from './helpers/recording-logger.js';

vi.mock('@yumeshelf/engine', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@yumeshelf/engine');
  return { ...actual, resolveGameTitle: vi.fn(actual.resolveGameTitle) };
});

function makeConfig(libraryPaths: string[], libraryPath = libraryPaths[0] || ''): LibraryConfig {
  return {
    libraryPaths,
    libraryPath,
    maxDepth: 5,
    autoLaunch: false,
    minimizeToTray: false,
    folderAliases: {},
    titleDisplayMode: 'metadata',
    displayProductCodes: false,
  };
}

interface VirtualEntry {
  isDir?: boolean;
  content?: string;
  mtimeMs?: number;
  birthtimeMs?: number;
}

function createVirtualFs(files: Record<string, VirtualEntry>) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

  const normalizedMap = new Map<string, VirtualEntry>();
  for (const [k, v] of Object.entries(files)) {
    normalizedMap.set(norm(k), v);
  }

  const exists = (p: string) => {
    const np = norm(p);
    if (normalizedMap.has(np)) return true;
    for (const k of normalizedMap.keys()) {
      if (k.startsWith(`${np}/`)) return true;
    }
    return false;
  };

  const getEntry = (p: string): VirtualEntry | null => {
    const np = norm(p);
    if (normalizedMap.has(np)) return normalizedMap.get(np)!;
    if (exists(np)) return { isDir: true, mtimeMs: 1000, birthtimeMs: 1000 };
    return null;
  };

  const statMock = vi.fn(async (p: string): Promise<LibraryFileStat> => {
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

  const readdirMock = vi.fn(
    async (dir: string, opts?: { withFileTypes?: boolean }): Promise<readonly (string | LibraryDirEntry)[]> => {
      const ndir = norm(dir);
      const prefix = ndir ? `${ndir}/` : '';
      const names = new Set<string>();
      const dirents: LibraryDirEntry[] = [];

      for (const [k, v] of normalizedMap.entries()) {
        if (k.startsWith(prefix) && k !== ndir) {
          const rest = k.slice(prefix.length);
          const seg = rest.split('/')[0];
          if (!names.has(seg)) {
            names.add(seg);
            const isDir = rest.includes('/') || Boolean(v.isDir);
            dirents.push({
              name: seg,
              isFile: () => !isDir,
              isDirectory: () => isDir,
            });
          }
        }
      }
      return opts?.withFileTypes ? dirents : Array.from(names);
    }
  );

  const readFileMock = vi.fn(async (p: string, encoding?: BufferEncoding): Promise<string | Buffer> => {
    const entry = getEntry(p);
    if (!entry || entry.isDir) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), {
        code: 'ENOENT',
      });
    }
    const content = entry.content ?? '';
    return encoding ? content : Buffer.from(content);
  });

  const existsMock = vi.fn(async (p: string) => exists(p));
  const writeFileMock = vi.fn(async () => {});

  const fs: ILibraryFileSystem & {
    stat: typeof statMock;
    readdir: typeof readdirMock;
    readFile: typeof readFileMock;
    exists: typeof existsMock;
    writeFile: typeof writeFileMock;
  } = {
    writeFile: writeFileMock,
    stat: statMock,
    readdir: readdirMock,
    readFile: readFileMock as unknown as ILibraryFileSystem['readFile'] & typeof readFileMock,
    exists: existsMock,
  };

  return { fs };
}

function makeDb(
  partial: Omit<Partial<LibraryDatabase>, 'games' | 'archivedGames' | 'hiddenGames'> & {
    games?: Record<string, unknown>;
    archivedGames?: Record<string, unknown>;
    hiddenGames?: Record<string, unknown>;
  }
): LibraryDatabase {
  return {
    schemaVersion: 5,
    config: makeConfig([]),
    games: {},
    archivedGames: {},
    committedSessionIds: [],
    ...partial,
  } as LibraryDatabase;
}

describe('loader.ts - Canonical Loader Subsumption Reconciliation & Continuity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. resolves owningLibPath and gameKey to topmost ancestor root via subsumeLibraryPaths', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Nested': { isDir: true },
      'D:/Games/Nested/GameOne': { isDir: true },
      'D:/Games/Nested/GameOne/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () =>
        makeDb({ schemaVersion: 1, config: makeConfig(['D:/Games', 'D:/Games/Nested']) })
      ),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games', 'D:/Games/Nested']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].gameKey).toBe('Nested/GameOne');
    expect(result[0].relativePath).toBe('Nested/GameOne');
    expect(savedDb!.games['Nested/GameOne']).toBeDefined();
  });

  it('2. retains stored manual game records when executable and folder exist on physical disk', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/CustomManual': { isDir: true },
      'D:/Games/CustomManual/launcher.bin': { isDir: false, content: 'bin' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        CustomManual: {
          manual: true,
          folderPath: 'D:/Games/CustomManual',
          exePath: 'D:/Games/CustomManual/launcher.bin',
          name: 'Custom Manual Title',
          engine: 'CustomEngine',
          platform: 'windows',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].manual).toBe(true);
    expect(result[0].gameKey).toBe('CustomManual');
    expect(result[0].exePath).toBe('D:/Games/CustomManual/launcher.bin');
    expect(savedDb!.games.CustomManual.manual).toBe(true);
  });

  it('3. deduplicates manual game records against freshly scanned games and duplicate entries', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/GameA': { isDir: true },
      'D:/Games/GameA/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        GameA: {
          manual: true,
          folderPath: 'D:/Games/GameA',
          exePath: 'D:/Games/GameA/Game.exe',
          name: 'Manual Game A',
        },
        OldGameA: {
          manual: true,
          folderPath: 'D:/Games/GameA',
          exePath: 'D:/Games/GameA/Game.exe',
          name: 'Duplicate Folder Manual',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].gameKey).toBe('GameA');
    expect(Object.keys(savedDb!.games).length).toBe(1);
  });

  it('4. preserves records on inactive library paths unconditionally without physical disk checks', async () => {
    const { fs } = createVirtualFs({
      'D:/Active': { isDir: true },
      'D:/Active/ActiveGame': { isDir: true },
      'D:/Active/ActiveGame/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Active', 'E:/Offline']),
      games: {
        ActiveGame: {
          folderPath: 'D:/Active/ActiveGame',
          exePath: 'D:/Active/ActiveGame/Game.exe',
          name: 'Active Game',
        },
        OfflineGameKey: {
          manual: true,
          folderPath: 'E:/Offline/OfflineGame',
          exePath: 'E:/Offline/OfflineGame/Launcher.exe',
          name: 'Offline Preserved Game',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(
      context,
      makeConfig(['D:/Active', 'E:/Offline'], 'D:/Active'),
      'win32'
    );
    expect(result.length).toBe(2);
    expect(savedDb!.games.OfflineGameKey).toBeDefined();
    expect(savedDb!.games.OfflineGameKey.name).toBe('Offline Preserved Game');
  });

  it('5. purges active-path manual games when missing from physical disk', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({ 'D:/Games': { isDir: true } });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        DeletedGame: {
          manual: true,
          folderPath: 'D:/Games/DeletedGame',
          exePath: 'D:/Games/DeletedGame/Game.exe',
          name: 'Deleted Game',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(0);
    expect(savedDb!.games.DeletedGame).toBeUndefined();
    expect(
      logger.infoCalls.some(
        (e) =>
          e.message.includes('[LOADER][MANUAL_PURGE]') &&
          e.context?.reason === 'missing-from-disk'
      )
    ).toBe(true);
  });

  it('6. purges manual games whose parent library path has been removed from authoritative libraryPaths', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Active': { isDir: true },
      'D:/RemovedRoot/OldManual': { isDir: true },
      'D:/RemovedRoot/OldManual/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Active']),
      games: {
        OldManual: {
          manual: true,
          folderPath: 'D:/RemovedRoot/OldManual',
          exePath: 'D:/RemovedRoot/OldManual/Game.exe',
          name: 'Orphan Manual',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Active']), 'win32');
    expect(result.length).toBe(0);
    expect(savedDb!.games.OldManual).toBeUndefined();
    expect(
      logger.infoCalls.some(
        (e) =>
          e.message.includes('[LOADER][MANUAL_PURGE]') &&
          e.context?.reason === 'outside-library-roots'
      )
    ).toBe(true);
  });

  it('7. preserves user-selected manual exePath, engine, and platform during rescan overlays', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/default.exe': { isDir: false, content: 'default' },
      'D:/Games/Game1/custom_launcher.exe': { isDir: false, content: 'custom' },
    });

    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        Game1: {
          manual: true,
          folderPath: 'D:/Games/Game1',
          exePath: 'D:/Games/Game1/custom_launcher.exe',
          engine: 'CustomEngine',
          platform: 'windows',
          favorite: true,
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async () => {}),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].manual).toBe(true);
    expect(result[0].exePath).toBe('D:/Games/Game1/custom_launcher.exe');
    expect(result[0].engine).toBe('CustomEngine');
    expect(result[0].favorite).toBe(true);
  });

  it('8. propagates resolvedPlatform symmetrically across loader and continuity helpers', async () => {
    const { fs } = createVirtualFs({
      '/mnt/games': { isDir: true },
      '/mnt/games/linux_game': { isDir: true },
      '/mnt/games/linux_game/game.x86_64': { isDir: false, content: 'elf' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['/mnt/games', '/mnt/offline']),
      games: {
        offline_key: {
          folderPath: '/mnt/offline/sub/game',
          exePath: '/mnt/offline/sub/game/start.sh',
          name: 'Offline Linux',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'linux',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(
      context,
      makeConfig(['/mnt/games', '/mnt/offline'], '/mnt/games'),
      'linux'
    );
    expect(result.length).toBe(2);
    expect(savedDb!.games.offline_key).toBeDefined();
    expect(savedDb!.games.linux_game).toBeDefined();
  });

  it('9. reconciles regular scanned games and preserved manual games in the same scan', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/ScannedGame': { isDir: true },
      'D:/Games/ScannedGame/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/ManualGame': { isDir: true },
      'D:/Games/ManualGame/binary.bin': { isDir: false, content: 'bin' },
    });

    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        ManualGame: {
          manual: true,
          folderPath: 'D:/Games/ManualGame',
          exePath: 'D:/Games/ManualGame/binary.bin',
          name: 'Manual Game',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async () => {}),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.map((g) => g.gameKey).sort()).toEqual(['ManualGame', 'ScannedGame']);
  });

  it('10. respects latestDb.config.libraryPaths preventing resurrection of concurrently deleted paths', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
      'D:/ConcurrentlyRemoved': { isDir: true },
      'D:/ConcurrentlyRemoved/StaleGame': { isDir: true },
      'D:/ConcurrentlyRemoved/StaleGame/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    let loadCount = 0;
    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => {
        loadCount++;
        return makeDb({
          schemaVersion: 1,
          config: makeConfig(
            loadCount === 1 ? ['D:/Games', 'D:/ConcurrentlyRemoved'] : ['D:/Games']
          ),
        });
      }),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(
      context,
      makeConfig(['D:/Games', 'D:/ConcurrentlyRemoved']),
      'win32'
    );
    expect(savedDb!.config.libraryPaths).toEqual(['D:/Games']);
    expect(savedDb!.games.StaleGame).toBeUndefined();
    expect(result.length).toBe(1);
    expect(result[0].gameKey).toBe('Game1');
  });

  it('11. performs a single atomic persistence call in persistPhase without legacy envelope mutations', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
    });

    const saveFn = vi.fn(async (_db: LibraryDatabase) => {});
    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => makeDb({ schemaVersion: 2, config: makeConfig(['D:/Games']) })),
      saveDB: saveFn,
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(saveFn).toHaveBeenCalledTimes(1);
    expect(saveFn.mock.calls[0][0].schemaVersion).toBe(2);
    expect(saveFn.mock.calls[0][0].games).toBeDefined();
  });

  it('12. falls back to scanned candidate with warning [LOADER][MANUAL_EXE_FALLBACK] when stored manual executable is missing, invalid, or directory', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/scanned.exe': { isDir: false, content: 'scanned' },
      'D:/Games/Game1/SubDir': { isDir: true },
    });

    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        Game1: {
          manual: true,
          folderPath: 'D:/Games/Game1',
          exePath: 'D:/Games/Game1/missing.exe',
          engine: 'OldEngine',
          platform: 'linux',
          favorite: true,
          playtime: 1500,
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async () => {}),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].exePath.replace(/\\/g, '/')).toBe('D:/Games/Game1/scanned.exe');
    expect(result[0].manual).toBe(false);
    expect(result[0].favorite).toBe(true);
    expect(result[0].playtime).toBe(1500);

    expect(
      logger.warnCalls.some(
        (e) =>
          e.message.includes('[LOADER][MANUAL_EXE_FALLBACK]') &&
          e.context?.gameKey === 'Game1' &&
          e.context?.missingExe === 'D:/Games/Game1/missing.exe' &&
          /[\\/]scanned\.exe$/.test(String(e.context?.fallbackExe))
      )
    ).toBe(true);
  });

  it('13. guards Stage 2 inactive sweep against prototype pollution, malformed keys, and collisions', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Active': { isDir: true },
      'D:/Active/Game1': { isDir: true },
      'D:/Active/Game1/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const rawGames = JSON.parse(
      '{"__proto__":{"folderPath":"E:/Offline/Pollution"},"constructor":{"folderPath":"E:/Offline/Constructor"},"bad1":{"folderPath":"   "},"bad2":{"folderPath":null},"Game1":{"folderPath":"E:/Offline/CollidingGame"},"ValidOffline":{"folderPath":"E:/Offline/ValidGame","name":"Valid Offline"}}'
    ) as Record<string, unknown>;

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () =>
        makeDb({ schemaVersion: 1, config: makeConfig(['D:/Active', 'E:/Offline']), games: rawGames })
      ),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    await loadGamesForConfig(context, makeConfig(['D:/Active', 'E:/Offline'], 'D:/Active'), 'win32');
    expect(savedDb!.games.ValidOffline).toBeDefined();
    expect(savedDb!.games.Game1.folderPath.replace(/\\/g, '/')).toBe('D:/Active/Game1');
    expect(
      logger.warnCalls.some((e) => e.message.includes('[LOADER][UNSAFE_INACTIVE_KEY]'))
    ).toBe(true);
  });

  it('14. preserves offline games via Stage 2 when all library paths are offline (activePaths.length === 0)', async () => {
    const { fs } = createVirtualFs({});

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['E:/OfflineDrive/Games']),
      games: {
        OfflineGame: {
          folderPath: 'E:/OfflineDrive/Games/GameA',
          exePath: 'E:/OfflineDrive/Games/GameA/Game.exe',
          name: 'Offline Game A',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['E:/OfflineDrive/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].name).toBe('Offline Game A');
    expect(savedDb!.games.OfflineGame).toBeDefined();
  });

  it('15. verifies Stage 4 coordinate validation precedes deduplication and root containment checks', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({ 'D:/Games': { isDir: true } });

    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: {
        CorruptManual1: { manual: true, folderPath: '', exePath: 'D:/Games/Game/Game.exe' },
        CorruptManual2: { manual: true, folderPath: 'D:/Games/Game', exePath: '' },
        CorruptManual3: { manual: true, folderPath: 'D:/Games/\0nullbyte', exePath: 'D:/Games/Game/Game.exe' },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async () => {}),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    for (const key of ['CorruptManual1', 'CorruptManual2', 'CorruptManual3']) {
      expect(
        logger.warnCalls.some(
          (e) => e.message.includes('[LOADER][MANUAL_CORRUPT]') && e.context?.gameKey === key
        )
      ).toBe(true);
    }
    expect(
      logger.infoCalls.some(
        (e) => e.message.includes('[LOADER][MANUAL_PURGE]') && e.context?.gameKey === 'CorruptManual1'
      )
    ).toBe(false);
  });

  it('16. preserves customName and curated title across rescans', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/GameFolder': { isDir: true },
      'D:/Games/GameFolder/Game.exe': { isDir: false, content: 'exe' },
    });

    let savedDb: LibraryDatabase | null = null;
    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['D:/Games']),
      games: { GameFolder: { name: 'My Curated Title', customName: true } },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => structuredClone(initialDb)),
      saveDB: vi.fn(async (db) => {
        savedDb = db;
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result[0].name).toBe('My Curated Title');
    expect(result[0].customName).toBe(true);
    expect(savedDb!.games.GameFolder.name).toBe('My Curated Title');
    expect(savedDb!.games.GameFolder.customName).toBe(true);
  });

  it('17. bypasses filesystem candidate scanning and persistence when database is degraded at entry', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/GameFolder': { isDir: true },
      'D:/Games/GameFolder/Game.exe': { isDir: false, content: 'exe' },
    });

    const saveFn = vi.fn(async (_db: LibraryDatabase) => {});
    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      isDegraded: () => true,
      loadDB: vi.fn(async () =>
        makeDb({
          schemaVersion: 1,
          config: makeConfig(['D:/Games']),
          games: {
            DegradedCachedGame: {
              folderPath: 'D:/Games/DegradedCachedGame',
              name: 'Degraded Cached Game',
            },
          },
        })
      ),
      saveDB: saveFn,
      categoryState: { loadCategoryState: vi.fn(async () => ({ version: 1, tree: [], assignments: {} })) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].gameKey).toBe('DegradedCachedGame');
    expect(saveFn).not.toHaveBeenCalled();
    expect(fs.readdir).not.toHaveBeenCalled();
    expect(
      logger.warnCalls.some(
        (e) =>
          e.message.includes('[LOADER] Library database is in DEGRADED state, skipping scan and persistence:') &&
          e.context?.isDegraded === true
      )
    ).toBe(true);
  });

  it('18. executes Stages 1-4 but aborts persistence when database enters degraded state prior to persistence', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
    });

    let degraded = false;
    const saveFn = vi.fn(async (_db: LibraryDatabase) => {});
    let loadCount = 0;
    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      isDegraded: () => degraded,
      loadDB: vi.fn(async () => {
        loadCount++;
        if (loadCount === 2) degraded = true;
        return makeDb({ schemaVersion: 1, config: makeConfig(['D:/Games']) });
      }),
      persistDbDirectly: saveFn,
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const result = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(result.length).toBe(1);
    expect(result[0].gameKey).toBe('Game1');
    expect(saveFn).not.toHaveBeenCalled();
    expect(
      logger.warnCalls.some(
        (e) =>
          e.message.includes('[LOADER] Persistence aborted: database is in DEGRADED state.') &&
          e.context?.isDegraded === true
      )
    ).toBe(true);
  });

  it('19. threads adaptFileSystem into YumeEngine executable inspection and directory size calculation', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
    });

    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({
      tag: 'RPGM',
      family: 'rpg-maker',
      variant: 'mz',
      arch: 'x64',
      runtime: 'nwjs',
      saveStrategy: 'rpg-maker-mv-mz',
      detectedBy: 'mock',
    });
    const sizeSpy = vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({
      sizeBytes: 12345,
      mtimeMs: 2000,
      fileCount: 1,
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: vi.fn(async () => makeDb({ schemaVersion: 1, config: makeConfig(['D:/Games']) })),
      saveDB: vi.fn(async () => {}),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(inspectSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ stat: expect.any(Function), readdir: expect.any(Function) })
    );
    expect(sizeSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ stat: expect.any(Function), readdir: expect.any(Function) })
    );
  });

  it('uses undefined fs argument for YumeEngine.calculateDirectorySize when fs.isNativeNodeFs === true', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
    });
    Object.defineProperty(fs, 'isNativeNodeFs', { value: true, enumerable: false });

    vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({
      tag: 'Unity',
      family: 'unity',
      variant: 'mono',
      arch: 'x64',
      runtime: 'mono',
      saveStrategy: 'custom',
      detectedBy: 'mock',
    });
    const sizeSpy = vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({
      sizeBytes: 512,
      mtimeMs: 1000,
      fileCount: 1,
    });

    await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => makeDb({ config: makeConfig(['D:/Games']) }),
        saveDB: async () => {},
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(sizeSpy).toHaveBeenCalledWith(expect.any(String), undefined);
  });

  it('leaves frozen latestDb untouched upon persistence rejection (COW staging)', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/Game1': { isDir: true },
      'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
    });

    const originalGames = Object.freeze({ Old: Object.freeze({ name: 'Old', folderPath: 'D:/Games/Old', exePath: 'D:/Games/Old/Old.exe' }) });
    const originalConfig = Object.freeze(makeConfig(['D:/Games']));
    const dbInstance = Object.freeze(
      makeDb({ schemaVersion: 1, config: originalConfig as LibraryConfig, games: originalGames })
    );

    const context: LibraryLoaderContext = {
      fs,
      logger,
      targetPlatform: 'win32',
      dbFilePath: 'D:/games.json',
      loadDB: vi.fn(async () => dbInstance),
      persistDbDirectly: vi.fn(async () => {
        throw new Error('EACCES: permission denied, write');
      }),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    await expect(loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32')).rejects.toThrow(
      'EACCES'
    );
    expect(dbInstance.games).toBe(originalGames);
    expect(dbInstance.config).toBe(originalConfig);
    expect(
      logger.errorCalls.some(
        (e) =>
          e.message.includes('[LOADER][PERSIST_FAIL]') &&
          e.context?.dbFilePath === 'D:/games.json' &&
          e.context?.error instanceof Error &&
          typeof e.context.error.stack === 'string'
      )
    ).toBe(true);
  });

  it('rejects .app bundle directories as exePath on Darwin in Stage 1 and Stage 4', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      '/Applications/Games': { isDir: true },
      '/Applications/Games/Game1': { isDir: true },
      '/Applications/Games/Game1/Game.app': { isDir: true },
      '/Applications/Games/Game1/fallback.sh': { isDir: false, content: 'sh' },
    });

    const initialDb = makeDb({
      schemaVersion: 1,
      config: makeConfig(['/Applications/Games']),
      games: {
        Game1: {
          manual: true,
          folderPath: '/Applications/Games/Game1',
          exePath: '/Applications/Games/Game1/Game.app',
          name: 'Directory Exe Game',
        },
        ManualDirectoryGame: {
          manual: true,
          folderPath: '/Applications/Games/Game1',
          exePath: '/Applications/Games/Game1/Game.app',
          name: 'Directory Exe Manual',
        },
      },
    });

    const result = await loadGamesForConfig(
      {
        fs,
        logger,
        targetPlatform: 'darwin',
        loadDB: async () => structuredClone(initialDb),
        saveDB: async () => {},
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['/Applications/Games']),
      'darwin'
    );

    expect(result[0].manual).toBe(false);
    expect(result[0].exePath.replace(/\\/g, '/')).toBe('/Applications/Games/Game1/fallback.sh');
    expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][MANUAL_EXE_FALLBACK]'))).toBe(true);
  });

  it('purges manual games whose executable escapes folder boundary with reason executable-escapes-folder', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/FolderA': { isDir: true },
      'C:/Other/Escaped.exe': { isDir: false, content: 'exe' },
    });

    const result = await loadGamesForConfig(
      {
        fs,
        logger,
        targetPlatform: 'win32',
        loadDB: async () =>
          makeDb({
            schemaVersion: 1,
            config: makeConfig(['D:/Games']),
            games: {
              EscapedManual: {
                manual: true,
                folderPath: 'D:/Games/FolderA',
                exePath: 'C:/Other/Escaped.exe',
                name: 'Escaped Manual',
              },
            },
          }),
        saveDB: async () => {},
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(result.length).toBe(0);
    expect(
      logger.infoCalls.some(
        (e) =>
          e.message.includes('[LOADER][MANUAL_PURGE]') &&
          e.context?.reason === 'executable-escapes-folder'
      )
    ).toBe(true);
  });

  it('purges manual games located at library root level with reason root-level-executable', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/RootGame.exe': { isDir: false, content: 'exe' },
    });

    const result = await loadGamesForConfig(
      {
        fs,
        logger,
        targetPlatform: 'win32',
        loadDB: async () =>
          makeDb({
            schemaVersion: 1,
            config: makeConfig(['D:/Games']),
            games: {
              RootManual: {
                manual: true,
                folderPath: 'D:/Games',
                exePath: 'D:/Games/RootGame.exe',
                name: 'Root Manual',
              },
            },
          }),
        saveDB: async () => {},
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(result.length).toBe(0);
    expect(
      logger.infoCalls.some(
        (e) =>
          e.message.includes('[LOADER][MANUAL_PURGE]') &&
          e.context?.reason === 'root-level-executable'
      )
    ).toBe(true);
  });

  it('24. preserves es3Password across standard rescans and moved-folder rescans while omitting it from GameEntry', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/MovedGroup': { isDir: true },
      'D:/Games/MovedGroup/UnityGame': { isDir: true },
      'D:/Games/MovedGroup/UnityGame/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/ExistingFolder': { isDir: true },
      'D:/Games/ExistingFolder/Existing.exe': { isDir: false, content: 'exe' },
    });

    const initialDb = makeDb({
      schemaVersion: 2,
      config: makeConfig(['D:/Games']),
      games: {
        'OldGroup/UnityGame': {
          folderPath: 'D:/Games/OldGroup/UnityGame',
          exePath: 'D:/Games/OldGroup/UnityGame/Game.exe',
          folderName: 'UnityGame',
          name: 'Moved Game',
          gameKey: 'OldGroup/UnityGame',
          relativePath: 'OldGroup/UnityGame',
          es3Password: '  secret  ',
        },
        ExistingFolder: {
          folderPath: 'D:/Games/ExistingFolder',
          exePath: 'D:/Games/ExistingFolder/Existing.exe',
          folderName: 'ExistingFolder',
          name: 'Existing Game',
          gameKey: 'ExistingFolder',
          relativePath: 'ExistingFolder',
          es3Password: 'existing-secret',
        },
      },
    });

    const saveFn = vi.fn(async (_db: LibraryDatabase) => {});
    const games = await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => structuredClone(initialDb),
        saveDB: saveFn,
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(saveFn).toHaveBeenCalledTimes(1);
    const persisted = saveFn.mock.calls[0][0];
    expect(persisted.games['MovedGroup/UnityGame'].es3Password).toBe('secret');
    expect(persisted.games.ExistingFolder.es3Password).toBe('existing-secret');

    for (const entry of games) {
      expect('es3Password' in entry).toBe(false);
      expect('es3Password' in entry.primaryInstance).toBe(false);
      for (const inst of entry.instances) {
        expect('es3Password' in inst).toBe(false);
      }
    }
  });

  it('25. retains all stored games untouched when active root readdir fails with EACCES/EBUSY/EIO', async () => {
    for (const code of ['EACCES', 'EBUSY', 'EIO']) {
      const logger = createRecordingLogger();
      const { fs } = createVirtualFs({ 'C:/Users/Alice/Games': { isDir: true } });
      fs.readdir.mockImplementation(async () => {
        throw Object.assign(new Error(`${code}: root unreadable`), { code });
      });

      let savedDb: LibraryDatabase | null = null;
      const games = await loadGamesForConfig(
        {
          fs,
          logger,
          targetPlatform: 'win32',
          loadDB: async () =>
            makeDb({
              schemaVersion: 3,
              config: makeConfig(['C:/Users/Alice/Games']),
              games: {
                GameA: {
                  folderPath: 'C:/Users/Alice/Games/GameA',
                  exePath: 'C:/Users/Alice/Games/GameA/Game.exe',
                  folderName: 'GameA',
                  name: 'Game A',
                  playtime: 1200,
                  lastPlayed: 5000,
                  favorite: true,
                  gameKey: 'GameA',
                  relativePath: 'GameA',
                },
              },
            }),
          saveDB: async (db) => {
            savedDb = db;
          },
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        makeConfig(['C:/Users/Alice/Games']),
        'win32'
      );

      expect(games).toHaveLength(1);
      expect(games[0].playtime).toBe(1200);
      expect(savedDb!.games.GameA).toBeDefined();
      expect(Object.keys(savedDb!.archivedGames)).toHaveLength(0);
      expect(
        logger.warnCalls.some(
          (e) =>
            e.message.includes('[LOADER][SCAN_IO_ERROR]') &&
            e.context?.libraryPath === 'C:/Users/Alice/Games' &&
            e.context?.hadRootError === true &&
            Array.isArray(e.context?.unreadableDirs) &&
            (e.context.unreadableDirs as string[]).includes('C:/Users/Alice/Games')
        )
      ).toBe(true);
    }
  });

  it('26. retains games under unreadable nested wrapper subdir and stat-failed candidates with raw structured context', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'C:/Users/Bob/Games': { isDir: true },
      'C:/Users/Bob/Games/WrappedGame': { isDir: true },
      'C:/Users/Bob/Games/WrappedGame/bin': { isDir: true },
      'C:/Users/Bob/Games/StatFailGame': { isDir: true },
      'C:/Users/Bob/Games/StatFailGame/Game.exe': { isDir: false, content: 'exe' },
    });

    const origReaddir = fs.readdir.getMockImplementation()!;
    fs.readdir.mockImplementation(async (dir, opts) => {
      if (dir.replace(/\\/g, '/').endsWith('/WrappedGame/bin')) {
        throw Object.assign(new Error('EACCES: C:/Users/Bob/Games/WrappedGame/bin'), { code: 'EACCES' });
      }
      return origReaddir(dir, opts);
    });

    const origStat = fs.stat.getMockImplementation()!;
    fs.stat.mockImplementation(async (p) => {
      if (p.replace(/\\/g, '/').endsWith('/StatFailGame')) {
        throw Object.assign(new Error('EIO: C:/Users/Bob/Games/StatFailGame'), { code: 'EIO' });
      }
      return origStat(p);
    });

    let savedDb: LibraryDatabase | null = null;
    const games = await loadGamesForConfig(
      {
        fs,
        logger,
        targetPlatform: 'win32',
        loadDB: async () =>
          makeDb({
            schemaVersion: 3,
            config: makeConfig(['C:/Users/Bob/Games']),
            games: {
              WrappedGame: {
                folderPath: 'C:/Users/Bob/Games/WrappedGame',
                exePath: 'C:/Users/Bob/Games/WrappedGame/bin/Game.exe',
                folderName: 'WrappedGame',
                name: 'Wrapped Game',
                playtime: 300,
                gameKey: 'WrappedGame',
                relativePath: 'WrappedGame',
              },
              StatFailGame: {
                folderPath: 'C:/Users/Bob/Games/StatFailGame',
                exePath: 'C:/Users/Bob/Games/StatFailGame/Game.exe',
                folderName: 'StatFailGame',
                name: 'Stat Fail Game',
                playtime: 400,
                gameKey: 'StatFailGame',
                relativePath: 'StatFailGame',
              },
            },
          }),
        saveDB: async (db) => {
          savedDb = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['C:/Users/Bob/Games']),
      'win32'
    );

    expect(games).toHaveLength(2);
    expect(savedDb!.games.WrappedGame).toBeDefined();
    expect(savedDb!.games.StatFailGame).toBeDefined();
    expect(Object.keys(savedDb!.archivedGames)).toHaveLength(0);
    const statWarn = logger.warnCalls.find((e) => e.message.includes('[LOADER][STAT_FAIL]'));
    expect(statWarn).toBeDefined();
    expect(String(statWarn?.context?.folderPath)).toMatch(/StatFailGame$/);
    const errObj = statWarn?.context?.error as Error;
    expect(errObj).toBeInstanceOf(Error);
    expect(errObj.message).toContain('StatFailGame');
    expect(typeof errObj.stack).toBe('string');
  });

  it('27. emits raw structured payloads with entity identifiers and error objects for CATEGORY_LOAD_FAIL, TITLE_RESOLVE, ENGINE_INSPECT, and DIR_SIZE', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'C:/Users/Charlie/Games': { isDir: true },
      'C:/Users/Charlie/Games/MyGame': { isDir: true },
      'C:/Users/Charlie/Games/MyGame/Game.exe': { isDir: false, content: 'exe' },
    });

    vi.mocked(resolveGameTitle).mockRejectedValueOnce(new Error('title fail C:/Users/Charlie/Games/MyGame'));
    vi.spyOn(YumeEngine, 'inspectExecutable').mockRejectedValueOnce(
      new Error('inspect fail C:/Users/Charlie/Games/MyGame/Game.exe')
    );
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockRejectedValueOnce(
      new Error('size fail C:/Users/Charlie/Games/MyGame')
    );

    await loadGamesForConfig(
      {
        fs,
        logger,
        targetPlatform: 'win32',
        loadDB: async () => makeDb({ schemaVersion: 3, config: makeConfig(['C:/Users/Charlie/Games']) }),
        saveDB: async () => {},
        categoryState: {
          loadCategoryState: vi.fn(async () => {
            throw new Error('cat fail C:/Users/Charlie/AppData/cat.json');
          }),
        },
      },
      makeConfig(['C:/Users/Charlie/Games']),
      'win32'
    );

    const findWarn = (tag: string) =>
      logger.warnCalls.find((e) => e.message.includes(tag))?.context;

    const catWarn = findWarn('[LOADER][CATEGORY_LOAD_FAIL]');
    expect(catWarn?.error).toBeInstanceOf(Error);
    expect((catWarn?.error as Error).message).toContain('cat.json');

    const titleWarn = findWarn('[LOADER][TITLE_RESOLVE]');
    expect(String(titleWarn?.exePath)).toContain('Game.exe');
    expect(String(titleWarn?.folderPath)).toContain('MyGame');
    expect(titleWarn?.error).toBeInstanceOf(Error);

    const inspectWarn = findWarn('[LOADER][ENGINE_INSPECT]');
    expect(String(inspectWarn?.exePath)).toContain('Game.exe');
    expect(inspectWarn?.error).toBeInstanceOf(Error);

    const dirSizeWarn = findWarn('[LOADER][DIR_SIZE]');
    expect(String(dirSizeWarn?.folderPath)).toContain('MyGame');
    expect(dirSizeWarn?.error).toBeInstanceOf(Error);
  });

  it('27b. re-inspects cached engine: null without current engineRulesVersion and skips re-inspection once stamped', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/LegacyNull': { isDir: true },
      'D:/Games/LegacyNull/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/CurrentNull': { isDir: true },
      'D:/Games/CurrentNull/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/TransientFail': { isDir: true },
      'D:/Games/TransientFail/Game.exe': { isDir: false, content: 'exe' },
    });

    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async (exePath) => {
      if (exePath.includes('TransientFail')) throw new Error('transient read error');
      return {
        tag: 'RPGM',
        family: 'rpg-maker',
        variant: 'mz',
        arch: 'x64',
        runtime: 'nwjs',
        saveStrategy: 'rpg-maker-mv-mz',
        detectedBy: 'RPG Maker MZ (NW.js container)',
      };
    });
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, fileCount: 1, mtimeMs: 1 });

    let dbState: LibraryDatabase = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: {
        LegacyNull: {
          name: 'LegacyNull',
          exePath: 'D:/Games/LegacyNull/Game.exe',
          folderPath: 'D:/Games/LegacyNull',
          folderName: 'LegacyNull',
          engine: null,
        },
        CurrentNull: {
          name: 'CurrentNull',
          exePath: 'D:/Games/CurrentNull/Game.exe',
          folderPath: 'D:/Games/CurrentNull',
          folderName: 'CurrentNull',
          engine: null,
          engineRulesVersion: YumeEngine.ENGINE_RULES_VERSION,
        },
        TransientFail: {
          name: 'TransientFail',
          exePath: 'D:/Games/TransientFail/Game.exe',
          folderPath: 'D:/Games/TransientFail',
          folderName: 'TransientFail',
          engine: null,
        },
      },
    });

    await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: async (db) => {
          dbState = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    const inspectedPaths = inspectSpy.mock.calls.map((c) => c[0]);
    expect(inspectedPaths.some((p) => p.includes('LegacyNull'))).toBe(true);
    expect(inspectedPaths.some((p) => p.includes('TransientFail'))).toBe(true);
    expect(inspectedPaths.some((p) => p.includes('CurrentNull'))).toBe(false);

    expect(dbState.games.LegacyNull.engine).toBe('RPG Maker MZ');
    expect(dbState.games.LegacyNull.engineRulesVersion).toBe(YumeEngine.ENGINE_RULES_VERSION);
    expect(dbState.games.CurrentNull.engine).toBeNull();
    expect(dbState.games.CurrentNull.engineRulesVersion).toBe(YumeEngine.ENGINE_RULES_VERSION);
    expect(dbState.games.TransientFail.engine).toBeNull();
    expect(dbState.games.TransientFail.engineRulesVersion).toBeUndefined();
  });

  it('28. soft-archives missing games and restores full metadata including runnerConfig when they reappear', async () => {
    const files: Record<string, VirtualEntry> = {
      'D:/Games': { isDir: true },
      'D:/Games/Sub': { isDir: true },
      'D:/Games/Sub/Alpha': { isDir: true },
      'D:/Games/Sub/Alpha/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/CopyA': { isDir: true },
      'D:/Games/CopyA/TwinGame.exe': { isDir: false, content: 'exe' },
    };

    let exePresent = true;
    const { fs } = createVirtualFs(files);
    const origReaddir = fs.readdir.getMockImplementation()!;
    fs.readdir.mockImplementation(async (dir, opts) => {
      const list = await origReaddir(dir, opts);
      if (!exePresent && dir.replace(/\\/g, '/').endsWith('/Sub/Alpha')) {
        return list.filter((e) => (typeof e === 'string' ? e : e.name) !== 'Game.exe');
      }
      return list;
    });

    let dbState: LibraryDatabase = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: {
        'Sub/Alpha': {
          folderPath: 'D:/Games/Sub/Alpha',
          exePath: 'D:/Games/Sub/Alpha/Game.exe',
          folderName: 'Alpha',
          name: 'Custom Alpha',
          customName: true,
          favorite: true,
          playtime: 7200,
          lastPlayed: 99999,
          es3Password: 'pw-123',
          saveFolderOverride: 'D:/Saves/Alpha',
          runnerConfig: { mode: 'wine', customArgs: ['--locale', 'ja-JP'] },
          gameKey: 'Sub/Alpha',
          relativePath: 'Sub/Alpha',
        },
        CopyA: {
          folderPath: 'D:/Games/CopyA',
          exePath: 'D:/Games/CopyA/TwinGame.exe',
          folderName: 'TwinGame v1.0',
          name: 'Copy A',
          gameKey: 'CopyA',
          relativePath: 'CopyA',
        },
      },
      archivedGames: {
        ArchivedCopyB: {
          folderPath: 'D:/Games/OldTwinFolder',
          exePath: 'D:/Games/OldTwinFolder/TwinGame.exe',
          folderName: 'TwinGame v1.0',
          name: 'Copy B Custom',
          customName: true,
          playtime: 500,
          lastPlayed: 12345,
          runnerConfig: { customArgs: ['--copy-b'] },
          archivedAt: 1000,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'ArchivedCopyB',
        },
      },
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: async () => dbState,
      saveDB: async (db) => {
        dbState = db;
      },
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    exePresent = false;
    const activeAfterMissing = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(activeAfterMissing.some((g) => g.gameKey === 'Sub/Alpha')).toBe(false);
    expect(dbState.games['Sub/Alpha']).toBeUndefined();
    expect(dbState.archivedGames['Sub/Alpha'].archiveReason).toBe('missing-on-scan');
    expect(dbState.archivedGames['Sub/Alpha'].runnerConfig).toEqual({
      mode: 'wine',
      customArgs: ['--locale', 'ja-JP'],
    });

    exePresent = true;
    files['D:/Games/TwinGame v1.0'] = { isDir: true };
    files['D:/Games/TwinGame v1.0/TwinGame.exe'] = { isDir: false, content: 'exe' };
    const { fs: fs2 } = createVirtualFs(files);
    const activeAfterRestore = await loadGamesForConfig(
      { ...context, fs: fs2 },
      makeConfig(['D:/Games']),
      'win32'
    );
    const restoredAlpha = activeAfterRestore.find((g) => g.gameKey === 'Sub/Alpha');
    expect(restoredAlpha).toBeDefined();
    expect(restoredAlpha!.name).toBe('Custom Alpha');
    expect(restoredAlpha!.playtime).toBe(7200);
    expect(restoredAlpha!.lastPlayed).toBe(99999);
    expect(restoredAlpha!.favorite).toBe(true);
    expect(dbState.games['Sub/Alpha'].es3Password).toBe('pw-123');
    expect(dbState.games['Sub/Alpha'].saveFolderOverride).toBe('D:/Saves/Alpha');
    expect(dbState.games['Sub/Alpha'].runnerConfig).toEqual({
      mode: 'wine',
      customArgs: ['--locale', 'ja-JP'],
    });
    expect('archivedAt' in dbState.games['Sub/Alpha']).toBe(false);
    expect(dbState.archivedGames['Sub/Alpha']).toBeUndefined();

    expect(dbState.games['TwinGame v1.0'].playtime).toBe(500);
    expect(dbState.games['TwinGame v1.0'].runnerConfig).toEqual({ customArgs: ['--copy-b'] });
    expect(dbState.archivedGames.ArchivedCopyB).toBeUndefined();
  });

  it('29. matches Japanese, Vietnamese, and Chinese folder renames/versions without RJ codes plus NFD/NFC & length bounds', async () => {
    expect(normalizeComparableText('Trò Chơi Việt'.normalize('NFD'))).toBe(
      normalizeComparableText('Trò Chơi Việt'.normalize('NFC'))
    );
    expect(normalizeComparableText('ゲーム'.normalize('NFD'))).toBe(
      normalizeComparableText('ゲーム'.normalize('NFC'))
    );
    expect(buildContinuitySignature({ folderName: '魔法', exePath: 'D:/Games/魔法/game.exe' })).toBe(
      'folder:魔法|exe:game'
    );
    expect(buildContinuitySignature({ folderName: '魔', exePath: 'D:/Games/魔/game.exe' })).toBeNull();
    expect(buildContinuitySignature({ folderName: 'Abc', exePath: 'D:/Games/Abc/game.exe' })).toBeNull();

    const ambiguousMap = buildArchiveRestoreMap({
      candidates: [{ folderPath: 'D:/Games/魔法少女 v1.2', exePath: 'D:/Games/魔法少女 v1.2/Game.exe' }],
      archivedGames: {
        A1: {
          folderPath: 'D:/Games/魔法少女 v1.0',
          exePath: 'D:/Games/魔法少女 v1.0/Game.exe',
          folderName: '魔法少女 v1.0',
          archivedAt: 1,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'A1',
        } as ArchivedGameRecord,
        A2: {
          folderPath: 'D:/Games/魔法少女 v1.1',
          exePath: 'D:/Games/魔法少女 v1.1/Game.exe',
          folderName: '魔法少女 v1.1',
          archivedAt: 2,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'A2',
        } as ArchivedGameRecord,
      },
      targetPlatform: 'win32',
    });
    expect(ambiguousMap.size).toBe(0);

    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/魔法少女 v1.1': { isDir: true },
      'D:/Games/魔法少女 v1.1/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/Trò Chơi Việt v2.0': { isDir: true },
      'D:/Games/Trò Chơi Việt v2.0/Viet.exe': { isDir: false, content: 'exe' },
      'D:/Games/魔法': { isDir: true },
      'D:/Games/魔法/Magic.exe': { isDir: false, content: 'exe' },
    });

    let dbState: LibraryDatabase = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: {
        '魔法少女 v1.0': {
          folderPath: 'D:/Games/魔法少女 v1.0',
          exePath: 'D:/Games/魔法少女 v1.0/Game.exe',
          folderName: '魔法少女 v1.0',
          name: 'Mahou Shoujo',
          customName: true,
          playtime: 900,
          gameKey: '魔法少女 v1.0',
          relativePath: '魔法少女 v1.0',
        },
      },
      archivedGames: {
        'Trò Chơi Việt v1.0': {
          folderPath: 'D:/Games/Trò Chơi Việt v1.0',
          exePath: 'D:/Games/Trò Chơi Việt v1.0/Viet.exe',
          folderName: 'Trò Chơi Việt v1.0'.normalize('NFD'),
          name: 'VN Game',
          customName: true,
          playtime: 1500,
          archivedAt: 1000,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'Trò Chơi Việt v1.0',
        },
        魔法_old: {
          folderPath: 'D:/Games/魔法_old',
          exePath: 'D:/Games/魔法_old/Magic.exe',
          folderName: '魔法',
          name: '2-Char CJK',
          customName: true,
          playtime: 250,
          archivedAt: 1000,
          archiveReason: 'missing-on-scan',
          archivedFromKey: '魔法_old',
        },
      },
    });

    await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: async (db) => {
          dbState = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(dbState.games['魔法少女 v1.1'].playtime).toBe(900);
    expect(dbState.games['Trò Chơi Việt v2.0'].playtime).toBe(1500);
    expect(dbState.games['魔法'].playtime).toBe(250);
    expect(Object.keys(dbState.archivedGames)).toHaveLength(0);
  });

  it('30. defends against prototype-pollution keys, handles toString folder safely, and retains re-keyed manual games without false archival', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/toString': { isDir: true },
      'D:/Games/toString/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/ManualDir': { isDir: true },
      'D:/Games/ManualDir/Custom.exe': { isDir: false, content: 'exe' },
    });

    const pollutedGames = JSON.parse(
      '{"__proto__":{"polluted":true,"folderPath":"D:/Games/Evil"},"constructor":{"folderPath":"D:/Games/Evil2"},"prototype":{"folderPath":"D:/Games/Evil3"}}'
    ) as Record<string, unknown>;
    pollutedGames['legacy-manual-key'] = {
      manual: true,
      folderPath: 'D:/Games/ManualDir',
      exePath: 'D:/Games/ManualDir/Custom.exe',
      folderName: 'ManualDir',
      name: 'Manual Game',
      playtime: 600,
      gameKey: 'legacy-manual-key',
      relativePath: 'legacy-manual-key',
    };
    const pollutedArchived = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"folderPath":"D:/Games/Evil2"}}'
    ) as Record<string, unknown>;
    Object.defineProperty(pollutedArchived, 'toString', {
      enumerable: true,
      configurable: true,
      writable: true,
      value: {
        folderPath: 'D:/Games/toString',
        exePath: 'D:/Games/toString/Game.exe',
        folderName: 'toString',
        name: 'ToString Restored',
        customName: true,
        playtime: 888,
        archivedAt: 1000,
        archiveReason: 'missing-on-scan',
        archivedFromKey: 'toString',
      },
    });

    let dbState: LibraryDatabase = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: pollutedGames,
      archivedGames: pollutedArchived,
    });

    await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: async (db) => {
          dbState = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect(Object.getPrototypeOf(dbState.games)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(dbState.games['toString'].playtime).toBe(888);
    expect(dbState.games.ManualDir.playtime).toBe(600);
    expect(dbState.archivedGames['legacy-manual-key']).toBeUndefined();
    expect(Object.keys(dbState.archivedGames)).toHaveLength(0);
  });

  it('31. merges concurrent in-flight mutations via sourceGameKey and leaves frozen snapshot intact on persist failure', async () => {
    const logger = createRecordingLogger();
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/GroupB': { isDir: true },
      'D:/Games/GroupB/MyGame': { isDir: true },
      'D:/Games/GroupB/MyGame/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/RestoredFromArchive': { isDir: true },
      'D:/Games/RestoredFromArchive/Arc.exe': { isDir: false, content: 'exe' },
    });

    let loadCount = 0;
    const initialDb = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: {
        'GroupA/MyGame': {
          folderPath: 'D:/Games/GroupA/MyGame',
          exePath: 'D:/Games/GroupA/MyGame/Game.exe',
          folderName: 'MyGame',
          name: 'Old Name',
          playtime: 100,
          gameKey: 'GroupA/MyGame',
          relativePath: 'GroupA/MyGame',
        },
      },
      archivedGames: {
        RestoredFromArchive: {
          folderPath: 'D:/Games/RestoredFromArchive',
          exePath: 'D:/Games/RestoredFromArchive/Arc.exe',
          folderName: 'RestoredFromArchive',
          name: 'Archived Name',
          playtime: 200,
          lastPlayed: 1000,
          archivedAt: 500,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'RestoredFromArchive',
        },
      },
    });

    const concurrentDb = structuredClone(initialDb);
    concurrentDb.games['GroupA/MyGame'].name = 'Concurrent Rename';
    concurrentDb.games['GroupA/MyGame'].customName = true;
    concurrentDb.games['GroupA/MyGame'].playtime = 350;
    concurrentDb.archivedGames.RestoredFromArchive.playtime = 950;
    concurrentDb.archivedGames.RestoredFromArchive.lastPlayed = 7777;

    let savedDb: LibraryDatabase | null = null;
    await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => {
          loadCount++;
          return loadCount === 1 ? structuredClone(initialDb) : concurrentDb;
        },
        saveDB: async (db) => {
          savedDb = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );
    expect(savedDb!.games['GroupB/MyGame'].name).toBe('Concurrent Rename');
    expect(savedDb!.games['GroupB/MyGame'].playtime).toBe(350);
    expect(savedDb!.games.RestoredFromArchive.playtime).toBe(950);
    expect(savedDb!.games.RestoredFromArchive.lastPlayed).toBe(7777);
    expect('archivedAt' in savedDb!.games.RestoredFromArchive).toBe(false);

    const originalGames = {
      MissingGame: { folderPath: 'D:/Games/MissingGame', exePath: 'D:/Games/MissingGame/M.exe', name: 'Missing' },
    };
    const originalConfig = makeConfig(['D:/Games']);
    const originalArchived = { PreExisting: { folderPath: 'D:/P', exePath: 'D:/P/p.exe', name: 'PreExisting', archivedAt: 1, archiveReason: 'missing-on-scan', archivedFromKey: 'PreExisting' } as ArchivedGameRecord };
    const rollbackDb = makeDb({
      schemaVersion: 3,
      config: originalConfig,
      games: originalGames,
      archivedGames: originalArchived,
    });

    await expect(
      loadGamesForConfig(
        {
          fs,
          logger,
          targetPlatform: 'win32',
          dbFilePath: 'C:/Users/Alice/games.json',
          loadDB: async () => rollbackDb,
          persistDbDirectly: async () => {
            throw new Error('EACCES: C:/Users/Alice/games.json');
          },
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        makeConfig(['D:/Games']),
        'win32'
      )
    ).rejects.toThrow('EACCES');

    expect(rollbackDb.games).toBe(originalGames);
    expect(rollbackDb.config).toBe(originalConfig);
    expect(rollbackDb.archivedGames).toBe(originalArchived);
    expect(
      logger.errorCalls.some(
        (e) =>
          e.message.includes('[LOADER][PERSIST_FAIL]') &&
          e.context?.dbFilePath === 'C:/Users/Alice/games.json' &&
          e.context?.error instanceof Error
      )
    ).toBe(true);
  });

  it('preserves normalized addons on rescan, does not resurrect pruned addons, and does not leak prevArchive.addons on Stage 5 soft-archive', async () => {
    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/PrunedInFlight': { isDir: true },
      'D:/Games/PrunedInFlight/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/KeptAddonGame': { isDir: true },
      'D:/Games/KeptAddonGame/Game.exe': { isDir: false, content: 'exe' },
    });

    const preScanDb = makeDb({
      schemaVersion: 3,
      config: makeConfig(['D:/Games']),
      games: {
        PrunedInFlight: {
          folderPath: 'D:/Games/PrunedInFlight',
          exePath: 'D:/Games/PrunedInFlight/Game.exe',
          name: 'Pruned In Flight',
          addons: [{ addonId: 'xunity-translator', enabled: true }],
        },
        KeptAddonGame: {
          folderPath: 'D:/Games/KeptAddonGame',
          exePath: 'D:/Games/KeptAddonGame/Game.exe',
          name: 'Kept Addon Game',
          addons: [
            { addonId: 'bg-focus', enabled: true, settings: { fps: 60, bad: Number.NaN } },
            { addonId: '   ', enabled: true },
          ],
        },
        MissingActiveGame: {
          folderPath: 'D:/Games/MissingActiveGame',
          exePath: 'D:/Games/MissingActiveGame/Missing.exe',
          name: 'Missing Active Game',
        },
      },
      archivedGames: {
        MissingActiveGame: {
          folderPath: 'D:/Games/MissingActiveGame',
          exePath: 'D:/Games/MissingActiveGame/Missing.exe',
          name: 'Missing Active Game',
          archivedAt: 500,
          archiveReason: 'missing-on-scan',
          archivedFromKey: 'MissingActiveGame',
          addons: [{ addonId: 'stale-archived-addon', enabled: true }],
        },
      },
    });

    const postPruneDb = structuredClone(preScanDb);
    delete postPruneDb.games.PrunedInFlight.addons;
    postPruneDb.games.KeptAddonGame.addons = [
      { addonId: 'bg-focus', enabled: true, settings: { fps: 60, bad: Number.NaN } },
      { addonId: '   ', enabled: true },
    ];

    let loadCalls = 0;
    let savedDb: LibraryDatabase | null = null;
    const logicalGames = await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        loadDB: async () => {
          loadCalls++;
          return loadCalls === 1 ? preScanDb : postPruneDb;
        },
        saveDB: async (db) => {
          savedDb = db;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/Games']),
      'win32'
    );

    expect('addons' in savedDb!.games.PrunedInFlight).toBe(false);
    expect(logicalGames.find((g) => g.gameKey === 'PrunedInFlight')?.addons).toBeUndefined();
    expect(savedDb!.games.KeptAddonGame.addons).toEqual([
      { addonId: 'bg-focus', enabled: true, settings: { fps: 60 } },
    ]);
    expect(logicalGames.find((g) => g.gameKey === 'KeptAddonGame')?.addons).toEqual([
      { addonId: 'bg-focus', enabled: true, settings: { fps: 60 } },
    ]);
    expect(savedDb!.archivedGames.MissingActiveGame).toBeDefined();
    expect('addons' in savedDb!.archivedGames.MissingActiveGame).toBe(false);
  });

  it('auto-hides vc_redist and BepInEx executables into hiddenGames and respects unhiddenGameKeys', async () => {
    expect(isAutoHiddenExecutable('D:/Games/UE/Engine/Extras/Redist/en-us/vc_redist.arm64.exe')).toBe(true);
    expect(
      isAutoHiddenExecutable(
        'D:/Games/SSTR/BepInEx/plugins/XUnity.AutoTranslator/Translators/FullNET/Common.ExtProtocol.Executor.exe'
      )
    ).toBe(true);
    expect(isAutoHiddenExecutable('D:/Games/MyGame/Game.exe')).toBe(false);

    const { fs } = createVirtualFs({
      'D:/Games': { isDir: true },
      'D:/Games/NormalGame': { isDir: true },
      'D:/Games/NormalGame/Game.exe': { isDir: false, content: 'exe' },
      'D:/Games/RedistDir': { isDir: true },
      'D:/Games/RedistDir/vc_redist.arm64.exe': { isDir: false, content: 'exe' },
      'D:/Games/ModdedGame': { isDir: true },
      'D:/Games/ModdedGame/BepInEx': { isDir: true },
      'D:/Games/ModdedGame/BepInEx/plugins': { isDir: true },
      'D:/Games/ModdedGame/BepInEx/plugins/Common.ExtProtocol.Executor.exe': { isDir: false, content: 'exe' },
    });

    vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({
      tag: 'Others',
      family: 'native',
      variant: 'custom',
      arch: 'x64',
      runtime: 'native',
      saveStrategy: 'custom',
      detectedBy: 'mock',
    });
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, fileCount: 1, mtimeMs: 1 });

    let dbState: LibraryDatabase = makeDb({
      schemaVersion: 5,
      config: makeConfig(['D:/Games']),
      hiddenGames: {},
    });

    const context: LibraryLoaderContext = {
      fs,
      targetPlatform: 'win32',
      loadDB: async () => dbState,
      saveDB: async (db) => {
        dbState = db;
      },
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };

    const games = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(games.map((g) => g.gameKey)).toEqual(['NormalGame']);
    expect(Object.keys(dbState.hiddenGames ?? {}).sort()).toEqual([
      'ModdedGame/BepInEx/plugins',
      'RedistDir',
    ]);
    expect(Object.values(dbState.hiddenGames ?? {}).every((h) => h.hiddenReason === 'auto')).toBe(true);

    // Simulate unhide (removed from hiddenGames and recorded in unhiddenGameKeys)
    const nextHidden = { ...dbState.hiddenGames };
    delete nextHidden.RedistDir;
    dbState = { ...dbState, hiddenGames: nextHidden, unhiddenGameKeys: ['RedistDir'] };

    const gamesAfterUnhide = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(gamesAfterUnhide.map((g) => g.gameKey).sort()).toEqual(['NormalGame', 'RedistDir']);

    // Existing manual hidden record stays hidden and preserves hiddenReason: 'manual'
    dbState = {
      ...dbState,
      hiddenGames: {
        ...dbState.hiddenGames,
        RedistDir: {
          folderPath: 'D:/Games/RedistDir',
          exePath: 'D:/Games/RedistDir/vc_redist.arm64.exe',
          hiddenAt: 123,
          hiddenReason: 'manual',
          hiddenFromKey: 'RedistDir',
        },
      },
      unhiddenGameKeys: [],
    };
    const gamesAfterManualHide = await loadGamesForConfig(context, makeConfig(['D:/Games']), 'win32');
    expect(gamesAfterManualHide.map((g) => g.gameKey)).toEqual(['NormalGame']);
    expect(dbState.hiddenGames?.RedistDir.hiddenReason).toBe('manual');
  });

  it('bounds combined multi-root + candidate-inspection concurrency to maxScanConcurrency', async () => {
    const files: Record<string, VirtualEntry> = {
      'D:/RootA': { isDir: true },
      'D:/RootB': { isDir: true },
    };
    for (let i = 0; i < 10; i++) {
      files[`D:/RootA/GameA${i}/Game.exe`] = { isDir: false, content: 'exe' };
      files[`D:/RootB/GameB${i}/Game.exe`] = { isDir: false, content: 'exe' };
    }
    const { fs } = createVirtualFs(files);

    let active = 0;
    let maxActive = 0;
    const origReaddir = fs.readdir.getMockImplementation()!;
    const origInspect = vi.spyOn(YumeEngine, 'inspectExecutable');

    const gate = () => {
      active++;
      maxActive = Math.max(maxActive, active);
      return () => {
        active--;
      };
    };

    const waitMicrotasks = async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    };

    fs.readdir.mockImplementation(async (dir, opts) => {
      const done = gate();
      try {
        await waitMicrotasks();
        return await origReaddir(dir, opts);
      } finally {
        done();
      }
    });

    origInspect.mockImplementation(async () => {
      const done = gate();
      try {
        await waitMicrotasks();
        return {
          tag: 'Unity',
          family: 'unity',
          variant: 'mono',
          arch: 'x64',
          runtime: 'mono',
          saveStrategy: 'custom',
          detectedBy: 'mock',
        };
      } finally {
        done();
      }
    });

    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({
      sizeBytes: 100,
      fileCount: 1,
      mtimeMs: 1000,
    });

    const games = await loadGamesForConfig(
      {
        fs,
        targetPlatform: 'win32',
        maxScanConcurrency: 3,
        loadDB: async () => makeDb({ config: makeConfig(['D:/RootA', 'D:/RootB']) }),
        saveDB: async () => {},
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['D:/RootA', 'D:/RootB']),
      'win32'
    );

    expect(games).toHaveLength(20);
    expect(maxActive).toBeGreaterThan(0);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it('rethrows AbortError across readdir, stat, resolveGameTitle, inspectExecutable, and calculateDirectorySize without logging IO warnings or persisting', async () => {
    const abortErr = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

    const cases: Array<'readdir' | 'stat' | 'title' | 'inspect' | 'size'> = [
      'readdir',
      'stat',
      'title',
      'inspect',
      'size',
    ];

    for (const stage of cases) {
      const logger = createRecordingLogger();
      const { fs } = createVirtualFs({
        'D:/Games': { isDir: true },
        'D:/Games/Game1': { isDir: true },
        'D:/Games/Game1/Game.exe': { isDir: false, content: 'exe' },
      });
      const saveDB = vi.fn(async () => {});

      if (stage === 'readdir') {
        fs.readdir.mockRejectedValueOnce(abortErr());
      } else if (stage === 'stat') {
        const origStat = fs.stat.getMockImplementation()!;
        fs.stat.mockImplementation(async (p) => {
          if (p.replace(/\\/g, '/').endsWith('/Game1')) throw abortErr();
          return origStat(p);
        });
      } else if (stage === 'title') {
        vi.mocked(resolveGameTitle).mockRejectedValueOnce(abortErr());
      } else if (stage === 'inspect') {
        vi.spyOn(YumeEngine, 'inspectExecutable').mockRejectedValueOnce(abortErr());
      } else if (stage === 'size') {
        vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValueOnce({
          tag: 'Unity',
          family: 'unity',
          variant: 'mono',
          arch: 'x64',
          runtime: 'mono',
          saveStrategy: 'custom',
          detectedBy: 'mock',
        });
        vi.spyOn(YumeEngine, 'calculateDirectorySize').mockRejectedValueOnce(abortErr());
      }

      await expect(
        loadGamesForConfig(
          {
            fs,
            logger,
            targetPlatform: 'win32',
            loadDB: async () => makeDb({ config: makeConfig(['D:/Games']) }),
            saveDB,
            categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
          },
          makeConfig(['D:/Games']),
          'win32'
        )
      ).rejects.toSatisfy((err: unknown) => err instanceof Error && err.name === 'AbortError');

      expect(saveDB).not.toHaveBeenCalled();
      expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][SCAN_IO_ERROR]'))).toBe(false);
      expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][STAT_FAIL]'))).toBe(false);
      expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][TITLE_RESOLVE]'))).toBe(false);
      expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][ENGINE_INSPECT]'))).toBe(false);
      expect(logger.warnCalls.some((e) => e.message.includes('[LOADER][DIR_SIZE]'))).toBe(false);
      vi.restoreAllMocks();
    }
  });

  it('tri-state classifyExecutableFile retains manual metadata on Stage 1 EIO/EACCES and retains Stage 4 records via Stage 4.5', async () => {
    // (a) Stage 1: preserve manual: true and latest.exePath without demotion on EIO
    {
      const logger = createRecordingLogger();
      const { fs } = createVirtualFs({
        'D:/Games': { isDir: true },
        'D:/Games/Game1': { isDir: true },
        'D:/Games/Game1/scanned.exe': { isDir: false, content: 'scanned' },
      });
      const origStat = fs.stat.getMockImplementation()!;
      fs.stat.mockImplementation(async (p) => {
        if (p.replace(/\\/g, '/').endsWith('/manual.exe')) {
          throw Object.assign(new Error('EIO reading manual.exe'), { code: 'EIO' });
        }
        return origStat(p);
      });

      let savedDb: LibraryDatabase | null = null;
      const games = await loadGamesForConfig(
        {
          fs,
          logger,
          targetPlatform: 'win32',
          loadDB: async () =>
            makeDb({
              config: makeConfig(['D:/Games']),
              games: {
                Game1: {
                  manual: true,
                  folderPath: 'D:/Games/Game1',
                  exePath: 'D:/Games/Game1/manual.exe',
                  engine: 'Unity',
                  platform: 'windows',
                },
              },
            }),
          saveDB: async (db) => {
            savedDb = db;
          },
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        makeConfig(['D:/Games']),
        'win32'
      );

      expect(games[0].manual).toBe(true);
      expect(games[0].exePath).toBe('D:/Games/Game1/manual.exe');
      expect(savedDb!.games.Game1.manual).toBe(true);
      expect(
        logger.warnCalls.some((e) => e.context?.reason === 'exe-stat-io-error')
      ).toBe(true);
      expect(
        logger.warnCalls.some((e) => e.message.includes('[LOADER][MANUAL_EXE_FALLBACK]'))
      ).toBe(false);
    }

    // (b) Stage 4: exePath throws EACCES -> retains via Stage 4.5 without calling fs.stat(folderPath)
    {
      const logger = createRecordingLogger();
      const { fs } = createVirtualFs({
        'D:/Games': { isDir: true },
        'D:/Games/ManualLocked': { isDir: true },
      });
      const statCalls: string[] = [];
      const origStat = fs.stat.getMockImplementation()!;
      fs.stat.mockImplementation(async (p) => {
        const normP = p.replace(/\\/g, '/');
        statCalls.push(normP);
        if (normP.endsWith('/ManualLocked/locked.exe')) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return origStat(p);
      });

      let savedDb: LibraryDatabase | null = null;
      const games = await loadGamesForConfig(
        {
          fs,
          logger,
          targetPlatform: 'win32',
          loadDB: async () =>
            makeDb({
              config: makeConfig(['D:/Games']),
              games: {
                ManualLocked: {
                  manual: true,
                  folderPath: 'D:/Games/ManualLocked',
                  exePath: 'D:/Games/ManualLocked/locked.exe',
                  name: 'Locked Manual',
                },
              },
            }),
          saveDB: async (db) => {
            savedDb = db;
          },
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        makeConfig(['D:/Games']),
        'win32'
      );

      expect(games).toHaveLength(1);
      expect(savedDb!.games.ManualLocked).toBeDefined();
      expect(Object.keys(savedDb!.archivedGames)).toHaveLength(0);
      expect(statCalls.some((p) => p.endsWith('/ManualLocked'))).toBe(false);
      expect(logger.warnCalls.some((e) => e.context?.reason === 'exe-stat-io-error')).toBe(true);
    }

    // (c) Stage 4: folderPath fs.stat throws EIO (when exePath is missing) -> retains via Stage 4.5
    {
      const logger = createRecordingLogger();
      const { fs } = createVirtualFs({
        'D:/Games': { isDir: true },
      });
      const origStat = fs.stat.getMockImplementation()!;
      fs.stat.mockImplementation(async (p) => {
        if (p.replace(/\\/g, '/').endsWith('/ManualFolderErr')) {
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        }
        return origStat(p);
      });

      let savedDb: LibraryDatabase | null = null;
      const games = await loadGamesForConfig(
        {
          fs,
          logger,
          targetPlatform: 'win32',
          loadDB: async () =>
            makeDb({
              config: makeConfig(['D:/Games']),
              games: {
                ManualFolderErr: {
                  manual: true,
                  folderPath: 'D:/Games/ManualFolderErr',
                  exePath: 'D:/Games/ManualFolderErr/game.exe',
                  name: 'Folder Err Manual',
                },
              },
            }),
          saveDB: async (db) => {
            savedDb = db;
          },
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        makeConfig(['D:/Games']),
        'win32'
      );

      expect(games).toHaveLength(1);
      expect(savedDb!.games.ManualFolderErr).toBeDefined();
      expect(Object.keys(savedDb!.archivedGames)).toHaveLength(0);
      expect(logger.warnCalls.some((e) => e.context?.reason === 'folder-stat-io-error')).toBe(true);
    }
  });
});

describe('loader wrapped game engineExePath handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeContext(vfs: ReturnType<typeof createVirtualFs>, getDb: () => LibraryDatabase, setDb: (db: LibraryDatabase) => void): LibraryLoaderContext {
    return {
      fs: vfs.fs,
      targetPlatform: 'win32',
      loadDB: async () => getDb(),
      saveDB: async (db) => setDb(db),
      categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
    };
  }

  it('persists engineExePath and RPG Maker 2000/2003 when unclassified wrapper wraps recognized nested exe', async () => {
    const vfs = createVirtualFs({
      'D:/Games/ochiba-daichi/start.exe': { isDir: false, content: 'wrapper', mtimeMs: 1000 },
      'D:/Games/ochiba-daichi/ochiba/RPG_RT.EXE': { isDir: false, content: 'rm2k3', mtimeMs: 2000 },
    });
    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async (exePath) =>
      exePath.replace(/\\/g, '/').endsWith('/start.exe')
        ? ({ family: 'unknown', variant: 'custom' } as never)
        : ({ family: 'rpg-maker', variant: '2000-2003' } as never)
    );
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({ schemaVersion: 5, config: makeConfig(['D:/Games']), hiddenGames: {} });
    const games = await loadGamesForConfig(makeContext(vfs, () => db, (next) => { db = next; }), makeConfig(['D:/Games']), 'win32');
    expect(games).toHaveLength(1);
    expect(games[0].exePath.replace(/\\/g, '/')).toBe('D:/Games/ochiba-daichi/start.exe');
    expect(games[0].engineExePath?.replace(/\\/g, '/')).toBe('D:/Games/ochiba-daichi/ochiba/RPG_RT.EXE');
    expect(games[0].engine).toBe('RPG Maker 2000/2003');
    expect(db.games['ochiba-daichi'].engineRulesVersion).toBe(YumeEngine.ENGINE_RULES_VERSION);
    expect(inspectSpy).toHaveBeenCalledTimes(2);
  });

  it('omits engineExePath when root exe classifies to a real engine and hits cache on second scan', async () => {
    const vfs = createVirtualFs({
      'D:/Games/Acmesia/akumesia.exe': { isDir: false, content: 'unity', mtimeMs: 1000 },
      'D:/Games/Acmesia/data/helper.exe': { isDir: false, content: 'nested', mtimeMs: 1000 },
    });
    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({ family: 'unity', variant: 'mono' } as never);
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({ schemaVersion: 5, config: makeConfig(['D:/Games']), hiddenGames: {} });
    const ctx = makeContext(vfs, () => db, (next) => { db = next; });

    const first = await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    expect(first[0].engine).toBe('Unity');
    expect(first[0].engineExePath).toBeUndefined();
    expect('engineExePath' in db.games.Acmesia).toBe(false);
    expect(inspectSpy).toHaveBeenCalledTimes(1);

    inspectSpy.mockClear();
    const second = await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    expect(second[0].engine).toBe('Unity');
    expect(inspectSpy).toHaveBeenCalledTimes(0);
  });

  it('omits engineExePath and hits cache on unclassified root + unclassified nested Mach-O exe', async () => {
    const vfs = createVirtualFs({
      'D:/Games/UnkGame/start.exe': { isDir: false, content: 'unk', mtimeMs: 1000 },
      'D:/Games/UnkGame/sub/binary.exe': { isDir: false, content: 'macho', mtimeMs: 1000 },
    });
    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async (exePath) =>
      exePath.replace(/\\/g, '/').endsWith('/start.exe')
        ? ({ family: 'unknown', variant: 'custom' } as never)
        : ({ family: 'native', variant: 'standard' } as never)
    );
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({ schemaVersion: 5, config: makeConfig(['D:/Games']), hiddenGames: {} });
    const ctx = makeContext(vfs, () => db, (next) => { db = next; });

    const first = await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    expect(first[0].engine).toBeNull();
    expect(first[0].engineExePath).toBeUndefined();
    expect('engineExePath' in db.games.UnkGame).toBe(false);
    expect(inspectSpy).toHaveBeenCalledTimes(2);

    inspectSpy.mockClear();
    const second = await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    expect(second[0].engine).toBeNull();
    expect(inspectSpy).toHaveBeenCalledTimes(0);
  });

  it('re-inspects cached Others and null records with stale engineRulesVersion once', async () => {
    const vfs = createVirtualFs({
      'D:/Games/OthersGame/start.exe': { isDir: false, content: 'wrapper', mtimeMs: 1000 },
      'D:/Games/OthersGame/sub/RPG_RT.EXE': { isDir: false, content: 'rm2k3', mtimeMs: 1000 },
      'D:/Games/NullGame/start.exe': { isDir: false, content: 'wrapper', mtimeMs: 1000 },
      'D:/Games/NullGame/sub/RPG_RT.EXE': { isDir: false, content: 'rm2k3', mtimeMs: 1000 },
    });
    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async (exePath) =>
      exePath.replace(/\\/g, '/').endsWith('/start.exe')
        ? ({ family: 'unknown', variant: 'custom' } as never)
        : ({ family: 'rpg-maker', variant: '2000-2003' } as never)
    );
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({
      schemaVersion: 5,
      config: makeConfig(['D:/Games']),
      games: {
        OthersGame: {
          folderPath: 'D:/Games/OthersGame',
          exePath: 'D:/Games/OthersGame/start.exe',
          engine: 'Others',
          engineRulesVersion: 2,
          name: 'OthersGame',
        },
        NullGame: {
          folderPath: 'D:/Games/NullGame',
          exePath: 'D:/Games/NullGame/start.exe',
          engine: null,
          engineRulesVersion: 2,
          name: 'NullGame',
        },
      },
      hiddenGames: {},
    });

    const ctx = makeContext(vfs, () => db, (next) => { db = next; });
    const games = await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    const byKey = new Map(games.map((g) => [g.gameKey, g]));
    expect(byKey.get('OthersGame')?.engine).toBe('RPG Maker 2000/2003');
    expect(byKey.get('OthersGame')?.engineExePath?.replace(/\\/g, '/')).toBe('D:/Games/OthersGame/sub/RPG_RT.EXE');
    expect(byKey.get('NullGame')?.engine).toBe('RPG Maker 2000/2003');
    expect(byKey.get('NullGame')?.engineExePath?.replace(/\\/g, '/')).toBe('D:/Games/NullGame/sub/RPG_RT.EXE');
    expect(inspectSpy).toHaveBeenCalledTimes(4);

    inspectSpy.mockClear();
    await loadGamesForConfig(ctx, makeConfig(['D:/Games']), 'win32');
    expect(inspectSpy).toHaveBeenCalledTimes(0);
  });

  it('invalidates cache and clears engineExePath when nested binary is deleted even if engine was classified', async () => {
    const vfs = createVirtualFs({
      'D:/Games/WrappedGone/start.exe': { isDir: false, content: 'wrapper', mtimeMs: 1000 },
    });
    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({ family: 'unknown', variant: 'custom' } as never);
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({
      schemaVersion: 5,
      config: makeConfig(['D:/Games']),
      games: {
        WrappedGone: {
          folderPath: 'D:/Games/WrappedGone',
          exePath: 'D:/Games/WrappedGone/start.exe',
          engineExePath: 'D:/Games/WrappedGone/sub/RPG_RT.EXE',
          engine: 'RPG Maker 2000/2003',
          engineRulesVersion: YumeEngine.ENGINE_RULES_VERSION,
          name: 'WrappedGone',
        },
      },
      hiddenGames: {},
    });

    const games = await loadGamesForConfig(makeContext(vfs, () => db, (next) => { db = next; }), makeConfig(['D:/Games']), 'win32');
    expect(inspectSpy).toHaveBeenCalledTimes(1);
    expect(games[0].engine).toBeNull();
    expect(games[0].engineExePath).toBeUndefined();
    expect('engineExePath' in db.games.WrappedGone).toBe(false);
  });

  it('normalizeGameRecord strips empty, whitespace-only, null, and non-string engineExePath values', () => {
    expect(
      normalizeGameRecord('k', {
        folderPath: '/a',
        exePath: '/a/x.exe',
        engineExePath: '  /a/sub/y.exe  ',
      }).engineExePath
    ).toBe('/a/sub/y.exe');
    expect('engineExePath' in normalizeGameRecord('k', { folderPath: '/a', exePath: '/a/x.exe', engineExePath: '' })).toBe(false);
    expect('engineExePath' in normalizeGameRecord('k', { folderPath: '/a', exePath: '/a/x.exe', engineExePath: '   ' })).toBe(false);
    expect('engineExePath' in normalizeGameRecord('k', { folderPath: '/a', exePath: '/a/x.exe', engineExePath: null as unknown as string })).toBe(false);
    expect('engineExePath' in normalizeGameRecord('k', { folderPath: '/a', exePath: '/a/x.exe', engineExePath: 123 as unknown as string })).toBe(false);
  });

  it('persistPhase manual-override branch syncs and deletes engineExePath and engineRulesVersion from latest', async () => {
    const vfs = createVirtualFs({
      'D:/Games/ManualGame/start.exe': { isDir: false, content: 'wrapper', mtimeMs: 1000 },
      'D:/Games/ManualGame/manual.exe': { isDir: false, content: 'manual', mtimeMs: 1000 },
      'D:/Games/ManualGame/sub/RPG_RT.EXE': { isDir: false, content: 'rm2k3', mtimeMs: 1000 },
    });
    vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async (exePath) =>
      exePath.replace(/\\/g, '/').endsWith('/start.exe')
        ? ({ family: 'unknown', variant: 'custom' } as never)
        : ({ family: 'rpg-maker', variant: '2000-2003' } as never)
    );
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({
      schemaVersion: 5,
      config: makeConfig(['D:/Games']),
      games: {
        ManualGame: {
          folderPath: 'D:/Games/ManualGame',
          exePath: 'D:/Games/ManualGame/manual.exe',
          manual: true,
          engine: null,
          platform: 'windows',
          name: 'ManualGame',
        },
      },
      hiddenGames: {},
    });

    const games = await loadGamesForConfig(makeContext(vfs, () => db, (next) => { db = next; }), makeConfig(['D:/Games']), 'win32');
    expect(games[0].manual).toBe(true);
    expect(games[0].exePath.replace(/\\/g, '/')).toBe('D:/Games/ManualGame/manual.exe');
    expect('engineExePath' in db.games.ManualGame).toBe(false);
    expect('engineRulesVersion' in db.games.ManualGame).toBe(false);
  });

  it('infers macos fallback platform when candidate.platform is omitted on darwin or .app path', async () => {
    const vfs = createVirtualFs({
      '/Games/MacGame/Game.app/Contents/MacOS/Game': { isDir: false, content: 'macho', mtimeMs: 1000 },
    });
    vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValue({
      tag: 'Others',
      family: 'native',
      variant: 'standard',
      arch: 'arm64',
      runtime: 'native',
      saveStrategy: 'unknown',
      detectedBy: 'mock',
    });
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({ sizeBytes: 100, mtimeMs: 1000, fileCount: 1 });

    let db = makeDb({ schemaVersion: 5, config: makeConfig(['/Games']) });
    const games = await loadGamesForConfig(
      {
        fs: vfs.fs,
        targetPlatform: 'darwin',
        loadDB: async () => db,
        saveDB: async (next) => {
          db = next;
        },
        categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
      },
      makeConfig(['/Games']),
      'darwin'
    );
    expect(games[0].platform).toBe('macos');
  });
});
