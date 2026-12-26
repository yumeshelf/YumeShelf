import { describe, it, expect, vi } from 'vitest';
import { normalizePathForComparison } from '@yumeshelf/engine';
import {
  CURRENT_SCHEMA_VERSION,
  buildArchiveRestoreMap,
  buildLogicalGames,
  createLibraryStore,
  loadGamesForConfig,
  mergeGameAddons,
  normalizeGameAddons,
  normalizeGameRecord,
  pruneAddonFromAllGames,
  removeGameAddonConfig,
  setGameAddonConfig,
  type ILibraryFileSystem,
  type LibraryActionContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
import { createRecordingLogger } from './helpers/recording-logger.js';

function makeVirtualFs(files: Record<string, { isDir?: boolean; content?: string }>) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const entries = new Map<string, { isDir?: boolean; content?: string }>();
  for (const [k, v] of Object.entries(files)) {
    entries.set(norm(k), v);
  }
  const exists = (p: string) => {
    const np = norm(p);
    if (entries.has(np)) return true;
    for (const k of entries.keys()) {
      if (k.startsWith(`${np}/`)) return true;
    }
    return false;
  };
  const getEntry = (p: string) => {
    const np = norm(p);
    if (entries.has(np)) return entries.get(np)!;
    if (exists(np)) return { isDir: true };
    return null;
  };
  const fs: ILibraryFileSystem = {
    writeFile: vi.fn(async () => {}),
    stat: vi.fn(async (p: string) => {
      const e = getEntry(p);
      if (!e) {
        const err = Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
        throw err;
      }
      return {
        isFile: () => !e.isDir,
        isDirectory: () => Boolean(e.isDir),
        mtimeMs: 1000,
        birthtimeMs: 1000,
        size: e.content ? e.content.length : 0,
      };
    }),
    readdir: vi.fn(async (dir: string, opts?: { withFileTypes?: boolean }) => {
      const ndir = norm(dir);
      const prefix = `${ndir}/`;
      const names = new Set<string>();
      const dirents: Array<{ name: string; isFile: () => boolean; isDirectory: () => boolean }> = [];
      for (const [k, v] of entries.entries()) {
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
    }),
    readFile: (async (p: string, encoding?: BufferEncoding) => {
      const e = getEntry(p);
      if (!e || e.isDir) {
        const err = Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
        throw err;
      }
      const buf = Buffer.from(e.content || '');
      return encoding ? buf.toString(encoding) : buf;
    }) as ILibraryFileSystem['readFile'],
    exists: vi.fn(async (p: string) => exists(p)),
  };
  return { fs };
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

describe('game.addons persistence, normalization & uninstall pruning', () => {
  describe('normalizeGameAddons', () => {
    it('drops non-arrays, empty results, whitespace-only/polluted addonIds, non-plain-object settings, and non-finite numbers while preserving 0/-1/finite floats', () => {
      expect(normalizeGameAddons(undefined)).toBeUndefined();
      expect(normalizeGameAddons(null)).toBeUndefined();
      expect(normalizeGameAddons({})).toBeUndefined();
      expect(normalizeGameAddons([])).toBeUndefined();

      const pollutedSettings = JSON.parse(
        '{"__proto__":"evil","constructor":"bad","prototype":"bad","zero":0,"neg":-1,"flt":1.5,"label":"ok","flag":false,"nested":{"a":1},"arr":[1]}'
      ) as Record<string, unknown>;
      pollutedSettings.nanVal = Number.NaN;
      pollutedSettings.infVal = Number.POSITIVE_INFINITY;
      pollutedSettings.negInfVal = Number.NEGATIVE_INFINITY;

      const raw = [
        null,
        'not-an-object',
        { addonId: '', enabled: true },
        { addonId: '   ', enabled: true },
        { addonId: '__proto__', enabled: true },
        { addonId: 'constructor', enabled: true },
        { addonId: 'prototype', enabled: true },
        { addonId: 'missing-enabled' },
        { addonId: 'addon-alpha', enabled: true, settings: pollutedSettings },
        { addonId: 'addon-alpha', enabled: false, settings: { zero: 99 } },
        { addonId: 'addon-array-settings', enabled: false, settings: ['a'] },
        { addonId: 'addon-null-settings', enabled: true, settings: null },
      ];

      const normalized = normalizeGameAddons(raw);
      expect(normalized).toEqual([
        {
          addonId: 'addon-alpha',
          enabled: true,
          settings: {
            zero: 0,
            neg: -1,
            flt: 1.5,
            label: 'ok',
            flag: false,
          },
        },
        {
          addonId: 'addon-array-settings',
          enabled: false,
        },
        {
          addonId: 'addon-null-settings',
          enabled: true,
        },
      ]);
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    });

    it('normalizes and deduplicates addons across normalizeGameRecord and buildLogicalGames without leaking invalid entries', () => {
      const rec1 = normalizeGameRecord('FolderA/RJ123456', {
        folderPath: 'D:/Games/FolderA/RJ123456',
        exePath: 'D:/Games/FolderA/RJ123456/Game.exe',
        lastPlayed: 5000,
        addons: [
          { addonId: 'xunity', enabled: false, settings: { lang: 'en', bad: Number.NaN } },
          { addonId: '   ', enabled: true },
        ],
      });
      const rec2 = normalizeGameRecord('FolderB/RJ123456', {
        folderPath: 'D:/Games/FolderB/RJ123456',
        exePath: 'D:/Games/FolderB/RJ123456/Game.exe',
        lastPlayed: 1000,
        addons: [
          { addonId: 'xunity', enabled: true, settings: { lang: 'ja' } },
          { addonId: 'bg-hook', enabled: true },
        ],
      });

      const logical = buildLogicalGames([rec2, rec1]);
      expect(logical).toHaveLength(1);
      expect(logical[0].addons).toEqual([
        { addonId: 'xunity', enabled: false, settings: { lang: 'en' } },
        { addonId: 'bg-hook', enabled: true },
      ]);
    });
  });

  describe('createLibraryStore addon actions, serialization & COW rollback', () => {
    it('persists setGameAddonConfig and removeGameAddonConfig across logical groups, returns updated GameAddonConfig[], and deletes addons property on last removal', async () => {
      let dbState = makeBaseDb({
        games: {
          'DupA/RJ999888': {
            folderPath: 'D:/Games/DupA/RJ999888',
            exePath: 'D:/Games/DupA/RJ999888/Game.exe',
          },
          'DupB/RJ999888': {
            folderPath: 'D:/Games/DupB/RJ999888',
            exePath: 'D:/Games/DupB/RJ999888/Game.exe',
          },
        },
      });

      const saveDB = vi.fn(async (nextDb: LibraryDatabase) => {
        dbState = nextDb;
      });
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB,
      });

      const res1 = await store.setGameAddonConfig('DupA/RJ999888', {
        addonId: 'bepinex-shim',
        enabled: true,
        settings: { targetFps: 60, overlay: false, tag: 'stable' },
      });
      expect(res1).toEqual([
        {
          addonId: 'bepinex-shim',
          enabled: true,
          settings: { targetFps: 60, overlay: false, tag: 'stable' },
        },
      ]);
      expect(dbState.games['DupA/RJ999888'].addons).toEqual(res1);
      expect(dbState.games['DupB/RJ999888'].addons).toEqual(res1);

      const [res2, res3] = await Promise.all([
        store.setGameAddonConfig('game:id:RJ999888', {
          addonId: 'companion-ocr',
          enabled: true,
        }),
        store.setGameAddonConfig('DupB/RJ999888', {
          addonId: 'bepinex-shim',
          enabled: false,
          settings: { targetFps: 120 },
        }),
      ]);

      expect(res2).toHaveLength(2);
      expect(res3).toEqual([
        {
          addonId: 'bepinex-shim',
          enabled: false,
          settings: { targetFps: 120 },
        },
        {
          addonId: 'companion-ocr',
          enabled: true,
        },
      ]);

      const afterFirstRemove = await store.removeGameAddonConfig('DupA/RJ999888', 'bepinex-shim');
      expect(afterFirstRemove).toEqual([{ addonId: 'companion-ocr', enabled: true }]);

      const afterLastRemove = await store.removeGameAddonConfig('DupA/RJ999888', 'companion-ocr');
      expect(afterLastRemove).toEqual([]);
      expect('addons' in dbState.games['DupA/RJ999888']).toBe(false);
      expect('addons' in dbState.games['DupB/RJ999888']).toBe(false);
    });

    it('rejects polluted keys, whitespace-only addonIds, array settings, and NaN/Infinity write payloads without invoking persistFn', async () => {
      const dbState = makeBaseDb({
        games: {
          Game1: {
            folderPath: 'D:/Games/Game1',
            exePath: 'D:/Games/Game1/Game.exe',
          },
        },
      });

      const persistFn = vi.fn(async () => {});
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: persistFn,
      });

      const pollutedSettingsProto = JSON.parse('{"__proto__":"polluted"}') as Record<string, unknown>;
      const invalidSetCalls: Array<[string, unknown]> = [
        ['__proto__', { addonId: 'valid-addon', enabled: true }],
        ['constructor', { addonId: 'valid-addon', enabled: true }],
        ['prototype', { addonId: 'valid-addon', enabled: true }],
        ['Game1', { addonId: '__proto__', enabled: true }],
        ['Game1', { addonId: 'constructor', enabled: true }],
        ['Game1', { addonId: 'prototype', enabled: true }],
        ['Game1', { addonId: '   ', enabled: true }],
        ['Game1', { addonId: 'valid-addon', enabled: 'yes' }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: ['a'] }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: null }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: pollutedSettingsProto }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { constructor: 'bad' } }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { prototype: 'bad' } }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { badNan: Number.NaN } }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { badInf: Number.POSITIVE_INFINITY } }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { badNegInf: Number.NEGATIVE_INFINITY } }],
        ['Game1', { addonId: 'valid-addon', enabled: true, settings: { nested: { a: 1 } } }],
      ];

      for (const [gameKey, payload] of invalidSetCalls) {
        await expect(
          store.setGameAddonConfig(gameKey, payload as Parameters<typeof store.setGameAddonConfig>[1])
        ).rejects.toThrow();
      }

      await expect(store.removeGameAddonConfig('Game1', '__proto__')).rejects.toThrow();
      await expect(store.removeGameAddonConfig('Game1', '   ')).rejects.toThrow();
      await expect(store.removeGameAddonConfig('__proto__', 'valid-addon')).rejects.toThrow();

      await expect(store.pruneAddonFromAllGames('__proto__')).rejects.toThrow();
      await expect(store.pruneAddonFromAllGames('constructor')).rejects.toThrow();
      await expect(store.pruneAddonFromAllGames('prototype')).rejects.toThrow();
      await expect(store.pruneAddonFromAllGames('   ')).rejects.toThrow();

      expect(persistFn).not.toHaveBeenCalled();
      expect('addons' in dbState.games.Game1).toBe(false);
    });

    it('leaves frozen snapshot untouched and logs error when persistFn throws', async () => {
      const logger = createRecordingLogger();
      const dbState = makeBaseDb({
        games: {
          GameA: {
            folderPath: 'D:/Games/GameA',
            exePath: 'D:/Games/GameA/Game.exe',
            addons: [{ addonId: 'existing-addon', enabled: true, settings: { retries: 2 } }],
          },
          GameNoAddons: {
            folderPath: 'D:/Games/GameNoAddons',
            exePath: 'D:/Games/GameNoAddons/Game.exe',
          },
        },
        archivedGames: {
          ArchivedA: {
            folderPath: 'D:/Games/ArchivedA',
            exePath: 'D:/Games/ArchivedA/Game.exe',
            archivedAt: 100,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'ArchivedA',
            addons: [{ addonId: 'existing-addon', enabled: false }],
          },
        },
      });

      const persistErr = new Error('ENOSPC: disk full');
      const context: LibraryActionContext = {
        loadDB: async () => dbState,
        saveDB: async () => {
          throw persistErr;
        },
        persistDbDirectly: async () => {
          throw persistErr;
        },
        isDegraded: () => false,
        logger,
      };

      await expect(
        setGameAddonConfig(context, 'GameNoAddons', { addonId: 'new-addon', enabled: true })
      ).rejects.toThrow('ENOSPC');
      expect('addons' in dbState.games.GameNoAddons).toBe(false);

      await expect(
        setGameAddonConfig(context, 'GameA', {
          addonId: 'existing-addon',
          enabled: false,
          settings: { retries: 9 },
        })
      ).rejects.toThrow('ENOSPC');
      expect(dbState.games.GameA.addons).toEqual([
        { addonId: 'existing-addon', enabled: true, settings: { retries: 2 } },
      ]);

      await expect(removeGameAddonConfig(context, 'GameA', 'existing-addon')).rejects.toThrow(
        'ENOSPC'
      );
      expect(dbState.games.GameA.addons).toEqual([
        { addonId: 'existing-addon', enabled: true, settings: { retries: 2 } },
      ]);

      await expect(pruneAddonFromAllGames(context, 'existing-addon')).rejects.toThrow('ENOSPC');
      expect(dbState.games.GameA.addons).toEqual([
        { addonId: 'existing-addon', enabled: true, settings: { retries: 2 } },
      ]);
      expect(dbState.archivedGames.ArchivedA.addons).toEqual([
        { addonId: 'existing-addon', enabled: false },
      ]);

      expect(logger.errorCalls).toHaveLength(4);
      expect(logger.errorCalls[0]).toEqual({
        level: 'error',
        message: '[LIBRARY_STATE][SET_GAME_ADDON_CONFIG] Failed to persist mutation:',
        context: { gameKey: 'GameNoAddons', addonId: 'new-addon', error: persistErr },
      });
      expect(logger.errorCalls[2]).toEqual({
        level: 'error',
        message: '[LIBRARY_STATE][REMOVE_GAME_ADDON_CONFIG] Failed to persist mutation:',
        context: { gameKey: 'GameA', addonId: 'existing-addon', error: persistErr },
      });
      expect(logger.errorCalls[3]).toEqual({
        level: 'error',
        message: '[LIBRARY_STATE][PRUNE_ADDON_FROM_ALL_GAMES] Failed to persist mutation:',
        context: { addonId: 'existing-addon', error: persistErr },
      });
    });

    it('prunes uninstalled addonId across db.games and db.archivedGames, skips persistFn when prunedCount === 0, enforces assertNotDegraded, and prevents buildArchiveRestoreMap resurrection', async () => {
      const logger = createRecordingLogger();
      let dbState = makeBaseDb({
        games: {
          GameSingle: {
            folderPath: 'D:/Games/GameSingle',
            exePath: 'D:/Games/GameSingle/Game.exe',
            addons: [{ addonId: 'uninstalled-addon', enabled: true }],
          },
          GameMulti: {
            folderPath: 'D:/Games/GameMulti',
            exePath: 'D:/Games/GameMulti/Game.exe',
            addons: [
              { addonId: 'uninstalled-addon', enabled: true },
              { addonId: 'kept-addon', enabled: true, settings: { mode: 'fast' } },
            ],
          },
        },
        archivedGames: {
          ArchivedSingle: {
            folderPath: 'D:/Games/RJ555666',
            exePath: 'D:/Games/RJ555666/Game.exe',
            folderName: 'RJ555666',
            archivedAt: 1000,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'ArchivedSingle',
            addons: [{ addonId: 'uninstalled-addon', enabled: true }],
          },
        },
      });

      const persistFn = vi.fn(async (nextDb: LibraryDatabase) => {
        dbState = nextDb;
      });
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        logger,
        loadDB: async () => dbState,
        saveDB: persistFn,
      });

      await store.pruneAddonFromAllGames('never-used-addon');
      expect(persistFn).not.toHaveBeenCalled();

      await store.pruneAddonFromAllGames('uninstalled-addon');
      expect(persistFn).toHaveBeenCalledTimes(1);
      expect('addons' in dbState.games.GameSingle).toBe(false);
      expect(dbState.games.GameMulti.addons).toEqual([
        { addonId: 'kept-addon', enabled: true, settings: { mode: 'fast' } },
      ]);
      expect('addons' in dbState.archivedGames.ArchivedSingle).toBe(false);

      const restoreMap = buildArchiveRestoreMap({
        candidates: [{ folderPath: 'D:/Games/Moved_RJ555666', exePath: 'D:/Games/Moved_RJ555666/Game.exe' }],
        archivedGames: dbState.archivedGames,
        targetPlatform: 'win32',
      });
      const restoredEntry = restoreMap.get(
        normalizePathForComparison('D:/Games/Moved_RJ555666', 'win32')
      );
      expect(restoredEntry).toBeDefined();
      expect('addons' in restoredEntry!.record).toBe(false);

      const { fs } = makeVirtualFs({
        'D:/Games': { isDir: true },
        'D:/Games/RJ555666': { isDir: true },
        'D:/Games/RJ555666/Game.exe': { content: 'exe' },
      });
      const scannedGames = await loadGamesForConfig(
        {
          fs,
          targetPlatform: 'win32',
          loadDB: async () => dbState,
          saveDB: persistFn,
          categoryState: { loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }) },
        },
        dbState.config,
        'win32'
      );
      const restoredLogical = scannedGames.find((g) => g.gameKey === 'RJ555666');
      expect(restoredLogical).toBeDefined();
      expect(restoredLogical!.addons).toBeUndefined();
      expect('addons' in dbState.games.RJ555666).toBe(false);

      await expect(
        pruneAddonFromAllGames(
          {
            loadDB: async () => dbState,
            saveDB: persistFn,
            isDegraded: () => true,
            logger,
          },
          'kept-addon'
        )
      ).rejects.toThrow('Database is in degraded state');
      expect(logger.warnCalls).toContainEqual({
        level: 'warn',
        message: '[LIBRARY_STATE][PRUNE_ADDON_FROM_ALL_GAMES] Operation aborted: database is in DEGRADED state',
        context: { gameKey: 'kept-addon' },
      });
    });

    it('preserves normalized addons when addManualGameCore updates an existing game record', async () => {
      const { fs } = makeVirtualFs({
        'D:/Games': { isDir: true },
        'D:/Games/ManualGame': { isDir: true },
        'D:/Games/ManualGame/CustomLauncher.exe': { content: 'MZ-stub' },
      });
      let dbState = makeBaseDb({
        games: {
          ManualGame: {
            folderPath: 'D:/Games/ManualGame',
            exePath: 'D:/Games/ManualGame/Old.exe',
            addons: [
              { addonId: 'preserved-addon', enabled: true, settings: { fps: 144, bad: Number.NaN } },
              { addonId: '   ', enabled: true },
            ],
          },
        },
      });

      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: async (nextDb: LibraryDatabase) => {
          dbState = nextDb;
        },
      });

      const res = await store.addManualGameCore('D:/Games/ManualGame/CustomLauncher.exe', {
        targetPlatform: 'win32',
      });
      expect(res.ok).toBe(true);
      expect(dbState.games.ManualGame.addons).toEqual([
        { addonId: 'preserved-addon', enabled: true, settings: { fps: 144 } },
      ]);
      expect(res.game?.addons).toEqual([
        { addonId: 'preserved-addon', enabled: true, settings: { fps: 144 } },
      ]);
    });

    it('preserves explicit boolean cleanOnExit across setGameAddonConfig, cloneAddonEntry, normalizeGameAddons, and mergeGameAddons while omitting inherit/invalid', async () => {
      let dbState = makeBaseDb({
        games: {
          Game1: {
            folderPath: 'D:/Games/Game1',
            exePath: 'D:/Games/Game1/Game.exe',
          },
        },
      });
      const store = createLibraryStore({
        categoryState: null,
        defaultGamesDir: 'D:/Games',
        fs: null,
        dbFilePath: '',
        targetPlatform: 'win32',
        loadDB: async () => dbState,
        saveDB: async (nextDb: LibraryDatabase) => {
          dbState = nextDb;
        },
      });

      const res1 = await store.setGameAddonConfig('Game1', {
        addonId: 'addon-a',
        enabled: true,
        cleanOnExit: true,
      });
      expect(res1).toEqual([{ addonId: 'addon-a', enabled: true, cleanOnExit: true }]);
      expect(dbState.games.Game1.addons).toEqual([
        { addonId: 'addon-a', enabled: true, cleanOnExit: true },
      ]);

      const res2 = await store.setGameAddonConfig('Game1', {
        addonId: 'addon-b',
        enabled: true,
        settings: { lang: 'en' },
        cleanOnExit: false,
      });
      expect(res2).toEqual([
        { addonId: 'addon-a', enabled: true, cleanOnExit: true },
        { addonId: 'addon-b', enabled: true, settings: { lang: 'en' }, cleanOnExit: false },
      ]);

      const res3 = await store.setGameAddonConfig('Game1', {
        addonId: 'addon-a',
        enabled: true,
        cleanOnExit: 'inherit',
      });
      const entryA = res3.find((e) => e.addonId === 'addon-a');
      expect(entryA).toEqual({ addonId: 'addon-a', enabled: true });
      expect('cleanOnExit' in entryA!).toBe(false);

      expect(
        normalizeGameAddons([
          { addonId: 'x', enabled: true, cleanOnExit: true },
          { addonId: 'y', enabled: false, cleanOnExit: 'inherit' },
          { addonId: 'z', enabled: true, settings: { k: 'v' }, cleanOnExit: false },
          { addonId: 'w', enabled: true, cleanOnExit: 'invalid' },
        ])
      ).toEqual([
        { addonId: 'x', enabled: true, cleanOnExit: true },
        { addonId: 'y', enabled: false },
        { addonId: 'z', enabled: true, settings: { k: 'v' }, cleanOnExit: false },
        { addonId: 'w', enabled: true },
      ]);
      expect(
        mergeGameAddons(
          [{ addonId: 'm1', enabled: true, cleanOnExit: true }],
          [{ addonId: 'm2', enabled: false, cleanOnExit: false }]
        )
      ).toEqual([
        { addonId: 'm1', enabled: true, cleanOnExit: true },
        { addonId: 'm2', enabled: false, cleanOnExit: false },
      ]);
    });
  });
});
