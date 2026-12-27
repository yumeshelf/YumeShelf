import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CURRENT_SCHEMA_VERSION,
  LibraryError,
  MAX_COMMITTED_SESSION_IDS,
  buildLogicalGameId,
  canonicalizeStoredGames,
  createLibraryStore,
  mergeStoredGameRecords,
  normalizeGameRecord,
  normalizeLibraryConfigShape,
  runStorageMigrations,
  type CategoryState,
  type CategoryStatePort,
  type ILibraryFileSystem,
  type LibraryDatabase,
  type MigrationContext,
  type StoredGameRecord,
} from '@yumeshelf/library';
import { createNodeLibraryFileSystem } from '@yumeshelf/library/node';
import { createRecordingLogger } from './helpers/recording-logger.js';

function createDeepFrozen<T>(value: T): Readonly<T> {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return value as Readonly<T>;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) createDeepFrozen(item);
  } else {
    for (const key of Object.keys(value)) {
      createDeepFrozen((value as Record<string, unknown>)[key]);
    }
  }
  return value as Readonly<T>;
}

describe('Storage Schema Versioning & Migration Runner', () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-migration-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const dir of tempDirs) {
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
    tempDirs.length = 0;
  });

  describe('schema version constant & instance-scoped migrations', () => {
    it('declares CURRENT_SCHEMA_VERSION as 5', () => {
      expect(CURRENT_SCHEMA_VERSION).toBe(5);
    });

    it('isolates custom context.migrations per invocation without leaking to concurrent or subsequent runs', async () => {
      const customCtx: MigrationContext = {
        migrations: {
          1: async (db) => ({ ...db, customMarker: 'isolated-run' }),
          2: async (db) => db,
          3: async (db) => db,
          4: async (db) => db,
          5: async (db) => db,
        },
      };

      const [customResult, baselineResult] = await Promise.all([
        runStorageMigrations({ schemaVersion: 0 }, customCtx, 'win32'),
        runStorageMigrations(
          { schemaVersion: 0, config: { libraryPaths: [] } },
          { categoryState: null },
          'win32',
          1
        ),
      ]);

      expect(customResult.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect((customResult as unknown as Record<string, unknown>).customMarker).toBe('isolated-run');

      expect(baselineResult.schemaVersion).toBe(1);
      expect((baselineResult as unknown as Record<string, unknown>).customMarker).toBeUndefined();

      // Subsequent run without custom migrations still uses untouched baseline
      await expect(
        runStorageMigrations({ schemaVersion: 5 }, {}, 'win32', 6)
      ).rejects.toThrow('Missing migration step for schema version 6');
    });

    it('rejects malformed schemaVersion values (negative, float, string, NaN) with LibraryError', async () => {
      for (const badVersion of [-1, 1.5, '2', Number.NaN, Number.POSITIVE_INFINITY]) {
        const logger = createRecordingLogger();
        await expect(
          runStorageMigrations({ schemaVersion: badVersion }, { logger }, 'win32')
        ).rejects.toSatisfy(
          (err: unknown) => err instanceof LibraryError && err.code === 'INVALID_STATE'
        );
        expect(
          logger.errorCalls.some(
            (entry) => entry.message === '[STORAGE_MIGRATIONS] Invalid schemaVersion in database envelope:'
          )
        ).toBe(true);
      }
    });
  });

  describe('runStorageMigrations sequential runner', () => {
    it('upgrades unversioned database (undefined or schemaVersion 0) to CURRENT_SCHEMA_VERSION with custom migration', async () => {
      const logger = createRecordingLogger();
      const ctx: MigrationContext = {
        logger,
        migrations: {
          1: async (db) => ({
            ...db,
            games: { gameA: { name: 'Game A', folderPath: '/a', exePath: '/a/game.exe' } },
          }),
        },
      };

      const res1 = await runStorageMigrations({ config: { libraryPaths: [] } }, ctx, 'win32');
      expect(res1.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(res1.games.gameA.name).toBe('Game A');

      const res2 = await runStorageMigrations(
        { schemaVersion: 0, config: { libraryPaths: [] } },
        ctx,
        'win32'
      );
      expect(res2.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(res2.games.gameA.name).toBe('Game A');

      expect(
        logger.infoCalls.some(
          (e) =>
            e.message === '[STORAGE_MIGRATIONS] Starting storage migrations:' &&
            e.context?.initialVersion === 0 &&
            e.context?.targetVersion === CURRENT_SCHEMA_VERSION
        )
      ).toBe(true);
      expect(
        logger.infoCalls.some(
          (e) =>
            e.message === '[STORAGE_MIGRATIONS] Applied migration step:' &&
            e.context?.fromVersion === 0 &&
            e.context?.toVersion === 1
        )
      ).toBe(true);
    });

    it('executes sequential multi-step migrations linearly', async () => {
      const executionOrder: number[] = [];
      const ctx: MigrationContext = {
        migrations: {
          1: async (db) => {
            executionOrder.push(1);
            return { ...db, step1: true };
          },
          2: async (db) => {
            executionOrder.push(2);
            return { ...db, step2: true };
          },
        },
      };

      const result = await runStorageMigrations({ schemaVersion: 0 }, ctx, 'win32', 2);

      expect(executionOrder).toEqual([1, 2]);
      expect(result.schemaVersion).toBe(2);
      expect((result as unknown as Record<string, unknown>).step1).toBe(true);
      expect((result as unknown as Record<string, unknown>).step2).toBe(true);
    });

    it('throws structured error if intermediate migration step is missing', async () => {
      const logger = createRecordingLogger();
      const ctx: MigrationContext = {
        logger,
        migrations: {
          1: async (db) => ({ ...db, step1: true }),
        },
      };

      await expect(
        runStorageMigrations({ schemaVersion: 0 }, ctx, 'win32', 6)
      ).rejects.toThrow('Missing migration step for schema version 6');

      expect(
        logger.errorCalls.some(
          (e) =>
            e.message === '[STORAGE_MIGRATIONS] Missing migration function for schema version:' &&
            e.context?.currentVersion === 5 &&
            e.context?.nextVersion === 6 &&
            e.context?.targetVersion === 6
        )
      ).toBe(true);
    });

    it('throws when a step override removes migration 1', async () => {
      const logger = createRecordingLogger();
      const ctx: MigrationContext = {
        logger,
        migrations: {
          1: undefined as unknown as NonNullable<MigrationContext['migrations']>[number],
        },
      };

      await expect(
        runStorageMigrations({ schemaVersion: 0 }, ctx, 'win32')
      ).rejects.toThrow('Missing migration step for schema version 1');

      expect(
        logger.errorCalls.some(
          (e) =>
            e.message === '[STORAGE_MIGRATIONS] Missing migration function for schema version:' &&
            e.context?.currentVersion === 0 &&
            e.context?.nextVersion === 1 &&
            e.context?.targetVersion === CURRENT_SCHEMA_VERSION
        )
      ).toBe(true);
    });

    it('throws structured error and logs when migration returns non-plain object (array, null, primitive)', async () => {
      for (const badReturn of [[], null, 'corrupted']) {
        const logger = createRecordingLogger();
        const ctx: MigrationContext = {
          logger,
          migrations: {
            1: async () => badReturn as unknown as Record<string, unknown>,
          },
        };
        await expect(
          runStorageMigrations({ schemaVersion: 0 }, ctx, 'win32')
        ).rejects.toThrow('Migration step returned invalid database structure: expected plain object');
        expect(
          logger.errorCalls.some(
            (e) =>
              e.message ===
                '[STORAGE_MIGRATIONS] Migration step returned invalid non-plain object database structure:' &&
              e.context?.currentVersion === 0 &&
              e.context?.nextVersion === 1
          )
        ).toBe(true);
      }
    });

    it('skips migrations when schemaVersion >= targetVersion (crash idempotency)', async () => {
      const migrationSpy = vi.fn(async (db: Record<string, unknown>) => db);
      const dbAlreadyV1 = { schemaVersion: 1, games: {} };
      const res = await runStorageMigrations(
        dbAlreadyV1,
        { migrations: { 1: migrationSpy } },
        'win32',
        1
      );

      expect(migrationSpy).not.toHaveBeenCalled();
      expect(res).toBe(dbAlreadyV1);
    });
  });

  describe('canonicalizeStoredGames', () => {
    it('re-keys stored games under subsumed paths to canonical keys and removes legacy keys', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          old_game_a: {
            folderPath: 'C:/Games/RPG/GameA',
            exePath: 'C:/Games/RPG/GameA/game.exe',
            name: 'Game A',
            relativePath: 'old_game_a',
          },
          old_game_b: {
            folderPath: 'C:/Games/Action/GameB',
            exePath: 'C:/Games/Action/GameB/game.exe',
            name: 'Game B',
          },
        },
      };

      const result = await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32');
      const games = db.games as Record<string, StoredGameRecord>;

      expect(result.migratedCount).toBe(2);
      expect(games.old_game_a).toBeUndefined();
      expect(games.old_game_b).toBeUndefined();
      expect(games['RPG/GameA']).toBeDefined();
      expect(games['RPG/GameA'].gameKey).toBe('RPG/GameA');
      expect(games['RPG/GameA'].relativePath).toBe('RPG/GameA');
      expect(games['Action/GameB']).toBeDefined();
      expect(games['Action/GameB'].gameKey).toBe('Action/GameB');
    });

    it('executes non-destructive user state merging on key collision for contained records', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          dup_one: {
            folderPath: 'C:/Games/RPG/GameA',
            exePath: 'C:/Games/RPG/GameA/bin/game.exe',
            name: 'Original Title',
            favorite: false,
            manual: false,
            playtime: 50,
            lastPlayed: 100,
            dateAdded: 200,
            engine: null,
          },
          dup_two: {
            folderPath: 'C:/Games/RPG/GameA',
            exePath: 'C:/Games/RPG/GameA/custom.exe',
            name: 'Custom Name',
            customName: true,
            favorite: true,
            manual: true,
            autoTranslate: true,
            runInBackground: true,
            playtime: 80,
            lastPlayed: 90,
            dateAdded: 150,
            engine: 'rpgmaker',
            platform: 'windows',
            saveFolderOverride: 'C:/Saves',
            sizeBytes: 1024,
            sizeMtime: 5000,
          },
        },
      };

      const result = await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32');
      const merged = (db.games as Record<string, Record<string, unknown>>)['RPG/GameA'];

      expect(result.migratedCount).toBe(2);
      expect(merged).toBeDefined();
      expect(merged.name).toBe('Custom Name');
      expect(merged.customName).toBe(true);
      expect(merged.favorite).toBe(true);
      expect(merged.manual).toBe(true);
      expect(merged.autoTranslate).toBe(true);
      expect(merged.runInBackground).toBe(true);
      expect(merged.exePath).toBe('C:/Games/RPG/GameA/custom.exe');
      expect(merged.playtime).toBe(80);
      expect(merged.lastPlayed).toBe(100);
      expect(merged.dateAdded).toBe(150);
      expect(merged.engine).toBe('rpgmaker');
      expect(merged.platform).toBe('windows');
      expect(merged.saveFolderOverride).toBe('C:/Saves');
      expect(merged.sizeBytes).toBe(1024);
      expect(merged.sizeMtime).toBe(5000);
    });

    it('blocks prototype pollution keys and skips malformed records in both purgeOrphans modes', async () => {
      for (const purgeOrphans of [false, true]) {
        const logger = createRecordingLogger();
        const db: Record<string, unknown> = {
          schemaVersion: 1,
          config: { libraryPaths: ['C:/Games'] },
          games: Object.assign(Object.create(null), {
            ['__proto__']: { folderPath: 'C:/Games/Exploit', exePath: 'C:/Games/Exploit/game.exe' },
            constructor: { folderPath: 'C:/Games/Exploit2', exePath: 'C:/Games/Exploit2/game.exe' },
            prototype: { folderPath: 'C:/Games/Exploit3', exePath: 'C:/Games/Exploit3/game.exe' },
            nullRecord: null,
            stringRecord: 'malformed',
            noFolderPath: { exePath: 'C:/Games/Valid/game.exe' },
            emptyFolderPath: { folderPath: '   ', exePath: 'C:/Games/Valid/game.exe' },
            valid: { folderPath: 'C:/Games/ValidGame', exePath: 'C:/Games/ValidGame/game.exe' },
          }),
        };

        await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32', { purgeOrphans, logger });
        const games = db.games as Record<string, StoredGameRecord>;

        expect(games.ValidGame).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(games, '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(games, 'constructor')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(games, 'prototype')).toBe(false);
        expect(games.nullRecord).toBeUndefined();
        expect(games.stringRecord).toBeUndefined();
        expect(games.noFolderPath).toBeUndefined();
        expect(games.emptyFolderPath).toBeUndefined();

        expect(
          logger.warnCalls.some(
            (e) =>
              e.message === '[STORAGE_CANONICALIZE] Blocked prototype pollution legacy key:' &&
              /__proto__|constructor|prototype/.test(String(e.context?.legacyKey))
          )
        ).toBe(true);
        expect(
          logger.warnCalls.some(
            (e) =>
              e.message ===
              '[STORAGE_CANONICALIZE] Skipping malformed stored game record with missing or invalid folderPath:'
          )
        ).toBe(true);
      }
    });

    it('blocks root-level stored game record whose folderPath equals matchingRoot and routes to uncontainedEntries', async () => {
      const logger = createRecordingLogger();
      const dbPurge: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          root_key: { folderPath: 'C:/Games', exePath: 'C:/Games/Game.exe', name: 'Root Level Game' },
          nested_key: {
            folderPath: 'C:/Games/DedicatedFolder',
            exePath: 'C:/Games/DedicatedFolder/Game.exe',
            name: 'Dedicated Game',
          },
        },
      };

      await canonicalizeStoredGames(dbPurge, null, ['C:/Games'], 'win32', {
        purgeOrphans: true,
        logger,
      });

      expect(
        logger.warnCalls.some(
          (e) =>
            e.message ===
              '[STORAGE_CANONICALIZE] Blocked root-level stored game record without dedicated game folder:' &&
            e.context?.legacyKey === 'root_key' &&
            e.context?.folderPath === 'C:/Games' &&
            e.context?.matchingRoot === 'C:/Games'
        )
      ).toBe(true);
      expect((dbPurge.games as Record<string, unknown>).Games).toBeUndefined();
      expect((dbPurge.games as Record<string, unknown>).root_key).toBeUndefined();
      expect((dbPurge.games as Record<string, unknown>).DedicatedFolder).toBeDefined();

      const dbRetain: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          root_key: { folderPath: 'C:/Games', exePath: 'C:/Games/Game.exe', name: 'Root Level Game' },
        },
      };

      await canonicalizeStoredGames(dbRetain, null, ['C:/Games'], 'win32', { purgeOrphans: false });
      expect((dbRetain.games as Record<string, unknown>).Games).toBeUndefined();
      expect((dbRetain.games as Record<string, StoredGameRecord>).root_key.folderPath).toBe('C:/Games');
    });

    it('retains uncontained games when purgeOrphans is false and merges metadata on key collisions', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          legacyContained: {
            folderPath: 'C:/Games/SharedKey',
            exePath: 'C:/Games/SharedKey/game.exe',
            name: 'Contained Name',
            playtime: 10,
            favorite: false,
          },
          SharedKey: {
            folderPath: 'D:/External/SharedKey',
            exePath: 'D:/External/SharedKey/game.exe',
            name: 'External Name',
            customName: true,
            playtime: 90,
            favorite: true,
            dateAdded: 100,
          },
          uncontainedOther: {
            folderPath: 'D:/External/OtherGame',
            exePath: 'D:/External/OtherGame/game.exe',
            name: 'Other Uncontained',
            relativePath: 'external\\other',
          },
        },
      };

      await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32', { purgeOrphans: false });
      const games = db.games as Record<string, StoredGameRecord>;

      expect(games.SharedKey.folderPath).toBe('C:/Games/SharedKey');
      expect(games.SharedKey.playtime).toBe(90);
      expect(games.SharedKey.favorite).toBe(true);
      expect(games.SharedKey.name).toBe('External Name');
      expect(games.SharedKey.customName).toBe(true);
      expect(games.uncontainedOther.relativePath).toBe('external/other');
    });

    it('purges orphaned uncontained games and category assignments while preserving multi-instance categories', async () => {
      const logger = createRecordingLogger();
      let savedCatState: CategoryState | null = null;
      const mockCategoryService: CategoryStatePort = {
        isDegraded: () => false,
        loadCategoryState: async () => ({
          version: 1,
          tree: [],
          assignments: {
            'path:orphan_game': ['TagOrphan'],
            'game:id:RJ12345678': ['TagMulti'],
          },
        }),
        saveCategoryState: async (state) => {
          savedCatState = state;
        },
      };

      const db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          contained: { folderPath: 'C:/Games/ActiveGame', exePath: 'C:/Games/ActiveGame/game.exe' },
          orphan_game: {
            folderPath: 'D:/Offline/Orphan',
            exePath: 'D:/Offline/Orphan/g.exe',
            relativePath: 'orphan_game',
          },
          multi_active: {
            folderPath: 'C:/Games/MultiGame RJ12345678',
            exePath: 'C:/Games/MultiGame RJ12345678/game.exe',
            folderName: 'MultiGame RJ12345678',
          },
          multi_offline: {
            folderPath: 'D:/Offline/MultiGame RJ12345678',
            exePath: 'D:/Offline/MultiGame RJ12345678/game.exe',
            folderName: 'MultiGame RJ12345678',
          },
        },
      };

      await canonicalizeStoredGames(db, mockCategoryService, ['C:/Games'], 'win32', {
        purgeOrphans: true,
        logger,
      });

      const games = db.games as Record<string, StoredGameRecord>;
      expect(games.orphan_game).toBeUndefined();
      expect(games.multi_offline).toBeUndefined();
      expect(games.ActiveGame).toBeDefined();
      expect(games['MultiGame RJ12345678']).toBeDefined();

      expect(savedCatState!.assignments['path:orphan_game']).toBeUndefined();
      expect(savedCatState!.assignments['game:id:RJ12345678']).toEqual(['TagMulti']);

      expect(
        logger.infoCalls.some(
          (e) =>
            e.message === '[STORAGE_CANONICALIZE] Purged orphaned stored game and category assignments:' &&
            e.context?.legacyKey === 'orphan_game' &&
            e.context?.folderPath === 'D:/Offline/Orphan'
        )
      ).toBe(true);
      expect(
        logger.infoCalls.some(
          (e) =>
            e.message === '[STORAGE_CANONICALIZE] Orphan purge sweep completed:' &&
            e.context?.purgedGamesCount === 2 &&
            e.context?.purgedCategoriesCount === 1
        )
      ).toBe(true);
    });

    it('executes order-independent two-phase category reconciliation against deep-frozen CategoryState', async () => {
      const recordA = {
        folderPath: 'C:/Games/sub/gamex',
        exePath: 'C:/Games/sub/gamex/g.exe',
        relativePath: 'gamex',
        folderName: 'gamex',
      };
      const recordB = {
        folderPath: 'C:/Games/gamex',
        exePath: 'C:/Games/gamex/g.exe',
        relativePath: 'other/gamex',
        folderName: 'gamex',
      };

      for (const order of [
        { gamex: { ...recordA }, other_gamex: { ...recordB } },
        { other_gamex: { ...recordB }, gamex: { ...recordA } },
      ]) {
        let savedCatState: CategoryState | null = null;
        const frozenCatState = createDeepFrozen<CategoryState>({
          version: 1,
          tree: [],
          assignments: {
            'path:gamex': ['CatForRecordA'],
            'path:other/gamex': ['CatForRecordB'],
          },
        });
        const mockCategoryService: CategoryStatePort = {
          isDegraded: () => false,
          loadCategoryState: async () => frozenCatState as CategoryState,
          saveCategoryState: async (state) => {
            savedCatState = state;
          },
        };

        const db: Record<string, unknown> = {
          schemaVersion: 1,
          config: { libraryPaths: ['C:/Games'] },
          games: order,
        };

        await canonicalizeStoredGames(db, mockCategoryService, ['C:/Games'], 'win32');

        expect(savedCatState!.assignments['path:sub/gamex']).toEqual(['CatForRecordA']);
        expect(savedCatState!.assignments['path:gamex']).toEqual(['CatForRecordB']);
        expect(savedCatState!.assignments['path:other/gamex']).toBeUndefined();
      }
    });

    it('audits categoryState degraded state after load, during persistence, and re-throws rejections', async () => {
      const logger1 = createRecordingLogger();
      const degradedCategoryService: CategoryStatePort = {
        isDegraded: () => true,
        loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }),
      };

      await expect(
        canonicalizeStoredGames(
          { schemaVersion: 1, games: { g1: { folderPath: 'C:/Games/G1', exePath: 'C:/Games/G1/g.exe' } } },
          degradedCategoryService,
          ['C:/Games'],
          'win32',
          { logger: logger1 }
        )
      ).rejects.toThrow('Category state is in degraded state');
      expect(
        logger1.errorCalls.some(
          (e) =>
            e.message ===
            '[STORAGE_CANONICALIZE] Category state is in degraded state after load, aborting canonicalization:'
        )
      ).toBe(true);

      await expect(
        canonicalizeStoredGames(
          { schemaVersion: 1, games: {} },
          {
            isDegraded: () => false,
            loadCategoryState: async () => {
              throw new Error('Disk read failure');
            },
          },
          ['C:/Games'],
          'win32'
        )
      ).rejects.toThrow('Disk read failure');

      const logger2 = createRecordingLogger();
      let callCount = 0;
      const saveSpy = vi.fn(async () => {});
      await expect(
        canonicalizeStoredGames(
          {
            schemaVersion: 1,
            config: { libraryPaths: ['C:/Games'] },
            games: { old_key: { folderPath: 'C:/Games/NewFolder', exePath: 'C:/Games/NewFolder/g.exe', relativePath: 'old_key' } },
          },
          {
            isDegraded: () => {
              callCount++;
              return callCount > 1;
            },
            loadCategoryState: async () => ({ version: 1, tree: [], assignments: { 'path:old_key': ['Cat1'] } }),
            saveCategoryState: saveSpy,
          },
          ['C:/Games'],
          'win32',
          { logger: logger2 }
        )
      ).rejects.toThrow('Category state is in degraded state');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(
        logger2.errorCalls.some(
          (e) =>
            e.message ===
            '[STORAGE_CANONICALIZE] Category state is in degraded state during persistence, aborting canonicalization:'
        )
      ).toBe(true);

      await expect(
        canonicalizeStoredGames(
          {
            schemaVersion: 1,
            config: { libraryPaths: ['C:/Games'] },
            games: { old_key: { folderPath: 'C:/Games/NewFolder', exePath: 'C:/Games/NewFolder/g.exe', relativePath: 'old_key' } },
          },
          {
            isDegraded: () => false,
            loadCategoryState: async () => ({ version: 1, tree: [], assignments: { 'path:old_key': ['Cat1'] } }),
            saveCategoryState: async () => {
              throw new Error('Save permission denied');
            },
          },
          ['C:/Games'],
          'win32'
        )
      ).rejects.toThrow('Save permission denied');
    });
  });

  describe('Migration M0->1 via runStorageMigrations(..., 1)', () => {
    it('adopts unversioned top-level legacy game records into db.games and skips hiddenGames/unhiddenGameKeys', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['C:/Games'] },
        games: {},
        hiddenGames: { HiddenA: { folderPath: 'C:/Games/HiddenA', exePath: 'C:/Games/HiddenA/game.exe', hiddenAt: 1, hiddenReason: 'manual', hiddenFromKey: 'HiddenA' } },
        unhiddenGameKeys: ['HiddenB'],
        TopLevelA: {
          name: 'Top Level A',
          folderPath: 'C:/Games/TopLevelA',
          exePath: 'C:/Games/TopLevelA/game.exe',
          favorite: true,
          playtime: 120,
        },
        TopLevelB: {
          name: 'Top Level B',
          folderPath: 'C:/Games/TopLevelB',
          exePath: 'C:/Games/TopLevelB/game.exe',
          dateAdded: 500,
        },
      };

      const ctx: MigrationContext = {
        categoryState: null,
        defaultGamesDir: 'C:/Games',
        fs: { writeFile: async () => {}, exists: async () => true },
      };

      const result = await runStorageMigrations(db, ctx, 'win32', 1);

      expect(result.games.TopLevelA.name).toBe('Top Level A');
      expect(result.games.TopLevelA.favorite).toBe(true);
      expect(result.games.TopLevelA.playtime).toBe(120);
      expect(result.games.TopLevelB).toBeDefined();
      expect((result as unknown as Record<string, unknown>).TopLevelA).toBeUndefined();
      expect((result as unknown as Record<string, unknown>).TopLevelB).toBeUndefined();
      expect(result.hiddenGames?.HiddenA).toBeDefined();
      expect(result.unhiddenGameKeys).toEqual(['HiddenB']);
    });

    it('merges user curation metadata non-destructively when adopting legacy top-level record into existing db.games[key]', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['C:/Games'] },
        games: {
          GameA: {
            folderPath: 'C:/Games/GameA',
            exePath: 'C:/Games/GameA/bin/game.exe',
            name: 'Existing Title',
            playtime: 200,
            favorite: false,
            manual: false,
            dateAdded: 300,
          },
        },
        GameA: {
          folderPath: 'C:/Games/GameA',
          exePath: 'C:/Games/GameA/custom.exe',
          name: 'Custom User Title',
          customName: true,
          playtime: 150,
          favorite: true,
          manual: true,
          autoTranslate: true,
          runInBackground: true,
          dateAdded: 100,
          engine: 'unity',
          platform: 'windows',
        },
      };

      const ctx: MigrationContext = {
        categoryState: null,
        defaultGamesDir: 'C:/Games',
        fs: { writeFile: async () => {}, exists: async () => true },
      };

      const result = await runStorageMigrations(db, ctx, 'win32', 1);
      const game = result.games.GameA as unknown as Record<string, unknown>;

      expect(game.name).toBe('Custom User Title');
      expect(game.customName).toBe(true);
      expect(game.favorite).toBe(true);
      expect(game.manual).toBe(true);
      expect(game.autoTranslate).toBe(true);
      expect(game.runInBackground).toBe(true);
      expect(game.playtime).toBe(200);
      expect(game.dateAdded).toBe(100);
      expect(game.engine).toBe('unity');
      expect(game.platform).toBe('windows');
      expect(game.exePath).toBe('C:/Games/GameA/custom.exe');
      expect((result as unknown as Record<string, unknown>).GameA).toBeUndefined();
    });

    it('resolves effectiveFolder across nested wrapper directories and preserves non-wrapper descendants', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['C:/Games'] },
        games: {},
        GameWrapper: {
          name: 'Game Wrapper',
          folderPath: 'C:/Games/GameWrapper',
          exePath: 'C:/Games/GameWrapper/bin/win64/Game.exe',
        },
        GameVersion: {
          name: 'Game Version',
          folderPath: 'C:/Games/GameVersion',
          exePath: 'C:/Games/GameVersion/Version 1/Game.exe',
        },
        GameNested: {
          name: 'Game Nested',
          folderPath: 'C:/Games/GameNested',
          exePath: 'C:/Games/GameNested/Season 1/bin/Game.exe',
        },
      };

      const ctx: MigrationContext = {
        categoryState: null,
        defaultGamesDir: 'C:/Games',
        fs: { writeFile: async () => {}, exists: async () => true },
      };

      const result = await runStorageMigrations(db, ctx, 'win32', 1);

      expect(result.games.GameWrapper.folderPath).toBe('C:/Games/GameWrapper');
      expect(result.games['GameVersion/Version 1'].folderPath).toBe('C:/Games/GameVersion/Version 1');
      expect(result.games['GameNested/Season 1'].folderPath).toBe('C:/Games/GameNested/Season 1');
    });

    it('resolves effectiveFolder for macOS .app bundles via resolveBundleRoot', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['/Games'] },
        games: {},
        MacGame: {
          name: 'Mac Game',
          folderPath: '/Games/MacGame',
          exePath: '/Games/MacGame/Game.app/Contents/MacOS/Game',
        },
      };

      const ctx: MigrationContext = {
        categoryState: null,
        defaultGamesDir: '/Games',
        fs: { writeFile: async () => {}, exists: async () => true },
      };

      const result = await runStorageMigrations(db, ctx, 'darwin', 1);
      expect(result.games['MacGame/Game.app'].folderPath).toBe('/Games/MacGame/Game.app');
    });

    it('validates context.defaultGamesDir via async fs.exists and adopts only valid existing non-root directories', async () => {
      const validDir = await createTempDir();
      const existsFn = async (p: string) => p === validDir;

      const r1 = await runStorageMigrations(
        { schemaVersion: 0, config: { libraryPaths: [] } },
        { defaultGamesDir: validDir, fs: { writeFile: async () => {}, exists: existsFn } },
        'win32',
        1
      );
      expect(r1.config.libraryPaths).toEqual([validDir]);

      const r2 = await runStorageMigrations(
        { schemaVersion: 0, config: { libraryPaths: [] } },
        { defaultGamesDir: path.join(validDir, 'non_existent'), fs: { writeFile: async () => {}, exists: existsFn } },
        'win32',
        1
      );
      expect(r2.config.libraryPaths).toEqual([]);

      const r3 = await runStorageMigrations(
        { schemaVersion: 0, config: { libraryPaths: [] } },
        { defaultGamesDir: `${validDir}\0illegal`, fs: { writeFile: async () => {}, exists: existsFn } },
        'win32',
        1
      );
      expect(r3.config.libraryPaths).toEqual([]);

      const r4 = await runStorageMigrations(
        { schemaVersion: 0, config: { libraryPaths: [] } },
        { defaultGamesDir: 'C:/', fs: { writeFile: async () => {}, exists: existsFn } },
        'win32',
        1
      );
      expect(r4.config.libraryPaths).toEqual([]);
    });

    it('rejects prototype pollution keys on root db envelope', async () => {
      const db: Record<string, unknown> = Object.assign(Object.create(null), {
        schemaVersion: 0,
        config: { libraryPaths: ['C:/Games'] },
        games: {},
        ['__proto__']: { folderPath: 'C:/Games/Proto', exePath: 'C:/Games/Proto/game.exe' },
        constructor: { folderPath: 'C:/Games/Ctor', exePath: 'C:/Games/Ctor/game.exe' },
        prototype: { folderPath: 'C:/Games/Proto2', exePath: 'C:/Games/Proto2/game.exe' },
      });

      const ctx: MigrationContext = {
        categoryState: null,
        defaultGamesDir: 'C:/Games',
        fs: { writeFile: async () => {}, exists: async () => true },
      };

      const result = await runStorageMigrations(db, ctx, 'win32', 1);
      expect(result.games.Proto).toBeUndefined();
      expect(result.games.Ctor).toBeUndefined();
      expect(result.games.Proto2).toBeUndefined();
    });
  });

  describe('V1->V2 ES3 Password Migration & Omission', () => {
    it('normalizes omitted, whitespace-only, and padded es3Password', async () => {
      const v1Db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['D:/Games'], folderAliases: {} },
        games: {
          omitted: { folderPath: 'D:/Games/A', exePath: 'D:/Games/A/Game.exe', name: 'A' },
          whitespace: { folderPath: 'D:/Games/B', exePath: 'D:/Games/B/Game.exe', name: 'B', es3Password: '   ' },
          padded: { folderPath: 'D:/Games/C', exePath: 'D:/Games/C/Game.exe', name: 'C', es3Password: '  demo-key  ' },
        },
      };

      const migrated = await runStorageMigrations(v1Db, {}, 'win32');
      expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(migrated.games.omitted.es3Password).toBeUndefined();
      expect('es3Password' in migrated.games.omitted).toBe(false);
      expect(migrated.games.whitespace.es3Password).toBeUndefined();
      expect('es3Password' in migrated.games.whitespace).toBe(false);
      expect(migrated.games.padded.es3Password).toBe('demo-key');
    });

    it('canonicalizeStoredGames preserves es3Password across Pass 1 and Pass 1B and omits it from malformed-record warn logs', async () => {
      const logger = createRecordingLogger();
      const db: Record<string, unknown> = {
        schemaVersion: 2,
        config: { libraryPaths: ['D:/Games'], folderAliases: {} },
        games: {
          dup_one: { folderPath: 'D:/Games/UnityGame', exePath: 'D:/Games/UnityGame/Game.exe', name: 'UnityGame', es3Password: 'demo-key-a' },
          dup_two: { folderPath: 'D:/Games/UnityGame', exePath: 'D:/Games/UnityGame/Game.exe', name: 'UnityGame', es3Password: undefined },
          nullEntry: null,
          undefinedEntry: undefined,
          primitiveEntry: 'bad-primitive',
          malformedWithSecret: { folderPath: '', exePath: 'D:/Games/Broken/Game.exe', es3Password: 'super-secret-es3-key' },
        },
      };

      await canonicalizeStoredGames(db, null, ['D:/Games'], 'win32', { purgeOrphans: false, logger });
      expect((db.games as Record<string, StoredGameRecord>).UnityGame.es3Password).toBe('demo-key-a');

      const warnPayloads = logger.warnCalls.map((e) => JSON.stringify(e));
      expect(warnPayloads.some((p) => p.includes('super-secret-es3-key'))).toBe(false);

      const dbPass1B: Record<string, unknown> = {
        schemaVersion: 2,
        config: { libraryPaths: ['D:/Games'], folderAliases: {} },
        games: {
          OrphanKey: { folderPath: 'D:/OtherDrive/OrphanGame', exePath: 'D:/OtherDrive/OrphanGame/Game.exe', name: 'OrphanGame', es3Password: 'orphan-key' },
        },
      };
      await canonicalizeStoredGames(dbPass1B, null, ['D:/Games'], 'win32', { purgeOrphans: false });
      expect((dbPass1B.games as Record<string, StoredGameRecord>).OrphanKey.es3Password).toBe('orphan-key');
    });

    it('normalizeGameRecord strips es3Password', () => {
      const normalized = normalizeGameRecord('UnityGame', {
        folderPath: 'D:/Games/UnityGame',
        exePath: 'D:/Games/UnityGame/Game.exe',
        name: 'UnityGame',
        es3Password: 'top-secret',
      });
      expect((normalized as unknown as Record<string, unknown>).es3Password).toBeUndefined();
      expect('es3Password' in normalized).toBe(false);
    });
  });

  describe('Schema v2->v3, v3->v4, v4->v5 & OR-merge preservation across all 5 sites', () => {
    it('migrationM2to3 initializes archivedGames and committedSessionIds losslessly, caps at 200, and strips prototype-pollution keys', async () => {
      const overCapSessions = Array.from({ length: 215 }, (_, i) => `sess-${i}`);
      overCapSessions.push('sess-214', '', '   ');

      const archivedWithProto: Record<string, unknown> = Object.create(null);
      archivedWithProto['valid:game'] = {
        folderPath: 'D:/Games/Archived',
        exePath: 'D:/Games/Archived/Game.exe',
        name: 'Archived',
        archivedAt: 1000,
        archiveReason: 'missing-on-scan',
        archivedFromKey: 'valid:game',
      };
      Object.defineProperty(archivedWithProto, '__proto__', { value: { polluted: true }, enumerable: true });
      Object.defineProperty(archivedWithProto, 'constructor', { value: { polluted: true }, enumerable: true });
      Object.defineProperty(archivedWithProto, 'prototype', { value: { polluted: true }, enumerable: true });
      archivedWithProto.notAnObject = 'invalid';

      const migrated = await runStorageMigrations(
        {
          schemaVersion: 2,
          config: { libraryPaths: ['D:/Games'], folderAliases: {} },
          games: { active: { folderPath: 'D:/Games/Active', exePath: 'D:/Games/Active/Game.exe', name: 'Active', playtime: 500 } },
          archivedGames: archivedWithProto,
          committedSessionIds: overCapSessions,
        },
        {},
        'win32'
      );

      expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(migrated.games.active.playtime).toBe(500);
      expect(Object.keys(migrated.archivedGames)).toEqual(['valid:game']);
      expect(migrated.committedSessionIds.length).toBe(MAX_COMMITTED_SESSION_IDS);
      expect(migrated.committedSessionIds[0]).toBe('sess-15');
      expect(migrated.committedSessionIds[MAX_COMMITTED_SESSION_IDS - 1]).toBe('sess-214');
    });

    it('preserves runInBackground and autoTranslate OR-merges across all 5 migration-layer merge sites while deleting migratedFromGameKey', async () => {
      // Sites 1, 2, 3 via canonicalizeStoredGames
      const dbCanonical: Record<string, unknown> = {
        schemaVersion: 3,
        config: { libraryPaths: ['/games'] },
        games: {
          // Site 1: Pass 1 (existing true, incoming false)
          'Site1A': {
            folderPath: '/games/Site1',
            exePath: '/games/Site1/run.sh',
            runInBackground: true,
            autoTranslate: true,
            migratedFromGameKey: 'old1',
          },
          'Site1B': {
            folderPath: '/games/Site1',
            exePath: '/games/Site1/run.sh',
            runInBackground: false,
            autoTranslate: undefined,
            migratedFromGameKey: 'old1b',
          },
          // Site 2: Pass 1A-Archive (existing false, archive incoming true)
          'Site2': {
            folderPath: '/games/Site2',
            exePath: '/games/Site2/run.sh',
            runInBackground: false,
            autoTranslate: false,
          },
          // Site 3: Pass 1B uncontained (existing true, uncontained incoming false)
          'Site3Contained': {
            folderPath: '/games/Site3',
            exePath: '/games/Site3/run.sh',
            runInBackground: true,
            autoTranslate: true,
          },
          'Site3': {
            folderPath: '/outside/Site3',
            exePath: '/outside/Site3/run.sh',
            runInBackground: false,
            autoTranslate: false,
            migratedFromGameKey: 'old3',
          },
        },
        archivedGames: {
          'Site2Archived': {
            folderPath: '/games/Site2',
            exePath: '/games/Site2/run.sh',
            archivedAt: 100,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'Site2Archived',
            runInBackground: true,
            autoTranslate: true,
            migratedFromGameKey: 'old2',
          },
        },
      };

      await canonicalizeStoredGames(dbCanonical, null, ['/games'], 'linux');
      const g = dbCanonical.games as Record<string, Record<string, unknown>>;
      for (const k of ['Site1', 'Site2', 'Site3']) {
        expect(g[k].runInBackground).toBe(true);
        expect(g[k].autoTranslate).toBe(true);
        expect('migratedFromGameKey' in g[k]).toBe(false);
      }

      // Site 4: Pass 2 archiveOrphans (existing archived true, newly orphaned false)
      const dbPass2: Record<string, unknown> = {
        schemaVersion: 3,
        config: { libraryPaths: ['/games'] },
        games: {
          Orphan4: {
            folderPath: '/removed/Orphan4',
            exePath: '/removed/Orphan4/run.sh',
            runInBackground: false,
            autoTranslate: false,
            migratedFromGameKey: 'old4',
          },
        },
        archivedGames: {
          Orphan4: {
            folderPath: '/removed/Orphan4',
            exePath: '/removed/Orphan4/run.sh',
            archivedAt: 50,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'Orphan4',
            runInBackground: true,
            autoTranslate: true,
          },
        },
      };
      await canonicalizeStoredGames(dbPass2, null, ['/games'], 'linux', {
        archiveOrphans: true,
        archiveReason: 'library-path-removed',
      });
      const a4 = (dbPass2.archivedGames as Record<string, Record<string, unknown>>).Orphan4;
      expect(a4.runInBackground).toBe(true);
      expect(a4.autoTranslate).toBe(true);
      expect('migratedFromGameKey' in a4).toBe(false);

      // Site 5: M0->1 root-key collision (existing true, root incoming false)
      const dbM0: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['/games'] },
        games: {
          Site5: {
            folderPath: '/games/Site5',
            exePath: '/games/Site5/run.sh',
            runInBackground: true,
            autoTranslate: true,
          },
        },
        Site5: {
          folderPath: '/games/Site5',
          exePath: '/games/Site5/run.sh',
          runInBackground: false,
          autoTranslate: false,
          migratedFromGameKey: 'old5',
        },
      };
      const m0Res = await runStorageMigrations(
        dbM0,
        { categoryState: null, defaultGamesDir: '/games', fs: { writeFile: async () => {}, exists: async () => true } },
        'linux',
        1
      );
      const g5 = m0Res.games.Site5 as unknown as Record<string, unknown>;
      expect(g5.runInBackground).toBe(true);
      expect(g5.autoTranslate).toBe(true);
      expect('migratedFromGameKey' in g5).toBe(false);
    });

    it('migrates v3->v4 (runInBackground -> background-chromium) and v4->v5 (autoTranslate -> xunity-autotranslator) across active & archived', async () => {
      const migrated = await runStorageMigrations(
        {
          schemaVersion: 3,
          config: { libraryPaths: ['D:/Games'], folderAliases: {} },
          games: {
            mvGame: { folderPath: 'D:/Games/MV', exePath: 'D:/Games/MV/Game.exe', engine: 'RPG Maker MV', runInBackground: true },
            mzGame: { folderPath: 'D:/Games/MZ', exePath: 'D:/Games/MZ/Game.exe', engine: 'RPG Maker MZ', runInBackground: true },
            htmlGame: { folderPath: 'D:/Games/HTML', exePath: 'D:/Games/HTML/Game.exe', engine: 'HTML / WebGL', runInBackground: true },
            unityGame: { folderPath: 'D:/Games/Unity', exePath: 'D:/Games/Unity/Game.exe', engine: 'Unity', runInBackground: true, autoTranslate: true },
            alreadyConfigured: {
              folderPath: 'D:/Games/Configured',
              exePath: 'D:/Games/Configured/Game.exe',
              engine: 'RPG Maker MZ',
              runInBackground: true,
              addons: [{ addonId: 'background-chromium', enabled: false }],
            },
          },
          archivedGames: {
            archMv: {
              folderPath: 'D:/Games/ArchMV',
              exePath: 'D:/Games/ArchMV/Game.exe',
              engine: 'RPG Maker MV',
              runInBackground: true,
              autoTranslate: true,
              archivedAt: 100,
              archiveReason: 'missing-on-scan',
              archivedFromKey: 'archMv',
            },
          },
          committedSessionIds: [],
        },
        {},
        'win32'
      );

      expect(migrated.schemaVersion).toBe(5);
      expect(migrated.pendingMigratedAddons).toEqual(['background-chromium', 'xunity-autotranslator']);
      expect(migrated.games.mvGame.addons).toEqual([{ addonId: 'background-chromium', enabled: true }]);
      expect(migrated.games.unityGame.addons).toEqual([{ addonId: 'xunity-autotranslator', enabled: true }]);
      expect(migrated.games.alreadyConfigured.addons).toEqual([{ addonId: 'background-chromium', enabled: false }]);
      expect(migrated.archivedGames.archMv.addons).toEqual([
        { addonId: 'background-chromium', enabled: true },
        { addonId: 'xunity-autotranslator', enabled: true },
      ]);
      expect('runInBackground' in migrated.games.mvGame).toBe(false);
      expect('autoTranslate' in migrated.games.unityGame).toBe(false);
    });

    it('keeps pendingMigratedAddons undefined on cold-start v5 and never re-introduces legacy fields on canonicalize', async () => {
      const db: LibraryDatabase = {
        schemaVersion: 5,
        config: {
          libraryPaths: ['C:/Games'],
          libraryPath: 'C:/Games',
          maxDepth: 5,
          autoLaunch: false,
          minimizeToTray: false,
          folderAliases: {},
        },
        games: {
          'RPG/GameA': { folderPath: 'C:/Games/RPG/GameA', exePath: 'C:/Games/RPG/GameA/Game.exe', name: 'Game A' },
          'D:/External/UncontainedA': { folderPath: 'D:/External/UncontainedA', exePath: 'D:/External/UncontainedA/Game.exe', name: 'Uncontained A' },
        },
        archivedGames: {
          'D:/External/UncontainedA': {
            folderPath: 'D:/External/UncontainedA',
            exePath: 'D:/External/UncontainedA/Game.exe',
            name: 'Archived Uncontained A',
            archivedAt: 10,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'D:/External/UncontainedA',
          },
        },
        committedSessionIds: [],
      };

      const res = await runStorageMigrations(db as unknown as Record<string, unknown>, {}, 'win32');
      expect(res.pendingMigratedAddons).toBeUndefined();

      await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32');
      expect('autoTranslate' in db.games['RPG/GameA']).toBe(false);
      expect('runInBackground' in db.games['D:/External/UncontainedA']).toBe(false);

      await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32', {
        archiveOrphans: true,
        archiveReason: 'missing-on-scan',
      });
      expect('autoTranslate' in db.archivedGames['D:/External/UncontainedA']).toBe(false);
    });

    it('keeps engine, engineExePath, and engineRulesVersion aligned during merges', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 5,
        config: { libraryPaths: ['C:/Games'], libraryPath: 'C:/Games', maxDepth: 5, folderAliases: {} },
        games: {
          'C:/Games/WrappedA': {
            folderPath: 'C:/Games/WrappedA',
            exePath: 'C:/Games/WrappedA/start.exe',
            engineExePath: 'C:/Games/WrappedA/sub/RPG_RT.EXE',
            engine: 'RPG Maker 2000/2003',
            engineRulesVersion: 3,
            manual: false,
            playtime: 10,
          },
          WrappedA: {
            folderPath: 'C:/Games/WrappedA',
            exePath: 'C:/Games/WrappedA/manual.exe',
            engine: null,
            manual: true,
            playtime: 20,
          },
          'C:/Games/WrappedB': {
            folderPath: 'C:/Games/WrappedB',
            exePath: 'C:/Games/WrappedB/start.exe',
            engine: null,
            engineRulesVersion: 2,
            manual: false,
          },
          WrappedB: {
            folderPath: 'C:/Games/WrappedB',
            exePath: 'C:/Games/WrappedB/start.exe',
            engineExePath: 'C:/Games/WrappedB/sub/RPG_RT.EXE',
            engine: 'RPG Maker 2000/2003',
            engineRulesVersion: 3,
            manual: false,
          },
        },
        archivedGames: {},
      };

      await canonicalizeStoredGames(db, null, ['C:/Games'], 'win32');
      const games = db.games as Record<string, StoredGameRecord>;

      expect(games.WrappedA.manual).toBe(true);
      expect(games.WrappedA.exePath).toBe('C:/Games/WrappedA/manual.exe');
      expect(games.WrappedA.engine).toBeNull();
      expect('engineExePath' in games.WrappedA).toBe(false);
      expect('engineRulesVersion' in games.WrappedA).toBe(false);

      expect(games.WrappedB.engine).toBe('RPG Maker 2000/2003');
      expect(games.WrappedB.engineExePath).toBe('C:/Games/WrappedB/sub/RPG_RT.EXE');
      expect(games.WrappedB.engineRulesVersion).toBe(3);
    });

    it('auto-promotes path-archived games, leaves missing-on-scan archived, remaps path:-keyed category assignments, and preserves runnerConfig', async () => {
      const catState: CategoryState = { version: 1, tree: [], assignments: { 'path:a': ['ShortName'] } };
      const categoryState: CategoryStatePort = {
        isDegraded: () => false,
        loadCategoryState: async () => catState,
        saveCategoryState: async (next) => {
          Object.assign(catState, next);
        },
      };

      const db: Record<string, unknown> = {
        schemaVersion: 3,
        config: { libraryPaths: ['/games/readded'] },
        games: {
          Keep: { folderPath: '/games/readded/Keep', exePath: '/games/readded/Keep/run.sh', runnerConfig: { mode: 'wine' } },
          Orphan: {
            folderPath: '/games/removed/Orphan',
            exePath: '/games/removed/Orphan/run.sh',
            playtime: 500,
            runnerConfig: { mode: 'proton', protonPath: '/opt/proton/9.0' },
          },
        },
        archivedGames: {
          KeepArchived: {
            folderPath: '/games/readded/Keep',
            exePath: '/games/readded/Keep/run.sh',
            runnerConfig: undefined,
            archivedAt: 100,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'KeepArchived',
          },
          MissingOnScan: {
            folderPath: '/games/readded/MissingOnScan',
            exePath: '/games/readded/MissingOnScan/run.sh',
            archivedAt: 100,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'MissingOnScan',
          },
          a: {
            folderPath: '/games/readded/sub/a',
            exePath: '/games/readded/sub/a/x.sh',
            folderName: 'a',
            archivedAt: 100,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'a',
          },
        },
        committedSessionIds: [],
      };

      await canonicalizeStoredGames(db, categoryState, ['/games/readded'], 'linux', {
        archiveOrphans: true,
        archiveReason: 'library-path-removed',
      });
      const games = db.games as Record<string, StoredGameRecord>;
      const archived = db.archivedGames as Record<string, Record<string, unknown>>;

      expect(games.Keep.runnerConfig).toEqual({ mode: 'wine' });
      expect((games.Keep as unknown as Record<string, unknown>).archivedAt).toBeUndefined();
      expect(games.Orphan).toBeUndefined();
      expect(archived.Orphan.archiveReason).toBe('library-path-removed');
      expect(archived.Orphan.runnerConfig).toEqual({ mode: 'proton', protonPath: '/opt/proton/9.0' });
      expect(games.MissingOnScan).toBeUndefined();
      expect(archived.MissingOnScan.archiveReason).toBe('missing-on-scan');
      expect(games['sub/a']).toBeDefined();
      expect(archived.a).toBeUndefined();
      expect(catState.assignments['path:sub/a']).toEqual(['ShortName']);
      expect(catState.assignments['path:a']).toBeUndefined();
    });

    it('re-throws error during category reconciliation commit without leaving partial saves', async () => {
      const logger = createRecordingLogger();
      const db: Record<string, unknown> = {
        schemaVersion: 1,
        config: { libraryPaths: ['C:/Games'] },
        games: { g1: { folderPath: 'C:/Games/sub/g1', exePath: 'C:/Games/sub/g1/g.exe', relativePath: 'g1' } },
      };

      const failingSaveCat: CategoryStatePort = {
        isDegraded: () => false,
        loadCategoryState: async () => ({ version: 1, tree: [], assignments: { 'path:g1': ['Cat1'] } }),
        saveCategoryState: async () => {
          throw new Error('Reconciliation commit failure');
        },
      };
      await expect(
        canonicalizeStoredGames(db, failingSaveCat, ['C:/Games'], 'win32', { logger })
      ).rejects.toThrow('Reconciliation commit failure');
    });

    it('normalizes and deduplicates addons across all 5 migration-layer merge sites', async () => {
      const db: Record<string, unknown> = {
        schemaVersion: 3,
        config: { libraryPaths: ['/games'] },
        games: {
          Game1: {
            folderPath: '/games/Game1',
            exePath: '/games/Game1/run.sh',
            addons: [
              { addonId: 'shared-addon', enabled: false, settings: { quality: 'high', bad: Number.NaN } },
              { addonId: '   ', enabled: true },
            ],
          },
          'Game1/': {
            folderPath: '/games/Game1/',
            exePath: '/games/Game1/run.sh',
            addons: [
              { addonId: 'shared-addon', enabled: true, settings: { quality: 'low' } },
              { addonId: 'second-addon', enabled: true },
            ],
          },
          Pass1BCollide: {
            folderPath: '/outside/Pass1BCollide',
            exePath: '/outside/Pass1BCollide/run.sh',
            addons: [
              { addonId: 'p1b-shared', enabled: true },
              { addonId: 'p1b-uncontained', enabled: true },
            ],
          },
        },
        archivedGames: {
          Game1Archived: {
            folderPath: '/games/Game1',
            exePath: '/games/Game1/run.sh',
            archivedAt: 100,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'Game1Archived',
            addons: [
              { addonId: 'shared-addon', enabled: true },
              { addonId: 'from-archive', enabled: true },
            ],
          },
          Pass1BArchived: {
            folderPath: '/games/Pass1BCollide',
            exePath: '/games/Pass1BCollide/run.sh',
            archivedAt: 100,
            archiveReason: 'library-path-removed',
            archivedFromKey: 'Pass1BArchived',
            addons: [{ addonId: 'p1b-shared', enabled: false }],
          },
        },
        committedSessionIds: [],
      };

      await canonicalizeStoredGames(db, null, ['/games'], 'linux');
      const games = db.games as Record<string, StoredGameRecord>;
      expect(games.Game1.addons).toEqual([
        { addonId: 'shared-addon', enabled: false, settings: { quality: 'high' } },
        { addonId: 'second-addon', enabled: true },
        { addonId: 'from-archive', enabled: true },
      ]);
      expect(games.Pass1BCollide.addons).toEqual([
        { addonId: 'p1b-shared', enabled: false },
        { addonId: 'p1b-uncontained', enabled: true },
      ]);

      const dbM0: Record<string, unknown> = {
        schemaVersion: 0,
        config: { libraryPaths: ['/games'] },
        games: {
          GameRoot: {
            folderPath: '/games/GameRoot',
            exePath: '/games/GameRoot/run.sh',
            addons: [{ addonId: 'm0-shared', enabled: false }],
          },
        },
        GameRoot: {
          folderPath: '/games/GameRoot',
          exePath: '/games/GameRoot/run.sh',
          addons: [
            { addonId: 'm0-shared', enabled: true },
            { addonId: 'm0-legacy', enabled: true },
          ],
        },
      };
      const m0 = await runStorageMigrations(
        dbM0,
        { categoryState: null, defaultGamesDir: '/games', fs: { writeFile: async () => {}, exists: async () => true } },
        'linux',
        1
      );
      expect(m0.games.GameRoot.addons).toEqual([
        { addonId: 'm0-shared', enabled: false },
        { addonId: 'm0-legacy', enabled: true },
      ]);
    });

    it('records background-chromium only for compatible engines and runs v0 -> v5 end-to-end', async () => {
      const unityOnly = await runStorageMigrations(
        {
          schemaVersion: 3,
          config: { libraryPaths: [] },
          games: { u: { folderPath: 'D:/Games/U', exePath: 'D:/Games/U/G.exe', engine: 'Unity', runInBackground: true } },
          archivedGames: {},
          committedSessionIds: [],
        },
        {},
        'win32'
      );
      expect(unityOnly.pendingMigratedAddons).toBeUndefined();
      expect(unityOnly.games.u.addons).toBeUndefined();

      const v0 = await runStorageMigrations(
        {
          schemaVersion: 0,
          config: { libraryPaths: ['C:/Games'] },
          games: {},
          'C:\\Games\\UnityGame': {
            folderPath: 'C:\\Games\\UnityGame',
            exePath: 'C:\\Games\\UnityGame\\Game.exe',
            name: 'Unity Game',
            engine: 'Unity',
            autoTranslate: false,
            playtime: 100,
          },
          UnityGame: {
            folderPath: 'C:\\Games\\UnityGame',
            exePath: 'C:\\Games\\UnityGame\\Game.exe',
            name: 'Unity Game',
            engine: 'Unity',
            autoTranslate: true,
            playtime: 200,
            es3Password: '  demo  ',
          },
        },
        { categoryState: null, defaultGamesDir: 'C:/Games', fs: { writeFile: async () => {}, exists: async () => true } },
        'win32'
      );
      expect(v0.schemaVersion).toBe(5);
      expect(v0.pendingMigratedAddons).toEqual(['xunity-autotranslator']);
      expect(v0.games.UnityGame.addons).toEqual([{ addonId: 'xunity-autotranslator', enabled: true }]);
      expect(v0.games.UnityGame.es3Password).toBe('demo');
      expect('autoTranslate' in v0.games.UnityGame).toBe(false);
    });

    it('mergeStoredGameRecords merges canonical V5 records and buildLogicalGameId matches identity', () => {
      const merged = mergeStoredGameRecords(
        {
          folderPath: 'C:/Games/SampleTitle',
          exePath: 'C:/Games/SampleTitle/game.exe',
          playtime: 50,
          favorite: true,
          addons: [{ addonId: 'a1', enabled: false }],
        },
        {
          folderPath: 'C:/Games/SampleTitle',
          exePath: 'C:/Games/SampleTitle/game.exe',
          playtime: 120,
          customName: true,
          name: 'Custom A',
          addons: [{ addonId: 'a1', enabled: true }, { addonId: 'a2', enabled: true }],
        },
        { canonicalGameKey: 'SampleTitle', strategy: 'canonical' }
      );
      expect(merged.playtime).toBe(120);
      expect(merged.favorite).toBe(true);
      expect(merged.name).toBe('Custom A');
      expect(merged.addons).toEqual([
        { addonId: 'a1', enabled: false },
        { addonId: 'a2', enabled: true },
      ]);
      expect(buildLogicalGameId(merged)).toContain('game:');
    });
  });

  describe('createLibraryStore migration & lifecycle integration', () => {
    const nodeFs: ILibraryFileSystem = createNodeLibraryFileSystem(null);

    it('isDegraded() returns false when neither dbFilePath nor loadDB is configured', () => {
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
      });

      expect(store.isDegraded()).toBe(false);
    });

    it('isDegraded() reports degraded state when injected loadDB throws', async () => {
      const logger = createRecordingLogger();
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        logger,
        loadDB: async () => {
          throw new Error('Load failed');
        },
      });

      expect(store.isDegraded()).toBe(false);
      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
    });

    it('persistDbDirectly and saveDB throw and log structured warning when database is in degraded state', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'library_db.json');
      await fs.writeFile(dbPath, '');
      const logger = createRecordingLogger();

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        logger,
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);

      await expect(store.saveDB({ test: true } as unknown as LibraryDatabase)).rejects.toThrow(
        'Database is in degraded state'
      );
      expect(
        logger.warnCalls.some(
          (entry) =>
            entry.message === '[LIBRARY_STATE] Persistence aborted: database is in DEGRADED state.' &&
            entry.context?.dbFilePath === dbPath
        )
      ).toBe(true);
    });

    it('fresh install ENOENT returns canonical schemaVersion 5 without running migrations across stat and readJsonWithRetry', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'non_existent_db.json');
      const migrationSpy = vi.fn(async (db: Record<string, unknown>) => db);

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        migrations: { 1: migrationSpy },
      });

      const db = await store.loadDB();
      expect(db.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(db.games).toEqual({});
      expect(db.archivedGames).toEqual({});
      expect(db.committedSessionIds).toEqual([]);
      expect(db.config).toEqual(normalizeLibraryConfigShape({}));
      expect(store.isDegraded()).toBe(false);
      expect(migrationSpy).not.toHaveBeenCalled();

      await fs.writeFile(dbPath, '');
      const loadedTruncated = await store.loadDB();
      expect(loadedTruncated).toEqual({});
      expect(store.isDegraded()).toBe(true);
    });

    it('trips circuit breaker on 0-byte file and logs structured error', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'empty_db.json');
      await fs.writeFile(dbPath, '');
      const logger = createRecordingLogger();

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        logger,
      });

      const res = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(res).toEqual({});
      expect(
        logger.errorCalls.some(
          (entry) =>
            entry.message === '[LIBRARY_STATE] Storage load failed, entering degraded state:' &&
            entry.context?.dbFilePath === dbPath &&
            entry.context?.reason === 'zero-byte-file'
        )
      ).toBe(true);
    });

    it('trips circuit breaker on invalid non-plain object root database structure', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'array_db.json');
      await fs.writeFile(dbPath, JSON.stringify([1, 2, 3]));
      const logger = createRecordingLogger();

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        logger,
      });

      const res = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(res).toEqual({});
      expect(
        logger.errorCalls.some(
          (entry) =>
            entry.message === '[LIBRARY_STATE] Storage load failed, entering degraded state:' &&
            entry.context?.dbFilePath === dbPath &&
            entry.context?.reason === 'invalid-shape' &&
            entry.context?.error instanceof Error
        )
      ).toBe(true);
    });

    it('trips circuit breaker on unsupported future schemaVersion > CURRENT_SCHEMA_VERSION', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'future_db.json');
      await fs.writeFile(
        dbPath,
        JSON.stringify({ schemaVersion: 999, config: { libraryPaths: [] }, games: {} })
      );
      const logger = createRecordingLogger();

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        logger,
      });

      const res = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(res.schemaVersion).toBe(999);
      expect(
        logger.errorCalls.some(
          (entry) =>
            entry.message ===
              '[STORAGE_MIGRATIONS] Database schema version is newer than supported version, entering degraded state:' &&
            entry.context?.dbFilePath === dbPath &&
            entry.context?.databaseVersion === 999 &&
            entry.context?.maxSupportedVersion === CURRENT_SCHEMA_VERSION
        )
      ).toBe(true);
    });

    it('preserves prior healthy cached snapshot on degraded transitions', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'healthy_db.json');
      await fs.writeFile(
        dbPath,
        JSON.stringify({
          schemaVersion: 1,
          config: { libraryPaths: [], folderAliases: {} },
          games: { gameA: { name: 'Healthy Game', folderPath: '/a', exePath: '/a/game.exe' } },
        })
      );

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
      });

      const initial = await store.loadDB();
      expect(store.isDegraded()).toBe(false);
      expect(initial.games.gameA.name).toBe('Healthy Game');

      await fs.unlink(`${dbPath}.bak`);
      await fs.writeFile(dbPath, '{ invalid json');

      const degradedRes = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(degradedRes.games.gameA.name).toBe('Healthy Game');

      await fs.writeFile(dbPath, '');
      const zeroByteRes = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(zeroByteRes.games.gameA.name).toBe('Healthy Game');
    });

    it('recovers (DEGRADED -> HEALTHY) when restored canonical schemaVersion database is loaded', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'recovery_db.json');
      await fs.writeFile(dbPath, '');

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);

      const canonicalDb = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        config: normalizeLibraryConfigShape({}),
        games: { restored: { name: 'Restored', folderPath: '/r', exePath: '/r/g.exe' } },
        archivedGames: {},
        committedSessionIds: [],
      };
      await fs.writeFile(dbPath, JSON.stringify(canonicalDb));

      const recovered = await store.loadDB();
      expect(store.isDegraded()).toBe(false);
      expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(recovered.games.restored.name).toBe('Restored');

      await store.saveDB({ ...canonicalDb, updated: true } as unknown as LibraryDatabase);
      expect(store.isDegraded()).toBe(false);
      const onDisk = JSON.parse(await fs.readFile(dbPath, 'utf8')) as Record<string, unknown>;
      expect(onDisk.updated).toBe(true);
    });

    it('recovers (DEGRADED -> HEALTHY) when restored unversioned legacy database is loaded with instance migration', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'legacy_recovery_db.json');
      await fs.writeFile(
        dbPath,
        JSON.stringify({ config: { libraryPaths: [] }, games: { oldGame: { name: 'Old Game' } } })
      );

      let shouldFail = true;
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        migrations: {
          1: async (db) => {
            if (shouldFail) {
              throw new Error('Initial migration failure');
            }
            return {
              ...db,
              schemaVersion: 1,
              games: { ...(db.games as Record<string, unknown>), migrated: { name: 'Migrated' } },
            };
          },
        },
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);

      shouldFail = false;

      const recovered = await store.loadDB();
      expect(store.isDegraded()).toBe(false);
      expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(recovered.games.migrated).toBeDefined();

      const fileOnDisk = JSON.parse(await fs.readFile(dbPath, 'utf8')) as Record<string, unknown>;
      expect(fileOnDisk.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);

      await store.saveDB({ ...recovered, savedAgain: true } as unknown as LibraryDatabase);
      const finalDisk = JSON.parse(await fs.readFile(dbPath, 'utf8')) as Record<string, unknown>;
      expect(finalDisk.savedAgain).toBe(true);
    });

    it('joins in-flight migration under concurrent loadDB invocations and executes migration only once', async () => {
      let migrationCount = 0;
      let storedDb: Record<string, unknown> = { schemaVersion: 0, games: {} };
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        loadDB: async () => structuredClone(storedDb),
        saveDB: async (nextDb) => {
          storedDb = structuredClone(nextDb) as unknown as Record<string, unknown>;
        },
        migrations: {
          1: async (db) => {
            migrationCount++;
            await new Promise((resolve) => setTimeout(resolve, 30));
            return { ...db, schemaVersion: 1, migrated: true };
          },
        },
      });

      const results = await Promise.all([
        store.loadDB(),
        store.loadDB(),
        store.loadDB(),
        store.loadDB(),
        store.loadDB(),
      ]);

      expect(migrationCount).toBe(1);
      for (const res of results) {
        expect(res.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
        expect((res as unknown as Record<string, unknown>).migrated).toBe(true);
      }
      expect(store.isDegraded()).toBe(false);
    });

    it('evaluates double-checked locking: aborts secondary migration if preceding task failed or completed', async () => {
      let migrationCalls = 0;
      const storedDb: Record<string, unknown> = { schemaVersion: 0 };
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        loadDB: async () => structuredClone(storedDb),
        saveDB: async () => {},
        migrations: {
          1: async () => {
            migrationCalls++;
            throw new Error('Migration task failed');
          },
        },
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(migrationCalls).toBe(1);
    });

    it('snapshots category state before migration and executes category rollback if migration fails', async () => {
      let currentCategories: CategoryState = {
        version: 1,
        tree: [{ id: 'cat-1', name: 'Cat1', children: [] }],
        assignments: { game1: ['cat-1'] },
      };
      let savedCategorySnapshot: CategoryState | null = null;

      const mockCategoryState: CategoryStatePort = {
        async loadCategoryState() {
          return structuredClone(currentCategories);
        },
        async saveCategoryState(snapshot) {
          savedCategorySnapshot = structuredClone(snapshot);
          currentCategories = structuredClone(snapshot);
        },
      };

      const store = createLibraryStore({
        categoryState: mockCategoryState,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        loadDB: async () => ({ schemaVersion: 0 }),
        saveDB: async () => {},
        migrations: {
          1: async () => {
            currentCategories.tree.push({ id: 'corrupt', name: 'CorruptedCat', children: [] });
            throw new Error('Migration failed unexpectedly');
          },
        },
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(savedCategorySnapshot).toEqual({
        version: 1,
        tree: [{ id: 'cat-1', name: 'Cat1', children: [] }],
        assignments: { game1: ['cat-1'] },
      });
      expect(currentCategories.tree).toEqual([{ id: 'cat-1', name: 'Cat1', children: [] }]);
    });

    it('handles secondary category rollback failure gracefully without unhandled rejection', async () => {
      const logger = createRecordingLogger();
      const mockCategoryState: CategoryStatePort = {
        async loadCategoryState() {
          return { version: 1, tree: [{ id: 'cat-1', name: 'Cat1', children: [] }], assignments: {} };
        },
        async saveCategoryState() {
          throw new Error('Rollback persistence failed');
        },
      };

      const store = createLibraryStore({
        categoryState: mockCategoryState,
        defaultGamesDir: '/games',
        fs: null,
        dbFilePath: '',
        logger,
        loadDB: async () => ({ schemaVersion: 0 }),
        saveDB: async () => {},
        migrations: {
          1: async () => {
            throw new Error('Migration failure');
          },
        },
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(
        logger.errorCalls.some(
          (entry) =>
            entry.message === '[STORAGE_MIGRATIONS] Secondary category rollback failed:' &&
            entry.context?.dbFilePath === '' &&
            entry.context?.rollbackError instanceof Error &&
            entry.context?.originalError instanceof Error
        )
      ).toBe(true);
    });

    it('re-throws category state failure during bootstrap migration to trip degraded circuit-breaker in loadDB()', async () => {
      const dir = await createTempDir();
      const dbPath = path.join(dir, 'category_fail_db.json');
      const logger = createRecordingLogger();
      await fs.writeFile(
        dbPath,
        JSON.stringify({
          schemaVersion: 0,
          config: { libraryPaths: [dir] },
          games: {
            old_game: {
              folderPath: path.join(dir, 'GameA'),
              exePath: path.join(dir, 'GameA', 'game.exe'),
            },
          },
        })
      );

      const failingCategoryState: CategoryStatePort = {
        isDegraded: () => false,
        loadCategoryState: async () => {
          throw new Error('Category store corrupted');
        },
      };

      const store = createLibraryStore({
        categoryState: failingCategoryState,
        defaultGamesDir: dir,
        fs: nodeFs,
        dbFilePath: dbPath,
        logger,
      });

      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(
        logger.errorCalls.some(
          (entry) =>
            entry.message === '[STORAGE_MIGRATIONS] Migration runner failed, entering degraded state:' &&
            entry.context?.dbFilePath === dbPath &&
            entry.context?.initialVersion === 0 &&
            entry.context?.targetVersion === CURRENT_SCHEMA_VERSION &&
            entry.context?.error instanceof Error
        )
      ).toBe(true);
    });

    it('preserves es3Password through V2 -> V5 store migration and rolls back cleanly on failed saveDB', async () => {
      let storedDb: Record<string, unknown> = {
        schemaVersion: 2,
        config: { libraryPaths: ['D:/Games'], folderAliases: {} },
        games: {
          UnityGame: {
            folderPath: 'D:/Games/UnityGame',
            exePath: 'D:/Games/UnityGame/Game.exe',
            name: 'UnityGame',
            gameKey: 'UnityGame',
            relativePath: 'UnityGame',
            es3Password: 'my-es3-key',
          },
        },
      };
      let failNextSave = false;
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => structuredClone(storedDb),
        saveDB: async (nextDb) => {
          if (failNextSave) {
            throw new Error('EACCES writing library.json');
          }
          storedDb = structuredClone(nextDb) as unknown as Record<string, unknown>;
        },
      });

      const migrated = await store.loadDB();
      expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(migrated.games.UnityGame.es3Password).toBe('my-es3-key');

      const logicalId = buildLogicalGameId(migrated.games.UnityGame);
      expect(logicalId).toBeTruthy();
      expect(store.getLogicalGameKeys(logicalId!)).toEqual(['UnityGame']);

      failNextSave = true;
      const attempted = structuredClone(migrated) as LibraryDatabase;
      attempted.games.UnityGame.es3Password = 'updated-key';
      await expect(store.saveDB(attempted)).rejects.toThrow('EACCES');
      failNextSave = false;

      const reloaded = await store.loadDB();
      expect(reloaded.games.UnityGame.es3Password).toBe('my-es3-key');
    });

    it('options.loadDB ENOENT returns cold-start v5 on first load and enters degraded mode if ENOENT occurs after prior load', async () => {
      let mode: 'enoent' | 'loaded' = 'enoent';
      const loadedDb: LibraryDatabase = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        config: normalizeLibraryConfigShape({ libraryPaths: ['D:/Games'] }, 'win32'),
        games: {
          g1: { folderPath: 'D:/Games/G1', exePath: 'D:/Games/G1/Game.exe', name: 'G1' },
        },
        archivedGames: {},
        committedSessionIds: [],
      };

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => {
          if (mode === 'enoent') {
            throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
          }
          return structuredClone(loadedDb);
        },
      });

      const cold = await store.loadDB();
      expect(cold.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(cold.games).toEqual({});
      expect(cold.archivedGames).toEqual({});
      expect(cold.committedSessionIds).toEqual([]);
      expect(store.isDegraded()).toBe(false);

      mode = 'loaded';
      const healthy = await store.loadDB();
      expect(healthy.games.g1.name).toBe('G1');
      expect(store.isDegraded()).toBe(false);

      mode = 'enoent';
      const degraded = await store.loadDB();
      expect(store.isDegraded()).toBe(true);
      expect(degraded.games.g1.name).toBe('G1');
    });
  });
});
