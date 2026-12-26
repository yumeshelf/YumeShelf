import { describe, it, expect, vi } from 'vitest';
import {
  MAX_COMMITTED_SESSION_IDS,
  buildLogicalGameId,
  finalizeTrackedSession,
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
    schemaVersion: 5,
    config: {
      libraryPaths: ['C:\\Games'],
      libraryPath: 'C:\\Games',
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

function makeCowContext(
  initialDb: LibraryDatabase,
  overrides: Partial<LibraryActionContext> = {}
) {
  let currentDb: LibraryDatabase = deepFreeze(structuredClone(initialDb));
  const logger = createRecordingLogger();
  const persist = vi.fn(async (nextDb: LibraryDatabase) => {
    currentDb = deepFreeze(structuredClone(nextDb));
  });
  const ctx: LibraryActionContext = {
    targetPlatform: 'win32',
    logger,
    loadDB: async () => currentDb,
    saveDB: persist,
    persistDbDirectly: persist,
    isDegraded: () => false,
    ...overrides,
  };
  return {
    ctx,
    logger,
    persist,
    getDb: () => currentDb,
    setDb: (db: LibraryDatabase) => {
      currentDb = deepFreeze(structuredClone(db));
    },
  };
}

describe('finalizeTrackedSession', () => {
  it('deduplicates committedSessionIds and enforces MAX_COMMITTED_SESSION_IDS FIFO ring-buffer eviction via COW', async () => {
    const seededIds = Array.from({ length: MAX_COMMITTED_SESSION_IDS }, (_, i) => {
      const num = String(i + 1).padStart(3, '0');
      return `sess-${num}`;
    });
    const harness = makeCowContext(
      makeBaseDb({
        games: {
          'game-1': {
            gameKey: 'game-1',
            name: 'Test Game',
            folderPath: 'C:\\Games\\Test',
            exePath: 'C:\\Games\\Test\\game.exe',
            playtime: 1000,
            lastPlayed: 500,
          },
        },
        committedSessionIds: seededIds,
      })
    );

    const snapshotBefore = harness.getDb();

    const first = await finalizeTrackedSession(
      harness.ctx,
      'game-1',
      2500,
      9000,
      'C:\\Games\\Test\\game.exe',
      'sess-201'
    );
    expect(first).toEqual({ committed: true, targetKey: 'game-1', targetBucket: 'games' });

    // Original deep-frozen snapshot must remain untouched (copy-on-write)
    expect(snapshotBefore.games['game-1'].playtime).toBe(1000);
    expect(snapshotBefore.games['game-1'].lastPlayed).toBe(500);
    expect(snapshotBefore.committedSessionIds[0]).toBe('sess-001');

    const afterFirst = harness.getDb();
    expect(afterFirst).not.toBe(snapshotBefore);
    expect(afterFirst.games['game-1'].playtime).toBe(3500);
    expect(afterFirst.games['game-1'].lastPlayed).toBe(9000);
    expect(afterFirst.committedSessionIds.length).toBe(MAX_COMMITTED_SESSION_IDS);
    expect(afterFirst.committedSessionIds[0]).toBe('sess-002');
    expect(afterFirst.committedSessionIds[MAX_COMMITTED_SESSION_IDS - 1]).toBe('sess-201');

    const dupNew = await finalizeTrackedSession(
      harness.ctx,
      'game-1',
      2500,
      9500,
      'C:\\Games\\Test\\game.exe',
      'sess-201'
    );
    expect(dupNew).toEqual({ committed: false, alreadyCommitted: true });
    expect(harness.getDb().games['game-1'].playtime).toBe(3500);

    const dupRetained = await finalizeTrackedSession(
      harness.ctx,
      'game-1',
      2500,
      9600,
      'C:\\Games\\Test\\game.exe',
      'sess-002'
    );
    expect(dupRetained).toEqual({ committed: false, alreadyCommitted: true });
    expect(harness.getDb().games['game-1'].playtime).toBe(3500);
  });

  it('sanitizes non-finite, zero, and negative durationMs and endedAt boundaries', async () => {
    const harness = makeCowContext(
      makeBaseDb({
        games: {
          'game-1': {
            gameKey: 'game-1',
            name: 'Test Game',
            folderPath: 'C:\\Games\\Test',
            exePath: 'C:\\Games\\Test\\game.exe',
            playtime: 2000,
            lastPlayed: 5000,
          },
        },
      })
    );

    for (const badDuration of [0, -500, Number.POSITIVE_INFINITY, Number.NaN]) {
      const res = await finalizeTrackedSession(harness.ctx, 'game-1', badDuration, 1000);
      expect(res.committed).toBe(true);
      expect(harness.getDb().games['game-1'].playtime).toBe(2000);
      expect(harness.getDb().games['game-1'].lastPlayed).toBe(5000);
    }

    for (const badEndedAt of [Number.NaN, Number.POSITIVE_INFINITY]) {
      harness.setDb(
        makeBaseDb({
          games: {
            'game-1': {
              gameKey: 'game-1',
              name: 'Test Game',
              folderPath: 'C:\\Games\\Test',
              exePath: 'C:\\Games\\Test\\game.exe',
              playtime: 2000,
              lastPlayed: 0,
            },
          },
        })
      );
      const res = await finalizeTrackedSession(harness.ctx, 'game-1', 100, badEndedAt);
      expect(res.committed).toBe(true);
      expect(Number.isFinite(harness.getDb().games['game-1'].lastPlayed)).toBe(true);
      expect(harness.getDb().games['game-1'].lastPlayed).toBeGreaterThan(0);
    }
  });

  it('rejects DANGEROUS_KEYS in gameKey and ignores prototype-pollution keys in games/archivedGames', async () => {
    const games = JSON.parse(
      '{"__proto__":{"playtime":100},"constructor":{"playtime":100},"prototype":{"playtime":100},"safe":{"name":"Safe","folderPath":"C:\\\\Games\\\\Safe","exePath":"C:\\\\Games\\\\Safe\\\\game.exe","playtime":500,"lastPlayed":100}}'
    ) as LibraryDatabase['games'];
    const archivedGames = JSON.parse(
      '{"__proto__":{"playtime":100},"constructor":{"playtime":100},"prototype":{"playtime":100}}'
    ) as LibraryDatabase['archivedGames'];
    const db = makeBaseDb({ games, archivedGames });
    const persistSpy = vi.fn(async () => {});
    const ctx: LibraryActionContext = {
      targetPlatform: 'win32',
      loadDB: async () => db,
      saveDB: persistSpy,
      persistDbDirectly: persistSpy,
      isDegraded: () => false,
    };

    for (const dangerous of ['__proto__', 'constructor', 'prototype', '', '   ']) {
      const res = await finalizeTrackedSession(ctx, dangerous, 5000, 9999);
      expect(res).toEqual({ committed: false, reason: 'game-not-found' });
    }
    expect(persistSpy).not.toHaveBeenCalled();
    expect(Object.getPrototypeOf(db.games)).toBe(Object.prototype);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('preserves frozen snapshot untouched and logs raw error when persistence fails', async () => {
    const diskErr = new Error('disk full');
    const failingPersist = vi.fn(async () => {
      throw diskErr;
    });
    const harness = makeCowContext(
      makeBaseDb({
        games: {
          'game-1': {
            gameKey: 'game-1',
            name: 'Test Game',
            folderPath: 'C:\\Games\\Test',
            exePath: 'C:\\Games\\Test\\game.exe',
            playtime: 4000,
            lastPlayed: 8000,
          },
        },
        committedSessionIds: ['sess-prev'],
      }),
      { persistDbDirectly: failingPersist, saveDB: failingPersist }
    );

    const frozenBefore = harness.getDb();

    await expect(
      finalizeTrackedSession(
        harness.ctx,
        'game-1',
        1500,
        12000,
        'C:\\Games\\Test\\game.exe',
        'sess-fail'
      )
    ).rejects.toThrow('disk full');

    expect(frozenBefore.games['game-1'].playtime).toBe(4000);
    expect(frozenBefore.games['game-1'].lastPlayed).toBe(8000);
    expect(frozenBefore.committedSessionIds).toEqual(['sess-prev']);
    expect(harness.getDb()).toBe(frozenBefore);
    expect(harness.logger.errorCalls).toContainEqual({
      level: 'error',
      message: '[LIBRARY_STATE][FINALIZE_TRACKED_SESSION] Failed to persist mutation:',
      context: {
        gameKey: 'game-1',
        error: diskErr,
      },
    });
  });

  it('aborts with Database is in degraded state on both pre-loadDB and post-loadDB degraded checks', async () => {
    const logger = createRecordingLogger();
    const persistSpy = vi.fn(async () => {});
    const loadSpy = vi.fn(async () =>
      deepFreeze(
        makeBaseDb({
          games: {
            'game-1': {
              folderPath: 'C:\\Games\\G1',
              exePath: 'C:\\Games\\G1\\g.exe',
              playtime: 100,
              lastPlayed: 100,
            },
          },
        })
      )
    );

    const preCtx: LibraryActionContext = {
      targetPlatform: 'win32',
      logger,
      isDegraded: () => true,
      loadDB: loadSpy,
      persistDbDirectly: persistSpy,
      saveDB: persistSpy,
    };
    await expect(finalizeTrackedSession(preCtx, 'game-1', 1000, 2000)).rejects.toThrow(
      'Database is in degraded state'
    );
    expect(loadSpy).not.toHaveBeenCalled();
    expect(persistSpy).not.toHaveBeenCalled();
    expect(logger.warnCalls).toContainEqual({
      level: 'warn',
      message:
        '[LIBRARY_STATE][FINALIZE_TRACKED_SESSION] Operation aborted: database is in DEGRADED state',
      context: { gameKey: 'game-1' },
    });

    let degraded = false;
    const dbAfterLoad = deepFreeze(
      makeBaseDb({
        games: {
          'game-1': {
            folderPath: 'C:\\Games\\G1',
            exePath: 'C:\\Games\\G1\\g.exe',
            playtime: 100,
            lastPlayed: 100,
          },
        },
      })
    );
    const postCtx: LibraryActionContext = {
      targetPlatform: 'win32',
      logger,
      isDegraded: () => degraded,
      loadDB: async () => {
        degraded = true;
        return dbAfterLoad;
      },
      persistDbDirectly: persistSpy,
      saveDB: persistSpy,
    };
    await expect(finalizeTrackedSession(postCtx, 'game-1', 1000, 2000)).rejects.toThrow(
      'Database is in degraded state'
    );
    expect(persistSpy).not.toHaveBeenCalled();
    expect(dbAfterLoad.games['game-1'].playtime).toBe(100);
    expect(logger.warnCalls).toHaveLength(2);
  });

  it('resolves targets across 4-tier priority order and db.archivedGames on win32 and linux using COW', async () => {
    const winLogicalRecordA = {
      gameKey: 'C:\\Games\\RJ999999_v1',
      name: 'RJ999999 Game',
      folderPath: 'C:\\Games\\RJ999999_v1',
      exePath: 'C:\\Games\\RJ999999_v1\\Game.exe',
      playtime: 100,
      lastPlayed: 10,
    };
    const winLogicalRecordB = {
      gameKey: 'C:\\Games\\RJ999999_v2',
      name: 'RJ999999 Game',
      folderPath: 'C:\\Games\\RJ999999_v2',
      exePath: 'C:\\Games\\RJ999999_v2\\Game.exe',
      playtime: 200,
      lastPlayed: 20,
    };
    const logicalId = buildLogicalGameId(winLogicalRecordB);

    const winHarness = makeCowContext(
      makeBaseDb({
        games: {
          'C:\\Games\\ExactGame': {
            gameKey: 'C:\\Games\\ExactGame',
            folderPath: 'C:\\Games\\ExactGame',
            exePath: 'C:\\Games\\ExactGame\\game.exe',
            playtime: 0,
            lastPlayed: 0,
          },
          'C:\\Games\\MovedKey': {
            gameKey: 'C:\\Games\\MovedKey',
            folderPath: 'C:\\Games\\MovedKey',
            exePath: 'C:\\Games\\MovedTarget\\play.exe',
            playtime: 0,
            lastPlayed: 0,
          },
          [winLogicalRecordA.gameKey]: winLogicalRecordA,
          [winLogicalRecordB.gameKey]: winLogicalRecordB,
        },
        archivedGames: {
          'C:\\Games\\ArchivedOnly': {
            gameKey: 'C:\\Games\\ArchivedOnly',
            folderPath: 'C:\\Games\\ArchivedOnly',
            exePath: 'C:\\Games\\ArchivedOnly\\game.exe',
            playtime: 500,
            lastPlayed: 50,
            archivedAt: 100,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'C:\\Games\\ArchivedOnly',
          },
        },
      }),
      { targetPlatform: 'win32' }
    );

    expect(
      await finalizeTrackedSession(winHarness.ctx, 'C:\\Games\\ExactGame', 100, 1000)
    ).toEqual({
      committed: true,
      targetKey: 'C:\\Games\\ExactGame',
      targetBucket: 'games',
    });

    expect(
      await finalizeTrackedSession(winHarness.ctx, 'c:/games/exactgame', 200, 2000)
    ).toEqual({
      committed: true,
      targetKey: 'C:\\Games\\ExactGame',
      targetBucket: 'games',
    });
    expect(winHarness.getDb().games['C:\\Games\\ExactGame'].playtime).toBe(300);

    expect(
      await finalizeTrackedSession(
        winHarness.ctx,
        'C:\\Games\\OldKey',
        400,
        3000,
        'c:/games/movedtarget/play.exe'
      )
    ).toEqual({
      committed: true,
      targetKey: 'C:\\Games\\MovedKey',
      targetBucket: 'games',
    });
    expect(winHarness.getDb().games['C:\\Games\\MovedKey'].playtime).toBe(400);

    expect(
      await finalizeTrackedSession(
        winHarness.ctx,
        logicalId,
        500,
        4000,
        'c:/games/rj999999_v2/game.exe'
      )
    ).toEqual({
      committed: true,
      targetKey: 'C:\\Games\\RJ999999_v2',
      targetBucket: 'games',
    });
    expect(winHarness.getDb().games['C:\\Games\\RJ999999_v2'].playtime).toBe(700);
    expect(winHarness.getDb().games['C:\\Games\\RJ999999_v1'].playtime).toBe(100);

    expect(
      await finalizeTrackedSession(winHarness.ctx, 'c:/games/archivedonly', 600, 5000)
    ).toEqual({
      committed: true,
      targetKey: 'C:\\Games\\ArchivedOnly',
      targetBucket: 'archivedGames',
    });
    expect(winHarness.getDb().archivedGames['C:\\Games\\ArchivedOnly'].playtime).toBe(1100);

    const linuxHarness = makeCowContext(
      makeBaseDb({
        config: {
          libraryPaths: ['/home/user/Games'],
          libraryPath: '/home/user/Games',
          maxDepth: 5,
          autoLaunch: false,
          minimizeToTray: false,
        },
        games: {
          '/home/user/Games/MyGame': {
            gameKey: '/home/user/Games/MyGame',
            folderPath: '/home/user/Games/MyGame',
            exePath: '/home/user/Games/MyGame/game.sh',
            playtime: 100,
            lastPlayed: 10,
          },
        },
      }),
      { targetPlatform: 'linux' }
    );

    expect(
      await finalizeTrackedSession(
        linuxHarness.ctx,
        '/home/user/Games/mygame',
        500,
        2000,
        '/home/user/Games/MyGame/Game.sh'
      )
    ).toEqual({ committed: false, reason: 'game-not-found' });

    expect(
      await finalizeTrackedSession(linuxHarness.ctx, '/home/user/Games/MyGame/', 500, 2000)
    ).toEqual({
      committed: true,
      targetKey: '/home/user/Games/MyGame',
      targetBucket: 'games',
    });
    expect(linuxHarness.getDb().games['/home/user/Games/MyGame'].playtime).toBe(600);
  });
});
