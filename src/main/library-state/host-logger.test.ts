/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDatabase } from '@yumeshelf/library';
import { createLibraryState } from './index';

function createBaseDb(overrides?: Partial<LibraryDatabase>): LibraryDatabase {
  return {
    schemaVersion: 5,
    config: {
      libraryPaths: ['C:\\Users\\alice\\Games'],
      libraryPath: 'C:\\Users\\alice\\Games',
      maxDepth: 5,
      autoLaunch: false,
      minimizeToTray: false,
      folderAliases: {},
    },
    games: {},
    archivedGames: {},
    committedSessionIds: [],
    ...overrides,
  };
}

interface SanitizedErrorEntry {
  name?: string;
  message: string;
  stack?: string;
}
interface HostLogPayload {
  dbFilePath?: string;
  reason?: string;
  targetPath?: string;
  oldPath?: string;
  folderPath?: string;
  gameKey?: string;
  unreadableDirs?: string[];
  errorChain?: SanitizedErrorEntry[];
  rollbackErrorChain?: SanitizedErrorEntry[];
  originalErrorChain?: SanitizedErrorEntry[];
}
type LogCall = [unknown, HostLogPayload];
describe('createLibraryState host-logger integration parity', () => {
  const userDbPath = 'C:\\Users\\alice\\AppData\\Roaming\\YumeShelf\\library_db.json';
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const findCall = (spy: ReturnType<typeof vi.spyOn>, predicate: (call: LogCall) => boolean) =>
    (spy.mock.calls as LogCall[]).find(predicate);

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('sanitizes dbFilePath, errorChain, rollbackErrorChain, and originalErrorChain for Error and non-Error migration failures', async () => {
    const cyclicErr = new Error(
      'Failed reading C:\\Users\\alice\\AppData\\Roaming\\YumeShelf\\library_db.json'
    ) as Error & { cause?: unknown };
    cyclicErr.cause = cyclicErr;

    const loadFailState = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'D:/Games',
      dialog: null,
      fs: null,
      dbFilePath: userDbPath,
      loadDB: async () => {
        throw cyclicErr;
      },
    });

    await loadFailState.loadDB();
    expect(loadFailState.isDegraded()).toBe(true);
    const loadLog = findCall(
      errorSpy,
      (call) => call[0] === '[LIBRARY_STATE] Storage load failed, entering degraded state:'
    );
    expect(loadLog).toBeDefined();
    expect(loadLog![1].dbFilePath).toBe('<USER_DIR>\\AppData\\Roaming\\YumeShelf\\library_db.json');
    expect(Array.isArray(loadLog![1].errorChain)).toBe(true);
    expect(loadLog![1].errorChain![0].message).not.toContain('alice');
    expect(loadLog![1].errorChain![0].message).toContain('<USER_DIR>');

    const migrationFailState = createLibraryState({
      categoryState: {
        loadCategoryState: async () => ({ version: 1, tree: [], assignments: {} }),
        saveCategoryState: async () => {
          throw new Error('rollback failed at C:\\Users\\alice\\cat.json');
        },
        isDegraded: () => false,
      },
      defaultGamesDir: 'D:/Games',
      dialog: null,
      fs: null,
      dbFilePath: userDbPath,
      loadDB: async () => ({ schemaVersion: 0 }),
      migrations: {
        1: async () => {
          throw 'string migration failure at C:\\Users\\alice\\secret.json';
        },
      },
    });

    await migrationFailState.loadDB();
    expect(migrationFailState.isDegraded()).toBe(true);

    const rollbackLog = findCall(
      errorSpy,
      (call) => call[0] === '[STORAGE_MIGRATIONS] Secondary category rollback failed:'
    );
    expect(rollbackLog).toBeDefined();
    expect(rollbackLog![1].dbFilePath).toBe('<USER_DIR>\\AppData\\Roaming\\YumeShelf\\library_db.json');
    expect(Array.isArray(rollbackLog![1].rollbackErrorChain)).toBe(true);
    expect(rollbackLog![1].rollbackErrorChain![0].message).not.toContain('alice');
    expect(Array.isArray(rollbackLog![1].originalErrorChain)).toBe(true);
    expect(rollbackLog![1].originalErrorChain![0].message).not.toContain('alice');

    const runnerLog = findCall(
      errorSpy,
      (call) => call[0] === '[STORAGE_MIGRATIONS] Migration runner failed, entering degraded state:'
    );
    expect(runnerLog).toBeDefined();
    expect(runnerLog![1].dbFilePath).toBe('<USER_DIR>\\AppData\\Roaming\\YumeShelf\\library_db.json');
    expect(Array.isArray(runnerLog![1].errorChain)).toBe(true);
    expect(runnerLog![1].errorChain![0].message).not.toContain('alice');
    expect(runnerLog![1].errorChain![0].message).toContain('<USER_DIR>');
  });

  it('sanitizes zero-byte-file recovery warnings with <USER_DIR> and errorChain', async () => {
    const mockFs = {
      stat: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('.bak')) {
          const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return {
          size: 0,
          mtimeMs: 1000,
          ino: 1,
          isFile: () => true,
          isDirectory: () => false,
        };
      }),
      access: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('.bak')) {
          const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
      }),
      readFile: vi.fn(async () => ''),
      rename: vi.fn(async () => {}),
    };

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'D:/Games',
      dialog: null,
      fs: mockFs as unknown as Parameters<typeof createLibraryState>[0]['fs'],
      dbFilePath: userDbPath,
      retryCount: 0,
    });

    await state.loadDB();
    expect(state.isDegraded()).toBe(true);
    const degradedLog = findCall(
      errorSpy,
      (call) => call[0] === '[LIBRARY_STATE] Storage load failed, entering degraded state:'
    );
    expect(degradedLog).toBeDefined();
    expect(degradedLog![1].dbFilePath).toBe('<USER_DIR>\\AppData\\Roaming\\YumeShelf\\library_db.json');
    expect(degradedLog![1].reason).toBe('zero-byte-file');
  });

  it('redacts <USER_DIR> in [LIBRARY_STATE][REMOVE_PATH] and [LIBRARY_STATE][CHANGE_PATH] warnings', async () => {
    const db = createBaseDb();
    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'C:\\Users\\alice\\Games',
      dialog: null,
      fs: null,
      dbFilePath: userDbPath,
      targetPlatform: 'win32',
      loadDB: async () => db,
      saveDB: async () => {},
    });

    await state.removeLibraryPath('C:\\Users\\alice\\Games');
    const removeWarn = findCall(
      warnSpy,
      (call) =>
        call[0] ===
        '[LIBRARY_STATE][REMOVE_PATH] Cannot remove library path: path not found or minimum root count reached'
    );
    expect(removeWarn).toBeDefined();
    expect(removeWarn![1].targetPath).toBe('<USER_DIR>\\Games');

    await state.changeLibraryPath('C:\\Users\\alice\\Missing');
    const changeWarn = findCall(
      warnSpy,
      (call) =>
        call[0] ===
        '[LIBRARY_STATE][CHANGE_PATH] Target oldPath not found in configured library paths:'
    );
    expect(changeWarn).toBeDefined();
    expect(changeWarn![1].oldPath).toBe('<USER_DIR>\\Missing');
  });

  it('sanitizes loader unreadableDirs, STAT_FAIL, CATEGORY_LOAD_FAIL, TITLE_RESOLVE, ENGINE_INSPECT, DIR_SIZE, and PERSIST_FAIL', async () => {
    const gameDir = 'C:\\Users\\alice\\Games\\MyGame';
    const exePath = `${gameDir}\\Game.exe`;
    const lockedDir = 'C:\\Users\\alice\\Games\\LockedDir';

    const mockFs = {
      readdir: vi.fn(async (dirPath: string) => {
        const norm = dirPath.replace(/\//g, '\\').replace(/\\+$/, '');
        if (norm === 'C:\\Users\\alice\\Games') {
          return [
            { name: 'MyGame', isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false },
            { name: 'LockedDir', isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false },
          ];
        }
        if (norm === gameDir) {
          return [
            { name: 'Game.exe', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false },
          ];
        }
        if (norm === lockedDir) {
          const err = new Error(`EACCES: cannot read ${lockedDir}`) as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
        return [];
      }),
      stat: vi.fn(async (targetPath: string) => {
        if (targetPath.replace(/\//g, '\\').endsWith('MyGame')) {
          throw new Error(`stat failed for ${targetPath}`);
        }
        return {
          size: 100,
          mtimeMs: 1000,
          birthtimeMs: 1000,
          isFile: () => targetPath.endsWith('.exe'),
          isDirectory: () => !targetPath.endsWith('.exe'),
        };
      }),
      readFile: vi.fn(async () => {
        throw new Error(`read failed for ${exePath}`);
      }),
    };

    let failSave = true;
    const state = createLibraryState({
      categoryState: {
        loadCategoryState: async () => {
          throw new Error('category fail at C:\\Users\\alice\\categories.json');
        },
        saveCategoryState: async () => {},
        isDegraded: () => false,
      },
      defaultGamesDir: 'C:\\Users\\alice\\Games',
      dialog: null,
      fs: mockFs as unknown as Parameters<typeof createLibraryState>[0]['fs'],
      dbFilePath: userDbPath,
      targetPlatform: 'win32',
      loadDB: async () => createBaseDb(),
      saveDB: async () => {
        if (failSave) {
          throw new Error('persist fail at C:\\Users\\alice\\library_db.json');
        }
      },
    });

    await expect(
      state.loadGamesForConfig(
        { libraryPaths: ['C:\\Users\\alice\\Games'], maxDepth: 5 },
        'win32'
      )
    ).rejects.toThrow('persist fail');

    failSave = false;
    await state.loadGamesForConfig(
      { libraryPaths: ['C:\\Users\\alice\\Games'], maxDepth: 5 },
      'win32'
    );

    const catLog = findCall(
      warnSpy,
      (call) =>
        call[0] === '[LOADER][CATEGORY_LOAD_FAIL] Failed to load category state during library scan:'
    );
    expect(catLog).toBeDefined();
    expect(catLog![1].errorChain![0].message).toContain('<USER_DIR>');
    expect(catLog![1].errorChain![0].message).not.toContain('alice');

    const statLog = findCall(
      warnSpy,
      (call) => call[0] === '[LOADER][STAT_FAIL] Failed to stat candidate folder:'
    );
    expect(statLog).toBeDefined();
    expect(statLog![1].folderPath).toContain('<USER_DIR>');
    expect(statLog![1].errorChain![0].message).not.toContain('alice');

    const persistLog = findCall(
      errorSpy,
      (call) => call[0] === '[LOADER][PERSIST_FAIL] Failed to persist database in loader persistPhase:'
    );
    expect(persistLog).toBeDefined();
    expect(persistLog![1].errorChain![0].message).toContain('<USER_DIR>');
    expect(persistLog![1].errorChain![0].message).not.toContain('alice');

    const unreadableLog = findCall(
      warnSpy,
      (call) => Array.isArray(call[1]?.unreadableDirs) && call[1].unreadableDirs.length > 0
    );
    if (unreadableLog) {
      expect(unreadableLog[1].unreadableDirs![0]).toContain('<USER_DIR>');
      expect(unreadableLog[1].unreadableDirs![0]).not.toContain('alice');
    }

    for (const tag of ['[LOADER][TITLE_RESOLVE]', '[LOADER][ENGINE_INSPECT]', '[LOADER][DIR_SIZE]']) {
      const matched = [...warnSpy.mock.calls, ...errorSpy.mock.calls].find(
        (call) => typeof call[0] === 'string' && call[0].startsWith(tag)
      );
      if (matched) {
        expect(JSON.stringify(matched[1])).not.toContain('alice');
      }
    }
  });

  it('sanitizes gameKey, folderPath, and errorChain on toggleFavorite and setSaveFolderOverride persist failures', async () => {
    const db = createBaseDb({
      games: {
        'MyGame': {
          gameKey: 'MyGame',
          name: 'My Game',
          folderPath: 'C:\\Users\\alice\\Games\\MyGame',
          exePath: 'C:\\Users\\alice\\Games\\MyGame\\Game.exe',
          platform: 'windows',
          favorite: false,
          playtime: 0,
        },
      },
    });

    const state = createLibraryState({
      categoryState: null,
      defaultGamesDir: 'C:\\Users\\alice\\Games',
      dialog: null,
      fs: null,
      dbFilePath: userDbPath,
      targetPlatform: 'win32',
      loadDB: async () => db,
      saveDB: async () => {
        throw new Error('Disk full at C:\\Users\\alice\\library_db.json');
      },
    });

    await expect(state.toggleFavorite('MyGame', true)).rejects.toThrow('Disk full');
    const favLog = findCall(
      errorSpy,
      (call) => call[0] === '[LIBRARY_STATE][TOGGLE_FAVORITE] Failed to persist favorite toggle:'
    );
    expect(favLog).toBeDefined();
    expect(favLog![1].gameKey).toBe('MyGame');
    expect(Array.isArray(favLog![1].errorChain)).toBe(true);
    expect(favLog![1].errorChain![0].message).toContain('<USER_DIR>');
    expect(favLog![1].errorChain![0].message).not.toContain('alice');

    await expect(
      state.setSaveFolderOverride('MyGame', 'C:\\Users\\alice\\CustomSaves')
    ).rejects.toThrow('Disk full');
    const overrideLog = findCall(
      errorSpy,
      (call) =>
        call[0] ===
        '[LIBRARY_STATE][SET_SAVE_FOLDER_OVERRIDE] Failed to persist mutation:'
    );
    expect(overrideLog).toBeDefined();
    expect(overrideLog![1].folderPath).toBe('<USER_DIR>\\CustomSaves');
    expect(Array.isArray(overrideLog![1].errorChain)).toBe(true);
    expect(overrideLog![1].errorChain![0].message).toContain('<USER_DIR>');
    expect(overrideLog![1].errorChain![0].message).not.toContain('alice');
  });
});
