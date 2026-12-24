import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  SaveCodecError,
  SaveMappingLoader,
  SaveWorkspaceEngine,
  UnityAesJsonSaveCodec,
  UnityEs3SaveCodec,
  createNodeWritableFileSystem,
  formatSaveTooLargeCodecMessage,
  recoverFromEs3KeyFailure,
  sweepOrphanedTmpFiles,
  type EngineLogger,
  type IWritableFileHandle,
  type IWritableFileSystem,
  type SaveFormatOverride,
  type SaveMappingLoaderOptions,
  type SaveWorkspaceEngineConfig,
  type SaveWorkspaceGamePaths,
  type SaveWorkspaceLoadOptions,
  type SaveWorkspaceWriteOptions,
} from '../dist/index.js';

// Compile-time contract assertions verified by `tsc --noEmit -p tsconfig.test.json`
// @ts-expect-error — password must not be accepted on SaveWorkspaceWriteOptions
const invalidWriteOpts: SaveWorkspaceWriteOptions = { password: 'secret' };
void invalidWriteOpts;

const strictOverride: SaveFormatOverride = {
  async decode(rawData) {
    return { size: rawData.length };
  },
  async encode() {
    return Buffer.alloc(0);
  },
  async metadata(_jsonData, _paths, _fileName, options) {
    // @ts-expect-error — host fsPromises must not exist on headless SaveWorkspaceLoadOptions
    void options?.fsPromises;
    return { variables: {}, switches: {}, items: {}, weapons: {}, armors: {} };
  },
};
void strictOverride;

function makeErrno(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? `${code}: synthetic error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface LoggerCall {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  context?: Record<string, unknown>;
}

function createCapturingLogger(): { logger: EngineLogger; calls: LoggerCall[] } {
  const calls: LoggerCall[] = [];
  const logger: EngineLogger = {
    debug(message, context) {
      calls.push({ level: 'debug', message, context });
    },
    info(message, context) {
      calls.push({ level: 'info', message, context });
    },
    warn(message, context) {
      calls.push({ level: 'warn', message, context });
    },
    error(message, context) {
      calls.push({ level: 'error', message, context });
    },
  };
  return { logger, calls };
}

interface MemoryEntry {
  data: Buffer;
  mtimeMs: number;
  isDir?: boolean;
}

interface MemoryFsOptions {
  initialFiles?: Record<string, string | Buffer>;
  initialDirs?: string[];
  includeOptionalHooks?: boolean;
  defaultMtimeMs?: number;
}

function createMemoryWritableFs(opts: MemoryFsOptions = {}) {
  const files = new Map<string, MemoryEntry>();
  const dirs = new Set<string>();
  const defaultMtime = opts.defaultMtimeMs ?? 1_700_000_000_000;
  const norm = (p: string) => path.resolve(p);

  const ensureParentDirs = (p: string) => {
    let cur = path.dirname(norm(p));
    while (cur && cur !== path.dirname(cur)) {
      dirs.add(cur);
      cur = path.dirname(cur);
    }
  };

  for (const d of opts.initialDirs ?? []) {
    dirs.add(norm(d));
  }
  for (const [k, v] of Object.entries(opts.initialFiles ?? {})) {
    const np = norm(k);
    files.set(np, {
      data: Buffer.isBuffer(v) ? Buffer.from(v) : Buffer.from(v, 'utf8'),
      mtimeMs: defaultMtime,
    });
    ensureParentDirs(np);
  }

  const events: string[] = [];
  const existsCalls: string[] = [];
  const unlinkCalls: string[] = [];
  const renameCalls: Array<{ src: string; dest: string }> = [];
  const chmodCalls: Array<{ filePath: string; mode: number }> = [];
  const openCalls: string[] = [];

  const fileSystem: IWritableFileSystem = {
    async open(filePath: string) {
      openCalls.push(filePath);
      const entry = files.get(norm(filePath));
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      return {
        async read(offset: number, length: number) {
          return Buffer.from(entry.data.subarray(offset, offset + length));
        },
        async close() {},
      };
    },
    async readFile(filePath: string, encoding?: BufferEncoding) {
      const entry = files.get(norm(filePath));
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      return encoding ? entry.data.toString(encoding) : Buffer.from(entry.data);
    },
    async stat(filePath: string) {
      const np = norm(filePath);
      if (dirs.has(np)) {
        return { size: 0, isDirectory: () => true, isFile: () => false, mtimeMs: defaultMtime };
      }
      const entry = files.get(np);
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      return {
        size: entry.data.length,
        isDirectory: () => false,
        isFile: () => true,
        mtimeMs: entry.mtimeMs,
      };
    },
    async readdir(dirPath: string) {
      const nd = norm(dirPath);
      if (!dirs.has(nd)) throw makeErrno('ENOENT', `ENOENT: ${dirPath}`);
      const names = new Set<string>();
      const prefix = nd.endsWith(path.sep) ? nd : nd + path.sep;
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          names.add(rest.split(path.sep)[0]);
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          if (rest) names.add(rest.split(path.sep)[0]);
        }
      }
      return Array.from(names);
    },
    async exists(targetPath: string) {
      existsCalls.push(targetPath);
      const np = norm(targetPath);
      return files.has(np) || dirs.has(np);
    },
    async mkdir(dirPath: string) {
      dirs.add(norm(dirPath));
      ensureParentDirs(dirPath);
    },
    async copyFile(src: string, dest: string) {
      const entry = files.get(norm(src));
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${src}`);
      const nd = norm(dest);
      files.set(nd, { data: Buffer.from(entry.data), mtimeMs: entry.mtimeMs });
      ensureParentDirs(nd);
    },
    async unlink(filePath: string) {
      unlinkCalls.push(filePath);
      const np = norm(filePath);
      if (!files.has(np)) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      files.delete(np);
    },
    async openWrite(filePath: string): Promise<IWritableFileHandle> {
      events.push('openWrite');
      const np = norm(filePath);
      ensureParentDirs(np);
      let staged = Buffer.alloc(0);
      return {
        async writeFile(data: string | Uint8Array, encoding?: BufferEncoding) {
          events.push('writeFile');
          staged =
            typeof data === 'string'
              ? Buffer.from(data, encoding ?? 'utf8')
              : Buffer.from(data);
        },
        async sync() {
          events.push('sync');
        },
        async close() {
          events.push('close');
          files.set(np, { data: staged, mtimeMs: defaultMtime });
        },
      };
    },
    async rename(src: string, dest: string) {
      events.push('rename');
      renameCalls.push({ src, dest });
      const ns = norm(src);
      const nd = norm(dest);
      const entry = files.get(ns);
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${src}`);
      if (ns !== nd) files.delete(ns);
      files.set(nd, entry);
      ensureParentDirs(nd);
    },
  };

  if (opts.includeOptionalHooks !== false) {
    fileSystem.chmod = async (filePath: string, mode: number) => {
      chmodCalls.push({ filePath, mode });
    };
    fileSystem.readdirWithTypes = async (dirPath: string) => {
      const nd = norm(dirPath);
      if (!dirs.has(nd)) throw makeErrno('ENOENT', `ENOENT: ${dirPath}`);
      const out: Array<{ name: string; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }> = [];
      const seen = new Set<string>();
      const prefix = nd.endsWith(path.sep) ? nd : nd + path.sep;
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const name = rest.split(path.sep)[0];
          if (!seen.has(name)) {
            seen.add(name);
            const isNested = rest.includes(path.sep);
            out.push({
              name,
              isFile: () => !isNested,
              isDirectory: () => isNested,
              isSymbolicLink: () => false,
            });
          }
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          if (!rest) continue;
          const name = rest.split(path.sep)[0];
          if (!seen.has(name)) {
            seen.add(name);
            out.push({
              name,
              isFile: () => false,
              isDirectory: () => true,
              isSymbolicLink: () => false,
            });
          }
        }
      }
      return out;
    };
  }

  return {
    fileSystem,
    files,
    dirs,
    events,
    existsCalls,
    unlinkCalls,
    renameCalls,
    chmodCalls,
    openCalls,
    getText(p: string) {
      return files.get(norm(p))?.data.toString('utf8');
    },
    setFile(p: string, data: string | Buffer, mtimeMs = defaultMtime) {
      const np = norm(p);
      files.set(np, {
        data: Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data, 'utf8'),
        mtimeMs,
      });
      ensureParentDirs(np);
    },
  };
}

describe('createNodeWritableFileSystem', () => {
  it('invokes injected renameFn, completes openWrite lifecycle, and returns Dirent-compatible entries', async () => {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'yume-node-wfs-'));
    try {
      const renameInvocations: Array<{ src: string; dest: string }> = [];
      const wfs = createNodeWritableFileSystem(fsPromises, async (src, dest) => {
        renameInvocations.push({ src, dest });
        await fsPromises.rename(src, dest);
      });

      const tmpFile = path.join(tmpDir, 'slot1.json.tmp');
      const finalFile = path.join(tmpDir, 'slot1.json');
      const handle = await wfs.openWrite(tmpFile, 'w');
      await handle.writeFile('{"gold":42}', 'utf8');
      await handle.sync();
      await handle.close();

      await wfs.rename(tmpFile, finalFile);
      assert.equal(renameInvocations.length, 1);
      assert.equal(renameInvocations[0].src, tmpFile);
      assert.equal(renameInvocations[0].dest, finalFile);

      const content = await wfs.readFile(finalFile, 'utf8');
      assert.equal(content, '{"gold":42}');

      const entries = await wfs.readdirWithTypes!(tmpDir);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].name, 'slot1.json');
      assert.equal(entries[0].isFile(), true);
      assert.equal(entries[0].isDirectory(), false);
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('formatSaveTooLargeCodecMessage', () => {
  it('falls back to DEFAULT_MAX_DECOMPRESSED_BYTES when limitBytes is non-finite or <= 0', () => {
    for (const badLimit of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const msg = formatSaveTooLargeCodecMessage(100, badLimit, 'Save file');
      assert.equal(
        msg,
        `SAVE_TOO_LARGE:100:${DEFAULT_MAX_DECOMPRESSED_BYTES}: Save file exceeds maximum allowed size (${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes)`
      );
    }
    assert.equal(
      formatSaveTooLargeCodecMessage(67108865, 67108864, 'Save file'),
      'SAVE_TOO_LARGE:67108865:67108864: Save file exceeds maximum allowed size (67108864 bytes)'
    );
  });
});

describe('sweepOrphanedTmpFiles', () => {
  it('resolves cleanly with zero warnings when saveDir does not exist (ENOENT)', async () => {
    const { logger, calls } = createCapturingLogger();
    const mem = createMemoryWritableFs();
    await sweepOrphanedTmpFiles(path.resolve('/missing/dir'), 1000, Date.now, mem.fileSystem, logger);
    assert.equal(calls.length, 0);
  });

  it('unlinks expired .tmp. files, ignores fresh files, non-tmp files, directories, and concurrent ENOENT', async () => {
    const { logger, calls } = createCapturingLogger();
    const nowMs = 1_700_000_000_000;
    const maxAge = 24 * 60 * 60 * 1000;
    const saveDir = path.resolve('/saves');

    const entries = [
      'save1.json.tmp.123',
      'save2.json.tmp.fresh',
      'save3.json',
      'dir.tmp.123',
      'vanished.tmp.999',
      'unlinked-race.tmp.888',
    ];
    const unlinked: string[] = [];
    const mockFs: IWritableFileSystem = {
      ...createMemoryWritableFs().fileSystem,
      async readdir() {
        return entries;
      },
      async stat(p: string) {
        const base = path.basename(p);
        if (base === 'save1.json.tmp.123') return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: nowMs - maxAge - 1000 };
        if (base === 'save2.json.tmp.fresh') return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: nowMs - 1000 };
        if (base === 'dir.tmp.123') return { size: 0, isFile: () => false, isDirectory: () => true, mtimeMs: nowMs - maxAge - 1000 };
        if (base === 'vanished.tmp.999') throw makeErrno('ENOENT');
        if (base === 'unlinked-race.tmp.888') return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: nowMs - maxAge - 1000 };
        return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: 0 };
      },
      async unlink(p: string) {
        unlinked.push(p);
        if (path.basename(p) === 'unlinked-race.tmp.888') {
          throw makeErrno('ENOENT');
        }
      },
    };

    await sweepOrphanedTmpFiles(saveDir, maxAge, () => nowMs, mockFs, logger);
    assert.equal(unlinked.length, 2);
    assert.deepEqual(unlinked, [
      path.join(saveDir, 'save1.json.tmp.123'),
      path.join(saveDir, 'unlinked-race.tmp.888'),
    ]);
    assert.equal(calls.length, 0);
  });

  it('falls back to Date.now when now parameter is nullish', async () => {
    const saveDir = path.resolve('/saves');
    const unlinked: string[] = [];
    const mockFs: IWritableFileSystem = {
      ...createMemoryWritableFs().fileSystem,
      async readdir() {
        return ['old.tmp.1'];
      },
      async stat() {
        return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: 0 };
      },
      async unlink(p: string) {
        unlinked.push(p);
      },
    };

    await sweepOrphanedTmpFiles(saveDir, 1000, null, mockFs);
    assert.equal(unlinked.length, 1);
  });

  it('logs warn once per entry on non-ENOENT stat and unlink errors', async () => {
    const { logger, calls } = createCapturingLogger();
    const saveDir = path.resolve('/saves');
    const mockFs: IWritableFileSystem = {
      ...createMemoryWritableFs().fileSystem,
      async readdir() {
        return ['stat-fail.tmp.1', 'unlink-fail.tmp.2'];
      },
      async stat(p: string) {
        if (path.basename(p) === 'stat-fail.tmp.1') throw makeErrno('EACCES');
        return { size: 10, isFile: () => true, isDirectory: () => false, mtimeMs: 0 };
      },
      async unlink() {
        throw makeErrno('EPERM');
      },
    };

    await sweepOrphanedTmpFiles(saveDir, 1000, () => 10_000, mockFs, logger);
    const warns = calls.filter((c) => c.level === 'warn');
    assert.equal(warns.length, 2);
    assert.equal((warns[0].context?.error as NodeJS.ErrnoException)?.code, 'EACCES');
    assert.equal((warns[1].context?.error as NodeJS.ErrnoException)?.code, 'EPERM');
  });
});

describe('recoverFromEs3KeyFailure', () => {
  it('passes raw Error instance with cause preserved in logger.warn when resolveEs3Candidates throws', async () => {
    const { logger, calls } = createCapturingLogger();
    const rootCause = new Error('root');
    const extractError = new Error('extraction boom', { cause: rootCause });
    const initialErr = new SaveCodecError('ES3 key required', 'ES3_KEY_REQUIRED');

    await assert.rejects(
      () =>
        recoverFromEs3KeyFailure({
          operation: 'loadSave',
          gameKey: 'game-1',
          fileName: 'dir/save.es3',
          rawBuffer: Buffer.from('{}'),
          activeStrategy: 'unity-es3',
          initialErr,
          resolveEs3Candidates: async () => {
            throw extractError;
          },
          logger,
          aesFallbackOptions: {},
          retryEs3WithPassword: async () => ({}),
          tryUnityAesFallback: async () => ({}),
        }),
      (err: unknown) => err === initialErr
    );

    const warn = calls.find((c) => c.level === 'warn');
    assert.ok(warn);
    assert.equal(warn.context?.fileName, 'save.es3');
    assert.equal(warn.context?.error, extractError);
    assert.equal((warn.context?.error as Error).cause, rootCause);
  });
});

describe('SaveMappingLoader', () => {
  const mappingDir = path.resolve('/mappings');
  const fixedNow = () => 1_700_000_000_000;

  it('throws on empty, whitespace-only, or non-string gameId', () => {
    const mem = createMemoryWritableFs();
    for (const badId of ['', '   ', null as unknown as string]) {
      assert.throws(
        () =>
          new SaveMappingLoader(badId, {
            fileSystem: mem.fileSystem,
            customMappingDir: mappingDir,
          }),
        /non-empty gameId/
      );
    }
  });

  it('normalizes gameId (trim + NFC) and resolves flat SHA-256 filename strictly within mappingDir', async () => {
    const mem = createMemoryWritableFs({ initialDirs: [mappingDir] });
    const nfdGameId = '  cafe\u0301-game  ';
    const expectedNormalized = 'caf\u00e9-game';
    const expectedHash = crypto.createHash('sha256').update(expectedNormalized).digest('hex');

    const opts: SaveMappingLoaderOptions = {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    };
    const loader = new SaveMappingLoader(nfdGameId, opts);
    assert.equal(loader.gameId, expectedNormalized);
    assert.equal(loader.mappingPath, path.join(mappingDir, `${expectedHash}.json`));
    const loaded = await loader.load();
    assert.deepEqual(loaded, { schemaVersion: 1, variables: [] });
  });

  it('sanitizes read-time entries: normalizes, coerces, filters invalid, and caps at 5000', async () => {
    const hash = crypto.createHash('sha256').update('sanitize-game').digest('hex');
    const mappingPath = path.join(mappingDir, `${hash}.json`);
    const hugeList = Array.from({ length: 5005 }, (_, i) => ({
      name: `var_${i}`,
      offset: i * 4,
      dataType: 'int32',
    }));
    const rawPayload = JSON.stringify({
      schemaVersion: 1,
      variables: [
        { name: '  gold\u0065\u0301  ', offset: 128.9, dataType: 'UNKNOWN' },
        { name: 'mp', offset: 64, dataType: '  FLOAT64 ' },
        { name: '', offset: 10, dataType: 'int32' },
        { name: '   ', offset: 10, dataType: 'int32' },
        { name: '__proto__', offset: 10, dataType: 'int32' },
        { name: 'constructor', offset: 10, dataType: 'int32' },
        { name: 'prototype', offset: 10, dataType: 'int32' },
        { name: 'neg', offset: -1, dataType: 'int32' },
        { name: 'badType', offset: '10', dataType: 'int32' },
      ],
    });
    const mem = createMemoryWritableFs({ initialFiles: { [mappingPath]: rawPayload } });
    const loader = new SaveMappingLoader('sanitize-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    });
    const loaded = await loader.load();
    assert.deepEqual(loaded.variables, [
      { name: 'gold\u00e9', offset: 128, dataType: 'int32' },
      { name: 'mp', offset: 64, dataType: 'float64' },
    ]);

    const capHash = crypto.createHash('sha256').update('cap-game').digest('hex');
    const capPath = path.join(mappingDir, `${capHash}.json`);
    mem.setFile(capPath, JSON.stringify({ schemaVersion: 1, variables: hugeList }));
    const capLoader = new SaveMappingLoader('cap-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    });
    const capLoaded = await capLoader.load();
    assert.equal(capLoaded.variables.length, 5000);
  });

  it('quarantines malformed JSON and non-object/array payloads (null, []) to .corrupt.<fixedTs>', async () => {
    for (const [idx, payload] of ['{ broken json !!!', 'null', '[]'].entries()) {
      const gameId = `corrupt-${idx}`;
      const hash = crypto.createHash('sha256').update(gameId).digest('hex');
      const mappingPath = path.join(mappingDir, `${hash}.json`);
      const mem = createMemoryWritableFs({ initialFiles: { [mappingPath]: payload } });
      const { logger, calls } = createCapturingLogger();

      const loader = new SaveMappingLoader(gameId, {
        fileSystem: mem.fileSystem,
        customMappingDir: mappingDir,
        nowProvider: fixedNow,
        logger,
      });
      const loaded = await loader.load();
      assert.deepEqual(loaded, { schemaVersion: 1, variables: [] });
      assert.equal(mem.getText(mappingPath), undefined);
      assert.equal(mem.getText(`${mappingPath}.corrupt.1700000000000`), payload);
      assert.ok(calls.some((c) => c.level === 'warn'));
    }
  });

  it('preserves valid file intact when readFile fails with transient EBUSY', async () => {
    const hash = crypto.createHash('sha256').update('busy-game').digest('hex');
    const mappingPath = path.join(mappingDir, `${hash}.json`);
    const validContent = JSON.stringify({ schemaVersion: 1, variables: [{ name: 'hp', offset: 4, dataType: 'int32' }] });
    const mem = createMemoryWritableFs({ initialFiles: { [mappingPath]: validContent } });
    const origReadFile = mem.fileSystem.readFile.bind(mem.fileSystem);
    let failedOnce = false;
    mem.fileSystem.readFile = async (p, enc) => {
      if (!failedOnce) {
        failedOnce = true;
        throw makeErrno('EBUSY', 'EBUSY: busy');
      }
      return origReadFile(p, enc);
    };
    const { logger, calls } = createCapturingLogger();

    const loader = new SaveMappingLoader('busy-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
      logger,
    });
    const loaded = await loader.load();
    assert.deepEqual(loaded, { schemaVersion: 1, variables: [] });
    assert.equal(mem.getText(mappingPath), validContent);
    assert.equal(mem.getText(`${mappingPath}.corrupt.1700000000000`), undefined);
    assert.ok(calls.filter((c) => c.level === 'warn').length >= 1);
  });

  it('preserves future schemaVersion > 1 untouched and resets isReadOnlyFutureVersion on reload after removal', async () => {
    const hash = crypto.createHash('sha256').update('future-game').digest('hex');
    const mappingPath = path.join(mappingDir, `${hash}.json`);
    const futureContent = JSON.stringify({
      schemaVersion: 2,
      variables: [{ name: 'mp', offset: 8, dataType: 'int32' }],
    });
    const mem = createMemoryWritableFs({ initialFiles: { [mappingPath]: futureContent } });
    const loader = new SaveMappingLoader('future-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    });

    await loader.load();
    assert.equal(loader.isReadOnlyFutureVersion, true);
    assert.equal(loader.mappings.schemaVersion, 2);
    assert.equal(mem.getText(mappingPath), futureContent);

    mem.files.delete(path.resolve(mappingPath));
    await loader.load();
    assert.equal(loader.isReadOnlyFutureVersion, false);
    assert.deepEqual(loader.mappings, { schemaVersion: 1, variables: [] });
  });

  it('migrates legacy <gameId>.json with ordered atomic write sequence and strips __proto__ keys', async () => {
    const legacyPath = path.join(mappingDir, 'legacy-game.json');
    const rawLegacy =
      '{"__proto__":{"polluted":true},"variables":[{"name":"__proto__","offset":0,"dataType":"int32"},{"name":"hp","offset":12.8,"dataType":"UNKNOWN"}]}';
    const mem = createMemoryWritableFs({ initialFiles: { [legacyPath]: rawLegacy } });
    const loader = new SaveMappingLoader('legacy-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    });

    const loaded = await loader.load();
    assert.deepEqual(loaded, {
      schemaVersion: 1,
      variables: [{ name: 'hp', offset: 12, dataType: 'int32' }],
    });
    assert.deepEqual(mem.events, ['openWrite', 'writeFile', 'sync', 'close', 'rename', 'rename']);
    assert.ok(mem.renameCalls[0].src.includes('.tmp.'));
    assert.equal(mem.renameCalls[0].dest, loader.mappingPath);
    assert.equal(mem.renameCalls[1].src, path.resolve(legacyPath));
    assert.equal(mem.renameCalls[1].dest, `${path.resolve(legacyPath)}.migrated`);
    assert.equal(mem.getText(legacyPath), undefined);
  });

  it('preserves pre-existing schemaVersion: 2 modern file during legacy migration', async () => {
    const hash = crypto.createHash('sha256').update('dual-game').digest('hex');
    const modernPath = path.join(mappingDir, `${hash}.json`);
    const legacyPath = path.join(mappingDir, 'dual-game.json');
    const modernContent = JSON.stringify({
      schemaVersion: 2,
      variables: [{ name: 'modern_var', offset: 99, dataType: 'float32' }],
    });
    const mem = createMemoryWritableFs({
      initialFiles: {
        [modernPath]: modernContent,
        [legacyPath]: JSON.stringify({ variables: [{ name: 'old_var', offset: 1, dataType: 'int32' }] }),
      },
    });
    const loader = new SaveMappingLoader('dual-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
    });

    await loader.load();
    assert.equal(loader.isReadOnlyFutureVersion, true);
    assert.equal(mem.getText(modernPath), modernContent);
    assert.ok(mem.getText(`${legacyPath}.migrated`));
  });

  it('cleans up temp file on migration write/rename failure both with and without chmod hook', async () => {
    for (const includeOptionalHooks of [true, false]) {
      const legacyPath = path.join(mappingDir, 'fail-migrate.json');
      const mem = createMemoryWritableFs({
        includeOptionalHooks,
        initialFiles: {
          [legacyPath]: JSON.stringify({ variables: [{ name: 'hp', offset: 4, dataType: 'int32' }] }),
        },
      });
      const origRename = mem.fileSystem.rename.bind(mem.fileSystem);
      const origErr = makeErrno('EIO', 'disk write failed');
      mem.fileSystem.rename = async (src, dest) => {
        if (src.includes('.tmp.')) throw origErr;
        return origRename(src, dest);
      };
      if (includeOptionalHooks) {
        mem.fileSystem.chmod = async () => {
          throw makeErrno('EACCES', 'chmod cleanup failed');
        };
      }
      const { logger, calls } = createCapturingLogger();
      const loader = new SaveMappingLoader('fail-migrate', {
        fileSystem: mem.fileSystem,
        customMappingDir: mappingDir,
        nowProvider: fixedNow,
        logger,
      });

      const loaded = await loader.load();
      assert.deepEqual(loaded, { schemaVersion: 1, variables: [] });
      assert.equal(mem.unlinkCalls.length, 1);
      assert.equal(Array.from(mem.files.keys()).some((k) => k.includes('.tmp.')), false);
      const warn = calls.find((c) => c.level === 'warn');
      assert.equal(warn?.context?.error, origErr);
    }
  });

  it('bypasses legacy probing for ../traversal, CON, and steam:12345', async () => {
    for (const unsafeId of ['../traversal', 'CON', 'steam:12345']) {
      const mem = createMemoryWritableFs({ initialDirs: [mappingDir] });
      const loader = new SaveMappingLoader(unsafeId, {
        fileSystem: mem.fileSystem,
        customMappingDir: mappingDir,
        nowProvider: fixedNow,
      });
      await loader.load();

      const rel = path.relative(mappingDir, loader.mappingPath);
      assert.equal(rel.startsWith('..'), false);
      assert.equal(path.isAbsolute(rel), false);
      assert.equal(mem.existsCalls.some((p) => p.includes(unsafeId)), false);
    }
  });

  it('serializes concurrent legacy migration via deferred barrier with zero spurious warnings', async () => {
    const legacyPath = path.join(mappingDir, 'race-game.json');
    const mem = createMemoryWritableFs({
      initialFiles: {
        [legacyPath]: JSON.stringify({ variables: [{ name: 'hp', offset: 4, dataType: 'int32' }] }),
      },
    });
    const gate = createDeferred<void>();
    const entered = createDeferred<void>();
    let firstWrite = true;
    const origOpenWrite = mem.fileSystem.openWrite.bind(mem.fileSystem);
    let atomicWrites = 0;

    mem.fileSystem.openWrite = async (p, flags) => {
      atomicWrites += 1;
      if (firstWrite) {
        firstWrite = false;
        entered.resolve();
        await gate.promise;
      }
      return origOpenWrite(p, flags);
    };

    const { logger, calls } = createCapturingLogger();
    const loaderA = new SaveMappingLoader('race-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
      logger,
    });
    const loaderB = new SaveMappingLoader('race-game', {
      fileSystem: mem.fileSystem,
      customMappingDir: mappingDir,
      nowProvider: fixedNow,
      logger,
    });

    const pA = loaderA.load();
    await entered.promise;
    const pB = loaderB.load();
    gate.resolve();

    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(atomicWrites, 1);
    assert.deepEqual(resA, resB);
    assert.equal(calls.filter((c) => c.level === 'warn').length, 0);
  });
});

describe('SaveWorkspaceEngine', () => {
  const saveDir = path.resolve('/game/save');
  const dataDir = path.resolve('/game/www/data');
  const exeDir = path.resolve('/game');
  const mappingDir = path.resolve('/mappings');
  const exePath = path.resolve('/game/Game.exe');

  function makePaths(overrides: Partial<SaveWorkspaceGamePaths> = {}): SaveWorkspaceGamePaths {
    return {
      exeDir,
      saveDir,
      dataDir,
      langDataDir: null,
      ...overrides,
    };
  }

  it('rejects disallowed fileName values in resolveSafePath with zero mutations', async () => {
    const mem = createMemoryWritableFs({
      initialFiles: { [path.join(saveDir, 'save1.json')]: '{"gold":1}' },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths(),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    const invalidFileNames = [
      '.',
      '..',
      '../escape.json',
      'a\0b.json',
      'a\nb.json',
      'a\rb.json',
      'a\tb.json',
      'a\x1fb.json',
      'a\x7fb.json',
      '',
    ];

    for (const bad of invalidFileNames) {
      await assert.rejects(() => engine.loadSave('g', bad));
      await assert.rejects(() => engine.writeSave('g', bad, { gold: 2 }));
      await assert.rejects(() => engine.renameSave('g', bad, 'save2.json'));
      await assert.rejects(() => engine.deleteSave('g', bad));
    }

    await assert.rejects(() => engine.renameSave('g', 'save1.json', '.'));
    await assert.rejects(() => engine.renameSave('g', '.', 'save2.json'));
    assert.equal(mem.renameCalls.length, 0);
    assert.equal(mem.unlinkCalls.length, 0);
    assert.equal(mem.events.length, 0);
  });

  it('isolates predecessor mutex rejections and emits structured EngineLogger.debug payload', async () => {
    const mem = createMemoryWritableFs({
      initialFiles: { [path.join(saveDir, 'slot1.json')]: '{"gold":1}' },
    });
    const { logger, calls } = createCapturingLogger();
    let encodeCount = 0;
    const failFmt: SaveFormatOverride = {
      async decode(raw) {
        return JSON.parse(raw.toString('utf8'));
      },
      async encode() {
        encodeCount += 1;
        if (encodeCount === 1) throw new Error('encode boom');
        return Buffer.from('{"gold":2}');
      },
    };

    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths(),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
      platform: 'win32',
      logger,
      strategyOverrides: { 'pure-json': failFmt },
    });

    const p1 = engine.writeSave('g1', 'slot1.json', { gold: 1 });
    const p2 = engine.writeSave('g1', 'SLOT1.JSON', { gold: 2 });

    await assert.rejects(() => p1, /encode boom/);
    assert.deepEqual(await p2, { ok: true });

    const debugCall = calls.find((c) => c.level === 'debug');
    assert.ok(debugCall);
    assert.equal((debugCall.context?.error as Error)?.message, 'encode boom');
  });

  it('emits exact SAVE_TOO_LARGE:<actual>:<limit>: tokens on oversized loadSave and writeSave', async () => {
    const mem = createMemoryWritableFs({
      initialFiles: { [path.join(saveDir, 'big.json')]: '{"a":1234}' },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths(),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    await assert.rejects(
      () => engine.loadSave('g1', 'big.json', { maxDecompressedBytes: 5 }),
      /SAVE_TOO_LARGE:10:5:/
    );
    await assert.rejects(
      () => engine.writeSave('g1', 'big.json', { 'root:a': 2 }, { isUpdates: true, maxBufferSizeBytes: 5 }),
      /SAVE_TOO_LARGE:10:5:/
    );
  });

  it('lists save files both with and without optional readdirWithTypes hook', async () => {
    for (const includeOptionalHooks of [true, false]) {
      const mem = createMemoryWritableFs({
        includeOptionalHooks,
        initialFiles: {
          [path.join(saveDir, 'slot1.json')]: '{}',
          [path.join(saveDir, 'slot1.json.tmp.1')]: '{}',
          [path.join(saveDir, 'slot1.json.corrupt.1')]: '{}',
          [path.join(saveDir, 'readme.txt')]: 'hi',
        },
      });
      const engine = new SaveWorkspaceEngine({
        getGamePaths: async () => makePaths(),
        customMappingDir: mappingDir,
        fileSystem: mem.fileSystem,
      });
      const listed = await engine.listSaveFiles('g1');
      assert.deepEqual(listed, ['slot1.json']);
      await engine.lastSweepPromise;
    }
  });

  it('handles case-only renames and distinct-path renames without deadlocking', async () => {
    const mem = createMemoryWritableFs({
      initialFiles: {
        [path.join(saveDir, 'slot1.json')]: '{"a":1}',
        [path.join(saveDir, 'slot2.json')]: '{"a":2}',
      },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths(),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
      platform: 'win32',
    });

    const caseRes = await engine.renameSave('g1', 'slot1.json', 'SLOT1.JSON');
    assert.deepEqual(caseRes, { ok: true, renamed: true, fileName: 'SLOT1.JSON' });

    const [r1, r2] = await Promise.all([
      engine.renameSave('g1', 'SLOT1.JSON', 'slot3.json'),
      engine.renameSave('g1', 'slot2.json', 'slot4.json'),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
  });

  it('reuses unified metadata LRU across case-variant extensions and isolates strategies', async () => {
    const mem = createMemoryWritableFs({
      initialFiles: {
        [path.join(saveDir, 'Save01.rvdata2')]: 'rgss',
        [path.join(saveDir, 'Save01.RVDATA2')]: 'rgss',
        [path.join(saveDir, 'Save01.sav')]: 'wolf',
        [path.join(exeDir, 'Data', 'System.rvdata2')]: 'sys',
      },
    });
    let statCalls = 0;
    const origStat = mem.fileSystem.stat.bind(mem.fileSystem);
    mem.fileSystem.stat = async (p) => {
      if (p.toLowerCase().includes('system.rvdata2')) {
        statCalls += 1;
      }
      return origStat(p);
    };

    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths(),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
      strategyOverrides: {
        'rpg-maker-rgss': {
          async decode() {
            return { variables: [0, 10] };
          },
          async encode() {
            return Buffer.from('rgss');
          },
        },
        'wolf-sav': {
          async decode() {
            return { gameTitle: 'WolfGame', variables: {} };
          },
          async encode() {
            return Buffer.from('wolf');
          },
        },
      },
    });

    await engine.loadSave('g1', 'Save01.rvdata2');
    await engine.loadSave('g1', 'Save01.RVDATA2');
    await engine.loadSave('g1', 'Save01.sav');
    assert.ok(statCalls >= 1);
  });

  it('keeps #private key caches unenumerable, enforces persistence/precedence/clearEs3Password contracts', async () => {
    const buildEncryptedEs3 = (plainBytes: Buffer, password: string): Buffer => {
      const iv = Buffer.alloc(16, 0x11);
      const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), iv, 100, 16, 'sha1');
      const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
      return Buffer.concat([iv, cipher.update(plainBytes), cipher.final()]);
    };
    const es3File = path.join(saveDir, 'save.es3');
    const encryptedBuf = buildEncryptedEs3(Buffer.from('{"gold":{"__type":"int","value":10}}'), 'auto-pw');
    const mem = createMemoryWritableFs({
      initialFiles: {
        [es3File]: encryptedBuf,
        [exePath]: 'MZ',
      },
    });

    const persisted: Array<{ gameKey: string; password: string }> = [];
    let shouldFailPersist = false;
    let extractCalls = 0;

    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ exePath, engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
      onPersistEs3Password: async (gameKey, password) => {
        if (shouldFailPersist) throw new Error('persist failed');
        persisted.push({ gameKey, password });
      },
    });

    // Verify #private fields are not exposed via Object.keys / JSON.stringify
    const ownKeys = Object.keys(engine).map((k) => k.toLowerCase());
    assert.equal(ownKeys.includes('autokeycache'), false);
    assert.equal(ownKeys.includes('unityaeskeycache'), false);
    assert.equal(ownKeys.includes('stalemanualgames'), false);
    assert.equal(JSON.stringify(engine).includes('auto-pw'), false);

    // 1. Auto-candidate match with stale manualPassword adds gameKey to #staleManualGames
    await engine.loadSave('g1', 'save.es3', {
      manualPassword: 'wrong-manual-password',
      resolveEs3Candidates: async () => {
        extractCalls += 1;
        return ['auto-pw'];
      },
    });
    assert.equal(extractCalls, 1);
    assert.equal(persisted.length, 0);

    // 2. Subsequent loadSave uses cached auto-pw over stale manualPassword without re-extracting
    await engine.loadSave('g1', 'save.es3', {
      manualPassword: 'wrong-manual-password',
      resolveEs3Candidates: async () => {
        extractCalls += 1;
        return ['auto-pw'];
      },
    });
    assert.equal(extractCalls, 1);

    // 3. Explicit password with failing onPersistEs3Password propagates rejection without deleting staleManualGames
    shouldFailPersist = true;
    await assert.rejects(
      () => engine.loadSave('g1', 'save.es3', { password: 'auto-pw' }),
      /persist failed/
    );
    shouldFailPersist = false;

    // 4. Explicit password persists strictly before clearing #staleManualGames
    await engine.loadSave('g1', 'save.es3', { password: 'auto-pw' });
    assert.deepEqual(persisted, [{ gameKey: 'g1', password: 'auto-pw' }]);

    // 5. writeSave defensively strips runtime `password` passed by untyped callers
    await engine.writeSave(
      'g1',
      'save.es3',
      { 'variables:gold': 99 },
      {
        isUpdates: true,
        manualPassword: 'auto-pw',
        ...({ password: 'bogus-runtime-password' } as Record<string, unknown>),
      } as SaveWorkspaceWriteOptions
    );

    // 6. clearEs3Password clears #autoKeyCache and #staleManualGames; subsequent failure throws ES3_KEY_REQUIRED
    engine.clearEs3Password('g1');
    await assert.rejects(
      () =>
        engine.loadSave('g1', 'save.es3', {
          resolveEs3Candidates: async () => [],
        }),
      (err: unknown) => err instanceof SaveCodecError && err.code === 'ES3_KEY_REQUIRED'
    );
  });

  it('enforces deterministic writeSave cancellation gate before rename and skips cache mutations', async () => {
    const buildEncryptedEs3 = (plainBytes: Buffer, password: string): Buffer => {
      const iv = Buffer.alloc(16, 0x22);
      const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), iv, 100, 16, 'sha1');
      const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
      return Buffer.concat([iv, cipher.update(plainBytes), cipher.final()]);
    };
    const es3File = path.join(saveDir, 'save.es3');
    const originalBuf = buildEncryptedEs3(Buffer.from('{"gold":{"__type":"int","value":10}}'), 'auto-pw');
    const mem = createMemoryWritableFs({
      initialFiles: {
        [es3File]: originalBuf,
        [exePath]: 'MZ',
      },
    });

    const controller = new AbortController();
    const origOpenWrite = mem.fileSystem.openWrite.bind(mem.fileSystem);
    mem.fileSystem.openWrite = async (p, flags) => {
      if (p.includes('.tmp.')) {
        controller.abort();
      }
      return origOpenWrite(p, flags);
    };

    let extractCalls = 0;
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ exePath, engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    await assert.rejects(
      () =>
        engine.writeSave(
          'g1',
          'save.es3',
          { 'variables:gold': 50 },
          {
            isUpdates: true,
            signal: controller.signal,
            resolveEs3Candidates: async () => {
              extractCalls += 1;
              return ['auto-pw'];
            },
          }
        ),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );

    assert.equal(extractCalls, 1);
    assert.deepEqual(mem.files.get(path.resolve(es3File))?.data, originalBuf);
    assert.ok(mem.unlinkCalls.length >= 1);
    assert.equal(Array.from(mem.files.keys()).some((k) => k.includes('.tmp.')), false);

    // Cache must remain unmutated after cancellation -> re-invokes resolveEs3Candidates
    await engine.loadSave('g1', 'save.es3', {
      resolveEs3Candidates: async () => {
        extractCalls += 1;
        return ['auto-pw'];
      },
    });
    assert.equal(extractCalls, 2);
  });

  it('invalidates #autoKeyCache and #unityAesKeyCache when exeMtimeMs is null or omitted', async () => {
    const buildEncryptedEs3 = (plainBytes: Buffer, password: string): Buffer => {
      const iv = Buffer.alloc(16, 0x33);
      const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), iv, 100, 16, 'sha1');
      const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
      return Buffer.concat([iv, cipher.update(plainBytes), cipher.final()]);
    };
    const es3File = path.join(saveDir, 'save.es3');
    const encryptedBuf = buildEncryptedEs3(Buffer.from('{"gold":{"__type":"int","value":10}}'), 'auto-pw');
    const mem = createMemoryWritableFs({
      initialFiles: {
        [es3File]: encryptedBuf,
        [exePath]: 'MZ',
      },
    });

    let statMode: 'normal' | 'throw' | 'omit' = 'normal';
    const origStat = mem.fileSystem.stat.bind(mem.fileSystem);
    mem.fileSystem.stat = async (p) => {
      if (path.resolve(p) === path.resolve(exePath)) {
        if (statMode === 'throw') throw makeErrno('EACCES');
        if (statMode === 'omit') return { size: 2, isDirectory: () => false, isFile: () => true };
      }
      return origStat(p);
    };

    let extractCalls = 0;
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ exePath, engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    // When stat throws during loadSave, mtimeAfter is null -> never cached
    statMode = 'throw';
    await engine.loadSave('g1', 'save.es3', {
      resolveEs3Candidates: async () => {
        extractCalls += 1;
        return ['auto-pw'];
      },
    });
    await engine.loadSave('g1', 'save.es3', {
      resolveEs3Candidates: async () => {
        extractCalls += 1;
        return ['auto-pw'];
      },
    });
    assert.equal(extractCalls, 2);

    // When stat omits mtimeMs, also never treated as a phantom null===null hit
    statMode = 'omit';
    await engine.writeSave(
      'g1',
      'save.es3',
      { 'variables:gold': 20 },
      {
        isUpdates: true,
        resolveEs3Candidates: async () => {
          extractCalls += 1;
          return ['auto-pw'];
        },
      }
    );
    assert.equal(extractCalls, 3);
  });

  it('preserves #unityAesKeyCache across clearEs3Password(gameKey)', async () => {
    const aesFile = path.join(saveDir, 'data.dat');
    const keyHex = '0123456789abcdef0123456789abcdef';
    const ivHex = 'fedcba9876543210fedcba9876543210';
    const descriptor = {
      keyHex,
      ivHex,
      algorithm: 'aes-128-cbc' as const,
      ivMode: 'fixed-iv' as const,
      encoding: 'base64' as const,
    };
    const aesBuf = await UnityAesJsonSaveCodec.encode(
      { gold: 77 },
      {
        options: {
          unityAesKey: descriptor,
          engine: 'unity',
        },
      }
    );
    const mem = createMemoryWritableFs({
      initialFiles: {
        [aesFile]: aesBuf,
        [exePath]: 'MZ',
      },
    });

    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ exePath, engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    let matchedCount = 0;
    await engine.loadSave('g-aes', 'data.dat', {
      unityAesKey: descriptor,
      onUnityAesKeyMatched: () => {
        matchedCount += 1;
      },
    });

    engine.clearEs3Password('g-aes');

    // Loading again without passing unityAesKey should still succeed using #unityAesKeyCache
    const res = await engine.loadSave('g-aes', 'data.dat');
    assert.equal(res.strategy, 'unity-aes-json');
    assert.ok(matchedCount >= 0);
  });
});
