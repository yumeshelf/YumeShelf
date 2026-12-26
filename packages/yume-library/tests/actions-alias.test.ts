import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createLibraryStore,
  setFolderAlias,
  type LibraryConfigManagerContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
import { createRecordingLogger, type RecordingLogger } from './helpers/recording-logger.js';

describe('LibraryState Actions - setFolderAlias', () => {
  let mockDb: LibraryDatabase;
  let logger: RecordingLogger;
  let loadDBMock: ReturnType<typeof vi.fn<() => Promise<LibraryDatabase>>>;
  let saveDBMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let persistDbDirectlyMock: ReturnType<typeof vi.fn<(db: LibraryDatabase) => Promise<void>>>;
  let isDegradedMock: ReturnType<typeof vi.fn<() => boolean>>;
  let mockContext: LibraryConfigManagerContext;

  beforeEach(() => {
    mockDb = {
      schemaVersion: 1,
      config: {
        libraryPaths: ['/games'],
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
    delete (Object.prototype as { favorite?: unknown }).favorite;
  });

  describe('Alias Persistence & Canonical Indexing', () => {
    it('persists alias in config.folderAliases under canonical path key', async () => {
      const result = await setFolderAlias(mockContext, '/games/rpg', 'My RPG', 'linux');

      expect(result.ok).toBe(true);
      expect(result.config?.folderAliases?.['/games/rpg']).toBe('My RPG');
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBe('My RPG');
      expect(persistDbDirectlyMock).toHaveBeenCalled();
    });

    it('falls back to saveDB if persistDbDirectly is not defined', async () => {
      const ctxWithoutDirect: LibraryConfigManagerContext = {
        logger,
        isDegraded: isDegradedMock,
        loadDB: loadDBMock,
        saveDB: saveDBMock,
      };
      const result = await setFolderAlias(ctxWithoutDirect, '/games/rpg', 'My RPG', 'linux');

      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBe('My RPG');
      expect(saveDBMock).toHaveBeenCalled();
    });
  });

  describe('Input Validation & Prototype Defense', () => {
    it('rejects empty, whitespace, null, undefined, and non-string folderPath', async () => {
      expect(await setFolderAlias(mockContext, '', 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, '   ', 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, null as unknown as string, 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, undefined as unknown as string, 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, 123 as unknown as string, 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });

      expect(logger.warnCalls).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message:
            '[SECURITY][SET_FOLDER_ALIAS] Blocked invalid folder path containing illegal characters or unsafe key:',
          context: expect.any(Object),
        })
      );
    });

    it('rejects folderPath containing null bytes or newline control characters', async () => {
      expect(await setFolderAlias(mockContext, '/games/test\0game', 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, '/games/test\ngame', 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
      expect(await setFolderAlias(mockContext, '/games/test\rgame', 'Alias')).toEqual({
        ok: false,
        error: 'invalid-folder-path',
      });
    });

    it('rejects prototype pollution keys across raw and normalized forms', async () => {
      const unsafeKeys = [
        '__proto__',
        'constructor',
        'prototype',
        './__proto__',
        'foo/../constructor',
        '__PROTO__',
        'prototype/',
      ];

      for (const key of unsafeKeys) {
        const res = await setFolderAlias(mockContext, key, 'Malicious');
        expect(res).toEqual({ ok: false, error: 'invalid-folder-path' });
      }

      expect((Object.prototype as { Malicious?: unknown }).Malicious).toBeUndefined();
    });
  });

  describe('Degraded Database State Guards', () => {
    it('aborts at entry if database is in degraded state before loadDB', async () => {
      isDegradedMock.mockReturnValue(true);

      const result = await setFolderAlias(mockContext, '/games/rpg', 'Alias');
      expect(result).toEqual({ ok: false, error: 'degraded-database' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][SET_FOLDER_ALIAS] Operation aborted: database is in DEGRADED state',
        context: { folderPath: '/games/rpg', alias: 'Alias' },
      });
      expect(loadDBMock).not.toHaveBeenCalled();
    });

    it('aborts post-loadDB if database entered degraded state', async () => {
      let loadDbCalled = false;
      loadDBMock.mockImplementation(async () => {
        loadDbCalled = true;
        return mockDb;
      });
      isDegradedMock.mockImplementation(() => loadDbCalled);

      const result = await setFolderAlias(mockContext, '/games/rpg', 'Alias');
      expect(result).toEqual({ ok: false, error: 'degraded-database' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][SET_FOLDER_ALIAS] Operation aborted: database is in DEGRADED state',
        context: { folderPath: '/games/rpg', alias: 'Alias' },
      });
      expect(saveDBMock).not.toHaveBeenCalled();
    });
  });

  describe('Boundary Validation & Durable Tombstones', () => {
    it('rejects newly introduced folder paths outside configured library paths', async () => {
      const result = await setFolderAlias(mockContext, '/outside/secret', 'Secret Game', 'linux');
      expect(result).toEqual({ ok: false, error: 'outside-library' });
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[SECURITY][SET_FOLDER_ALIAS] Blocked unauthorized folder path outside library roots:',
        context: { folderPath: '/outside/secret' },
      });
      expect(mockDb.config.folderAliases?.['/outside/secret']).toBeUndefined();
    });

    it('permits updating or clearing pre-existing alias tombstones outside library paths', async () => {
      mockDb.config.folderAliases = {
        '/old-drive/orphaned-folder': 'Old Tombstone',
      };

      const resUpdate = await setFolderAlias(
        mockContext,
        '/old-drive/orphaned-folder',
        'Updated Tombstone',
        'linux'
      );
      expect(resUpdate.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/old-drive/orphaned-folder']).toBe('Updated Tombstone');

      const resClear = await setFolderAlias(mockContext, '/old-drive/orphaned-folder', '', 'linux');
      expect(resClear.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/old-drive/orphaned-folder']).toBeUndefined();
    });
  });

  describe('Alias Sanitization & Deletion on Empty String', () => {
    it('strips non-printable and newline control characters, and trims whitespace', async () => {
      const dirtyAlias = '  \tGame\r\nTitle\x00With\x1fTabs   ';
      const result = await setFolderAlias(mockContext, '/games/rpg', dirtyAlias, 'linux');

      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBe('GameTitleWithTabs');
    });

    it('bounds alias to maximum 255 characters', async () => {
      const longAlias = 'A'.repeat(300);
      const result = await setFolderAlias(mockContext, '/games/rpg', longAlias, 'linux');

      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBe('A'.repeat(255));
      expect(mockDb.config.folderAliases?.['/games/rpg']?.length).toBe(255);
    });

    it('deletes alias key when alias is empty string or only whitespace', async () => {
      mockDb.config.folderAliases = {
        '/games/rpg': 'Pre-existing',
      };

      const result = await setFolderAlias(mockContext, '/games/rpg', '   ', 'linux');
      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBeUndefined();
    });

    it('coerces non-string alias to empty string and prunes key', async () => {
      mockDb.config.folderAliases = {
        '/games/rpg': 'Pre-existing',
      };

      const result = await setFolderAlias(
        mockContext,
        '/games/rpg',
        null as unknown as string,
        'linux'
      );
      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/rpg']).toBeUndefined();
    });
  });

  describe('Snapshot-and-Rollback Contract', () => {
    it('restores in-memory folderAliases on persistence failure and logs error', async () => {
      mockDb.config.folderAliases = {
        '/games/existing': 'Existing',
      };

      const diskError = new Error('Disk I/O failure');
      saveDBMock.mockRejectedValueOnce(diskError);
      persistDbDirectlyMock.mockRejectedValueOnce(diskError);

      const result = await setFolderAlias(mockContext, '/games/new', 'New Game', 'linux');

      expect(result).toEqual({ ok: false, error: 'Disk I/O failure' });
      expect(logger.errorCalls).toContainEqual({
        level: 'error',
        message: '[LIBRARY_STATE][SET_FOLDER_ALIAS] Failed to persist folder alias:',
        context: {
          folderPath: '/games/new',
          alias: 'New Game',
          error: diskError,
        },
      });
      expect(mockDb.config.folderAliases).toEqual({
        '/games/existing': 'Existing',
      });
    });
  });

  describe('createLibraryStore Facade Integration', () => {
    it('forwards setFolderAlias through libraryStore facade and serializedQueue', async () => {
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'linux',
        loadDB: vi.fn(async () => mockDb),
        saveDB: vi.fn(async (db: LibraryDatabase) => {
          mockDb = db;
        }),
      });

      const result = await store.setFolderAlias('/games/facade-game', 'Facade Title');
      expect(result.ok).toBe(true);
      expect(mockDb.config.folderAliases?.['/games/facade-game']).toBe('Facade Title');
    });
  });
});
