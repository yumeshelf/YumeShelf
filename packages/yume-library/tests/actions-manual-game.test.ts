import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AppBundleInspector, YumeEngine, type GameEngineProfile } from '@yumeshelf/engine';
import {
  addManualGameCore,
  buildLogicalGameId,
  createLibraryStore,
  type ILibraryFileSystem,
  type LibraryActionContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
import { createRecordingLogger, type RecordingLogger } from './helpers/recording-logger.js';

function createVirtualFs(
  files: Record<string, { isDir?: boolean; content?: string; mtimeMs?: number; birthtimeMs?: number }>
) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedMap = new Map<
    string,
    { isDir?: boolean; content?: string; mtimeMs?: number; birthtimeMs?: number }
  >();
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

  const getEntry = (p: string) => {
    const np = norm(p);
    if (normalizedMap.has(np)) return normalizedMap.get(np)!;
    if (exists(np)) return { isDir: true, mtimeMs: 1000, birthtimeMs: 1000 };
    return null;
  };

  const stat = vi.fn(async (p: string) => {
    const entry = getEntry(p);
    if (!entry) {
      const err = Object.assign(new Error(`ENOENT: no such file or directory, stat '${p}'`), {
        code: 'ENOENT',
      });
      throw err;
    }
    return {
      isFile: () => !entry.isDir,
      isDirectory: () => Boolean(entry.isDir),
      mtimeMs: entry.mtimeMs || 1000,
      birthtimeMs: entry.birthtimeMs || 1000,
      size: entry.content ? entry.content.length : 0,
    };
  });

  const readdir = vi.fn(async (dir: string) => {
    const ndir = norm(dir);
    const entries = new Set<string>();
    for (const k of normalizedMap.keys()) {
      if (k.startsWith(`${ndir}/`)) {
        const rest = k.slice(ndir.length + 1);
        const seg = rest.split('/')[0];
        if (seg) entries.add(seg);
      }
    }
    return Array.from(entries);
  });

  const readFile = vi.fn(async (p: string) => {
    const entry = getEntry(p);
    if (!entry || entry.isDir) {
      const err = Object.assign(new Error(`ENOENT: cannot read '${p}'`), { code: 'ENOENT' });
      throw err;
    }
    return entry.content || '';
  });

  const fs: ILibraryFileSystem = {
    writeFile: vi.fn(async () => {}),
    stat,
    readdir,
    readFile: readFile as ILibraryFileSystem['readFile'],
  };

  return { fs, stat, normalizedMap };
}

describe('LibraryState Actions - addManualGameCore', () => {
  let mockDb: LibraryDatabase;
  let logger: RecordingLogger;
  let loadDBMock: ReturnType<typeof vi.fn<() => Promise<LibraryDatabase>>>;
  let saveDBMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let persistDbDirectlyMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let isDegradedMock: ReturnType<typeof vi.fn<() => boolean>>;
  let categoryIsDegradedMock: ReturnType<typeof vi.fn<() => boolean>>;
  let loadCategoryStateMock: ReturnType<typeof vi.fn<() => Promise<{ version: number; tree: []; assignments: Record<string, string[]> }>>>;
  let mockContext: LibraryActionContext;
  let vfs: ReturnType<typeof createVirtualFs>;

  beforeEach(() => {
    mockDb = {
      schemaVersion: 1,
      config: {
        libraryPaths: ['/games', 'C:/Games'],
        libraryPath: '/games',
        maxDepth: 5,
        autoLaunch: false,
        minimizeToTray: false,
        folderAliases: {},
      },
      games: {},
      archivedGames: {},
      committedSessionIds: [],
    };

    vfs = createVirtualFs({
      '/games/RPGGame/Game.exe': { isDir: false, content: 'fake-exe' },
      '/games/RPGGame': { isDir: true },
      'C:/Games/Nested/Game.exe': { isDir: false, content: 'fake-exe' },
      'C:/Games/Nested': { isDir: true },
    });

    logger = createRecordingLogger();
    loadDBMock = vi.fn(async () => mockDb);
    saveDBMock = vi.fn(async (db: LibraryDatabase) => {
      mockDb = db;
    });
    persistDbDirectlyMock = vi.fn(async (db: LibraryDatabase) => {
      mockDb = db;
    });
    isDegradedMock = vi.fn(() => false);
    categoryIsDegradedMock = vi.fn(() => false);
    loadCategoryStateMock = vi.fn(async () => ({ version: 1, tree: [], assignments: {} }));

    mockContext = {
      fs: vfs.fs,
      logger,
      isDegraded: isDegradedMock,
      loadDB: loadDBMock,
      saveDB: saveDBMock,
      persistDbDirectly: persistDbDirectlyMock,
      queue: async (fn) => fn(),
      categoryState: {
        isDegraded: categoryIsDegradedMock,
        loadCategoryState: loadCategoryStateMock,
        saveCategoryState: vi.fn(async () => {}),
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Input Validation & Degraded Database Guards', () => {
    it('rejects invalid targetPath (empty, whitespace, non-string, control characters)', async () => {
      expect(await addManualGameCore(mockContext, '')).toEqual({
        ok: false,
        error: 'target-not-found',
      });
      expect(await addManualGameCore(mockContext, '   ')).toEqual({
        ok: false,
        error: 'target-not-found',
      });
      expect(await addManualGameCore(mockContext, null as unknown as string)).toEqual({
        ok: false,
        error: 'target-not-found',
      });
      expect(await addManualGameCore(mockContext, '/games/test\0/game.exe')).toEqual({
        ok: false,
        error: 'target-not-found',
      });
      expect(await addManualGameCore(mockContext, '/games/test\n/game.exe')).toEqual({
        ok: false,
        error: 'target-not-found',
      });

      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message:
            '[SECURITY][MANUAL_ADD] Invalid target path: expected non-empty string without illegal characters',
        })
      );
    });

    it('aborts with degraded-database when database is in degraded state at entry', async () => {
      isDegradedMock.mockReturnValue(true);
      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'degraded-database' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
        context: { targetPath: '/games/RPGGame/Game.exe' },
      });
    });

    it('aborts with degraded-database when database enters degraded state post-loadDB', async () => {
      let calledOnce = false;
      isDegradedMock.mockImplementation(() => {
        if (calledOnce) return true;
        calledOnce = true;
        return false;
      });

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'degraded-database' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][MANUAL_ADD] Operation aborted: database is in DEGRADED state',
        context: { targetPath: '/games/RPGGame/Game.exe' },
      });
    });
  });

  describe('Boundary Containment & Enclosing Folder Security', () => {
    it('rejects targetPath outside library roots without calling fs.stat', async () => {
      const res = await addManualGameCore(mockContext, '/outside/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'outside-library' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[SECURITY][MANUAL_ADD] Blocked executable path outside library roots:',
        context: { targetPath: '/outside/RPGGame/Game.exe' },
      });
      expect(vfs.stat).not.toHaveBeenCalled();
    });

    it('rejects when candidateRoots is empty without calling fs.stat', async () => {
      mockDb.config.libraryPaths = [];
      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'outside-library' });
      expect(vfs.stat).not.toHaveBeenCalled();
    });

    it('validates enclosingFolderPath and rejects control characters or prototype pollution without calling fs.stat', async () => {
      expect(
        await addManualGameCore(mockContext, '/games/RPGGame/Game.exe', {
          enclosingFolderPath: '/games/RPGGame\0',
        })
      ).toEqual({ ok: false, error: 'outside-enclosing-folder' });
      expect(
        await addManualGameCore(mockContext, '/games/RPGGame/Game.exe', {
          enclosingFolderPath: '__proto__',
        })
      ).toEqual({ ok: false, error: 'outside-enclosing-folder' });
      expect(
        await addManualGameCore(mockContext, '/games/RPGGame/Game.exe', {
          enclosingFolderPath: '',
        })
      ).toEqual({ ok: false, error: 'outside-enclosing-folder' });

      expect(vfs.stat).not.toHaveBeenCalled();
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message:
            '[SECURITY][MANUAL_ADD] Blocked invalid enclosing folder path containing illegal characters, unsafe key, or outside enclosing folder:',
        })
      );
    });

    it('rejects targetPath not subsumed by enclosingFolderPath without calling fs.stat', async () => {
      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe', {
        enclosingFolderPath: '/games/AnotherGame',
      });
      expect(res).toEqual({ ok: false, error: 'outside-enclosing-folder' });
      expect(vfs.stat).not.toHaveBeenCalled();
    });
  });

  describe('Disk Existence & File/Directory Type Verification', () => {
    it('rejects target path not found on disk (ENOENT)', async () => {
      const res = await addManualGameCore(mockContext, '/games/RPGGame/NonExistent.exe');
      expect(res).toEqual({ ok: false, error: 'target-not-found' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[SECURITY][MANUAL_ADD] Target path not found on disk:',
        context: { targetPath: '/games/RPGGame/NonExistent.exe' },
      });
    });

    it('rejects outer .app bundle if target is not a directory', async () => {
      vfs.normalizedMap.set('/games/FakeApp.app', { isDir: false, content: 'binary' });
      const res = await addManualGameCore(mockContext, '/games/FakeApp.app', {
        targetPlatform: 'darwin',
      });
      expect(res).toEqual({ ok: false, error: 'target-not-found' });
    });

    it('rejects non-bundle target if target is not a regular file', async () => {
      const res = await addManualGameCore(mockContext, '/games/RPGGame');
      expect(res).toEqual({ ok: false, error: 'target-not-found' });
    });
  });

  describe('Wrapper Directory Unwrapping & Root-Level Guard', () => {
    it('unwraps wrapper subdirectories to parent game folder', async () => {
      vfs.normalizedMap.set('/games/WrappedGame/bin/win64/Game.exe', {
        isDir: false,
        content: 'exe',
      });
      vfs.normalizedMap.set('/games/WrappedGame/bin/win64', { isDir: true });
      vfs.normalizedMap.set('/games/WrappedGame/bin', { isDir: true });
      vfs.normalizedMap.set('/games/WrappedGame', { isDir: true });

      const res = await addManualGameCore(mockContext, '/games/WrappedGame/bin/win64/Game.exe', {
        targetPlatform: 'linux',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.folderPath).toBe('/games/WrappedGame');
      expect(res.game?.gameKey).toBe('WrappedGame');
    });

    it('stops wrapper unwrapping if parent is candidate library root', async () => {
      vfs.normalizedMap.set('/games/bin/Game.exe', { isDir: false, content: 'exe' });
      vfs.normalizedMap.set('/games/bin', { isDir: true });

      const res = await addManualGameCore(mockContext, '/games/bin/Game.exe', {
        targetPlatform: 'linux',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.folderPath).toBe('/games/bin');
      expect(res.game?.gameKey).toBe('bin');
    });

    it('rejects root-level executable located directly in candidate library root', async () => {
      vfs.normalizedMap.set('/games/Game.exe', { isDir: false, content: 'exe' });

      const res = await addManualGameCore(mockContext, '/games/Game.exe', {
        targetPlatform: 'linux',
      });
      expect(res).toEqual({ ok: false, error: 'root-level-executable' });
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: '[SECURITY][MANUAL_ADD] Blocked root-level executable without dedicated game folder:',
        })
      );
    });

    it('rejects folder path yielding unsafe prototype pollution gameKey', async () => {
      vfs.normalizedMap.set('/games/__proto__/Game.exe', { isDir: false, content: 'exe' });
      vfs.normalizedMap.set('/games/__proto__', { isDir: true });

      const res = await addManualGameCore(mockContext, '/games/__proto__/Game.exe', {
        targetPlatform: 'linux',
      });
      expect(res).toEqual({ ok: false, error: 'invalid-game-key' });
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: '[SECURITY][MANUAL_ADD] Blocked unsafe game key:',
        })
      );
    });
  });

  describe('macOS .app Bundle Resolution', () => {
    beforeEach(() => {
      mockDb.config.libraryPaths = ['/Applications', '/Games'];
    });

    it('outer .app directory: resolves executable via AppBundleInspector', async () => {
      vfs.normalizedMap.set('/Games/SuperGame.app', { isDir: true });
      vfs.normalizedMap.set('/Games/SuperGame.app/Contents/MacOS/SuperGame', {
        isDir: false,
        content: 'macho',
      });

      vi.spyOn(AppBundleInspector, 'fromPath').mockResolvedValueOnce({
        bundlePath: '/Games/SuperGame.app',
        executablePath: '/Games/SuperGame.app/Contents/MacOS/SuperGame',
        executableName: 'SuperGame',
        bundleIdentifier: 'com.example.supergame',
        bundleName: 'Super Game',
        displayName: 'Super Game',
      });

      const res = await addManualGameCore(mockContext, '/Games/SuperGame.app', {
        targetPlatform: 'darwin',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.exePath).toBe('/Games/SuperGame.app/Contents/MacOS/SuperGame');
      expect(res.game?.folderPath).toBe('/Games/SuperGame.app');
      expect(res.game?.platform).toBe('macos');
    });

    it('outer .app directory: falls back to Contents/MacOS/<bundleName> if AppBundleInspector fails', async () => {
      vfs.normalizedMap.set('/Games/Fallback.app', { isDir: true });
      vfs.normalizedMap.set('/Games/Fallback.app/Contents/MacOS/Fallback', {
        isDir: false,
        content: 'macho',
      });

      vi.spyOn(AppBundleInspector, 'fromPath').mockRejectedValueOnce(new Error('Inspection failed'));

      const res = await addManualGameCore(mockContext, '/Games/Fallback.app', {
        targetPlatform: 'darwin',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.exePath).toBe('/Games/Fallback.app/Contents/MacOS/Fallback');
      expect(res.game?.folderPath).toBe('/Games/Fallback.app');
      expect(res.game?.platform).toBe('macos');
    });

    it('outer .app directory: rejects with unresolvable-executable if both inspector and fallback fail', async () => {
      vfs.normalizedMap.set('/Games/MissingBin.app', { isDir: true });

      vi.spyOn(AppBundleInspector, 'fromPath').mockResolvedValueOnce(
        null as unknown as Awaited<ReturnType<typeof AppBundleInspector.fromPath>>
      );

      const res = await addManualGameCore(mockContext, '/Games/MissingBin.app', {
        targetPlatform: 'darwin',
      });
      expect(res).toEqual({ ok: false, error: 'unresolvable-executable' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message:
          '[SECURITY][MANUAL_ADD] Failed to resolve regular executable binary for macOS app bundle on disk:',
        context: { folderPath: '/Games/MissingBin.app' },
      });
    });

    it('inner executable target: preserves user-selected executable without clobbering', async () => {
      vfs.normalizedMap.set('/Games/Complex.app', { isDir: true });
      vfs.normalizedMap.set('/Games/Complex.app/Contents/MacOS/CustomLauncher', {
        isDir: false,
        content: 'macho',
      });

      const inspectorSpy = vi.spyOn(AppBundleInspector, 'fromPath');
      vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValueOnce(
        null as unknown as GameEngineProfile
      );

      const res = await addManualGameCore(
        mockContext,
        '/Games/Complex.app/Contents/MacOS/CustomLauncher',
        { targetPlatform: 'darwin' }
      );
      expect(res.ok).toBe(true);
      expect(res.game?.exePath).toBe('/Games/Complex.app/Contents/MacOS/CustomLauncher');
      expect(res.game?.folderPath).toBe('/Games/Complex.app');
      expect(res.game?.platform).toBe('macos');
      expect(inspectorSpy).not.toHaveBeenCalled();
    });

    it('inner executable target: rejects if executable escapes resolved bundle root', async () => {
      vfs.normalizedMap.set('/Games/Escaping.app', { isDir: true });
      vfs.normalizedMap.set('/Games/Outside.bin', { isDir: false, content: 'macho' });

      const res = await addManualGameCore(
        mockContext,
        '/Games/Escaping.app/Contents/MacOS/../../../../Outside.bin',
        { targetPlatform: 'darwin' }
      );
      expect(res.ok).toBe(false);
    });
  });

  describe('Binary Inspection & Engine Classification', () => {
    it('threads adapted fs into YumeEngine.inspectExecutable and populates engine profile', async () => {
      vi.spyOn(YumeEngine, 'inspectExecutable').mockResolvedValueOnce({
        family: 'rpg-maker',
        variant: 'mz',
        title: 'Inspected Title',
      } as GameEngineProfile & { title: string });

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(YumeEngine.inspectExecutable).toHaveBeenCalled();
      expect(res.game?.name).toBe('Inspected Title');
      expect(res.game?.engine).toBe('RPG Maker MZ');
    });

    it('falls back gracefully to folder name if YumeEngine.inspectExecutable throws', async () => {
      vi.spyOn(YumeEngine, 'inspectExecutable').mockRejectedValueOnce(new Error('Corrupt binary'));

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.name).toBe('RPGGame');
      expect(res.game?.engine).toBeNull();
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: '[ADD_MANUAL_GAME] Executable inspection failed, falling back to default profile:',
          context: expect.objectContaining({
            targetPath: '/games/RPGGame/Game.exe',
            error: expect.any(Error),
          }),
        })
      );
    });
  });

  describe('Platform Derivation Assignment', () => {
    it('assigns windows platform for .exe on linux targetPlatform', async () => {
      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe', {
        targetPlatform: 'linux',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.platform).toBe('windows');
    });

    it('assigns macos platform for .app bundle targets', async () => {
      vfs.normalizedMap.set('/games/TestMac.app', { isDir: true });
      vfs.normalizedMap.set('/games/TestMac.app/Contents/MacOS/TestMac', {
        isDir: false,
        content: 'bin',
      });

      const res = await addManualGameCore(mockContext, '/games/TestMac.app', {
        targetPlatform: 'darwin',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.platform).toBe('macos');
    });

    it('assigns targetPlatform category for non-exe, non-bundle targets', async () => {
      vfs.normalizedMap.set('/games/LinuxGame/start.sh', { isDir: false, content: 'sh' });
      vfs.normalizedMap.set('/games/LinuxGame', { isDir: true });

      const res = await addManualGameCore(mockContext, '/games/LinuxGame/start.sh', {
        targetPlatform: 'linux',
      });
      expect(res.ok).toBe(true);
      expect(res.game?.platform).toBe('linux');
    });
  });

  describe('Persistence, Metadata Overlay, Snapshot Rollback & Concurrency', () => {
    it('tags game with manual: true and persists via context.persistDbDirectly', async () => {
      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.manual).toBe(true);
      expect(persistDbDirectlyMock).toHaveBeenCalled();
      expect(mockDb.games.RPGGame).toBeDefined();
      expect(mockDb.games.RPGGame.manual).toBe(true);
    });

    it('preserves user metadata properties on re-add under canonical gameKey', async () => {
      mockDb.games.RPGGame = {
        gameKey: 'RPGGame',
        folderPath: '/games/RPGGame',
        exePath: '/games/RPGGame/OldGame.exe',
        favorite: true,
        playtime: 12345,
        lastPlayed: 99999,
        dateAdded: 100000,
        engine: 'Custom Engine',
        saveFolderOverride: '/saves/custom',
        customName: true,
        name: 'User Curated Name',
        sizeBytes: 54321,
        sizeMtime: 67890,
      };

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      const persisted = mockDb.games.RPGGame;
      expect(persisted.favorite).toBe(true);
      expect(persisted.playtime).toBe(12345);
      expect(persisted.lastPlayed).toBe(99999);
      expect(persisted.dateAdded).toBe(100000);
      expect(persisted.saveFolderOverride).toBe('/saves/custom');
      expect(persisted.customName).toBe(true);
      expect(persisted.name).toBe('User Curated Name');
      expect(persisted.sizeBytes).toBe(54321);
      expect(persisted.sizeMtime).toBe(67890);
      expect(persisted.manual).toBe(true);
    });

    it('enforces COW rollback: leaves pre-existing snapshot intact if persistence fails', async () => {
      const originalRecord = {
        gameKey: 'RPGGame',
        folderPath: '/games/RPGGame',
        exePath: '/games/RPGGame/Old.exe',
        name: 'Original Title',
      };
      mockDb.games.RPGGame = { ...originalRecord };

      const diskErr = new Error('Disk write error');
      persistDbDirectlyMock.mockRejectedValueOnce(diskErr);

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'Disk write error' });
      expect(mockDb.games.RPGGame).toEqual(originalRecord);
      expect(logger.errorCalls).toContainEqual({
        level: 'error',
        message: '[LIBRARY_STATE][MANUAL_ADD] Failed to persist manual game:',
        context: { targetPath: '/games/RPGGame/Game.exe', error: diskErr },
      });
    });

    it('enforces COW rollback: omits newly created key if persistence fails', async () => {
      persistDbDirectlyMock.mockRejectedValueOnce(new Error('Disk write error'));

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'Disk write error' });
      expect(mockDb.games.RPGGame).toBeUndefined();
    });

    it('aborts persistence with outside-library if owning library root was removed concurrently', async () => {
      let loadCount = 0;
      loadDBMock.mockImplementation(async () => {
        loadCount++;
        if (loadCount > 1) {
          return {
            schemaVersion: 1,
            config: {
              libraryPaths: ['/different/root'],
              libraryPath: '/different/root',
              maxDepth: 5,
              autoLaunch: false,
              minimizeToTray: false,
            },
            games: {},
            archivedGames: {},
            committedSessionIds: [],
          };
        }
        return mockDb;
      });

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'outside-library' });
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message:
            '[SECURITY][MANUAL_ADD] Owning library path removed during binary inspection, aborting persistence:',
        })
      );
    });

    it('aborts persistence with root-level-executable if owning root changed under lock to match folderPath', async () => {
      let loadCount = 0;
      loadDBMock.mockImplementation(async () => {
        loadCount++;
        if (loadCount > 1) {
          return {
            schemaVersion: 1,
            config: {
              libraryPaths: ['/games/RPGGame'],
              libraryPath: '/games/RPGGame',
              maxDepth: 5,
              autoLaunch: false,
              minimizeToTray: false,
            },
            games: {},
            archivedGames: {},
            committedSessionIds: [],
          };
        }
        return mockDb;
      });

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res).toEqual({ ok: false, error: 'root-level-executable' });
      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: '[SECURITY][MANUAL_ADD] Blocked root-level executable without dedicated game folder:',
        })
      );
    });
  });

  describe('Category Retention & Degraded Safety', () => {
    it('retains existing category assignments in returned LogicalGame', async () => {
      const expectedId = buildLogicalGameId({
        folderName: 'RPGGame',
        folderPath: '/games/RPGGame',
        exePath: '/games/RPGGame/Game.exe',
        gameKey: 'RPGGame',
        relativePath: 'RPGGame',
      });

      loadCategoryStateMock.mockImplementation(async () => ({
        version: 1,
        tree: [],
        assignments: {
          [expectedId]: ['cat-rpg', 'cat-favorites'],
        },
      }));

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.categoryIds).toEqual(['cat-rpg', 'cat-favorites']);
    });

    it('defaults to empty categories without failing when categoryState is degraded', async () => {
      categoryIsDegradedMock.mockReturnValue(true);

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.categoryIds).toEqual([]);
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message:
          '[LIBRARY_STATE][MANUAL_ADD] Category state is in DEGRADED state, defaulting to empty categories:',
        context: { gameKey: 'RPGGame' },
      });
    });

    it('defaults to empty categories without failing when loadCategoryState rejects', async () => {
      const catErr = new Error('Cat load err');
      loadCategoryStateMock.mockRejectedValueOnce(catErr);

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.categoryIds).toEqual([]);
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message:
          '[LIBRARY_STATE][MANUAL_ADD] Failed to load category state, defaulting to empty categories:',
        context: { gameKey: 'RPGGame', error: catErr },
      });
    });
  });

  describe('Multi-Instance Duplicate Grouping', () => {
    it('preserves multi-instance duplicate counts and sibling instances in returned LogicalGame', async () => {
      mockDb.games.Nested = {
        gameKey: 'Nested',
        folderName: 'RPGGame',
        folderPath: 'C:/Games/Nested',
        exePath: 'C:/Games/Nested/Game.exe',
        name: 'RPGGame',
      };

      const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.duplicateCount).toBe(2);
      expect(res.game?.instances.length).toBe(2);
    });
  });

  describe('createLibraryStore Facade Binding', () => {
    it('binds addManualGameCore on createLibraryStore and forwards targetPlatform', async () => {
      const store = createLibraryStore({
        categoryState: mockContext.categoryState,
        defaultGamesDir: '/games',
        fs: vfs.fs,
        dbFilePath: '',
        targetPlatform: 'linux',
        loadDB: vi.fn(async () => mockDb),
        saveDB: vi.fn(async (db: LibraryDatabase) => {
          mockDb = db;
        }),
      });

      const res = await store.addManualGameCore('/games/RPGGame/Game.exe');
      expect(res.ok).toBe(true);
      expect(res.game?.gameKey).toBe('RPGGame');
    });
  });

  it('clears prior engineExePath unconditionally and resets engine/engineRulesVersion when inspectExecutable fails or returns null', async () => {
    mockDb.games.RPGGame = {
      folderPath: '/games/RPGGame',
      exePath: '/games/RPGGame/start.exe',
      engineExePath: '/games/RPGGame/ochiba/RPG_RT.EXE',
      engine: 'RPG Maker 2000/2003',
      engineRulesVersion: YumeEngine.ENGINE_RULES_VERSION,
      name: 'RPGGame',
      manual: false,
    };
    const inspectSpy = vi
      .spyOn(YumeEngine, 'inspectExecutable')
      .mockRejectedValueOnce(new Error('pe parse failed'));

    const res = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
    expect(res.ok).toBe(true);
    expect('engineExePath' in mockDb.games.RPGGame).toBe(false);
    expect('engineRulesVersion' in mockDb.games.RPGGame).toBe(false);
    expect(mockDb.games.RPGGame.engine).toBeNull();
    expect(mockDb.games.RPGGame.manual).toBe(true);

    inspectSpy.mockResolvedValueOnce(null as unknown as GameEngineProfile);
    mockDb.games.RPGGame = {
      ...mockDb.games.RPGGame,
      engineExePath: '/games/RPGGame/ochiba/RPG_RT.EXE',
      engine: 'RPG Maker 2000/2003',
      engineRulesVersion: YumeEngine.ENGINE_RULES_VERSION,
    };

    const res2 = await addManualGameCore(mockContext, '/games/RPGGame/Game.exe');
    expect(res2.ok).toBe(true);
    expect('engineExePath' in mockDb.games.RPGGame).toBe(false);
    expect('engineRulesVersion' in mockDb.games.RPGGame).toBe(false);
    expect(mockDb.games.RPGGame.engine).toBeNull();

    inspectSpy.mockRestore();
  });
});
