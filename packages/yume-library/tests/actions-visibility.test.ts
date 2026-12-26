import { describe, it, expect, vi } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  buildLogicalGameId,
  createLibraryStore,
  finalizeTrackedSession,
  getGameEs3Password,
  getGameRecord,
  hideGame,
  listHiddenGames,
  normalizeGameRecord,
  setGameEs3Password,
  setSaveFolderOverride,
  unhideGame,
  type LibraryActionContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
import { createRecordingLogger } from './helpers/recording-logger.js';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

function makeBaseDb(overrides: Partial<LibraryDatabase> = {}): LibraryDatabase {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    config: {
      libraryPaths: ['D:/Games'],
      libraryPath: 'D:/Games',
      maxDepth: 5,
      autoLaunch: false,
      minimizeToTray: false,
    },
    games: {},
    archivedGames: {},
    committedSessionIds: [],
    ...overrides,
  };
}

function makeMultiInstanceDb(
  insertOrder: 'secondary-first' | 'primary-first',
  mode: 'recency' | 'equal-lastPlayed-tie'
): { db: LibraryDatabase; logicalId: string; primaryKey: string; secondaryKey: string } {
  const shallowEntry = {
    gameKey: 'RJ123456_Primary',
    relativePath: 'RJ123456_Primary',
    folderPath: 'D:/Games/RJ123456_Primary',
    folderName: 'RJ123456_Primary',
    exePath: 'D:/Games/RJ123456_Primary/Game.exe',
    name: 'Shallow Copy',
    lastPlayed: mode === 'recency' ? 9000 : 5000,
    playtime: 2000,
    es3Password: 'primary-demo-key',
  };
  const deepEntry = {
    gameKey: 'sub/RJ123456_Secondary',
    relativePath: 'sub/RJ123456_Secondary',
    folderPath: 'D:/Games/sub/RJ123456_Secondary',
    folderName: 'RJ123456_Secondary',
    exePath: 'D:/Games/sub/RJ123456_Secondary/Game.exe',
    name: 'Deep Copy',
    lastPlayed: mode === 'recency' ? 1000 : 5000,
    playtime: 500,
    es3Password: 'secondary-demo-key',
  };
  const games =
    insertOrder === 'secondary-first'
      ? {
          [deepEntry.gameKey]: deepEntry,
          [shallowEntry.gameKey]: shallowEntry,
        }
      : {
          [shallowEntry.gameKey]: shallowEntry,
          [deepEntry.gameKey]: deepEntry,
        };
  const logicalId = buildLogicalGameId(shallowEntry);
  return {
    db: makeBaseDb({ games }),
    logicalId,
    primaryKey: shallowEntry.gameKey,
    secondaryKey: deepEntry.gameKey,
  };
}

describe('actions-visibility & all 5 primary-instance targeting sites', () => {
  describe('post-loadDB() degraded-state guards on hideGame and unhideGame', () => {
    it('aborts hideGame when isDegraded flips true inside loadDB() with zero persistence or mutation', async () => {
      const logger = createRecordingLogger();
      const db = deepFreeze(
        makeBaseDb({
          games: {
            GameA: {
              gameKey: 'GameA',
              folderPath: 'D:/Games/GameA',
              exePath: 'D:/Games/GameA/Game.exe',
              name: 'Game A',
            },
          },
        })
      );
      let degraded = false;
      const persist = vi.fn(async () => {});
      const ctx: LibraryActionContext = {
        logger,
        isDegraded: () => degraded,
        loadDB: async () => {
          degraded = true;
          return db;
        },
        saveDB: persist,
        persistDbDirectly: persist,
      };

      await expect(hideGame(ctx, 'GameA')).rejects.toThrow('Database is in degraded state');
      expect(persist).not.toHaveBeenCalled();
      expect(db.games.GameA).toBeDefined();
      expect(db.hiddenGames).toBeUndefined();
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][HIDE_GAME] Operation aborted: database is in DEGRADED state',
        context: { gameKey: 'GameA' },
      });
    });

    it('aborts unhideGame when isDegraded flips true inside loadDB() with zero persistence or mutation', async () => {
      const logger = createRecordingLogger();
      const db = deepFreeze(
        makeBaseDb({
          hiddenGames: {
            GameA: {
              gameKey: 'GameA',
              folderPath: 'D:/Games/GameA',
              exePath: 'D:/Games/GameA/Game.exe',
              name: 'Game A',
              hiddenAt: 1000,
              hiddenReason: 'auto',
              hiddenFromKey: 'GameA',
            },
          },
        })
      );
      let degraded = false;
      const persist = vi.fn(async () => {});
      const ctx: LibraryActionContext = {
        logger,
        isDegraded: () => degraded,
        loadDB: async () => {
          degraded = true;
          return db;
        },
        saveDB: persist,
        persistDbDirectly: persist,
      };

      await expect(unhideGame(ctx, 'GameA')).rejects.toThrow('Database is in degraded state');
      expect(persist).not.toHaveBeenCalled();
      expect(db.hiddenGames?.GameA).toBeDefined();
      expect(db.games.GameA).toBeUndefined();
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][UNHIDE_GAME] Operation aborted: database is in DEGRADED state',
        context: { gameKey: 'GameA' },
      });
    });
  });

  describe('hideGame, unhideGame & listHiddenGames COW invariants', () => {
    it('moves record between games and hiddenGames, records auto-unhidden keys, and returns shallow-copied slices', async () => {
      let currentDb = deepFreeze(
        makeBaseDb({
          games: {
            ManualGame: {
              gameKey: 'ManualGame',
              folderPath: 'D:/Games/ManualGame',
              exePath: 'D:/Games/ManualGame/Game.exe',
              name: 'Manual Game',
            },
          },
          hiddenGames: {
            AutoHidden: {
              gameKey: 'AutoHidden',
              folderPath: 'D:/Games/AutoHidden',
              exePath: 'D:/Games/AutoHidden/Helper.exe',
              folderName: 'AutoHidden',
              hiddenAt: 500,
              hiddenReason: 'auto',
              hiddenFromKey: 'AutoHidden',
            },
          },
          unhiddenGameKeys: ['ManualGame'],
        })
      );
      const store = createLibraryStore({
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => currentDb,
        saveDB: async (nextDb) => {
          currentDb = deepFreeze(structuredClone(nextDb));
        },
      });

      const hideRes = await store.hideGame('ManualGame');
      expect(hideRes).toEqual({ ok: true, hiddenCount: 2 });
      expect(currentDb.games.ManualGame).toBeUndefined();
      expect(currentDb.hiddenGames?.ManualGame?.hiddenReason).toBe('manual');
      expect(currentDb.unhiddenGameKeys).toEqual([]);

      const hiddenList = await store.listHiddenGames();
      expect(hiddenList).toHaveLength(2);
      expect(hiddenList[0].gameKey).toBe('ManualGame');
      expect(hiddenList[1].gameKey).toBe('AutoHidden');
      // Returned slice must be mutable shallow copy
      hiddenList.pop();
      expect(await store.listHiddenGames()).toHaveLength(2);

      const unhideRes = await store.unhideGame('AutoHidden');
      expect(unhideRes).toEqual({ ok: true, gameKey: 'AutoHidden' });
      expect(currentDb.hiddenGames?.AutoHidden).toBeUndefined();
      expect(currentDb.games.AutoHidden).toBeDefined();
      expect(currentDb.unhiddenGameKeys).toEqual(['AutoHidden']);
    });
  });

  describe('all 5 duplicate-group targeting sites select choosePrimaryRecord deterministically', () => {
    for (const mode of ['recency', 'equal-lastPlayed-tie'] as const) {
      it(`selects primary instance across all 5 sites regardless of insertion order (${mode})`, async () => {
        const { db: initialDb, logicalId, primaryKey, secondaryKey } = makeMultiInstanceDb(
          'secondary-first',
          mode
        );
        let currentDb = deepFreeze(initialDb);
        const ctx: LibraryActionContext = {
          targetPlatform: 'win32',
          isDegraded: () => false,
          loadDB: async () => currentDb,
          saveDB: async (nextDb) => {
            currentDb = deepFreeze(structuredClone(nextDb));
          },
          persistDbDirectly: async (nextDb) => {
            currentDb = deepFreeze(structuredClone(nextDb));
          },
        };

        // 1. getGameRecord (plus shallow-copy mutability check)
        const record = await getGameRecord(ctx, logicalId);
        expect(record?.gameKey).toBe(primaryKey);
        expect(await getGameEs3Password(ctx, logicalId)).toBe('primary-demo-key');
        record!.name = 'Caller Mutated Copy';
        expect(currentDb.games[primaryKey].name).toBe('Shallow Copy');

        // 2. setSaveFolderOverride
        const overrideRes = await setSaveFolderOverride(ctx, logicalId, 'D:/Saves/Override');
        expect(overrideRes).toEqual({ ok: true, saveFolderOverride: 'D:/Saves/Override' });
        expect(currentDb.games[primaryKey].saveFolderOverride).toBe('D:/Saves/Override');
        expect(currentDb.games[secondaryKey].saveFolderOverride).toBeUndefined();

        // 3. setGameEs3Password
        const pwRes = await setGameEs3Password(ctx, logicalId, 'updated-demo-key');
        expect(pwRes).toEqual({ ok: true, hasEs3Password: true });
        expect(currentDb.games[primaryKey].es3Password).toBe('updated-demo-key');
        expect(currentDb.games[secondaryKey].es3Password).toBe('secondary-demo-key');

        // Verify es3Password remains in library_db.json record while omitted from normalizeGameRecord / GameEntry
        const gameEntry = normalizeGameRecord(primaryKey, currentDb.games[primaryKey]);
        expect('es3Password' in gameEntry).toBe(false);

        // 4. finalizeTrackedSession (without exePath match -> falls back to deterministic primary)
        const sessionRes = await finalizeTrackedSession(
          ctx,
          logicalId,
          1234,
          15000,
          undefined,
          'sess-primary-target'
        );
        expect(sessionRes).toEqual({
          committed: true,
          targetKey: primaryKey,
          targetBucket: 'games',
        });
        expect(currentDb.games[primaryKey].playtime).toBe(3234);
        expect(currentDb.games[secondaryKey].playtime).toBe(500);

        // 5. hideGame
        const hideRes = await hideGame(ctx, logicalId);
        expect(hideRes).toEqual({ ok: true, hiddenCount: 1 });
        expect(currentDb.games[primaryKey]).toBeUndefined();
        expect(currentDb.games[secondaryKey]).toBeDefined();
        expect(currentDb.hiddenGames?.[primaryKey]?.hiddenFromKey).toBe(primaryKey);
      });
    }
  });

  describe('setGameEs3Password redaction and trim-safe key validation', () => {
    it('scrubs both normalizedPassword and previousPassword across err.message, err.stack, and err.cause on persistence failure', async () => {
      const logger = createRecordingLogger();
      const prevKey = 'prior-key-value';
      const nextKey = 'demo-key-value';
      const db = deepFreeze(
        makeBaseDb({
          games: {
            UnityGame: {
              gameKey: 'UnityGame',
              folderPath: 'D:/Games/UnityGame',
              exePath: 'D:/Games/UnityGame/Game.exe',
              es3Password: prevKey,
            },
          },
        })
      );

      const cause = new Error(`inner failure with ${prevKey} and ${nextKey}`);
      cause.stack = `Error: inner\n    at disk(${prevKey}/${nextKey})`;
      const outer = new Error(`outer write failed for ${nextKey} replacing ${prevKey}`, { cause });
      outer.stack = `Error: outer ${nextKey}\n    at write(${prevKey})`;

      const ctx: LibraryActionContext = {
        logger,
        isDegraded: () => false,
        loadDB: async () => db,
        saveDB: async () => {
          throw outer;
        },
      };

      await expect(setGameEs3Password(ctx, 'UnityGame', nextKey)).rejects.toThrow();

      expect(logger.errorCalls).toHaveLength(1);
      const serialized = JSON.stringify(logger.errorCalls[0], (_k, v) => {
        if (v instanceof Error) {
          return {
            name: v.name,
            message: v.message,
            stack: v.stack,
            cause: (v as { cause?: unknown }).cause,
          };
        }
        return v;
      });
      expect(serialized).not.toContain(nextKey);
      expect(serialized).not.toContain(prevKey);
      expect(serialized).toContain('[REDACTED]');

      // Also verify clearing (null) scrubs previousPassword
      logger.clear();
      await expect(setGameEs3Password(ctx, 'UnityGame', null)).rejects.toThrow();
      const clearSerialized = JSON.stringify(logger.errorCalls[0], (_k, v) => {
        if (v instanceof Error) {
          return {
            name: v.name,
            message: v.message,
            stack: v.stack,
            cause: (v as { cause?: unknown }).cause,
          };
        }
        return v;
      });
      expect(clearSerialized).not.toContain(prevKey);
      expect(clearSerialized).toContain('[REDACTED]');
    });

    it('rejects whitespace-padded prototype keys in getGameEs3Password and setGameEs3Password', async () => {
      const loadDB = vi.fn(async () => makeBaseDb());
      const saveDB = vi.fn(async () => {});
      const ctx: LibraryActionContext = {
        loadDB,
        saveDB,
        isDegraded: () => false,
      };

      for (const badKey of [' __proto__ ', ' constructor ', ' prototype ', '__proto__', '   ']) {
        expect(await getGameEs3Password(ctx, badKey)).toBeNull();
        expect(await setGameEs3Password(ctx, badKey, 'demo-key-value')).toBeNull();
      }
      expect(loadDB).not.toHaveBeenCalled();
      expect(saveDB).not.toHaveBeenCalled();
    });
  });
});
