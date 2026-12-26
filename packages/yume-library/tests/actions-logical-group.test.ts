import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  addPlaytime,
  buildLogicalGameId,
  buildLogicalGames,
  createLibraryStore,
  normalizeGameRecord,
  renameGame,
  setSaveFolderOverride,
  toggleFavorite,
  type LibraryActionContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
import { createRecordingLogger, type RecordingLogger } from './helpers/recording-logger.js';

describe('LibraryState Actions - Logical Group Parity, Degraded Guards & Rollback', () => {
  let mockDb: LibraryDatabase;
  let logger: RecordingLogger;
  let loadDBMock: ReturnType<typeof vi.fn<() => Promise<LibraryDatabase>>>;
  let saveDBMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let persistDbDirectlyMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let isDegradedMock: ReturnType<typeof vi.fn<() => boolean>>;
  let mockContext: LibraryActionContext;

  beforeEach(() => {
    mockDb = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      config: {
        libraryPaths: ['/lib1', '/lib2'],
        libraryPath: '/lib1',
        maxDepth: 5,
        autoLaunch: false,
        minimizeToTray: false,
      },
      games: {
        'inst-a': {
          gameKey: 'inst-a',
          name: 'Original Title',
          customName: false,
          folderPath: '/lib1/RJ123456_Game',
          folderName: 'RJ123456_Game',
          exePath: '/lib1/RJ123456_Game/Game.exe',
          lastPlayed: 1000,
          playtime: 5000,
        },
        'inst-b': {
          gameKey: 'inst-b',
          name: 'Original Title',
          customName: false,
          folderPath: '/lib2/RJ123456_Game_v2',
          folderName: 'RJ123456_Game_v2',
          exePath: '/lib2/RJ123456_Game_v2/Game.exe',
          lastPlayed: 500,
          playtime: 1000,
        },
      },
      archivedGames: {},
      committedSessionIds: [],
    };

    logger = createRecordingLogger();
    loadDBMock = vi.fn(async () => mockDb);
    saveDBMock = vi.fn(async (db: LibraryDatabase) => {
      mockDb = db;
    });
    persistDbDirectlyMock = vi.fn(async (db: LibraryDatabase) => {
      mockDb = db;
    });
    isDegradedMock = vi.fn(() => false);

    mockContext = {
      logger,
      isDegraded: isDegradedMock,
      loadDB: loadDBMock,
      saveDB: saveDBMock,
      persistDbDirectly: persistDbDirectlyMock,
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (Object.prototype as { name?: unknown }).name;
    delete (Object.prototype as { customName?: unknown }).customName;
    delete (Object.prototype as { saveFolderOverride?: unknown }).saveFolderOverride;
    delete (Object.prototype as { playtime?: unknown }).playtime;
  });

  describe('Multi-instance logical group propagation', () => {
    it('renameGame updates all instances in logical group so launching sibling preserves custom name', async () => {
      const ok = await renameGame(mockContext, 'inst-a', 'Custom Title');
      expect(ok).toBe(true);
      expect(mockDb.games['inst-a'].name).toBe('Custom Title');
      expect(mockDb.games['inst-a'].customName).toBe(true);
      expect(mockDb.games['inst-b'].name).toBe('Custom Title');
      expect(mockDb.games['inst-b'].customName).toBe(true);

      mockDb.games['inst-b'].lastPlayed = 2000;
      const normalized = Object.entries(mockDb.games).map(([k, r]) => normalizeGameRecord(k, r));
      const logical = buildLogicalGames(normalized);
      expect(logical).toHaveLength(1);
      expect(logical[0].gameKey).toBe('inst-b');
      expect(logical[0].name).toBe('Custom Title');
      expect(logical[0].customName).toBe(true);
    });
  });

  describe('Degraded state guards', () => {
    it('rejects all mutators pre-loadDB when isDegraded() is true', async () => {
      isDegradedMock.mockReturnValue(true);

      await expect(renameGame(mockContext, 'inst-a', 'X')).rejects.toThrow(
        'Database is in degraded state'
      );
      await expect(toggleFavorite(mockContext, 'inst-a')).rejects.toThrow(
        'Database is in degraded state'
      );
      await expect(setSaveFolderOverride(mockContext, 'inst-a', '/saves')).rejects.toThrow(
        'Database is in degraded state'
      );
      await expect(addPlaytime(mockContext, 'inst-a', 1000)).rejects.toThrow(
        'Database is in degraded state'
      );

      expect(loadDBMock).not.toHaveBeenCalled();
      expect(logger.warnCalls).toHaveLength(4);
    });

    it('rejects all mutators post-loadDB when loadDB triggers degraded state', async () => {
      let loaded = false;
      loadDBMock.mockImplementation(async () => {
        loaded = true;
        return mockDb;
      });
      isDegradedMock.mockImplementation(() => loaded);

      await expect(renameGame(mockContext, 'inst-a', 'X')).rejects.toThrow(
        'Database is in degraded state'
      );
      loaded = false;
      await expect(toggleFavorite(mockContext, 'inst-a')).rejects.toThrow(
        'Database is in degraded state'
      );
      loaded = false;
      await expect(setSaveFolderOverride(mockContext, 'inst-a', '/saves')).rejects.toThrow(
        'Database is in degraded state'
      );
      loaded = false;
      await expect(addPlaytime(mockContext, 'inst-a', 1000)).rejects.toThrow(
        'Database is in degraded state'
      );

      expect(persistDbDirectlyMock).not.toHaveBeenCalled();
    });
  });

  describe('Prototype & missing key contracts', () => {
    it('blocks prototype, empty, and missing keys with exact return contracts', async () => {
      for (const badKey of ['__proto__', 'constructor', 'prototype', '', '   ', 'missing-key']) {
        expect(await renameGame(mockContext, badKey, 'X')).toBe(false);
        await expect(toggleFavorite(mockContext, badKey)).rejects.toThrow('Game not found');
        expect(await setSaveFolderOverride(mockContext, badKey, '/saves')).toBeNull();
        expect(await addPlaytime(mockContext, badKey, 1000)).toBeUndefined();
      }

      expect((Object.prototype as { name?: unknown }).name).toBeUndefined();
      expect(
        (Object.prototype as { saveFolderOverride?: unknown }).saveFolderOverride
      ).toBeUndefined();
      expect((Object.prototype as { playtime?: unknown }).playtime).toBeUndefined();
      expect(persistDbDirectlyMock).not.toHaveBeenCalled();
    });
  });

  describe('addPlaytime numeric sanitization', () => {
    it('sanitizes Infinity, NaN, and negative durationMs so playtime remains finite and unchanged', async () => {
      await addPlaytime(mockContext, 'inst-a', Infinity);
      expect(mockDb.games['inst-a'].playtime).toBe(5000);

      await addPlaytime(mockContext, 'inst-a', Number.NaN);
      expect(mockDb.games['inst-a'].playtime).toBe(5000);

      await addPlaytime(mockContext, 'inst-a', -2500);
      expect(mockDb.games['inst-a'].playtime).toBe(5000);

      mockDb.games['inst-a'].playtime = Number.NaN;
      await addPlaytime(mockContext, 'inst-a', 250);
      expect(mockDb.games['inst-a'].playtime).toBe(250);
    });
  });

  describe('Persistence failure rollback & raw structured logging', () => {
    it('leaves renameGame siblings untouched on persistence failure and logs raw error', async () => {
      const diskErr = new Error('Disk full');
      persistDbDirectlyMock.mockRejectedValueOnce(diskErr);
      await expect(renameGame(mockContext, 'inst-a', 'Failed Rename')).rejects.toThrow('Disk full');

      expect(mockDb.games['inst-a'].name).toBe('Original Title');
      expect(mockDb.games['inst-a'].customName).toBe(false);
      expect(mockDb.games['inst-b'].name).toBe('Original Title');
      expect(mockDb.games['inst-b'].customName).toBe(false);
      expect(logger.errorCalls).toContainEqual({
        level: 'error',
        message: '[LIBRARY_STATE][RENAME_GAME] Failed to persist mutation:',
        context: {
          gameKey: 'inst-a',
          error: diskErr,
        },
      });
    });

    it('leaves setSaveFolderOverride and addPlaytime untouched on persistence failure and logs raw folderPath/error', async () => {
      const diskErr = new Error('Disk full');
      persistDbDirectlyMock.mockRejectedValueOnce(diskErr);
      await expect(
        setSaveFolderOverride(mockContext, 'inst-a', 'C:\\Users\\Alice\\Saves')
      ).rejects.toThrow('Disk full');
      expect(
        Object.prototype.hasOwnProperty.call(mockDb.games['inst-a'], 'saveFolderOverride')
      ).toBe(false);
      expect(logger.errorCalls).toContainEqual({
        level: 'error',
        message: '[LIBRARY_STATE][SET_SAVE_FOLDER_OVERRIDE] Failed to persist mutation:',
        context: {
          gameKey: 'inst-a',
          folderPath: 'C:\\Users\\Alice\\Saves',
          error: diskErr,
        },
      });

      const diskErr2 = new Error('Disk full');
      persistDbDirectlyMock.mockRejectedValueOnce(diskErr2);
      await expect(addPlaytime(mockContext, 'inst-a', 1200)).rejects.toThrow('Disk full');
      expect(mockDb.games['inst-a'].playtime).toBe(5000);
      expect(logger.errorCalls).toContainEqual({
        level: 'error',
        message: '[LIBRARY_STATE][ADD_PLAYTIME] Failed to persist mutation:',
        context: {
          gameKey: 'inst-a',
          error: diskErr2,
        },
      });
    });
  });

  describe('createLibraryStore serializedQueue integration', () => {
    it('serializes toggleFavorite through serializedQueue with concurrent mutations', async () => {
      let activeWrites = 0;
      let maxConcurrentWrites = 0;
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/lib1',
        fs: null,
        dbFilePath: '',
        loadDB: vi.fn(async () => mockDb),
        saveDB: vi.fn(async (db: LibraryDatabase) => {
          activeWrites++;
          maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
          await new Promise((r) => setTimeout(r, 10));
          mockDb = db;
          activeWrites--;
        }),
      });

      await Promise.all([
        store.toggleFavorite('inst-a', true),
        store.renameGame('inst-a', 'Queued Name'),
      ]);

      expect(maxConcurrentWrites).toBe(1);
      expect(mockDb.games['inst-a'].favorite).toBe(true);
      expect(mockDb.games['inst-b'].favorite).toBe(true);
      expect(mockDb.games['inst-a'].name).toBe('Queued Name');
      expect(mockDb.games['inst-b'].name).toBe('Queued Name');
    });

    it('setGameEs3Password resolves by logicalId, clears on null, serializes concurrent mutations, and scrubs secrets on saveDB failure', async () => {
      const storeLogger = createRecordingLogger();
      let storedDb: LibraryDatabase = {
        schemaVersion: 2,
        config: {
          libraryPaths: ['D:/Games'],
          libraryPath: 'D:/Games',
          maxDepth: 5,
          autoLaunch: false,
          minimizeToTray: false,
          folderAliases: {},
        },
        games: {
          UnityGame: {
            folderPath: 'D:/Games/UnityGame',
            exePath: 'D:/Games/UnityGame/Game.exe',
            name: 'UnityGame',
            gameKey: 'UnityGame',
            relativePath: 'UnityGame',
          },
        },
        archivedGames: {},
        committedSessionIds: [],
      };

      let failNextSave = false;
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        logger: storeLogger,
        loadDB: async () => JSON.parse(JSON.stringify(storedDb)) as LibraryDatabase,
        saveDB: async (nextDb: LibraryDatabase) => {
          if (failNextSave) {
            throw new Error('EACCES writing library.json with super-secret-es3-key');
          }
          storedDb = JSON.parse(JSON.stringify(nextDb)) as LibraryDatabase;
        },
      });

      const logicalId = buildLogicalGameId(storedDb.games.UnityGame);

      const setRes = await store.setGameEs3Password(logicalId, '  my-es3-key  ');
      expect(setRes).toEqual({ ok: true, hasEs3Password: true });
      expect(await store.getGameEs3Password(logicalId)).toBe('my-es3-key');
      expect(storedDb.games.UnityGame.es3Password).toBe('my-es3-key');

      await Promise.all([
        store.setGameEs3Password('UnityGame', 'first-key'),
        store.setGameEs3Password('UnityGame', 'second-key'),
      ]);
      expect(await store.getGameEs3Password('UnityGame')).toBe('second-key');

      failNextSave = true;
      await expect(
        store.setGameEs3Password('UnityGame', 'super-secret-es3-key')
      ).rejects.toThrow();
      failNextSave = false;

      expect(storedDb.games.UnityGame.es3Password).toBe('second-key');
      const errorPayloads = storeLogger.errorCalls.map((c) => JSON.stringify(c));
      expect(errorPayloads.length).toBeGreaterThan(0);
      expect(errorPayloads.some((p) => p.includes('super-secret-es3-key'))).toBe(false);

      const clearRes = await store.setGameEs3Password('UnityGame', null);
      expect(clearRes).toEqual({ ok: true, hasEs3Password: false });
      expect(await store.getGameEs3Password('UnityGame')).toBeNull();
      expect('es3Password' in storedDb.games.UnityGame).toBe(false);
    });
  });
});
