/// <reference types="node" />
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  CURRENT_SCHEMA_VERSION,
  buildLogicalGameId,
  normalizeLibraryConfigShape
} from '@yumeshelf/library';
import { createLibraryState } from './index';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';

describe('createLibraryState facade integration tests (temp pending Ticket 03.2)', () => {
  let logInfoSpy: any;
  let logErrorSpy: any;
  let logWarnSpy: any;
  let tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-migration-facade-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    logInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    logErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    logInfoSpy.mockRestore();
    logErrorSpy.mockRestore();
    logWarnSpy.mockRestore();

    for (const dir of tempDirs) {
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
    tempDirs = [];
  });

  it('isDegraded() returns false when neither dbFilePath nor loadDB is configured', () => {
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: ''
    });

    expect(state.isDegraded()).toBe(false);
  });

  it('isDegraded() reports degraded state when loadDB is provided', async () => {
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      loadDB: async () => {
        throw new Error('Load failed');
      }
    });

    expect(state.isDegraded()).toBe(false);
    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
  });

  it('persistDbDirectly and saveDB throw and log structured warning when database is in degraded state', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'library_db.json');
    await fs.writeFile(dbPath, '');

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);

    await expect(state.saveDB({ test: true })).rejects.toThrow('Database is in degraded state');
    expect(logWarnSpy).toHaveBeenCalledWith(
      '[LIBRARY_STATE] Persistence aborted: database is in DEGRADED state.',
      expect.objectContaining({ dbFilePath: sanitizeUserPaths(dbPath) })
    );
  });

  it('fresh install ENOENT returns canonical schemaVersion 5 without running migrations across stat and readJsonWithRetry', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'non_existent_db.json');

    const migrationSpy = vi.fn().mockImplementation(async (db: any) => db);

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath,
      migrations: { 1: migrationSpy }
    });

    const db = await state.loadDB();
    expect(db.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(db.games).toEqual({});
    expect(db.archivedGames).toEqual({});
    expect(db.committedSessionIds).toEqual([]);
    expect(db.config).toEqual(normalizeLibraryConfigShape({}, process.platform as any));
    expect(state.isDegraded()).toBe(false);
    expect(migrationSpy).not.toHaveBeenCalled();

    await fs.writeFile(dbPath, '');
    const loadedTruncated = await state.loadDB();
    expect(loadedTruncated).toEqual({});
    expect(state.isDegraded()).toBe(true);
  });

  it('trips circuit breaker on 0-byte file and logs structured error', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'empty_db.json');
    await fs.writeFile(dbPath, '');

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    const res = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(res).toEqual({});
    expect(logErrorSpy).toHaveBeenCalledWith(
      '[LIBRARY_STATE] Storage load failed, entering degraded state:',
      expect.objectContaining({ dbFilePath: sanitizeUserPaths(dbPath), reason: 'zero-byte-file' })
    );
  });

  it('trips circuit breaker on invalid non-plain object root database structure', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'array_db.json');
    await fs.writeFile(dbPath, JSON.stringify([1, 2, 3]));

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    const res = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(res).toEqual({});
    expect(logErrorSpy).toHaveBeenCalledWith(
      '[LIBRARY_STATE] Storage load failed, entering degraded state:',
      expect.objectContaining({
        dbFilePath: sanitizeUserPaths(dbPath),
        reason: 'invalid-shape',
        errorChain: expect.any(Array)
      })
    );
  });

  it('trips circuit breaker on unsupported future schemaVersion > CURRENT_SCHEMA_VERSION', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'future_db.json');
    const futurePayload = {
      schemaVersion: 999,
      config: { libraryPaths: [] },
      games: {}
    };
    await fs.writeFile(dbPath, JSON.stringify(futurePayload));

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    const res = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(res.schemaVersion).toBe(999);
    expect(logErrorSpy).toHaveBeenCalledWith(
      '[STORAGE_MIGRATIONS] Database schema version is newer than supported version, entering degraded state:',
      expect.objectContaining({
        dbFilePath: sanitizeUserPaths(dbPath),
        databaseVersion: 999,
        maxSupportedVersion: CURRENT_SCHEMA_VERSION
      })
    );
  });

  it('preserves prior healthy cachedDb snapshot on degraded transitions', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'healthy_db.json');
    const healthyDb = {
      schemaVersion: 1,
      config: { libraryPaths: [], folderAliases: {} },
      games: { gameA: { name: 'Healthy Game', folderPath: '/a', exePath: '/a/game.exe' } }
    };
    await fs.writeFile(dbPath, JSON.stringify(healthyDb));

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    const initial = await state.loadDB();
    expect(state.isDegraded()).toBe(false);
    expect(initial.games.gameA.name).toBe('Healthy Game');

    await fs.unlink(`${dbPath}.bak`);
    await fs.writeFile(dbPath, '{ invalid json');

    const degradedRes = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(degradedRes.games.gameA.name).toBe('Healthy Game');

    await fs.writeFile(dbPath, '');
    const zeroByteRes = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(zeroByteRes.games.gameA.name).toBe('Healthy Game');
  });

  it('recovers (DEGRADED -> HEALTHY) when restored canonical schemaVersion database is loaded', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'recovery_db.json');
    await fs.writeFile(dbPath, '');

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);

    const canonicalDb = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      config: { libraryPaths: [], folderAliases: {} },
      games: { restored: { name: 'Restored' } },
      archivedGames: {},
      committedSessionIds: []
    };
    await fs.writeFile(dbPath, JSON.stringify(canonicalDb));

    const recovered = await state.loadDB();
    expect(state.isDegraded()).toBe(false);
    expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect((recovered.games as any).restored.name).toBe('Restored');

    await state.saveDB({ ...canonicalDb, updated: true });
    expect(state.isDegraded()).toBe(false);
    const onDisk = JSON.parse(await fs.readFile(dbPath, 'utf8'));
    expect(onDisk.updated).toBe(true);
  });

  it('recovers (DEGRADED -> HEALTHY) when restored unversioned legacy database is loaded with instance migration', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'legacy_recovery_db.json');
    const legacyDb = {
      config: { libraryPaths: [] },
      games: { oldGame: { name: 'Old Game' } }
    };
    await fs.writeFile(dbPath, JSON.stringify(legacyDb));

    let shouldFail = true;
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath,
      migrations: {
        1: async (db: any) => {
          if (shouldFail) {
            throw new Error('Initial migration failure');
          }
          return {
            ...db,
            schemaVersion: 1,
            games: { ...db.games, migrated: true }
          };
        }
      }
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);

    shouldFail = false;

    const recovered = await state.loadDB();
    expect(state.isDegraded()).toBe(false);
    expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect((recovered.games as any).migrated).toBe(true);

    const fileOnDisk = JSON.parse(await fs.readFile(dbPath, 'utf8'));
    expect(fileOnDisk.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);

    await state.saveDB({ ...recovered, savedAgain: true });
    const finalDisk = JSON.parse(await fs.readFile(dbPath, 'utf8'));
    expect(finalDisk.savedAgain).toBe(true);
  });

  it('joins in-flight migration under concurrent loadDB invocations and executes migration only once', async () => {
    let migrationCount = 0;
    let storedDb: any = { schemaVersion: 0, games: {} };
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      loadDB: async () => JSON.parse(JSON.stringify(storedDb)),
      saveDB: async (nextDb: any) => {
        storedDb = JSON.parse(JSON.stringify(nextDb));
      },
      migrations: {
        1: async (db: any) => {
          migrationCount++;
          await new Promise((resolve) => setTimeout(resolve, 30));
          return { ...db, schemaVersion: 1, migrated: true };
        }
      }
    });

    const results = await Promise.all([
      state.loadDB(),
      state.loadDB(),
      state.loadDB(),
      state.loadDB(),
      state.loadDB()
    ]);

    expect(migrationCount).toBe(1);
    for (const res of results) {
      expect(res.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect((res as any).migrated).toBe(true);
    }
    expect(state.isDegraded()).toBe(false);
  });

  it('evaluates double-checked locking: aborts secondary migration if preceding task failed or completed', async () => {
    let migrationCalls = 0;
    const storedDb: any = { schemaVersion: 0 };
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      loadDB: async () => JSON.parse(JSON.stringify(storedDb)),
      saveDB: async () => {},
      migrations: {
        1: async () => {
          migrationCalls++;
          throw new Error('Migration task failed');
        }
      }
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(migrationCalls).toBe(1);
  });

  it('snapshots category state before migration and executes category rollback if migration fails', async () => {
    let currentCategories = { tree: ['Cat1'], assignments: { game1: ['Cat1'] } };
    let savedCategorySnapshot: any = null;

    const mockCategoryState = {
      async loadCategoryState() {
        return JSON.parse(JSON.stringify(currentCategories));
      },
      async saveCategoryState(snapshot: any) {
        savedCategorySnapshot = JSON.parse(JSON.stringify(snapshot));
        currentCategories = JSON.parse(JSON.stringify(snapshot));
      }
    };

    const state = createLibraryState({
      categoryState: mockCategoryState,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      loadDB: async () => ({ schemaVersion: 0 }),
      saveDB: async () => {},
      migrations: {
        1: async () => {
          currentCategories.tree.push('CorruptedCat');
          throw new Error('Migration failed unexpectedly');
        }
      }
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(savedCategorySnapshot).toEqual({ tree: ['Cat1'], assignments: { game1: ['Cat1'] } });
    expect(currentCategories.tree).toEqual(['Cat1']);
  });

  it('handles secondary category rollback failure gracefully without unhandled rejection', async () => {
    const mockCategoryState = {
      async loadCategoryState() {
        return { tree: ['Cat1'] };
      },
      async saveCategoryState() {
        throw new Error('Rollback persistence failed');
      }
    };

    const state = createLibraryState({
      categoryState: mockCategoryState,
      defaultGamesDir: '/games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      loadDB: async () => ({ schemaVersion: 0 }),
      saveDB: async () => {},
      migrations: {
        1: async () => {
          throw new Error('Migration failure');
        }
      }
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(logErrorSpy).toHaveBeenCalledWith(
      '[STORAGE_MIGRATIONS] Secondary category rollback failed:',
      expect.objectContaining({
        dbFilePath: '',
        rollbackErrorChain: expect.any(Array),
        originalErrorChain: expect.any(Array)
      })
    );
  });

  it('re-throws category state failure during bootstrap migration to trip degraded circuit-breaker in loadDB()', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'category_fail_db.json');
    const legacyDb = {
      schemaVersion: 0,
      config: { libraryPaths: [dir] },
      games: {
        old_game: {
          folderPath: path.join(dir, 'GameA'),
          exePath: path.join(dir, 'GameA', 'game.exe')
        }
      }
    };
    await fs.writeFile(dbPath, JSON.stringify(legacyDb));

    const failingCategoryState = {
      isDegraded: () => false,
      loadCategoryState: async () => {
        throw new Error('Category store corrupted');
      }
    };

    const state = createLibraryState({
      categoryState: failingCategoryState,
      defaultGamesDir: dir,
      dialog: null,
      fs,
      fsSync,
      dbFilePath: dbPath
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(logErrorSpy).toHaveBeenCalledWith(
      '[STORAGE_MIGRATIONS] Migration runner failed, entering degraded state:',
      expect.objectContaining({
        dbFilePath: sanitizeUserPaths(dbPath),
        initialVersion: 0,
        targetVersion: CURRENT_SCHEMA_VERSION,
        errorChain: expect.any(Array)
      })
    );
  });

  it('setGameEs3Password resolves by logicalId, clears on null, serializes concurrent mutations, and rolls back without leaking secret on saveDB failure', async () => {
    let storedDb: any = {
      schemaVersion: 2,
      config: { libraryPaths: ['D:/Games'], folderAliases: {} },
      games: {
        UnityGame: {
          folderPath: 'D:/Games/UnityGame',
          exePath: 'D:/Games/UnityGame/Game.exe',
          name: 'UnityGame',
          gameKey: 'UnityGame',
          relativePath: 'UnityGame',
        },
      },
    };

    let failNextSave = false;
    const homeDir = process.env.USERPROFILE || process.env.HOME || 'C:\\Users\\testuser';
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'D:/Games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      targetPlatform: 'win32',
      loadDB: async () => JSON.parse(JSON.stringify(storedDb)),
      saveDB: async (nextDb: any) => {
        if (failNextSave) {
          throw new Error(`EACCES writing ${path.join(homeDir, 'library.json')}`);
        }
        storedDb = JSON.parse(JSON.stringify(nextDb));
      },
    });

    const logicalId = buildLogicalGameId(storedDb.games.UnityGame);

    const setRes = await state.setGameEs3Password(logicalId, '  my-es3-key  ');
    expect(setRes).toEqual({ ok: true, hasEs3Password: true });
    expect(await state.getGameEs3Password(logicalId)).toBe('my-es3-key');
    expect(storedDb.games.UnityGame.es3Password).toBe('my-es3-key');

    await Promise.all([
      state.setGameEs3Password('UnityGame', 'first-key'),
      state.setGameEs3Password('UnityGame', 'second-key'),
    ]);
    expect(await state.getGameEs3Password('UnityGame')).toBe('second-key');

    failNextSave = true;
    await expect(state.setGameEs3Password('UnityGame', 'super-secret-es3-key')).rejects.toThrow();
    failNextSave = false;

    expect(storedDb.games.UnityGame.es3Password).toBe('second-key');
    const errorPayloads = logErrorSpy.mock.calls.map((c: any[]) => JSON.stringify(c));
    expect(errorPayloads.some((p: string) => p.includes('super-secret-es3-key'))).toBe(false);
    expect(errorPayloads.some((p: string) => p.includes(homeDir))).toBe(false);

    const clearRes = await state.setGameEs3Password('UnityGame', null);
    expect(clearRes).toEqual({ ok: true, hasEs3Password: false });
    expect(await state.getGameEs3Password('UnityGame')).toBeNull();
    expect('es3Password' in storedDb.games.UnityGame).toBe(false);
  });

  it('options.loadDB ENOENT returns cold-start v5 on first load and enters degraded mode if ENOENT occurs after prior load', async () => {
    let mode: 'enoent' | 'loaded' = 'enoent';
    const loadedDb = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      config: { libraryPaths: ['D:/Games'], folderAliases: {} },
      games: { g1: { folderPath: 'D:/Games/G1', exePath: 'D:/Games/G1/Game.exe', name: 'G1' } },
      archivedGames: {},
      committedSessionIds: []
    };

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'D:/Games',
      dialog: null,
      fs: null,
      fsSync: null,
      dbFilePath: '',
      targetPlatform: 'win32',
      loadDB: async () => {
        if (mode === 'enoent') {
          const err: any = new Error('ENOENT: no such file');
          err.code = 'ENOENT';
          throw err;
        }
        return JSON.parse(JSON.stringify(loadedDb));
      }
    });

    const cold = await state.loadDB();
    expect(cold.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(cold.games).toEqual({});
    expect(cold.archivedGames).toEqual({});
    expect(cold.committedSessionIds).toEqual([]);
    expect(state.isDegraded()).toBe(false);

    mode = 'loaded';
    const healthy = await state.loadDB();
    expect(healthy.games.g1.name).toBe('G1');
    expect(state.isDegraded()).toBe(false);

    mode = 'enoent';
    const degraded = await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    expect(degraded.games.g1.name).toBe('G1');
  });
});
