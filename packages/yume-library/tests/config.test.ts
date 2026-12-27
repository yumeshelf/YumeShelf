import { describe, expect, it, vi } from 'vitest';
import {
  addLibraryPath,
  changeLibraryPath,
  createLibraryStore,
  normalizeLibraryConfigShape,
  removeLibraryPath,
  resolveLibraryConfig,
  resolveLibraryFolderToOpen,
  setFolderAlias,
  setupLibrary,
  updateLibraryConfig,
  type CategoryState,
  type LibraryConfig,
  type LibraryConfigManagerContext,
  type LibraryDatabase,
} from '@yumeshelf/library';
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

interface TestContextOptions {
  readonly isDegraded?: boolean;
  readonly degradeDuringLoad?: boolean;
  readonly saveShouldFail?: boolean;
  readonly saveError?: unknown;
  readonly targetPlatform?: 'win32' | 'linux' | 'darwin';
  readonly defaultGamesDir?: string;
  readonly existingPaths?: readonly string[];
  readonly pickerPaths?: readonly string[] | undefined;
  readonly pickerShouldReject?: boolean;
  readonly games?: LibraryDatabase['games'];
  readonly archivedGames?: LibraryDatabase['archivedGames'];
  readonly hiddenGames?: LibraryDatabase['hiddenGames'];
  readonly categoryStateData?: CategoryState;
  readonly freezeDb?: boolean;
}

function createTestContext(
  initialConfig: Partial<LibraryConfig> = {},
  options: TestContextOptions = {}
) {
  let currentDb: LibraryDatabase = {
    schemaVersion: 5,
    config: {
      libraryPaths: ['/games/a', '/games/b'],
      libraryPath: '/games/a',
      maxDepth: 5,
      autoLaunch: false,
      minimizeToTray: false,
      folderAliases: {},
      ...initialConfig,
    },
    games: options.games ?? {},
    archivedGames: options.archivedGames ?? {},
    ...(options.hiddenGames ? { hiddenGames: options.hiddenGames } : {}),
    committedSessionIds: [],
  };

  let degraded = options.isDegraded ?? false;
  let catState: CategoryState = options.categoryStateData ?? {
    version: 1,
    tree: [],
    assignments: {},
  };
  const logger = createRecordingLogger();

  const categoryState = {
    loadCategoryState: vi.fn(async () => createDeepFrozen(structuredClone(catState)) as CategoryState),
    saveCategoryState: vi.fn(async (next: CategoryState) => {
      catState = structuredClone(next);
    }),
    isDegraded: () => false,
  };

  const fs = {
    writeFile: vi.fn(async () => {}),
    exists: vi.fn(async (p: string) =>
      options.existingPaths ? options.existingPaths.includes(p) : true
    ),
    mkdir: vi.fn(async () => {}),
  };

  const folderPicker = vi.fn(async () => {
    if (options.pickerShouldReject) {
      throw new Error('Native dialog failed');
    }
    return options.pickerPaths;
  });

  const loadDB = vi.fn(async () => {
    if (options.degradeDuringLoad) {
      degraded = true;
    }
    const snapshot = structuredClone(currentDb);
    return options.freezeDb ? (createDeepFrozen(snapshot) as LibraryDatabase) : snapshot;
  });

  const saveDB = vi.fn(async (nextDb: LibraryDatabase) => {
    if (options.saveShouldFail) {
      throw options.saveError ?? new Error('Simulated write failure');
    }
    currentDb = structuredClone(nextDb);
  });

  const context: LibraryConfigManagerContext & {
    getDb: () => LibraryDatabase;
    getCategoryState: () => CategoryState;
    logger: ReturnType<typeof createRecordingLogger>;
    fs: typeof fs;
    folderPicker: typeof folderPicker;
    loadDB: typeof loadDB;
    saveDB: typeof saveDB;
    categoryState: typeof categoryState;
  } = {
    defaultGamesDir: options.defaultGamesDir ?? '/default/games',
    targetPlatform: options.targetPlatform,
    isDegraded: () => degraded,
    categoryState,
    fs,
    folderPicker,
    logger,
    loadDB,
    saveDB,
    getDb: () => currentDb,
    getCategoryState: () => catState,
  };

  return context;
}

describe('updateLibraryConfig - Permutation Defense, Immutability & Redaction', () => {
  it('rejects update immediately if degraded at entry or post-loadDB', async () => {
    const ctx1 = createTestContext({}, { isDegraded: true });
    await expect(updateLibraryConfig(ctx1, { maxDepth: 4 })).rejects.toThrow(
      'Database is in degraded state'
    );
    expect(ctx1.loadDB).not.toHaveBeenCalled();

    const ctx2 = createTestContext({}, { degradeDuringLoad: true });
    await expect(updateLibraryConfig(ctx2, { maxDepth: 4 })).rejects.toThrow(
      'Database is in degraded state'
    );
    expect(ctx2.saveDB).not.toHaveBeenCalled();
  });

  it('ignores legacy singular libraryPath without mutating caller updates object', async () => {
    const ctx = createTestContext({ libraryPaths: ['/games/a'] }, { freezeDb: true });
    const updates = { libraryPath: '/injected/root', maxDepth: 3 } as Partial<LibraryConfig>;

    const result = await updateLibraryConfig(ctx, updates, 'linux');

    expect(updates.libraryPath).toBe('/injected/root');
    expect(result.libraryPaths).toEqual(['/games/a']);
    expect(result.libraryPath).toBe('/games/a');
    expect(result.maxDepth).toBe(3);
  });

  it('validates updates.libraryPaths array, illegal characters, and bijective permutations', async () => {
    const ctx = createTestContext();

    await expect(
      updateLibraryConfig(ctx, { libraryPaths: 'not-array' as unknown as string[] })
    ).rejects.toThrow('Invalid libraryPaths: expected non-empty array of non-empty path strings');
    await expect(updateLibraryConfig(ctx, { libraryPaths: [] })).rejects.toThrow(
      'Invalid libraryPaths: expected non-empty array of non-empty path strings'
    );
    await expect(
      updateLibraryConfig(ctx, { libraryPaths: ['/valid/path\0'] })
    ).rejects.toThrow('Invalid libraryPaths: path contains illegal characters');
    expect(
      ctx.logger.warnCalls.some(
        (e) =>
          e.message ===
            '[SECURITY][CONFIG_PATH_INJECTION] Blocked invalid path containing illegal characters or invalid type in updateLibraryConfig:' &&
          e.context?.path === '/valid/path\0'
      )
    ).toBe(true);

    const emptyCtx = createTestContext({ libraryPaths: [] });
    await expect(
      updateLibraryConfig(emptyCtx, { libraryPaths: ['/games/a'] }, 'linux')
    ).rejects.toThrow('Cannot reorder empty libraryPaths configuration');

    await expect(
      updateLibraryConfig(ctx, { libraryPaths: ['/games/a', '/games/a'] }, 'linux')
    ).rejects.toThrow('Duplicate libraryPaths in permutation');

    await expect(
      updateLibraryConfig(ctx, { libraryPaths: ['/games/a'] }, 'linux')
    ).rejects.toThrow('Invalid libraryPaths permutation length');

    await expect(
      updateLibraryConfig(ctx, { libraryPaths: ['/games/a', '/etc/shadow'] }, 'linux')
    ).rejects.toThrow('Unauthorized libraryPath in permutation');

    const reordered = await updateLibraryConfig(
      ctx,
      { libraryPaths: ['/games/b', '/games/a'] },
      'linux'
    );
    expect(reordered.libraryPaths).toEqual(['/games/b', '/games/a']);
    expect(reordered.libraryPath).toBe('/games/b');

    const winCtx = createTestContext(
      { libraryPaths: ['D:/Games/A', 'D:/Games/B'] },
      { targetPlatform: 'win32' }
    );
    const winReordered = await updateLibraryConfig(
      winCtx,
      { libraryPaths: ['d:\\games\\b', 'D:\\GAMES\\A'] },
      'win32'
    );
    expect(winReordered.libraryPaths).toEqual(['d:\\games\\b', 'D:\\GAMES\\A']);
  });

  it('validates and deep-merges folderAliases with prototype guards and containment checks', async () => {
    const ctx = createTestContext({
      libraryPaths: ['/games'],
      folderAliases: { '/games/sub': 'Existing', '/orphaned/tombstone': 'Keep' },
    });

    await expect(
      updateLibraryConfig(ctx, { folderAliases: null as unknown as Record<string, string> })
    ).rejects.toThrow('Invalid folderAliases: expected plain object');

    const updates = JSON.parse(
      '{"folderAliases":{"__proto__":"p","constructor":"c","prototype":"pr","/games/sub":"Updated","/games/bad\\u0000":"bad","/orphaned/tombstone":"UpdatedTomb"}}'
    ) as Partial<LibraryConfig>;
    const result = await updateLibraryConfig(ctx, updates, 'linux');
    expect(result.folderAliases).toEqual({
      '/games/sub': 'Updated',
      '/orphaned/tombstone': 'UpdatedTomb',
    });

    await expect(
      updateLibraryConfig(ctx, { folderAliases: { '/outside/path': 'Outside' } }, 'linux')
    ).rejects.toThrow('Unauthorized folder alias key outside library roots');
  });

  it('validates preferredLocale at ingress (rejecting traversal/over-length, preserving valid tags)', () => {
    const logger = createRecordingLogger();

    for (const valid of ['vi', 'ja', 'en-US', 'zh-Hant']) {
      expect(normalizeLibraryConfigShape({ preferredLocale: valid }, 'linux', logger).preferredLocale).toBe(
        valid
      );
    }
    expect(logger.debugCalls.length).toBe(0);

    for (const invalid of ['../etc/passwd', 'en/../../secret', 'a'.repeat(36), 'en_US', '123']) {
      expect(
        normalizeLibraryConfigShape({ preferredLocale: invalid }, 'linux', logger).preferredLocale
      ).toBeUndefined();
    }
    expect(logger.debugCalls.length).toBe(5);
    const serialized = JSON.stringify(logger.debugCalls);
    expect(serialized).not.toContain('passwd');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('a'.repeat(36));
  });

  it('strips unexpected fields and preserves whitelisted add-on & translation settings', async () => {
    const ctx = createTestContext({ libraryPaths: ['/games'] });
    const result = await updateLibraryConfig(
      ctx,
      {
        telemetryEnabled: true,
        titleDisplayMode: 'legacy_folder',
        displayProductCodes: true,
        preferredLocale: 'ja',
        maxDepth: 3,
        autoLaunch: 'minimized',
        minimizeToTray: true,
        exposeBetaOptions: true,
        addonCleanOnExitMode: 'always',
        addonMarketplaceAutoFilterByEngine: true,
        addonShowIncompatibleByDefault: true,
        saveEditorTranslation: {
          provider: 'azure',
          apiKey: 'SECRET_AZ',
          azure: { region: 'eastus' },
        } as unknown as LibraryConfig['saveEditorTranslation'],
        unauthorizedField: 'blocked',
      } as Partial<LibraryConfig>,
      'linux'
    );

    expect((result as unknown as Record<string, unknown>).unauthorizedField).toBeUndefined();
    expect(result.addonCleanOnExitMode).toBe('always');
    expect(result.addonMarketplaceAutoFilterByEngine).toBe(true);
    expect(result.addonShowIncompatibleByDefault).toBe(true);
    expect(result.saveEditorTranslation).toEqual({
      provider: 'azure',
      azure: { region: 'eastus' },
    });
    expect(JSON.stringify(result)).not.toContain('SECRET_AZ');
  });

  it('redacts es3Password variants in sanitized updates and scrubs secrets from err.message, err.stack, and err.cause', async () => {
    const secret = 'demo-key-value';
    const causeErr = new Error(`nested failure carrying ${secret}`);
    causeErr.stack = `Error: nested\n  at ${secret}`;
    const primaryErr = new Error(`disk failure with ${secret}`, { cause: causeErr });
    primaryErr.stack = `Error: primary ${secret}`;

    const ctx = createTestContext({}, { saveShouldFail: true, saveError: primaryErr });

    await expect(
      updateLibraryConfig(
        ctx,
        {
          saveEditorTranslation: {
            provider: 'azure',
            es3Password: secret,
            es3password: secret,
            es3_password: secret,
            'es3-password': secret,
          } as unknown as LibraryConfig['saveEditorTranslation'],
          // Also verify non-whitelisted sensitive variants are scrubbed from error chains
          es3Password: secret,
          es3password: secret,
          es3_password: secret,
          'es3-password': secret,
        } as Partial<LibraryConfig>,
        'linux'
      )
    ).rejects.toThrow('disk failure');

    expect(ctx.logger.errorCalls.length).toBe(1);
    const errEntry = ctx.logger.errorCalls[0];
    expect(errEntry.message).toBe(
      '[LIBRARY_STATE][CONFIG_UPDATE] Failed to persist configuration updates:'
    );

    const loggedErr = errEntry.context?.error as Error & { cause?: Error };
    expect(loggedErr.message).not.toContain(secret);
    expect(loggedErr.message).toContain('[REDACTED]');
    expect(loggedErr.stack).not.toContain(secret);
    expect(loggedErr.cause?.message).not.toContain(secret);
    expect(loggedErr.cause?.stack).not.toContain(secret);

    const updatesWithVariants = {
      saveEditorTranslation: {
        provider: 'azure',
        nested: [
          {
            es3Password: secret,
            es3password: secret,
            es3_password: secret,
            'es3-password': secret,
          },
        ],
      },
    } as unknown as Partial<LibraryConfig>;

    const ctx2 = createTestContext({}, { saveShouldFail: true, saveError: new Error(`err ${secret}`) });
    await expect(updateLibraryConfig(ctx2, updatesWithVariants, 'linux')).rejects.toThrow();
    const serialized = JSON.stringify(ctx2.logger.errorCalls[0].context?.error);
    expect(serialized).not.toContain(secret);
  });

  it('redacts es3Password, es3password, es3_password, and es3-password keys to [REDACTED] inside logged updates payload', async () => {
    const secret = 'demo-key-value';
    const ctx = createTestContext({}, { saveShouldFail: true, saveError: new Error(`fail ${secret}`) });

    await expect(
      updateLibraryConfig(
        ctx,
        {
          folderAliases: {
            '/games/a/es3Password': 'alias1',
          },
          saveEditorTranslation: {
            provider: 'azure',
            apiKey: secret,
          } as unknown as LibraryConfig['saveEditorTranslation'],
          es3Password: secret,
          es3password: secret,
          es3_password: secret,
          'es3-password': secret,
        } as Partial<LibraryConfig>,
        'linux'
      )
    ).rejects.toThrow();

    const serializedUpdates = JSON.stringify(ctx.logger.errorCalls[0].context?.updates);
    expect(serializedUpdates).not.toContain(secret);
    const loggedError = ctx.logger.errorCalls[0].context?.error as Error;
    expect(loggedError.message).not.toContain(secret);
    expect(loggedError.message).toContain('[REDACTED]');
  });
});

describe('Library Path Mutation Seams, setFolderAlias & resolveLibraryConfig', () => {
  it('setupLibrary creates missing default dir via async fs.mkdir and handles custom picker & rollback on deep-frozen DB', async () => {
    const defaultCtx = createTestContext(
      {},
      { defaultGamesDir: '/auto/created/games', existingPaths: [], freezeDb: true }
    );
    const created = await setupLibrary(defaultCtx, 'default', 'linux');
    expect(defaultCtx.fs.mkdir).toHaveBeenCalledWith('/auto/created/games', { recursive: true });
    expect(created?.libraryPaths).toEqual(['/auto/created/games']);

    const rejectCtx = createTestContext({}, { pickerShouldReject: true });
    expect(await setupLibrary(rejectCtx, 'custom', 'linux')).toBeNull();
    expect(
      rejectCtx.logger.errorCalls.some(
        (e) => e.message === '[LIBRARY_STATE][DIRECTORY_PICKER] Native directory open dialog failed:'
      )
    ).toBe(true);

    const failCtx = createTestContext(
      { libraryPaths: ['/games/original'], libraryPath: '/games/original' },
      {
        pickerPaths: ['/games/new'],
        saveShouldFail: true,
        freezeDb: true,
        categoryStateData: { version: 1, tree: [], assignments: { 'game-1': ['cat-1'] } },
      }
    );
    await expect(setupLibrary(failCtx, 'custom', 'linux')).rejects.toThrow('Simulated write failure');
    expect(failCtx.getDb().config.libraryPaths).toEqual(['/games/original']);
    expect(failCtx.categoryState.saveCategoryState).toHaveBeenCalledWith({
      version: 1,
      tree: [],
      assignments: { 'game-1': ['cat-1'] },
    });
  });

  it('addLibraryPath & removeLibraryPath enforce validation, archiving, and deep-frozen COW safety', async () => {
    const addCtx = createTestContext(
      { libraryPaths: ['/games/a'], libraryPath: '/games/a' },
      { pickerPaths: ['/games/new'], freezeDb: true }
    );
    const added = await addLibraryPath(addCtx, 'linux');
    expect(added?.libraryPaths).toEqual(['/games/a', '/games/new']);

    const removeCtx = createTestContext(
      {
        libraryPaths: ['/games/a', '/games/b'],
        folderAliases: { '/games/a/sub': 'Sub A', '/games/b/sub': 'Sub B' },
      },
      {
        freezeDb: true,
        games: {
          'game-a': { folderPath: '/games/a/game1', exePath: '/games/a/game1/run.sh' },
          'game-b': { folderPath: '/games/b/game2', exePath: '/games/b/game2/run.sh' },
        },
      }
    );
    const removed = await removeLibraryPath(removeCtx, '/games/a', 'linux');
    expect(removed?.libraryPaths).toEqual(['/games/b']);
    expect(removed?.folderAliases).toEqual({ '/games/a/sub': 'Sub A', '/games/b/sub': 'Sub B' });
    expect(removeCtx.getDb().archivedGames['game-a'].archiveReason).toBe('library-path-removed');
    expect(removeCtx.getDb().games.game2).toBeDefined();
  });

  it('changeLibraryPath rewrites folderPath, exePath, and engineExePath across active, archived, and hidden records', async () => {
    const ctx = createTestContext(
      { libraryPaths: ['/games/old'], libraryPath: '/games/old' },
      {
        pickerPaths: ['/games/new'],
        freezeDb: true,
        games: {
          ActiveWrapped: {
            folderPath: '/games/old/ActiveWrapped',
            exePath: '/games/old/ActiveWrapped/start.exe',
            engineExePath: '/games/old/ActiveWrapped/sub/RPG_RT.EXE',
            engine: 'RPG Maker 2000/2003',
          },
        },
        archivedGames: {
          ArchivedWrapped: {
            folderPath: '/games/old/ArchivedWrapped',
            exePath: '/games/old/ArchivedWrapped/start.exe',
            engineExePath: '/games/old/ArchivedWrapped/sub/RPG_RT.EXE',
            archivedAt: 1000,
            archiveReason: 'missing-on-scan',
            archivedFromKey: 'ArchivedWrapped',
          },
        },
        hiddenGames: {
          HiddenWrapped: {
            folderPath: '/games/old/HiddenWrapped',
            exePath: '/games/old/HiddenWrapped/start.exe',
            engineExePath: '/games/old/HiddenWrapped/sub/RPG_RT.EXE',
            hiddenAt: 1000,
            hiddenReason: 'manual',
            hiddenFromKey: 'HiddenWrapped',
          },
        },
      }
    );

    const updated = await changeLibraryPath(ctx, '/games/old', 'linux');
    expect(updated?.libraryPaths).toEqual(['/games/new']);
    expect(ctx.getDb().games.ActiveWrapped.engineExePath).toBe('/games/new/ActiveWrapped/sub/RPG_RT.EXE');
    expect(ctx.getDb().archivedGames.ArchivedWrapped.engineExePath).toBe(
      '/games/new/ArchivedWrapped/sub/RPG_RT.EXE'
    );
    expect(ctx.getDb().hiddenGames?.HiddenWrapped.engineExePath).toBe(
      '/games/new/HiddenWrapped/sub/RPG_RT.EXE'
    );
  });

  it('resolveLibraryConfig honors forceWelcomeSetup and uses structural nested equality', async () => {
    const ctx = createTestContext(
      {
        libraryPaths: ['/games/a'],
        folderAliases: { '/games/a/two': '2', '/games/a/one': '1' },
        saveEditorTranslation: { provider: 'google-v2' },
      },
      { freezeDb: true }
    );

    expect(await resolveLibraryConfig(ctx, 'linux', { forceWelcomeSetup: true })).toBeNull();
    const resolved = await resolveLibraryConfig(ctx, 'linux', { forceWelcomeSetup: false });
    expect(resolved?.libraryPaths).toEqual(['/games/a']);
    expect(ctx.saveDB).not.toHaveBeenCalled();

    const emptyCtx = createTestContext(
      { libraryPaths: [] },
      { defaultGamesDir: '/valid/default', existingPaths: ['/valid/default'], freezeDb: true }
    );
    const adopted = await resolveLibraryConfig(emptyCtx, 'linux');
    expect(adopted?.libraryPaths).toEqual(['/valid/default']);
    expect(emptyCtx.saveDB).toHaveBeenCalledTimes(1);
  });

  it('resolveLibraryFolderToOpen uses async fs.exists safely', async () => {
    const ctx = createTestContext(
      { libraryPaths: ['/missing', '/present'] },
      { existingPaths: ['/present'] }
    );
    expect(await resolveLibraryFolderToOpen(ctx)).toBe('/present');

    const noFsCtx = {
      defaultGamesDir: '/default',
      loadDB: async () => ({
        schemaVersion: 5,
        config: normalizeLibraryConfigShape({ libraryPaths: ['/games/a'] }),
        games: {},
        archivedGames: {},
        committedSessionIds: [],
      }),
      saveDB: async () => {},
    };
    expect(await resolveLibraryFolderToOpen(noFsCtx)).toBe('');
  });

  it('clamps bergamot idleTimeoutMs bounds, defaults addonCleanOnExitMode, and strips secrets', () => {
    expect(normalizeLibraryConfigShape({ saveEditorTranslation: { provider: 'bergamot', bergamot: {} } }).saveEditorTranslation?.bergamot?.idleTimeoutMs).toBe(300_000);
    expect(normalizeLibraryConfigShape({ saveEditorTranslation: { provider: 'bergamot', bergamot: { idleTimeoutMs: 0 } } }).saveEditorTranslation?.bergamot?.idleTimeoutMs).toBe(60_000);
    expect(normalizeLibraryConfigShape({ saveEditorTranslation: { provider: 'bergamot', bergamot: { idleTimeoutMs: 9_999_999 } } }).saveEditorTranslation?.bergamot?.idleTimeoutMs).toBe(3_600_000);
    expect(normalizeLibraryConfigShape({ addonCleanOnExitMode: 'bogus' }).addonCleanOnExitMode).toBe('default');
    expect(normalizeLibraryConfigShape({ addonCleanOnExitMode: 'never' }).addonCleanOnExitMode).toBe('never');
    expect(normalizeLibraryConfigShape({ addonMarketplaceAutoFilterByEngine: 'yes', addonShowIncompatibleByDefault: 1 })).toMatchObject({
      addonMarketplaceAutoFilterByEngine: false,
      addonShowIncompatibleByDefault: false,
    });
  });

  it('removeLibraryPath handles empty target, minimum root count, missing path, and raw root stripping', async () => {
    const ctx = createTestContext({ libraryPaths: ['/only/one'] });
    expect((await removeLibraryPath(ctx, '', 'linux'))?.libraryPaths).toEqual(['/only/one']);
    expect((await removeLibraryPath(ctx, '/only/one', 'linux'))?.libraryPaths).toEqual(['/only/one']);
    expect((await removeLibraryPath(ctx, '/missing', 'linux'))?.libraryPaths).toEqual(['/only/one']);

    const rawRootCtx = createTestContext();
    rawRootCtx.getDb().config = {
      libraryPaths: ['/', '/games/valid'],
      libraryPath: '/',
      maxDepth: 5,
      autoLaunch: false,
      minimizeToTray: false,
    };
    const stripped = await removeLibraryPath(rawRootCtx, '/', 'linux');
    expect(stripped?.libraryPaths).toEqual(['/games/valid']);
    expect(stripped?.libraryPath).toBe('/games/valid');
  });

  it('changeLibraryPath migrates aliases, prunes duplicates cleanly, and preserves win32/darwin casing', async () => {
    const aliasCtx = createTestContext(
      {
        libraryPaths: ['/games/old', '/games/other'],
        folderAliases: {
          '/games/old/rpg': 'Old RPG',
          '/games/other/puzzle': 'Other Puzzle',
        },
      },
      { pickerPaths: ['/games/new'], freezeDb: true }
    );
    const aliasUpdated = await changeLibraryPath(aliasCtx, '/games/old', 'linux');
    expect(aliasUpdated?.folderAliases).toEqual({
      '/games/new/rpg': 'Old RPG',
      '/games/other/puzzle': 'Other Puzzle',
    });

    const dupCtx = createTestContext(
      { libraryPaths: ['/games/a', '/games/b'] },
      {
        pickerPaths: ['/games/b'],
        freezeDb: true,
        games: { GameA: { folderPath: '/games/a/GameA', exePath: '/games/a/GameA/run.sh', playtime: 500 } },
      }
    );
    const dupUpdated = await changeLibraryPath(dupCtx, '/games/a', 'linux');
    expect(dupUpdated?.libraryPaths).toEqual(['/games/b']);
    expect(dupCtx.getDb().archivedGames.GameA.archiveReason).toBe('library-path-changed');

    const winCtx = createTestContext(
      { libraryPaths: ['C:\\Games'], libraryPath: 'C:\\Games' },
      {
        pickerPaths: ['D:\\Archive\\Games'],
        freezeDb: true,
        games: { MyGame: { folderPath: 'C:\\Games\\MyGame', exePath: 'C:\\Games\\MyGame\\Game.exe' } },
      }
    );
    await changeLibraryPath(winCtx, 'C:\\Games', 'win32');
    expect(winCtx.getDb().games.MyGame.folderPath).toBe('D:\\Archive\\Games\\MyGame');
    expect(winCtx.getDb().games.MyGame.exePath).toBe('D:\\Archive\\Games\\MyGame\\Game.exe');

    const darwinCtx = createTestContext(
      { libraryPaths: ['/Users/Player/Games'], libraryPath: '/Users/Player/Games' },
      {
        pickerPaths: ['/Volumes/Ext/Games'],
        freezeDb: true,
        games: { Mac: { folderPath: '/Users/Player/Games/Mac', exePath: '/Users/Player/Games/Mac/G.app/Contents/MacOS/G' } },
      }
    );
    await changeLibraryPath(darwinCtx, '/Users/Player/Games', 'darwin');
    expect(darwinCtx.getDb().games.Mac.exePath).toBe('/Volumes/Ext/Games/Mac/G.app/Contents/MacOS/G');
  });

  it('addLibraryPath prevents duplicates and rejects illegal chars / filesystem root', async () => {
    const dupCtx = createTestContext(
      { libraryPaths: ['/games/a', '/games/b'] },
      { pickerPaths: ['/games/a'] }
    );
    await addLibraryPath(dupCtx, 'linux');
    expect(dupCtx.saveDB).not.toHaveBeenCalled();

    const badCtx = createTestContext({}, { pickerPaths: ['/games/bad\r'] });
    await expect(addLibraryPath(badCtx, 'linux')).rejects.toThrow(
      'Invalid library path: path contains illegal characters'
    );

    const rootCtx = createTestContext({}, { pickerPaths: ['/'] });
    await expect(addLibraryPath(rootCtx, 'linux')).rejects.toThrow(
      'Blocked configuration of filesystem root as library path'
    );
  });

  it('setFolderAlias validates keys, sanitizes values, enforces root containment, and works on deep-frozen DB', async () => {
    const ctx = createTestContext({ libraryPaths: ['/games'] }, { freezeDb: true });

    expect(await setFolderAlias(ctx, '__proto__', 'evil', 'linux')).toEqual({
      ok: false,
      error: 'invalid-folder-path',
    });
    expect(await setFolderAlias(ctx, '/outside/dir', 'nope', 'linux')).toEqual({
      ok: false,
      error: 'outside-library',
    });

    const ok = await setFolderAlias(ctx, '/games/rpg', '  My\nRPG  ', 'linux');
    expect(ok.ok).toBe(true);
    expect(ok.config?.folderAliases).toEqual({ '/games/rpg': 'MyRPG' });

    const cleared = await setFolderAlias(ctx, '/games/rpg', '   ', 'linux');
    expect(cleared.ok).toBe(true);
    expect(cleared.config?.folderAliases).toEqual({});
  });
});

describe('createLibraryStore config facade integration', () => {
  it('forwards targetPlatform through createLibraryStore facade', async () => {
    let savedDb: LibraryDatabase | null = null;
    const store = createLibraryStore({
      defaultGamesDir: 'C:/DefaultGames',
      dbFilePath: 'C:/mock/db.json',
      fs: { writeFile: async () => {}, exists: async () => true },
      categoryState: null,
      loadDB: async () => ({
        schemaVersion: 1,
        config: {
          libraryPaths: ['D:/Games/A', 'D:/Games/B'],
          libraryPath: 'D:/Games/A',
        },
        games: {},
      }),
      saveDB: async (db) => {
        savedDb = db;
      },
    });

    const result = await store.updateLibraryConfig(
      { libraryPaths: ['d:\\games\\b', 'D:\\GAMES\\A'] },
      'win32'
    );

    expect(result.libraryPaths).toEqual(['d:\\games\\b', 'D:\\GAMES\\A']);
    expect(savedDb!.config.libraryPaths).toEqual(['d:\\games\\b', 'D:\\GAMES\\A']);
  });

  it('forwards folderPicker and does not double-queue removeLibraryPath', async () => {
    let currentDb: Record<string, unknown> = {
      schemaVersion: 1,
      config: {
        libraryPaths: ['/games/a', '/games/b'],
        libraryPath: '/games/a',
      },
      games: {},
    };
    const folderPicker = vi.fn(async () => ['/facade/selected']);

    const store = createLibraryStore({
      defaultGamesDir: '/default',
      dbFilePath: '/mock/db.json',
      folderPicker,
      fs: { writeFile: async () => {}, exists: async () => true },
      categoryState: {
        loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }),
        saveCategoryState: async () => {},
      },
      loadDB: async () => structuredClone(currentDb),
      saveDB: async (db) => {
        currentDb = structuredClone(db) as unknown as Record<string, unknown>;
      },
    });

    const addResult = await store.addLibraryPath('linux');
    expect(folderPicker).toHaveBeenCalled();
    expect(addResult?.libraryPaths).toEqual(['/games/a', '/games/b', '/facade/selected']);

    const removeResult = await store.removeLibraryPath('/games/a', 'linux');
    expect(removeResult?.libraryPaths).toEqual(['/games/b', '/facade/selected']);
  });
});

// Ported from src/main/library-state/scanner.test.ts (17 normalizeLibraryConfigShape tests)
describe('normalizeLibraryConfigShape default shape & folderAliases guarantee', () => {
  it('guarantees folderAliases is {} when input is empty or omitted', () => {
    const config = normalizeLibraryConfigShape({});
    expect(config.folderAliases).toEqual({});
    expect(config.libraryPaths).toEqual([]);
    expect(config.libraryPath).toBe('');
    expect(config.maxDepth).toBe(5);
    expect(config.autoLaunch).toBe(false);
    expect(config.minimizeToTray).toBe(false);
    expect(config.titleDisplayMode).toBe('metadata');
  });

  it('guarantees folderAliases is {} when input config is null, undefined, or non-object', () => {
    expect(normalizeLibraryConfigShape(null).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape(undefined).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape('invalid').folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape(123).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape([]).folderAliases).toEqual({});
  });

  it('guarantees folderAliases is {} when folderAliases in config is non-object', () => {
    expect(normalizeLibraryConfigShape({ folderAliases: null }).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape({ folderAliases: 'not-object' }).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape({ folderAliases: [] }).folderAliases).toEqual({});
    expect(normalizeLibraryConfigShape({ folderAliases: 123 }).folderAliases).toEqual({});
  });
});

describe('normalizeLibraryConfigShape libraryPaths filtering & deduplication', () => {
  it('filters out canonical filesystem root paths unconditionally and logs structured warning', () => {
    const logger = createRecordingLogger();
    const input = {
      libraryPaths: ['/', 'C:', 'C:/', 'c:\\', 'D:/Games', 'd:\\'],
    };
    const result = normalizeLibraryConfigShape(input, 'win32', logger);
    expect(result.libraryPaths).toEqual(['D:/Games']);
    expect(
      logger.warnCalls.some(
        (entry) =>
          entry.message === '[SECURITY][CONFIG] Blocked configuration of filesystem root as library path:' &&
          typeof entry.context?.targetPath === 'string'
      )
    ).toBe(true);
  });

  it('filters out POSIX root / on Linux and logs structured warning', () => {
    const logger = createRecordingLogger();
    const input = { libraryPaths: ['/', '/home/user/games'] };
    const result = normalizeLibraryConfigShape(input, 'linux', logger);
    expect(result.libraryPaths).toEqual(['/home/user/games']);
    expect(
      logger.warnCalls.some(
        (entry) =>
          entry.message === '[SECURITY][CONFIG] Blocked configuration of filesystem root as library path:' &&
          entry.context?.targetPath === '/'
      )
    ).toBe(true);
  });

  it('filters out paths containing illegal control characters or null bytes and logs warning', () => {
    const logger = createRecordingLogger();
    const input = {
      libraryPaths: [
        'D:/Games\0Evil',
        'D:/Games\nLine',
        'D:/Games\rCarriage',
        'D:/Games/Valid',
        '',
        '   ',
        123,
      ],
    };
    const result = normalizeLibraryConfigShape(input, 'win32', logger);
    expect(result.libraryPaths).toEqual(['D:/Games/Valid']);
    expect(
      logger.warnCalls.some(
        (entry) =>
          entry.message === '[SECURITY][CONFIG_PATH_INJECTION] Omitted invalid library path containing illegal characters:' &&
          typeof entry.context?.path === 'string'
      )
    ).toBe(true);
  });

  it('deduplicates redundant libraryPaths using canonical Set while preserving authentic casing and path separators', () => {
    const input = {
      libraryPaths: [
        'D:\\Games\\Visual Novels\\',
        'd:/games/visual novels',
        'D:\\GAMES\\VISUAL NOVELS///',
        'E:/OtherGames/',
      ],
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.libraryPaths).toEqual([
      'D:\\Games\\Visual Novels',
      'E:/OtherGames',
    ]);
    expect(result.libraryPath).toBe('D:\\Games\\Visual Novels');
  });

  it('falls back to singular libraryPath when libraryPaths is not provided', () => {
    const input = { libraryPath: 'D:\\MyGames\\' };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.libraryPaths).toEqual(['D:\\MyGames']);
    expect(result.libraryPath).toBe('D:\\MyGames');
  });
});

describe('normalizeLibraryConfigShape folderAliases prototype pollution sanitization', () => {
  it('rejects raw prototype pollution keys (__proto__, constructor, prototype)', () => {
    const rawObj = JSON.parse(
      '{"__proto__": {"polluted": true}, "constructor": "bad", "prototype": "bad", "D:/Games": "Normal"}'
    ) as Record<string, unknown>;
    const result = normalizeLibraryConfigShape({ folderAliases: rawObj }, 'win32');
    expect(result.folderAliases).toEqual({ 'd:/games': 'Normal' });
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(result.folderAliases, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result.folderAliases, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result.folderAliases, 'prototype')).toBe(false);
  });

  it('rejects relative/case-variant/trailing-slash prototype pollution bypasses (./__proto__, foo/../constructor, __PROTO__, prototype/)', () => {
    const input = {
      folderAliases: {
        './__proto__': 'bad',
        'foo/../constructor': 'bad',
        __PROTO__: 'bad',
        'prototype/': 'bad',
        'D:/Games/VN': 'Visual Novels',
      },
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.folderAliases).toEqual({ 'd:/games/vn': 'Visual Novels' });
    expect((Object.prototype as Record<string, unknown>).bad).toBeUndefined();
  });

  it('ignores non-own inherited Object properties', () => {
    const proto = { inheritedAlias: 'should-not-exist' };
    const aliasObj = Object.create(proto) as Record<string, string>;
    aliasObj['D:/Games/Sub'] = 'Custom Sub';

    const result = normalizeLibraryConfigShape({ folderAliases: aliasObj }, 'win32');
    expect(result.folderAliases).toEqual({ 'd:/games/sub': 'Custom Sub' });
    expect(result.folderAliases?.inheritedalias).toBeUndefined();
  });
});

describe('normalizeLibraryConfigShape folderAliases string value sanitization', () => {
  it('bounds alias values to a maximum of 255 characters', () => {
    const longName = 'A'.repeat(300);
    const input = {
      folderAliases: {
        'D:/Games/Sub': longName,
      },
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.folderAliases?.['d:/games/sub']).toBe('A'.repeat(255));
  });

  it('strips non-printable and control characters [\\r\\n\\t\\x00-\\x1f] from alias values', () => {
    const input = {
      folderAliases: {
        'D:/Games/Sub': 'My\r\n\tSpecial\x00Name\x1f!',
      },
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.folderAliases?.['d:/games/sub']).toBe('MySpecialName!');
  });

  it('prunes empty or whitespace-only alias values', () => {
    const input = {
      folderAliases: {
        'D:/Games/Empty': '',
        'D:/Games/Whitespace': '   ',
        'D:/Games/OnlyControl': '\r\n\t\x00',
        'D:/Games/Valid': 'Valid Folder',
      },
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.folderAliases).toEqual({ 'd:/games/valid': 'Valid Folder' });
  });

  it('prunes invalid, empty, or control-character containing keys', () => {
    const input = {
      folderAliases: {
        '': 'Empty Key',
        '   ': 'Whitespace Key',
        'D:/Games/\0bad': 'Null Byte Key',
        'D:/Games/\nbad': 'Newline Key',
        'D:/Games/Valid': 'Valid Folder',
      },
    };
    const result = normalizeLibraryConfigShape(input, 'win32');
    expect(result.folderAliases).toEqual({ 'd:/games/valid': 'Valid Folder' });
  });

  it('defensively prunes non-string values without throwing TypeError', () => {
    const input = {
      folderAliases: {
        'D:/Games/Number': 12345,
        'D:/Games/Boolean': true,
        'D:/Games/Null': null,
        'D:/Games/Object': { name: 'Nested' },
        'D:/Games/Array': ['Bad'],
        'D:/Games/Valid': 'Good',
      },
    };
    expect(() => {
      const result = normalizeLibraryConfigShape(input, 'win32');
      expect(result.folderAliases).toEqual({ 'd:/games/valid': 'Good' });
    }).not.toThrow();
  });

  it('canonically indexes keys via normalizePathForPlatform stripping non-root trailing slashes', () => {
    const input = {
      folderAliases: {
        'D:\\Games\\SubFolder\\': 'Sub Name',
        '/home/user/games/': 'User Games',
      },
    };
    const resultWin = normalizeLibraryConfigShape(input, 'win32');
    expect(resultWin.folderAliases?.['d:/games/subfolder']).toBe('Sub Name');

    const resultLinux = normalizeLibraryConfigShape(input, 'linux');
    expect(resultLinux.folderAliases?.['/home/user/games']).toBe('User Games');
  });
});

describe('LibraryConfig.runnerSettings validation and COW-safe cloning', () => {
  it('rejects non-strict-plain-object runnerSettings fail-fast without calling saveDB', async () => {
    class CustomRunnerSettings {
      defaultWindowsExeMode = 'proton';
    }
    const invalidInputs: unknown[] = [
      null,
      'string',
      123,
      [],
      new Date(),
      new Map(),
      new CustomRunnerSettings(),
    ];

    for (const invalid of invalidInputs) {
      const ctx = createTestContext();
      await expect(
        updateLibraryConfig(
          ctx,
          { runnerSettings: invalid as unknown as LibraryConfig['runnerSettings'] },
          'linux'
        )
      ).rejects.toMatchObject({
        name: 'LibraryError',
        code: 'INVALID_ARGUMENT',
      });
      expect(ctx.saveDB).not.toHaveBeenCalled();
    }
  });

  it('accepts null-prototype plain objects for runnerSettings and persists normalized settings', async () => {
    const ctx = createTestContext();
    const nullProtoSettings = Object.assign(Object.create(null), {
      defaultWindowsExeMode: 'proton',
    });

    const updated = await updateLibraryConfig(
      ctx,
      { runnerSettings: nullProtoSettings as LibraryConfig['runnerSettings'] },
      'linux'
    );

    expect(ctx.saveDB).toHaveBeenCalledTimes(1);
    expect(updated.runnerSettings).toEqual({
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'proton',
      defaultWinePrefix: '',
      customRunners: [],
    });
    expect(ctx.getDb().config.runnerSettings?.defaultWindowsExeMode).toBe('proton');
  });

  it('omits runnerSettings from normalized empty config when absent', () => {
    const normalized = normalizeLibraryConfigShape({}, 'linux');
    expect('runnerSettings' in normalized).toBe(false);
  });

  it('sanitizes runnerSettings via cloneDatabaseForMutation on deep-frozen DB without throwing', async () => {
    const rawRunnerSettings = {
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'proton',
      defaultWinePrefix: '/opt/../etc/wine',
      extraUnknownKey: 'should-be-stripped',
      customRunners: [
        {
          id: 'good-wine',
          name: 'Good Wine',
          mode: 'wine',
          path: '/opt/wine/bin/wine',
          unexpectedProp: 123,
        },
        {
          id: 'bad-rel',
          name: 'Bad Relative',
          mode: 'wine',
          path: 'relative/wine',
        },
      ],
    };

    const ctx = createTestContext(
      {
        libraryPaths: ['/games/a'],
        libraryPath: '/games/a',
        runnerSettings: rawRunnerSettings as unknown as LibraryConfig['runnerSettings'],
      },
      {
        freezeDb: true,
        existingPaths: ['/games/a', '/games/c'],
        pickerPaths: ['/games/c'],
      }
    );

    await addLibraryPath(ctx, 'linux');

    expect(ctx.getDb().config.runnerSettings).toEqual({
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'proton',
      defaultWinePrefix: '',
      customRunners: [
        {
          id: 'good-wine',
          name: 'Good Wine',
          mode: 'wine',
          path: '/opt/wine/bin/wine',
        },
      ],
    });
    expect(
      Object.prototype.hasOwnProperty.call(
        ctx.getDb().config.runnerSettings as unknown as Record<string, unknown>,
        'extraUnknownKey'
      )
    ).toBe(false);
  });
});

describe('appUpdatesMode and languagePackUpdatesMode validation & persistence', () => {
  it('defaults appUpdatesMode to notify and languagePackUpdatesMode to automatic', () => {
    const normalized = normalizeLibraryConfigShape({});
    expect(normalized.appUpdatesMode).toBe('notify');
    expect(normalized.languagePackUpdatesMode).toBe('automatic');
  });

  it('normalizes trimmed case-insensitive valid modes and resets invalid values to defaults', () => {
    const valid = normalizeLibraryConfigShape({
      appUpdatesMode: '  AUTOMATIC ',
      languagePackUpdatesMode: '\tOff\n',
    });
    expect(valid.appUpdatesMode).toBe('automatic');
    expect(valid.languagePackUpdatesMode).toBe('off');

    for (const invalid of ['bogus', '', '   ', null, undefined, 42, true, {}]) {
      const normalized = normalizeLibraryConfigShape({
        appUpdatesMode: invalid,
        languagePackUpdatesMode: invalid,
      });
      expect(normalized.appUpdatesMode).toBe('notify');
      expect(normalized.languagePackUpdatesMode).toBe('automatic');
    }
  });

  it('persists valid modes via updateLibraryConfig and preserves existing values on partial updates', async () => {
    const ctx = createTestContext({ libraryPaths: ['/games/a'] }, { freezeDb: true });

    const updated1 = await updateLibraryConfig(
      ctx,
      {
        appUpdatesMode: '  OFF  ' as LibraryConfig['appUpdatesMode'],
        languagePackUpdatesMode: '  Notify ' as LibraryConfig['languagePackUpdatesMode'],
      },
      'linux'
    );
    expect(updated1.appUpdatesMode).toBe('off');
    expect(updated1.languagePackUpdatesMode).toBe('notify');
    expect(ctx.getDb().config.appUpdatesMode).toBe('off');
    expect(ctx.getDb().config.languagePackUpdatesMode).toBe('notify');

    const updated2 = await updateLibraryConfig(ctx, { maxDepth: 7 }, 'linux');
    expect(updated2.maxDepth).toBe(7);
    expect(updated2.appUpdatesMode).toBe('off');
    expect(updated2.languagePackUpdatesMode).toBe('notify');
  });

  it('falls back to defaults when updateLibraryConfig receives invalid mode values', async () => {
    const ctx = createTestContext(
      {
        libraryPaths: ['/games/a'],
        appUpdatesMode: 'off',
        languagePackUpdatesMode: 'notify',
      },
      { freezeDb: true }
    );

    const updated = await updateLibraryConfig(
      ctx,
      {
        appUpdatesMode: 'never' as LibraryConfig['appUpdatesMode'],
        languagePackUpdatesMode: 'manual' as LibraryConfig['languagePackUpdatesMode'],
      },
      'linux'
    );
    expect(updated.appUpdatesMode).toBe('notify');
    expect(updated.languagePackUpdatesMode).toBe('automatic');
  });
});
