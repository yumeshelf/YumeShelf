import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const { opendirSpy } = vi.hoisted(() => ({
  opendirSpy: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    opendir: opendirSpy,
  };
});
import {
  CATEGORY_STATE_VERSION,
  CategoryStore,
  DEFAULT_MAX_CATEGORY_DEPTH,
  LibraryError,
  flattenTree,
  quarantineCorruptFile,
  removeCategorySubtree,
  writeAtomicJsonWithBackup,
  type CategoryNode,
  type CategoryState,
  type CategoryStoreOptions,
  type ILibraryFileSystem,
  type LibraryFileStat,
} from '@yumeshelf/library';
import { createNodeLibraryFileSystem } from '@yumeshelf/library/node';
import { deepFreeze } from '../src/storage/deep-freeze.js';
import { createRecordingLogger } from './helpers/recording-logger.js';

interface MemoryFile {
  content: string;
  size: number;
  mtimeMs: number;
  ino: number;
}

function createInMemoryFs(options?: {
  omitMtimeMs?: boolean;
  failWrite?: (filePath: string) => Error | null;
  failStat?: (filePath: string) => Error | null;
  onReadFile?: (filePath: string) => Promise<void> | void;
}) {
  const files = new Map<string, MemoryFile>();
  let nextMtime = 1000;
  let nextIno = 1;
  const readFileCounts = new Map<string, number>();

  const setFile = (filePath: string, content: string, overrides?: Partial<MemoryFile>) => {
    files.set(filePath, {
      content,
      size: overrides?.size ?? Buffer.byteLength(content, 'utf8'),
      mtimeMs: overrides?.mtimeMs ?? nextMtime++,
      ino: overrides?.ino ?? nextIno++,
    });
  };

  const fs: ILibraryFileSystem = {
    async mkdir() {
      return undefined;
    },
    async writeFile(filePath, data) {
      const err = options?.failWrite?.(filePath);
      if (err) throw err;
      setFile(filePath, data);
    },
    async readFile(filePath) {
      readFileCounts.set(filePath, (readFileCounts.get(filePath) ?? 0) + 1);
      if (options?.onReadFile) {
        await options.onReadFile(filePath);
      }
      const entry = files.get(filePath);
      if (!entry) {
        const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return entry.content;
    },
    async stat(filePath): Promise<LibraryFileStat> {
      const err = options?.failStat?.(filePath);
      if (err) throw err;
      const entry = files.get(filePath);
      if (!entry) {
        const enoent = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
        enoent.code = 'ENOENT';
        throw enoent;
      }
      return options?.omitMtimeMs
        ? { size: entry.size, ino: entry.ino }
        : { size: entry.size, mtimeMs: entry.mtimeMs, ino: entry.ino };
    },
    async rename(oldPath, newPath) {
      const err = options?.failWrite?.(newPath);
      if (err) throw err;
      const entry = files.get(oldPath);
      if (!entry) {
        const enoent = new Error(`ENOENT: ${oldPath}`) as NodeJS.ErrnoException;
        enoent.code = 'ENOENT';
        throw enoent;
      }
      files.set(newPath, {
        ...entry,
        mtimeMs: nextMtime++,
      });
      files.delete(oldPath);
    },
    async unlink(filePath) {
      files.delete(filePath);
    },
    async copyFile(src, dest) {
      const entry = files.get(src);
      if (!entry) {
        const enoent = new Error(`ENOENT: ${src}`) as NodeJS.ErrnoException;
        enoent.code = 'ENOENT';
        throw enoent;
      }
      files.set(dest, { ...entry, mtimeMs: nextMtime++, ino: nextIno++ });
    },
  };

  return {
    fs,
    files,
    setFile,
    getReadCount: (filePath: string) => readFileCounts.get(filePath) ?? 0,
  };
}

describe('CategoryStore stat-validated cache and copy-on-write guarantees', () => {
  const STATE_FILE = '/virtual/category_state.json';

  it('hits stat-validated cache in O(1) with referential identity and deep-frozen snapshot', async () => {
    const mem = createInMemoryFs();
    const logger = createRecordingLogger();
    mem.setFile(
      STATE_FILE,
      JSON.stringify({
        version: CATEGORY_STATE_VERSION,
        tree: [{ id: 'cat_rpg', name: 'RPG', children: [] }],
        assignments: { g1: ['cat_rpg'] },
      })
    );
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE, logger });

    const first = await store.loadCategoryState();
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.tree)).toBe(true);
    expect(Object.isFrozen(first.assignments)).toBe(true);
    expect(mem.getReadCount(STATE_FILE)).toBe(1);

    const second = await store.loadCategoryState();
    expect(second).toBe(first);
    expect(mem.getReadCount(STATE_FILE)).toBe(1);
  });

  it('updates cached fingerprint on write-through so following load skips fs.readFile', async () => {
    const mem = createInMemoryFs();
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE });

    const created = await store.createCategory({ name: 'Action' });
    expect(created.ok).toBe(true);
    expect(mem.getReadCount(STATE_FILE)).toBe(0);

    const loaded = await store.loadCategoryState();
    expect(loaded.tree.map((n) => n.name)).toEqual(['Action']);
    expect(mem.getReadCount(STATE_FILE)).toBe(0);
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it('leaves cached snapshot intact when atomic write fails during mutations', async () => {
    let shouldFailWrite = false;
    const mem = createInMemoryFs({
      failWrite: (p) => (shouldFailWrite && p === STATE_FILE ? new Error('ENOSPC') : null),
    });
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE, retryCount: 0 });

    const saved = await store.saveCategoryState({
      version: CATEGORY_STATE_VERSION,
      tree: [{ id: 'cat_1', name: 'Original', children: [] }],
      assignments: {},
    });
    shouldFailWrite = true;

    await expect(store.createCategory({ name: 'Fail' })).rejects.toThrow('ENOSPC');
    await expect(store.renameCategory('cat_1', 'Renamed')).rejects.toThrow('ENOSPC');
    await expect(store.assignGameToCategory('g1', 'cat_1')).rejects.toThrow('ENOSPC');

    shouldFailWrite = false;
    const after = await store.loadCategoryState();
    expect(after).toBe(saved);
    expect(after.tree[0].name).toBe('Original');
    expect(after.assignments).toEqual({});
  });

  it('keeps caller-owned fixture mutable and isolates cache from post-save caller mutations', async () => {
    const mem = createInMemoryFs();
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE });

    const callerState: CategoryState = {
      version: CATEGORY_STATE_VERSION,
      tree: [{ id: 'cat_1', name: 'RPG', children: [] }],
      assignments: { g1: ['cat_1'] },
    };

    await store.saveCategoryState(callerState);
    expect(Object.isFrozen(callerState)).toBe(false);
    expect(Object.isFrozen(callerState.tree)).toBe(false);
    expect(Object.isFrozen(callerState.assignments)).toBe(false);

    callerState.tree[0].name = 'MutatedByCaller';
    callerState.assignments.g1.push('evil');

    const loaded = await store.loadCategoryState();
    expect(loaded.tree[0].name).toBe('RPG');
    expect(loaded.assignments.g1).toEqual(['cat_1']);
  });

  it('bypasses cache when stat omits mtimeMs', async () => {
    const mem = createInMemoryFs({ omitMtimeMs: true });
    mem.setFile(
      STATE_FILE,
      JSON.stringify({
        version: CATEGORY_STATE_VERSION,
        tree: [{ id: 'cat_1', name: 'RPG', children: [] }],
        assignments: {},
      })
    );
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE });

    await store.loadCategoryState();
    await store.loadCategoryState();
    expect(mem.getReadCount(STATE_FILE)).toBe(2);
  });

  it('clears fingerprint without throwing when post-write stat fails', async () => {
    let failStat = false;
    const mem = createInMemoryFs({
      failStat: () => (failStat ? new Error('EIO') : null),
    });
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE });

    failStat = true;
    await store.saveCategoryState({
      version: CATEGORY_STATE_VERSION,
      tree: [{ id: 'cat_1', name: 'Saved', children: [] }],
      assignments: {},
    });

    failStat = false;
    const reloaded = await store.loadCategoryState();
    expect(reloaded.tree[0].name).toBe('Saved');
    expect(mem.getReadCount(STATE_FILE)).toBe(1);
  });

  it('guards commitEpoch against stale cache-miss reads racing with concurrent writes and degraded transitions', async () => {
    let releaseStaleRead!: () => void;
    let firstReadStarted!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleRead = resolve;
    });
    const startedGate = new Promise<void>((resolve) => {
      firstReadStarted = resolve;
    });
    let pauseFirstRead = true;

    const mem = createInMemoryFs({
      onReadFile: async (p) => {
        if (p === STATE_FILE && pauseFirstRead) {
          pauseFirstRead = false;
          firstReadStarted();
          await staleGate;
        }
      },
    });
    mem.setFile(
      STATE_FILE,
      JSON.stringify({
        version: CATEGORY_STATE_VERSION,
        tree: [{ id: 'cat_f1', name: 'F1', children: [] }],
        assignments: {},
      })
    );

    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE, retryCount: 0 });
    const staleReadPromise = store.loadCategoryState();
    await startedGate;

    await store.saveCategoryState({
      version: CATEGORY_STATE_VERSION,
      tree: [{ id: 'cat_f2', name: 'F2', children: [] }],
      assignments: {},
    });
    const readsAfterWrite = mem.getReadCount(STATE_FILE);

    releaseStaleRead();
    const staleResult = await staleReadPromise;
    expect(staleResult.tree.map((n) => n.id)).toEqual(['cat_f2']);
    expect(Object.isFrozen(staleResult)).toBe(true);

    const followUp = await store.loadCategoryState();
    expect(followUp).toBe(staleResult);
    expect(mem.getReadCount(STATE_FILE)).toBe(readsAfterWrite);

    let releaseRaceOk!: () => void;
    let raceOkStarted!: () => void;
    const raceOkGate = new Promise<void>((resolve) => {
      releaseRaceOk = resolve;
    });
    const raceOkStartPromise = new Promise<void>((resolve) => {
      raceOkStarted = resolve;
    });
    let readCount = 0;

    const degradedMem = createInMemoryFs({
      onReadFile: async (p) => {
        if (p === STATE_FILE) {
          readCount++;
          if (readCount === 1) {
            raceOkStarted();
            await raceOkGate;
          }
        }
      },
    });
    degradedMem.setFile(
      STATE_FILE,
      JSON.stringify({
        version: CATEGORY_STATE_VERSION,
        tree: [{ id: 'cat_ok', name: 'OK', children: [] }],
        assignments: {},
      })
    );
    const degradedStore = new CategoryStore({
      fs: degradedMem.fs,
      stateFile: STATE_FILE,
      retryCount: 0,
    });

    const slowOk = degradedStore.loadCategoryState();
    await raceOkStartPromise;

    degradedMem.setFile(STATE_FILE, '{corrupt');
    await degradedStore.loadCategoryState();
    expect(degradedStore.isDegraded()).toBe(true);

    releaseRaceOk();
    await slowOk;
    expect(degradedStore.isDegraded()).toBe(true);
  });

  it('sets fingerprint = null unconditionally on .bak restore so corrupt preStat never cache-hits', async () => {
    const mem = createInMemoryFs();
    const logger = createRecordingLogger();
    mem.setFile(STATE_FILE, '{corrupt!!!', { size: 12, mtimeMs: 1000, ino: 10 });
    mem.setFile(
      `${STATE_FILE}.bak`,
      JSON.stringify({
        version: CATEGORY_STATE_VERSION,
        tree: [{ id: 'cat_bak', name: 'Restored', children: [] }],
        assignments: {},
      }),
      { size: 80, mtimeMs: 2000, ino: 11 }
    );

    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE, retryCount: 0, logger });
    const restored = await store.loadCategoryState();
    expect(restored.tree[0].id).toBe('cat_bak');
    expect(logger.warnCalls.some((e) => e.message.includes('[BACKUP_RESTORED]'))).toBe(true);

    const readsAfterRestore = mem.getReadCount(STATE_FILE);
    const current = mem.files.get(STATE_FILE)!;
    mem.setFile(STATE_FILE, current.content, { size: 12, mtimeMs: 1000, ino: 10 });

    await store.loadCategoryState();
    expect(mem.getReadCount(STATE_FILE)).toBe(readsAfterRestore + 1);
  });

  it('logs [SHARED_IO][BACKUP_WRITE_FAIL] and [SHARED_IO][QUARANTINE_FAIL] via injected logger', async () => {
    const logger = createRecordingLogger();
    const backupErr = new Error('backup-disk-full');
    const memBak = createInMemoryFs({
      failWrite: (p) => (p.includes('.bak') ? backupErr : null),
    });

    await writeAtomicJsonWithBackup(
      STATE_FILE,
      { version: 1, tree: [], assignments: {} },
      { fs: memBak.fs, logger, retryCount: 0 }
    );

    const bakWarn = logger.warnCalls.find((e) =>
      e.message.includes('[SHARED_IO][BACKUP_WRITE_FAIL]')
    );
    expect(bakWarn).toBeDefined();
    expect(bakWarn?.context?.error).toBe(backupErr);

    logger.clear();
    const quarantineErr = new Error('quarantine-rename-failed');
    const memQuarantine: ILibraryFileSystem = {
      writeFile: async () => undefined,
      rename: async () => {
        throw quarantineErr;
      },
    };
    const res = await quarantineCorruptFile(STATE_FILE, {
      fs: memQuarantine,
      logger,
      nowProvider: () => 123,
      nextQuarantineSequence: () => 1,
    });
    expect(res).toBeNull();
    const qWarn = logger.warnCalls.find((e) =>
      e.message.includes('[SHARED_IO][QUARANTINE_FAIL]')
    );
    expect(qWarn).toBeDefined();
    expect(qWarn?.context?.error).toBe(quarantineErr);
  });
});

describe('createNodeLibraryFileSystem isolation and markers', () => {
  it('sets non-enumerable isNativeNodeFs only on real node:fs/promises and isolates partial mocks', async () => {
    const native = createNodeLibraryFileSystem(null);
    expect(native.isNativeNodeFs).toBe(true);
    expect(Object.prototype.propertyIsEnumerable.call(native, 'isNativeNodeFs')).toBe(false);

    const spread = { ...createNodeLibraryFileSystem(), stat: vi.fn() };
    expect((spread as { isNativeNodeFs?: true }).isNativeNodeFs).toBeUndefined();

    opendirSpy.mockClear();
    const mockFs = createNodeLibraryFileSystem({
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 1 }) as never),
    });
    expect(mockFs.isNativeNodeFs).toBeUndefined();
    expect(mockFs.rename).toBeUndefined();
    expect(mockFs.open).toBeUndefined();
    expect(mockFs.unlink).toBeUndefined();
    expect(await mockFs.exists?.('/any')).toBe(true);
    expect(opendirSpy).not.toHaveBeenCalled();

    const accessMock = createNodeLibraryFileSystem({
      access: vi.fn(async () => {
        throw new Error('ENOENT');
      }),
      stat: vi.fn(async () => ({ size: 1 }) as never),
    });
    expect(await accessMock.exists?.('/missing')).toBe(false);

    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'yume-lib-partial-'));
    try {
      const target = path.join(tmpDir, 'never-created.json');
      const written: string[] = [];
      const partialAdapter = createNodeLibraryFileSystem({
        writeFile: async (p, data) => {
          written.push(`${String(p)}:${String(data)}`);
        },
      });
      expect(partialAdapter.rename).toBeUndefined();
      await writeAtomicJsonWithBackup(target, { ok: true }, { fs: partialAdapter });
      expect(written.length).toBeGreaterThanOrEqual(1);
      await expect(fsPromises.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects excess option keys on CategoryStoreOptions at compile time', () => {
    const mem = createInMemoryFs();
    const validOptions: CategoryStoreOptions = { fs: mem.fs, stateFile: '/a.json' };
    expect(validOptions.stateFile).toBe('/a.json');

    const badOptions: CategoryStoreOptions = {
      fs: mem.fs,
      stateFile: '/a.json',
      // @ts-expect-error excess option key must be rejected
      unexpectedOption: true,
    };
    expect(badOptions.stateFile).toBe('/a.json');
  });
});

describe('CategoryStore and tree-utils security bounds', () => {
  const STATE_FILE = '/virtual/sec_category_state.json';

  it('guards dangerous keys, handles own-property toString safely, and isolates returned arrays', async () => {
    const mem = createInMemoryFs();
    const store = new CategoryStore({ fs: mem.fs, stateFile: STATE_FILE });
    const created = await store.createCategory({ name: 'Favorites' });
    const validCatId = created.category!.id;

    expect(await store.getAssignmentsForGameId('__proto__')).toEqual([]);
    expect(await store.getAssignmentsForGameId('constructor')).toEqual([]);
    expect(await store.getAssignmentsForGameId('prototype')).toEqual([]);
    expect(await store.getAssignmentsForGameId('toString')).toEqual([]);

    for (const badKey of ['__proto__', 'constructor', 'prototype']) {
      expect(await store.assignGameToCategory(badKey, validCatId)).toEqual({
        ok: false,
        reason: 'invalid-input',
      });
      expect(await store.assignGameCategories(badKey, [validCatId])).toEqual({
        ok: false,
        reason: 'invalid-game-id',
      });
      expect(await store.removeGameFromCategory(badKey, validCatId)).toEqual({
        ok: false,
        reason: 'invalid-input',
      });
    }

    expect(await store.removeGameFromCategory('toString', validCatId)).toEqual({
      ok: true,
      categoryIds: [],
    });
    const assigned = await store.assignGameToCategory('toString', validCatId);
    expect(assigned).toEqual({ ok: true, categoryIds: [validCatId] });
    expect(typeof Object.prototype.toString).toBe('function');
    const stateAfterAssign = await store.loadCategoryState();
    expect(Object.hasOwn(stateAfterAssign.assignments, 'toString')).toBe(true);

    assigned.categoryIds!.push('injected');
    expect(await store.getAssignmentsForGameId('toString')).toEqual([validCatId]);

    const got = await store.getAssignmentsForGameId('toString');
    got.push('injected-2');
    expect(await store.getAssignmentsForGameId('toString')).toEqual([validCatId]);

    const replaced = await store.assignGameCategories('toString', [validCatId]);
    expect(replaced).toEqual({ ok: true, categoryIds: [validCatId] });
    replaced.categoryIds!.push('injected-3');
    expect(await store.getAssignmentsForGameId('toString')).toEqual([validCatId]);

    const removed = await store.removeGameFromCategory('toString', validCatId);
    expect(removed).toEqual({ ok: true, categoryIds: [] });
    removed.categoryIds!.push('injected-4');
    const stateAfterRemove = await store.loadCategoryState();
    expect(Object.hasOwn(stateAfterRemove.assignments, 'toString')).toBe(false);

    await store.assignGameCategories('toString', [validCatId]);
    await store.assignGameCategories('toString', []);
    const stateAfterClear = await store.loadCategoryState();
    expect(Object.hasOwn(stateAfterClear.assignments, 'toString')).toBe(false);
  });

  it('handles DAG sibling reuse, cycles, malformed non-array children, and maxDepth precedence', async () => {
    const logger = createRecordingLogger();
    const sharedLeaf: CategoryNode = { id: 'leaf', name: 'Leaf', children: [] };
    const dagTree: CategoryNode[] = [
      { id: 'a', name: 'A', children: [sharedLeaf] },
      { id: 'b', name: 'B', children: [sharedLeaf] },
    ];
    const flatDag = flattenTree(dagTree, new Map(), { logger });
    expect(flatDag.has('a')).toBe(true);
    expect(flatDag.has('b')).toBe(true);
    expect(flatDag.has('leaf')).toBe(true);
    expect(logger.warnCalls).toHaveLength(0);

    const cyclicNode: CategoryNode = { id: 'c1', name: 'Cycle', children: [] };
    cyclicNode.children.push(cyclicNode);
    const flatCycle = flattenTree([cyclicNode], new Map(), { logger });
    expect(flatCycle.has('c1')).toBe(true);
    expect(logger.warnCalls.some((e) => e.context?.reason === 'cycle-detected')).toBe(true);

    const removedCycle = removeCategorySubtree([cyclicNode], 'c1', { logger });
    expect(removedCycle.removedIds.has('c1')).toBe(true);
    expect(removedCycle.tree).toEqual([]);

    const malformed = [
      { id: 'm1', name: 'Malformed', children: 'not-an-array' as unknown as CategoryNode[] },
    ];
    expect(() => flattenTree(malformed)).not.toThrow();
    expect(() => removeCategorySubtree(malformed, 'm1')).not.toThrow();

    const mem = createInMemoryFs();
    const store = new CategoryStore({
      fs: mem.fs,
      stateFile: STATE_FILE,
      maxDepth: DEFAULT_MAX_CATEGORY_DEPTH,
    });
    let parentId: string | null = null;
    for (let depth = 0; depth <= DEFAULT_MAX_CATEGORY_DEPTH; depth++) {
      const res = await store.createCategory({ parentId, name: `Level ${depth}` });
      expect(res.ok).toBe(true);
      parentId = res.category!.id;
    }
    const tooDeep = await store.createCategory({ parentId, name: 'Level 65' });
    expect(tooDeep).toEqual({ ok: false, reason: 'max-depth-exceeded' });

    const missingParent = await store.createCategory({ parentId: 'nonexistent', name: 'Orphan' });
    expect(missingParent).toEqual({ ok: false, reason: 'parent-not-found' });

    const missingRename = await store.renameCategory('nonexistent', 'Renamed');
    expect(missingRename).toEqual({ ok: false, reason: 'not-found' });

    const okRename = await store.renameCategory(parentId!, 'Renamed Leaf');
    expect(okRename.ok).toBe(true);
  });

  it('deepFreeze terminates on cyclic graphs and LibraryError redacts sensitive context keys', () => {
    const cyclic: Record<string, unknown> = { name: 'root' };
    cyclic.self = cyclic;
    const frozen = deepFreeze(cyclic);
    expect(Object.isFrozen(frozen)).toBe(true);

    const rootCause = new Error('disk fail');
    const err = new LibraryError('STORAGE_WRITE_FAILED', 'write failed', {
      cause: rootCause,
      context: { filePath: '/a/b.json', es3Password: 'secret-value', api_key: 'top-secret' },
    });
    const json = err.toJSON();
    expect(json.code).toBe('STORAGE_WRITE_FAILED');
    expect((json.context as Record<string, unknown>).es3Password).toBe('[REDACTED]');
    expect((json.context as Record<string, unknown>).api_key).toBe('[REDACTED]');
    expect((json.context as Record<string, unknown>).filePath).toBe('/a/b.json');
    expect((json.cause as Record<string, unknown>).message).toBe('disk fail');
  });
});
