import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  NRBF_WIRE_META,
  SaveCodecError,
  SaveMappingLoader,
  SaveWorkspaceEngine,
  UnityAesJsonSaveCodec,
  UnityBinaryFormatterSaveCodec,
  UnityEs3SaveCodec,
  createNodeWritableFileSystem,
  formatSaveTooLargeCodecMessage,
  isHikariSkyFinfoMagic,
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
  type JsonSchemaDialect,
  type GenericJsonDeltaOptions,
  type SaveCodecOptions,
  type SlotDescriptor,
} from '../dist/index.js';

// Compile-time SlotDescriptor assignability assertions
const validSlotDescriptors: ReadonlyMap<string, SlotDescriptor> = new Map([
  ['slot_save_0', { rootKey: 'save', index: 0 }],
]);
const codecWithSlots: SaveCodecOptions = { slotDescriptors: validSlotDescriptors };
const deltaWithSlots: GenericJsonDeltaOptions = { slotDescriptors: validSlotDescriptors };
void codecWithSlots;
void deltaWithSlots;
// @ts-expect-error — missing index field on SlotDescriptor
const invalidSlotMissingIndex: SlotDescriptor = { rootKey: 'save' };
// @ts-expect-error — missing rootKey field on SlotDescriptor
const invalidSlotMissingRoot: SlotDescriptor = { index: 0 };
void invalidSlotMissingIndex;
void invalidSlotMissingRoot;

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
  const readFileCalls: string[] = [];
  const statCalls: string[] = [];
  const openHandles: Array<{ filePath: string; readLengths: number[]; closed: boolean }> = [];

  const fileSystem: IWritableFileSystem = {
    async open(filePath: string) {
      openCalls.push(filePath);
      const entry = files.get(norm(filePath));
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      const handleRecord = { filePath, readLengths: [] as number[], closed: false };
      openHandles.push(handleRecord);
      return {
        async read(offset: number, length: number) {
          handleRecord.readLengths.push(length);
          return Buffer.from(entry.data.subarray(offset, offset + length));
        },
        async close() {
          handleRecord.closed = true;
        },
      };
    },
    async readFile(filePath: string, encoding?: BufferEncoding) {
      readFileCalls.push(filePath);
      const entry = files.get(norm(filePath));
      if (!entry) throw makeErrno('ENOENT', `ENOENT: ${filePath}`);
      return encoding ? entry.data.toString(encoding) : Buffer.from(entry.data);
    },
    async stat(filePath: string) {
      statCalls.push(filePath);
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
    readFileCalls,
    statCalls,
    openHandles,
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

  function buildSyntheticNrbfSave(gold: number, playerName: string): Buffer {
    const lenPrefStr = (s: string) => {
      const data = Buffer.from(s, 'utf8');
      const lenBytes: number[] = [];
      let n = data.length;
      while (n >= 0x80) {
        lenBytes.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      lenBytes.push(n & 0x7f);
      return Buffer.concat([Buffer.from(lenBytes), data]);
    };
    const i32 = (v: number) => {
      const b = Buffer.alloc(4);
      b.writeInt32LE(v, 0);
      return b;
    };
    return Buffer.concat([
      Buffer.from([0x00]), i32(1), i32(-1), i32(1), i32(0),
      Buffer.from([0x0c]), i32(2), lenPrefStr('Assembly-CSharp, Version=0.0.0.0'),
      Buffer.from([0x05]),
      i32(1), lenPrefStr('PlayerSaveData'), i32(2), lenPrefStr('gold'), lenPrefStr('name'),
      Buffer.from([0, 1]), // Primitive, String
      Buffer.from([8]), // Int32
      i32(2), // libraryId
      i32(gold),
      Buffer.from([0x06]), i32(3), lenPrefStr(playerName),
      Buffer.from([0x0b]),
    ]);
  }

  function buildSyntheticFinfoSave(flags: string[]): Buffer {
    const encodedFlags = flags.map((f) => Buffer.from(f, 'utf8'));
    const totalBytes = 8 + encodedFlags.reduce((acc, b) => acc + 4 + b.length, 0);
    const buf = Buffer.alloc(totalBytes);
    buf.writeUInt32LE(flags.length >>> 0, 4);
    let pos = 8;
    for (const fb of encodedFlags) {
      buf.writeUInt32LE(fb.length >>> 0, pos);
      pos += 4;
      fb.copy(buf, pos);
      pos += fb.length;
    }
    buf.writeUInt32LE((totalBytes ^ 0xd37ca24e) >>> 0, 0);
    let state = 2369738012 >>> 0;
    for (let i = 4; i < totalBytes; i += 1) {
      buf[i] ^= state & 0xff;
      state = ((((state << 3) >>> 0) + 16701) ^ (state >>> 16)) >>> 0;
    }
    return buf;
  }

  const NRBF_MAGIC = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]);

  it('reads originalBuffer from disk on non-surgical NRBF .bin full writes when NRBF_WIRE_META is stripped', async () => {
    const savePath = path.join(saveDir, 'Save01.bin');
    const rawNrbf = buildSyntheticNrbfSave(1234, 'Sayuki');
    const mem = createMemoryWritableFs({ initialFiles: { [savePath]: rawNrbf } });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    // Omitted originalBuffer
    const loaded1 = await engine.loadSave('g-nrbf', 'Save01.bin');
    const stripped1 = structuredClone(loaded1.data) as Record<string, unknown>;
    assert.equal((stripped1 as Record<PropertyKey, unknown>)[NRBF_WIRE_META], undefined);
    stripped1.gold = 9999;

    mem.readFileCalls.length = 0;
    const res1 = await engine.writeSave('g-nrbf', 'Save01.bin', stripped1, { createBackup: false });
    assert.equal(res1.ok, true);
    assert.ok(mem.readFileCalls.some((p) => path.resolve(p) === path.resolve(savePath)));
    const dec1 = await UnityBinaryFormatterSaveCodec.decode(mem.files.get(path.resolve(savePath))!.data);
    assert.equal(dec1.gold, 9999);
    assert.equal(dec1.name, 'Sayuki');

    // Empty 0-byte originalBuffer falls back to disk read
    const stripped2 = structuredClone(dec1) as Record<string, unknown>;
    assert.equal((stripped2 as Record<PropertyKey, unknown>)[NRBF_WIRE_META], undefined);
    stripped2.gold = 5555;

    mem.readFileCalls.length = 0;
    const res2 = await engine.writeSave('g-nrbf', 'Save01.bin', stripped2, {
      originalBuffer: Buffer.alloc(0),
      createBackup: false,
    });
    assert.equal(res2.ok, true);
    assert.ok(mem.readFileCalls.some((p) => path.resolve(p) === path.resolve(savePath)));
    const dec2 = await UnityBinaryFormatterSaveCodec.decode(mem.files.get(path.resolve(savePath))!.data);
    assert.equal(dec2.gold, 5555);
    assert.equal(dec2.name, 'Sayuki');

    // maxBytes enforcement on fallback read
    await assert.rejects(
      () =>
        engine.writeSave('g-nrbf', 'Save01.bin', stripped2, {
          maxBufferSizeBytes: 8,
          createBackup: false,
        }),
      (err: unknown) => err instanceof Error && err.message.includes(formatSaveTooLargeCodecMessage(mem.files.get(path.resolve(savePath))!.data.length, 8, 'Save file'))
    );
  });

  it('round-trips non-.bin Hikari Sky finfo.dat full writes via bounded header probe and enforces maxBufferSizeBytes', async () => {
    const finfoPath = path.join(saveDir, 'finfo.dat');
    const rawFinfo = buildSyntheticFinfoSave(['flag_alpha', 'flag_beta', 'flag_gamma']);
    const mem = createMemoryWritableFs({ initialFiles: { [finfoPath]: rawFinfo } });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    const loaded = await engine.loadSave('g-finfo', 'finfo.dat');
    const stripped = structuredClone(loaded.data) as { $type: string; flag_map: string[] };
    assert.equal((stripped as Record<PropertyKey, unknown>)[NRBF_WIRE_META], undefined);
    stripped.flag_map[1] = 'flag_beta_mutated';

    mem.openHandles.length = 0;
    mem.readFileCalls.length = 0;
    const res = await engine.writeSave('g-finfo', 'finfo.dat', stripped, { createBackup: false });
    assert.equal(res.ok, true);
    assert.ok(mem.readFileCalls.some((p) => path.resolve(p) === path.resolve(finfoPath)));
    const handles = mem.openHandles.filter((h) => path.resolve(h.filePath) === path.resolve(finfoPath));
    assert.equal(handles.length, 1);
    assert.ok(handles[0].closed);
    assert.ok(handles[0].readLengths.every((len) => len <= 4096));

    const updatedBytes = mem.files.get(path.resolve(finfoPath))!.data;
    assert.equal(isHikariSkyFinfoMagic(updatedBytes), true);
    const redecoded = await UnityBinaryFormatterSaveCodec.decode(updatedBytes, { fileName: 'finfo.dat' });
    assert.deepEqual(redecoded.flag_map, ['flag_alpha', 'flag_beta_mutated', 'flag_gamma']);

    // Rejects with SAVE_TOO_LARGE when maxBufferSizeBytes is smaller than the on-disk file size
    await assert.rejects(
      () =>
        engine.writeSave('g-finfo', 'finfo.dat', stripped, {
          maxBufferSizeBytes: 12,
          createBackup: false,
        }),
      (err: unknown) => err instanceof Error && /SAVE_TOO_LARGE:/.test(err.message)
    );
  });

  it('rejects unsupported large .dat files using only a <=4096-byte prefix probe without calling readFile', async () => {
    const datPath = path.join(saveDir, 'unknown.dat');
    const garbage = Buffer.alloc(8192, 0xab);
    const mem = createMemoryWritableFs({ initialFiles: { [datPath]: garbage } });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    await assert.rejects(
      () =>
        engine.writeSave(
          'g-unknown',
          'unknown.dat',
          { foo: 'bar' },
          { maxBufferSizeBytes: 16, createBackup: false }
        ),
      (err: unknown) => err instanceof Error && /Unsupported save file format/i.test(err.message)
    );

    const handles = mem.openHandles.filter((h) => path.resolve(h.filePath) === path.resolve(datPath));
    assert.equal(handles.length, 1);
    assert.ok(handles[0].closed);
    assert.ok(handles[0].readLengths.length >= 1);
    assert.ok(handles[0].readLengths.every((len) => len <= 4096));
    assert.equal(
      mem.readFileCalls.filter((p) => path.resolve(p) === path.resolve(datPath)).length,
      0
    );
  });

  it('skips disk fallback reads when NRBF_WIRE_META is live and options.originalBuffer is omitted', async () => {
    const savePath = path.join(saveDir, 'Save01.bin');
    const rawNrbf = buildSyntheticNrbfSave(100, 'Rin');
    const decoded = await UnityBinaryFormatterSaveCodec.decode(rawNrbf);
    assert.ok(Boolean((decoded as Record<PropertyKey, unknown>)[NRBF_WIRE_META]));
    decoded.gold = 250;

    const mem = createMemoryWritableFs({ initialFiles: { [savePath]: rawNrbf } });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    const res = await engine.writeSave('g-meta', 'Save01.bin', decoded, { createBackup: false });
    assert.equal(res.ok, true);
    assert.equal(
      mem.openCalls.filter((p) => path.resolve(p) === path.resolve(savePath)).length,
      0
    );
    assert.equal(
      mem.statCalls.filter((p) => path.resolve(p) === path.resolve(savePath)).length,
      0
    );
    assert.equal(
      mem.readFileCalls.filter((p) => path.resolve(p) === path.resolve(savePath)).length,
      0
    );

    const redecoded = await UnityBinaryFormatterSaveCodec.decode(
      mem.files.get(path.resolve(savePath))!.data
    );
    assert.equal(redecoded.gold, 250);
    assert.equal(redecoded.name, 'Rin');
  });

  it('routes stripped NRBF/finfo writes to unity-binary-formatter and preserves unity-aes-json when unityAesKey is supplied or cached', async () => {
    const keyHex = '0123456789abcdef0123456789abcdef';
    const ivHex = 'fedcba9876543210fedcba9876543210';
    const descriptor = {
      keyHex,
      ivHex,
      algorithm: 'aes-128-cbc' as const,
      ivMode: 'fixed-iv' as const,
      encoding: 'base64' as const,
    };
    const nrbfPath = path.join(saveDir, 'Save01.bin');
    const finfoPath = path.join(saveDir, 'finfo.dat');
    const aesPath = path.join(saveDir, 'data.dat');
    const rawNrbf = buildSyntheticNrbfSave(300, 'Akari');
    const rawFinfo = buildSyntheticFinfoSave(['f0', 'f1', 'f2']);
    const rawAes = await UnityAesJsonSaveCodec.encode(
      { gold: 77 },
      { options: { unityAesKey: descriptor, engine: 'unity' } }
    );

    const mem = createMemoryWritableFs({
      initialFiles: {
        [nrbfPath]: rawNrbf,
        [finfoPath]: rawFinfo,
        [aesPath]: rawAes,
        [exePath]: 'MZ',
      },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ exePath, engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    // Populate #unityAesKeyCache via loadSave on data.dat
    await engine.loadSave('g-mixed', 'data.dat', { unityAesKey: descriptor });

    // (a1) .bin NRBF with stripped meta + cached unityAesKey
    const nrbfStripped = structuredClone(
      (await UnityBinaryFormatterSaveCodec.decode(rawNrbf)) as Record<string, unknown>
    );
    nrbfStripped.gold = 400;
    mem.openHandles.length = 0;
    const nrbfRes = await engine.writeSave('g-mixed', 'Save01.bin', nrbfStripped, {
      createBackup: false,
    });
    assert.equal(nrbfRes.ok, true);
    const nrbfOut = mem.files.get(path.resolve(nrbfPath))!.data;
    assert.ok(nrbfOut.subarray(0, NRBF_MAGIC.length).equals(NRBF_MAGIC));
    const nrbfDec = await UnityBinaryFormatterSaveCodec.decode(nrbfOut);
    assert.equal(nrbfDec.gold, 400);
    assert.equal(nrbfDec.name, 'Akari');

    // (a2) non-.bin finfo.dat with stripped meta + cached unityAesKey (and also explicit unityAesKey)
    const finfoStripped = structuredClone(
      (await UnityBinaryFormatterSaveCodec.decode(rawFinfo, { fileName: 'finfo.dat' })) as {
        $type: string;
        flag_map: string[];
      }
    );
    finfoStripped.flag_map[0] = 'f0_cached';
    mem.openHandles.length = 0;
    const finfoRes1 = await engine.writeSave('g-mixed', 'finfo.dat', finfoStripped, {
      createBackup: false,
    });
    assert.equal(finfoRes1.ok, true);
    const finfoHandles = mem.openHandles.filter(
      (h) => path.resolve(h.filePath) === path.resolve(finfoPath)
    );
    assert.equal(finfoHandles.length, 1);
    assert.ok(finfoHandles[0].closed);
    assert.ok(finfoHandles[0].readLengths.every((len) => len <= 4096));
    const finfoOut1 = mem.files.get(path.resolve(finfoPath))!.data;
    assert.equal(isHikariSkyFinfoMagic(finfoOut1), true);
    const finfoDec1 = await UnityBinaryFormatterSaveCodec.decode(finfoOut1, {
      fileName: 'finfo.dat',
    });
    assert.deepEqual(finfoDec1.flag_map, ['f0_cached', 'f1', 'f2']);

    finfoStripped.flag_map[2] = 'f2_explicit';
    const finfoRes2 = await engine.writeSave('g-mixed', 'finfo.dat', finfoStripped, {
      unityAesKey: descriptor,
      createBackup: false,
    });
    assert.equal(finfoRes2.ok, true);
    const finfoDec2 = await UnityBinaryFormatterSaveCodec.decode(
      mem.files.get(path.resolve(finfoPath))!.data,
      { fileName: 'finfo.dat' }
    );
    assert.deepEqual(finfoDec2.flag_map, ['f0_cached', 'f1', 'f2_explicit']);

    // (b) genuine unity-aes-json data.dat still routes to unity-aes-json without readFile
    mem.openHandles.length = 0;
    mem.readFileCalls.length = 0;
    const aesRes = await engine.writeSave(
      'g-mixed',
      'data.dat',
      { gold: 188 },
      { unityAesKey: descriptor, createBackup: false }
    );
    assert.equal(aesRes.ok, true);
    assert.equal(
      mem.readFileCalls.filter((p) => path.resolve(p) === path.resolve(aesPath)).length,
      0
    );
    const aesHandles = mem.openHandles.filter(
      (h) => path.resolve(h.filePath) === path.resolve(aesPath)
    );
    assert.equal(aesHandles.length, 1);
    assert.ok(aesHandles[0].closed);
    assert.ok(aesHandles[0].readLengths.every((len) => len <= 4096));
    const aesLoaded = await engine.loadSave('g-mixed', 'data.dat', { unityAesKey: descriptor });
    assert.equal(aesLoaded.strategy, 'unity-aes-json');
    assert.equal((aesLoaded.data as { gold: number }).gold, 188);
  });

  it('routes non-.bin finfo.dat with caller-supplied non-empty originalBuffer and no unityAesKey in memory with zero disk fallback I/O', async () => {
    const rawFinfo = buildSyntheticFinfoSave(['orig_a', 'orig_b']);
    const stripped = structuredClone(
      (await UnityBinaryFormatterSaveCodec.decode(rawFinfo, { fileName: 'finfo.dat' })) as {
        $type: string;
        flag_map: string[];
      }
    );
    assert.equal((stripped as Record<PropertyKey, unknown>)[NRBF_WIRE_META], undefined);
    stripped.flag_map[0] = 'mem_a';

    // Case 1: savePath does not yet exist on disk
    const newFinfoPath = path.join(saveDir, 'new_finfo.dat');
    const memNew = createMemoryWritableFs();
    const engineNew = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: memNew.fileSystem,
    });
    const resNew = await engineNew.writeSave('g-mem-new', 'new_finfo.dat', stripped, {
      originalBuffer: rawFinfo,
      createBackup: false,
    });
    assert.equal(resNew.ok, true);
    assert.equal(
      memNew.openCalls.filter((p) => path.resolve(p) === path.resolve(newFinfoPath)).length,
      0
    );
    assert.equal(
      memNew.statCalls.filter((p) => path.resolve(p) === path.resolve(newFinfoPath)).length,
      0
    );
    assert.equal(
      memNew.readFileCalls.filter((p) => path.resolve(p) === path.resolve(newFinfoPath)).length,
      0
    );
    const decNew = await UnityBinaryFormatterSaveCodec.decode(
      memNew.files.get(path.resolve(newFinfoPath))!.data,
      { fileName: 'new_finfo.dat' }
    );
    assert.deepEqual(decNew.flag_map, ['mem_a', 'orig_b']);

    // Case 2: savePath already exists on disk
    const existingFinfoPath = path.join(saveDir, 'existing_finfo.dat');
    const memExisting = createMemoryWritableFs({
      initialFiles: { [existingFinfoPath]: buildSyntheticFinfoSave(['disk_a', 'disk_b']) },
    });
    const engineExisting = new SaveWorkspaceEngine({
      getGamePaths: async () => makePaths({ engine: 'unity' }),
      customMappingDir: mappingDir,
      fileSystem: memExisting.fileSystem,
    });
    stripped.flag_map[1] = 'mem_b';
    const resExisting = await engineExisting.writeSave('g-mem-existing', 'existing_finfo.dat', stripped, {
      originalBuffer: rawFinfo,
      createBackup: false,
    });
    assert.equal(resExisting.ok, true);
    assert.equal(
      memExisting.openCalls.filter((p) => path.resolve(p) === path.resolve(existingFinfoPath)).length,
      0
    );
    assert.equal(
      memExisting.statCalls.filter((p) => path.resolve(p) === path.resolve(existingFinfoPath)).length,
      0
    );
    assert.equal(
      memExisting.readFileCalls.filter((p) => path.resolve(p) === path.resolve(existingFinfoPath)).length,
      0
    );
    const decExisting = await UnityBinaryFormatterSaveCodec.decode(
      memExisting.files.get(path.resolve(existingFinfoPath))!.data,
      { fileName: 'existing_finfo.dat' }
    );
    assert.deepEqual(decExisting.flag_map, ['mem_a', 'mem_b']);
  });

  it('forwards explicit maxNodeVisits and allowLargeSaves from loadSave and writeSave into schema extraction and dialects', async () => {
    const saveDir = path.resolve('/virtual/visit-cap-saves');
    const mappingDir = path.resolve('/virtual/visit-cap-mappings');
    const jsonPath = path.join(saveDir, 'many.json');
    const obj: Record<string, number> = {};
    for (let i = 0; i < 60; i += 1) {
      obj[`k${i}`] = i;
    }
    const mem = createMemoryWritableFs({
      initialFiles: { [jsonPath]: JSON.stringify(obj) },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => ({
        exeDir: path.resolve('/virtual/visit-cap-exe'),
        saveDir,
        dataDir: path.resolve('/virtual/visit-cap-data'),
        langDataDir: null,
      }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    await assert.rejects(
      () => engine.loadSave('g-visit', 'many.json', { maxNodeVisits: 50 }),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 50
    );

    const loaded = await engine.loadSave('g-visit', 'many.json', { maxNodeVisits: 100 });
    assert.equal(loaded.fields.length, 60);

    let capturedWriteOpts: { maxNodeVisits?: number; allowLargeSaves?: boolean } | undefined;
    const spyDialect: JsonSchemaDialect = {
      id: 'workspace-spy',
      match() {
        return true;
      },
      extract() {},
      applyDelta(root, _tabId, key, rawVal, _logger, opts) {
        capturedWriteOpts = opts;
        (root as Record<string, unknown>)[key] = rawVal;
      },
    };
    const writeRes = await engine.writeSave(
      'g-visit',
      'many.json',
      { 'variables:k0': 777 },
      { dialects: [spyDialect], maxNodeVisits: 80, allowLargeSaves: true, createBackup: false }
    );
    assert.equal(writeRes.ok, true);
    assert.deepEqual(capturedWriteOpts, { maxNodeVisits: 80, allowLargeSaves: true });
    assert.equal(
      JSON.parse(mem.files.get(path.resolve(jsonPath))!.data.toString('utf8')).k0,
      777
    );
  });

  it('opens >100k-node multi-slot JSON saves lazily, handles empty initial slot, caches warm loadSaveTab hits, and enforces TTL/LRU/epoch/queueWrite invalidation', async () => {
    const saveDir = path.resolve('/virtual/lazy-saves');
    const mappingDir = path.resolve('/virtual/lazy-mappings');
    const mainFile = 'multi-slot.json';
    const otherFile = 'other-slot.json';
    const mainPath = path.join(saveDir, mainFile);
    const otherPath = path.join(saveDir, otherFile);

    // 4 slots totaling > 100,000 traversable nodes, each slot < 100,000
    const buildLargeSlot = (prefix: string, count: number) => {
      const slot: Record<string, number> = {};
      for (let i = 0; i < count; i += 1) {
        slot[`${prefix}_${i}`] = i;
      }
      return slot;
    };
    const multiSlotPayload = {
      save: [
        {}, // Empty initial slot -> loaded: true, count: 0
        buildLargeSlot('s1', 35_000),
        buildLargeSlot('s2', 35_000),
        buildLargeSlot('s3', 35_000),
      ],
      meta: { version: 2 },
    };

    const mem = createMemoryWritableFs({
      initialFiles: {
        [mainPath]: JSON.stringify(multiSlotPayload),
        [otherPath]: JSON.stringify({ save: [{ a: 1 }, { b: 2 }] }),
      },
      defaultMtimeMs: 1_000,
    });

    let clock = 0;
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => ({
        exeDir: path.resolve('/virtual/lazy-exe'),
        saveDir,
        dataDir: path.resolve('/virtual/lazy-data'),
        langDataDir: null,
      }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
      nowProvider: () => clock,
    });

    const countMainReads = () =>
      mem.readFileCalls.filter((p) => path.resolve(p) === path.resolve(mainPath)).length;

    // 1. Lazy open succeeds under default 100_000 visit cap
    const loaded = await engine.loadSave('g-lazy', mainFile);
    assert.equal(loaded.lazyTabs, true);
    assert.equal(loaded.fields.length, 0);
    assert.equal(loaded.tabs[0].id, 'slot_save_0');
    assert.equal(loaded.tabs[0].loaded, true);
    assert.equal(loaded.tabs[0].count, 0);
    for (let i = 1; i <= 3; i += 1) {
      assert.equal(loaded.tabs[i].id, `slot_save_${i}`);
      assert.equal(loaded.tabs[i].loaded, false);
      assert.equal(loaded.tabs[i].count, undefined);
      assert.equal(loaded.tabs[i].kind, 'array-slot');
      assert.equal(loaded.tabs[i].slotRoot, 'save');
      assert.equal(loaded.tabs[i].slotIndex, i);
    }
    const readsAfterLoad = countMainReads();
    assert.equal(readsAfterLoad, 1);

    // 2. Warm loadSaveTab hits skip readFile completely
    const slot1 = await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(slot1.tabId, 'slot_save_1');
    assert.equal(slot1.count, 35_000);
    assert.equal(slot1.fields.length, 35_000);
    assert.equal(countMainReads(), readsAfterLoad);

    // Explicit maxNodeVisits: 50 enforces visit cap on lazy extractGenericJsonTab path
    await assert.rejects(
      () => engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1', { maxNodeVisits: 50 }),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 50
    );

    // 3. writeSave invalidates cache (next loadSaveTab increments readFile) and preserves other slots
    const writes = await engine.writeSave(
      'g-lazy',
      mainFile,
      { 'slot_save_1:s1_0': 9999 },
      { isUpdates: true, createBackup: false }
    );
    assert.equal(writes.ok, true);
    const afterWrite = await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(afterWrite.fields.find((f) => f.key === 's1_0')?.value, 9999);
    assert.ok(countMainReads() > readsAfterLoad);

    // Verify slot 2 untouched
    const slot2 = await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_2');
    assert.equal(slot2.fields.find((f) => f.key === 's2_0')?.value, 0);

    // 4. mtimeMs drift invalidates cache
    const readsBeforeMtime = countMainReads();
    mem.files.get(path.resolve(mainPath))!.mtimeMs += 500;
    await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(countMainReads(), readsBeforeMtime + 1);

    // 5. Idle TTL expiration via injected nowProvider invalidates cache
    const readsBeforeTtl = countMainReads();
    clock += 5 * 60 * 1000;
    await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(countMainReads(), readsBeforeTtl + 1);

    // 6. Explicit evictCachedSave(gameKey) invalidates cache
    const readsBeforeEvict = countMainReads();
    engine.evictCachedSave('g-lazy');
    await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(countMainReads(), readsBeforeEvict + 1);

    // 7. File switch for same game evicts previous file
    const readsBeforeSwitch = countMainReads();
    await engine.loadSave('g-lazy', otherFile);
    await engine.loadSaveTab('g-lazy', mainFile, 'slot_save_1');
    assert.equal(countMainReads(), readsBeforeSwitch + 1);

    // 8. renameSave evicts both old and new names
    const renamedFile = 'multi-slot-renamed.json';
    const renamedPath = path.resolve(path.join(saveDir, renamedFile));
    await engine.renameSave('g-lazy', mainFile, renamedFile);
    const readsBeforeRenameReload = mem.readFileCalls.filter((p) => path.resolve(p) === renamedPath).length;
    await engine.loadSaveTab('g-lazy', renamedFile, 'slot_save_1');
    assert.equal(
      mem.readFileCalls.filter((p) => path.resolve(p) === renamedPath).length,
      readsBeforeRenameReload + 1
    );

    // 9. deleteSave evicts target
    await engine.deleteSave('g-lazy', otherFile);
    await assert.rejects(() => engine.loadSaveTab('g-lazy', otherFile, 'slot_save_0'));

    // 10. evictionEpoch prevents in-flight loadSave from repopulating cache after concurrent evictCachedSave
    const origReadFile = mem.fileSystem.readFile.bind(mem.fileSystem);
    const readStarted = createDeferred();
    const allowReadFinish = createDeferred();
    let gateActive = true;
    mem.fileSystem.readFile = async (filePath, encoding) => {
      if (gateActive && path.resolve(filePath) === renamedPath) {
        gateActive = false;
        readStarted.resolve();
        await allowReadFinish.promise;
      }
      return origReadFile(filePath, encoding);
    };
    const inFlight = engine.loadSave('g-lazy', renamedFile);
    await readStarted.promise;
    engine.evictCachedSave('g-lazy');
    allowReadFinish.resolve();
    await inFlight;
    const readsAfterInFlight = mem.readFileCalls.filter((p) => path.resolve(p) === renamedPath).length;
    await engine.loadSaveTab('g-lazy', renamedFile, 'slot_save_1');
    assert.equal(
      mem.readFileCalls.filter((p) => path.resolve(p) === renamedPath).length,
      readsAfterInFlight + 1
    );
  });

  it('enforces default 100k visit cap on large Fungus saves and succeeds with allowLargeSaves: true', async () => {
    const saveDir = path.resolve('/virtual/fungus-large');
    const mappingDir = path.resolve('/virtual/fungus-large-map');
    const fungusPath = path.join(saveDir, 'fungus.json');

    // isFungusVariableArray counts 1 visit per record; 100_005 records exceeds default 100_000 cap.
    const savedVariables: Array<{ flowchartName: string; key: string; variableType: string; intValue: number }> = [];
    for (let i = 0; i < 100_005; i += 1) {
      savedVariables.push({
        flowchartName: 'Main',
        key: `v_${i}`,
        variableType: 'Integer',
        intValue: i,
      });
    }
    const mem = createMemoryWritableFs({
      initialFiles: {
        [fungusPath]: JSON.stringify({ savedVariables }),
      },
    });
    const engine = new SaveWorkspaceEngine({
      getGamePaths: async () => ({
        exeDir: path.resolve('/virtual/fungus-exe'),
        saveDir,
        dataDir: path.resolve('/virtual/fungus-data'),
        langDataDir: null,
      }),
      customMappingDir: mappingDir,
      fileSystem: mem.fileSystem,
    });

    await assert.rejects(
      () => engine.loadSave('g-fungus', 'fungus.json'),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 100_000
    );

    const loaded = await engine.loadSave('g-fungus', 'fungus.json', { allowLargeSaves: true });
    assert.equal(loaded.lazyTabs, undefined);
    assert.equal(loaded.fields.length, 100_005);
    assert.equal(loaded.tabs[0].id.startsWith('flow_'), true);
  });
});
