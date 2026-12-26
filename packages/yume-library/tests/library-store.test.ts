import { afterEach, describe, expect, it, vi } from 'vitest';
import { YumeEngine } from '@yumeshelf/engine';
import {
  CURRENT_SCHEMA_VERSION,
  MAX_COMMITTED_SESSION_IDS,
  buildLogicalGameId,
  createLibraryStore,
  normalizeLibraryConfigShape,
  type ILibraryFileSystem,
  type LibraryDatabase,
  type LibraryDirEntry,
  type LibraryFileStat,
} from '@yumeshelf/library';
import { createRecordingLogger } from './helpers/recording-logger.js';

interface MemoryFile {
  content: string;
  mtimeMs: number;
  ino: number;
}

function createMemoryFs(initial: Record<string, string> = {}) {
  const files = new Map<string, MemoryFile>();
  let nextMtime = 1000;
  let nextIno = 1;
  let readCount = 0;
  let failNextWrite = false;
  let omitMtimeMs = false;
  let readHook: ((filePath: string, content: string) => Promise<string>) | null = null;
  let writeHook: (() => Promise<void>) | null = null;

  const setFile = (p: string, content: string, meta?: { mtimeMs?: number; ino?: number }) => {
    files.set(p, {
      content,
      mtimeMs: meta?.mtimeMs ?? (nextMtime += 100),
      ino: meta?.ino ?? nextIno++,
    });
  };

  for (const [k, v] of Object.entries(initial)) {
    setFile(k, v);
  }

  const enoent = (p: string) =>
    Object.assign(new Error(`ENOENT: no such file or directory '${p}'`), { code: 'ENOENT' });

  const fs: ILibraryFileSystem = {
    async mkdir() {},
    async writeFile(p: string, data: string) {
      if (writeHook) await writeHook();
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error('ENOSPC: write failed');
      }
      setFile(p, data);
    },
    async rename(oldPath: string, newPath: string) {
      const entry = files.get(oldPath);
      if (!entry) throw enoent(oldPath);
      files.set(newPath, { ...entry, mtimeMs: (nextMtime += 100) });
      files.delete(oldPath);
      if (failStatAfterWritePath === newPath) {
        failStatAfterWritePath = null;
        statFailOncePath = newPath;
      }
    },
    async unlink(p: string) {
      if (!files.delete(p)) throw enoent(p);
    },
    async stat(p: string): Promise<LibraryFileStat> {
      if (statFailOncePath === p) {
        statFailOncePath = null;
        throw Object.assign(new Error('EIO: post-write stat failed'), { code: 'EIO' });
      }
      const entry = files.get(p);
      if (!entry) throw enoent(p);
      return {
        size: entry.content.length,
        mode: 0o644,
        ino: entry.ino,
        ...(omitMtimeMs ? {} : { mtimeMs: entry.mtimeMs }),
        isFile: () => true,
        isDirectory: () => false,
      };
    },
    async readFile(p: string, encoding?: BufferEncoding) {
      readCount++;
      const entry = files.get(p);
      if (!entry) throw enoent(p);
      const text = readHook ? await readHook(p, entry.content) : entry.content;
      return (encoding ? text : Buffer.from(text)) as string;
    },
    async exists(p: string) {
      return files.has(p);
    },
  };

  let statFailOncePath: string | null = null;
  let failStatAfterWritePath: string | null = null;

  return {
    fs,
    setFile,
    deleteFile: (p: string) => files.delete(p),
    getReadCount: () => readCount,
    resetReadCount: () => {
      readCount = 0;
    },
    setFailNextWrite: (v: boolean) => {
      failNextWrite = v;
    },
    setOmitMtimeMs: (v: boolean) => {
      omitMtimeMs = v;
    },
    setFailStatAfterWrite: (p: string | null) => {
      failStatAfterWritePath = p;
    },
    setReadHook: (fn: typeof readHook) => {
      readHook = fn;
    },
    setWriteHook: (fn: typeof writeHook) => {
      writeHook = fn;
    },
    getFileContent: (p: string) => files.get(p)?.content,
  };
}

function makeValidDb(overrides: Partial<LibraryDatabase> = {}): LibraryDatabase {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    config: normalizeLibraryConfigShape({ libraryPaths: ['/games'] }, 'linux'),
    games: {
      GameA: {
        folderPath: '/games/GameA',
        exePath: '/games/GameA/run.sh',
        name: 'Game A',
        gameKey: 'GameA',
        relativePath: 'GameA',
      },
    },
    archivedGames: {},
    committedSessionIds: ['sess-1'],
    ...overrides,
  };
}

describe('LibraryStore - stat-validated O(1) cache, deepFreeze, commitEpoch & recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hits deep-frozen O(1) stat-validated cache with referential identity and updates fingerprint on write-through', async () => {
    const dbPath = '/state/library_db.json';
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(makeValidDb()) });
    const store = createLibraryStore({ fs: mem.fs, dbFilePath: dbPath, targetPlatform: 'linux' });

    const first = await store.loadDB();
    const second = await store.loadDB();

    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.games)).toBe(true);
    expect(Object.isFrozen(first.games.GameA)).toBe(true);
    expect(mem.getReadCount()).toBe(1);

    // Write-through must NOT freeze caller-owned input and must update fingerprint
    const callerDb = makeValidDb({
      games: {
        GameB: { folderPath: '/games/GameB', exePath: '/games/GameB/run.sh', name: 'Original B' },
      },
    });
    await store.saveDB(callerDb);
    expect(Object.isFrozen(callerDb)).toBe(false);
    callerDb.games.GameB.name = 'Mutated After Save';

    const afterSave = await store.loadDB();
    expect(mem.getReadCount()).toBe(1);
    expect(afterSave.games.GameB.name).toBe('Original B');
    expect(Object.isFrozen(afterSave)).toBe(true);

    // Failed write must NOT advance cached snapshot or fingerprint
    const failedCandidate = makeValidDb({
      games: {
        GameC: { folderPath: '/games/GameC', exePath: '/games/GameC/run.sh', name: 'Should Fail' },
      },
    });
    mem.setFailNextWrite(true);
    await expect(store.saveDB(failedCandidate)).rejects.toThrow('ENOSPC');

    const afterFail = await store.loadDB();
    expect(afterFail).toBe(afterSave);
    expect(afterFail.games.GameB.name).toBe('Original B');
    expect(afterFail.games.GameC).toBeUndefined();
    expect(mem.getReadCount()).toBe(1);
  });

  it('bypasses cache when stat omits mtimeMs and degrades safely without throwing when post-write stat fails', async () => {
    const dbPath = '/state/library_db.json';
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(makeValidDb()) });
    const store = createLibraryStore({ fs: mem.fs, dbFilePath: dbPath, targetPlatform: 'linux' });

    mem.setOmitMtimeMs(true);
    await store.loadDB();
    await store.loadDB();
    expect(mem.getReadCount()).toBe(2);

    mem.setOmitMtimeMs(false);
    await store.loadDB();
    const readsBeforeWrite = mem.getReadCount();

    // Post-write stat fails: write must succeed without throwing and fingerprint resets to null
    mem.setFailStatAfterWrite(dbPath);
    await expect(
      store.saveDB(
        makeValidDb({
          games: { GameZ: { folderPath: '/games/GameZ', exePath: '/games/GameZ/run.sh', name: 'Z' } },
        })
      )
    ).resolves.toBeUndefined();

    const state = store.getLifecycleState();
    expect(state.status).toBe('ready');
    if (state.status === 'ready') {
      expect(state.fingerprint).toBeNull();
    }

    // Next load reloads safely from disk since fingerprint is null
    const reloaded = await store.loadDB();
    expect(reloaded.games.GameZ.name).toBe('Z');
    expect(mem.getReadCount()).toBeGreaterThan(readsBeforeWrite);
  });

  it('guards concurrent cache-miss loadDB against clobbering newer committed write (commitEpoch barrier)', async () => {
    const dbPath = '/state/library_db.json';
    const initial = makeValidDb({
      games: { G0: { folderPath: '/games/G0', exePath: '/games/G0/run.sh', name: 'Initial' } },
    });
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(initial) });
    const store = createLibraryStore({ fs: mem.fs, dbFilePath: dbPath, targetPlatform: 'linux' });

    let releaseRead!: () => void;
    const readBlocked = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let signalInsideRead!: () => void;
    const insideRead = new Promise<void>((resolve) => {
      signalInsideRead = resolve;
    });

    mem.setReadHook(async (_p, content) => {
      signalInsideRead();
      await readBlocked;
      return content;
    });

    const staleLoadPromise = store.loadDB();
    await insideRead;

    // Commit newer state F2 while stale load is suspended inside readJsonWithBackupRecovery
    const newer = makeValidDb({
      games: { G2: { folderPath: '/games/G2', exePath: '/games/G2/run.sh', name: 'Committed F2' } },
    });
    await store.saveDB(newer);
    const readsAfterWrite = mem.getReadCount();

    // Now let stale read F1 resolve
    releaseRead();
    const staleResult = await staleLoadPromise;

    expect(staleResult.games.G2.name).toBe('Committed F2');
    expect(staleResult.games.G0).toBeUndefined();
    expect(Object.isFrozen(staleResult)).toBe(true);

    // Follow-up load with unchanged stat hits F2 without re-reading disk
    mem.setReadHook(null);
    const followUp = await store.loadDB();
    expect(followUp).toBe(staleResult);
    expect(followUp.games.G2.name).toBe('Committed F2');
    expect(mem.getReadCount()).toBe(readsAfterWrite);
  });

  it('preserves degraded state if transitioned mid-flight during a suspended cache-miss loadDB', async () => {
    const dbPath = '/state/library_db.json';
    const mem = createMemoryFs({
      [dbPath]: JSON.stringify(makeValidDb()),
    });
    const store = createLibraryStore({ fs: mem.fs, dbFilePath: dbPath, targetPlatform: 'linux' });

    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirstInRead!: () => void;
    const firstInRead = new Promise<void>((resolve) => {
      signalFirstInRead = resolve;
    });

    let call = 0;
    mem.setReadHook(async (_p, content) => {
      call++;
      if (call === 1) {
        signalFirstInRead();
        await firstBlocked;
      }
      return content;
    });

    const firstLoad = store.loadDB();
    await firstInRead;

    // Trigger degraded state mid-flight via malformed schemaVersion on second load
    mem.setFile(dbPath, JSON.stringify({ schemaVersion: 999, config: { libraryPaths: [] }, games: {} }));
    const degradedLoad = await store.loadDB();
    expect(store.isDegraded()).toBe(true);
    expect(degradedLoad.schemaVersion).toBe(999);

    releaseFirst();
    const resolvedFirst = await firstLoad;
    expect(store.isDegraded()).toBe(true);
    expect(resolvedFirst.schemaVersion).toBe(999);
    expect(Object.isFrozen(resolvedFirst)).toBe(true);
  });

  it('sets fingerprint = null unconditionally when recovering from .bak so next read does not hit stale corrupt preStat', async () => {
    const dbPath = '/state/library_db.json';
    const bakPath = `${dbPath}.bak`;
    const validPayload = JSON.stringify(makeValidDb());
    const mem = createMemoryFs({
      [dbPath]: '{corrupt-12',
      [bakPath]: validPayload,
    });
    mem.setFile(dbPath, '{corrupt-12', { mtimeMs: 1000 });
    mem.setFile(bakPath, validPayload, { mtimeMs: 2000 });

    const logger = createRecordingLogger();
    const store = createLibraryStore({
      fs: mem.fs,
      dbFilePath: dbPath,
      targetPlatform: 'linux',
      retryCount: 0,
      logger,
    });

    const restored = await store.loadDB();
    expect(restored.games.GameA.name).toBe('Game A');
    expect(
      logger.warnCalls.some((e) => e.message.includes('[LIBRARY_STATE][BACKUP_RESTORED]'))
    ).toBe(true);

    const stateAfterRestore = store.getLifecycleState();
    expect(stateAfterRestore.status).toBe('ready');
    if (stateAfterRestore.status === 'ready') {
      expect(stateAfterRestore.fingerprint).toBeNull();
    }

    // Even if disk stat matches the old corrupt preStat, store must NOT assume preStat matched restored content
    const readsBefore = mem.getReadCount();
    mem.setFile(dbPath, JSON.stringify(makeValidDb({ games: { Restored2: { folderPath: '/games/R2', exePath: '/games/R2/r.sh', name: 'R2' } } })), { mtimeMs: 1000 });
    const next = await store.loadDB();
    expect(mem.getReadCount()).toBeGreaterThan(readsBefore);
    expect(next.games.Restored2.name).toBe('R2');
  });

  it('rejects malformed schemaVersion values (-1, 1.5, "2", NaN), 0-byte truncation, post-load ENOENT, and recovers cleanly', async () => {
    const dbPath = '/state/library_db.json';
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(makeValidDb()) });
    const store = createLibraryStore({
      fs: mem.fs,
      dbFilePath: dbPath,
      targetPlatform: 'linux',
      retryCount: 0,
    });

    await store.loadDB();
    expect(store.isDegraded()).toBe(false);

    for (const badVersion of [-1, 1.5, '2', null]) {
      mem.setFile(dbPath, JSON.stringify({ schemaVersion: badVersion, games: {} }));
      await store.loadDB();
      expect(store.isDegraded()).toBe(true);
    }

    // 0-byte truncation
    mem.setFile(dbPath, '');
    await store.loadDB();
    expect(store.isDegraded()).toBe(true);

    // Post-load ENOENT
    mem.deleteFile(dbPath);
    await store.loadDB();
    expect(store.isDegraded()).toBe(true);

    // Manual recovery transitions degraded -> ready
    mem.setFile(
      dbPath,
      JSON.stringify(
        makeValidDb({
          games: { Back: { folderPath: '/games/Back', exePath: '/games/Back/b.sh', name: 'Back' } },
        })
      )
    );
    const recovered = await store.loadDB();
    expect(store.isDegraded()).toBe(false);
    expect(recovered.games.Back.name).toBe('Back');
  });

  it('bounds loadGamesForConfig concurrency deterministically (maxActive <= 4 across 20 games) and cancels via AbortSignal without mutating DB', async () => {
    const dbPath = '/state/library_db.json';
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(makeValidDb({ games: {} })) });

    const dirEntries: LibraryDirEntry[] = Array.from({ length: 20 }, (_, i) => ({
      name: `Game${i}`,
      isFile: () => false,
      isDirectory: () => true,
    }));

    const vfs: ILibraryFileSystem = {
      ...mem.fs,
      async exists(p: string) {
        return p === '/games' || p.startsWith('/games/Game') || (await mem.fs.exists!(p));
      },
      async readdir(dir: string) {
        if (dir === '/games') return dirEntries;
        const m = dir.match(/^\/games\/(Game\d+)$/);
        if (m) {
          return [{ name: `${m[1]}.x86_64`, isFile: () => true, isDirectory: () => false }];
        }
        return [];
      },
      async stat(p: string) {
        if (p === '/games' || /^\/games\/Game\d+$/.test(p)) {
          return { size: 0, mtimeMs: 1000, isFile: () => false, isDirectory: () => true };
        }
        if (/^\/games\/Game\d+\/Game\d+\.x86_64$/.test(p)) {
          return { size: 10, mtimeMs: 1000, isFile: () => true, isDirectory: () => false };
        }
        return mem.fs.stat!(p);
      },
    };

    let active = 0;
    let maxActive = 0;
    let batchRelease!: () => void;
    let batchReady = new Promise<void>((r) => {
      batchRelease = r;
    });

    const inspectSpy = vi.spyOn(YumeEngine, 'inspectExecutable').mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      if (active >= 4) {
        batchRelease();
      }
      await batchReady;
      await Promise.resolve();
      active--;
      return {
        tag: 'Unity',
        family: 'unity',
        variant: 'mono',
        arch: 'x64',
        runtime: 'mono',
        saveStrategy: 'custom',
        detectedBy: 'mock',
      };
    });
    vi.spyOn(YumeEngine, 'calculateDirectorySize').mockResolvedValue({
      sizeBytes: 100,
      fileCount: 1,
      mtimeMs: 1000,
    });

    const store = createLibraryStore({
      fs: vfs,
      dbFilePath: dbPath,
      targetPlatform: 'linux',
      maxScanConcurrency: 4,
    });

    const games = await store.loadGamesForConfig({ libraryPaths: ['/games'], maxDepth: 2 }, 'linux');
    expect(games).toHaveLength(20);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(inspectSpy).toHaveBeenCalledTimes(20);

    // AbortSignal cancels cleanly without mutating DB
    const snapshotBeforeAbort = await store.loadDB();
    const controller = new AbortController();
    batchReady = new Promise<void>((r) => {
      batchRelease = r;
    });
    controller.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(
      store.loadGamesForConfig({ libraryPaths: ['/games'], maxDepth: 2 }, 'linux', {
        signal: controller.signal,
      })
    ).rejects.toSatisfy((err: unknown) => err instanceof Error && err.name === 'AbortError');
    expect(await store.loadDB()).toBe(snapshotBeforeAbort);
  });

  it('maintains COW getPendingMigratedAddons/clearPendingMigratedAddon and post-commit logicalId + committedSessionIds indexes', async () => {
    const dbPath = '/state/library_db.json';
    const sessionIds = Array.from(
      { length: MAX_COMMITTED_SESSION_IDS + 5 },
      (_, i) => `s-${i}`
    );
    const db = makeValidDb({
      pendingMigratedAddons: ['addon-a', '  ', 'addon-b'],
      committedSessionIds: sessionIds,
    });
    const mem = createMemoryFs({ [dbPath]: JSON.stringify(db) });
    const store = createLibraryStore({ fs: mem.fs, dbFilePath: dbPath, targetPlatform: 'linux' });

    const loaded = await store.loadDB();
    const logicalId = buildLogicalGameId(loaded.games.GameA)!;
    expect(store.getLogicalGameKeys(logicalId)).toEqual(['GameA']);

    // Tail eviction matches MAX_COMMITTED_SESSION_IDS
    expect(store.hasCommittedSessionId('s-0')).toBe(false);
    expect(store.hasCommittedSessionId('s-4')).toBe(false);
    expect(store.hasCommittedSessionId('s-5')).toBe(true);
    expect(store.hasCommittedSessionId(`s-${MAX_COMMITTED_SESSION_IDS + 4}`)).toBe(true);

    // Shallow-copy isolation on getPendingMigratedAddons
    const pending1 = await store.getPendingMigratedAddons();
    expect(pending1).toEqual(['addon-a', 'addon-b']);
    pending1.push('mutated');
    expect(await store.getPendingMigratedAddons()).toEqual(['addon-a', 'addon-b']);

    // COW clearPendingMigratedAddon works against frozen snapshot
    await store.clearPendingMigratedAddon('addon-a');
    expect(await store.getPendingMigratedAddons()).toEqual(['addon-b']);

    await store.clearPendingMigratedAddon('addon-b');
    expect(await store.getPendingMigratedAddons()).toEqual([]);
    const finalLoaded = await store.loadDB();
    expect('pendingMigratedAddons' in finalLoaded).toBe(false);
  });
});
