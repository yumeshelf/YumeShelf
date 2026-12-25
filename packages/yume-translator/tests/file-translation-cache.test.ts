import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import {
  DEFAULT_MAX_CACHE_ENTRIES_PER_LANG,
  FileTranslationCache,
  createNodeTranslationCacheFs,
  type ITranslationCacheFileSystem,
  type ITranslationCacheWriteHandle,
  type TranslationCacheWithStatsPort,
} from '@yumeshelf/translator/file-cache';

const require = createRequire(import.meta.url);
const cjs = require('@yumeshelf/translator/file-cache') as {
  DEFAULT_MAX_CACHE_ENTRIES_PER_LANG: number;
  FileTranslationCache: typeof FileTranslationCache;
  createNodeTranslationCacheFs: typeof createNodeTranslationCacheFs;
};

function makeErrno(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? `${code}: error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

interface MockHandleRecord {
  path: string;
  closed: boolean;
  synced: boolean;
  written: string;
}

function createMockCacheFs(initialFiles: Record<string, string> = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const openHandles: MockHandleRecord[] = [];
  const openWriteCalls: string[] = [];
  const unlinkCalls: string[] = [];

  for (const [k, v] of Object.entries(initialFiles)) {
    const norm = path.resolve(k);
    files.set(norm, v);
    dirs.add(path.dirname(norm));
  }

  let openWriteOverride:
    | ((filePath: string, flags?: string) => Promise<ITranslationCacheWriteHandle>)
    | undefined;
  let readFileOverride: ((filePath: string, encoding: BufferEncoding) => Promise<string>) | undefined;
  let renameOverride: ((src: string, dest: string) => Promise<void>) | undefined;

  const defaultReadFile = async (filePath: string): Promise<string> => {
    const norm = path.resolve(filePath);
    if (!files.has(norm)) throw makeErrno('ENOENT', `ENOENT: ${norm}`);
    return files.get(norm)!;
  };

  const defaultOpenWrite = async (
    filePath: string,
    flags = 'w'
  ): Promise<ITranslationCacheWriteHandle> => {
    const norm = path.resolve(filePath);
    if (flags === 'r+' && !files.has(norm)) throw makeErrno('ENOENT');
    const rec: MockHandleRecord = { path: norm, closed: false, synced: false, written: '' };
    openHandles.push(rec);
    return {
      async writeFile(data: string | Uint8Array): Promise<void> {
        rec.written = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
      },
      async sync(): Promise<void> {
        rec.synced = true;
      },
      async close(): Promise<void> {
        rec.closed = true;
        if (flags === 'w') {
          files.set(norm, rec.written);
        }
      },
    };
  };

  const defaultRename = async (src: string, dest: string): Promise<void> => {
    const ns = path.resolve(src);
    const nd = path.resolve(dest);
    if (!files.has(ns)) throw makeErrno('ENOENT');
    const content = files.get(ns)!;
    files.delete(ns);
    files.set(nd, content);
  };

  const fsAdapter: ITranslationCacheFileSystem = {
    async exists(targetPath: string): Promise<boolean> {
      const norm = path.resolve(targetPath);
      return files.has(norm) || dirs.has(norm);
    },
    async readFile(filePath: string, encoding: BufferEncoding): Promise<string> {
      if (readFileOverride) {
        return readFileOverride(filePath, encoding);
      }
      return defaultReadFile(filePath);
    },
    async openWrite(filePath: string, flags = 'w'): Promise<ITranslationCacheWriteHandle> {
      openWriteCalls.push(filePath);
      if (openWriteOverride) {
        return openWriteOverride(filePath, flags);
      }
      return defaultOpenWrite(filePath, flags);
    },
    async mkdir(dirPath: string): Promise<void> {
      dirs.add(path.resolve(dirPath));
    },
    async rename(src: string, dest: string): Promise<void> {
      if (renameOverride) {
        return renameOverride(src, dest);
      }
      return defaultRename(src, dest);
    },
    async unlink(filePath: string): Promise<void> {
      unlinkCalls.push(filePath);
      const norm = path.resolve(filePath);
      if (!files.has(norm)) throw makeErrno('ENOENT');
      files.delete(norm);
    },
    async stat(filePath: string): Promise<{ size: number }> {
      const norm = path.resolve(filePath);
      if (!files.has(norm)) throw makeErrno('ENOENT');
      return { size: Buffer.byteLength(files.get(norm)!, 'utf8') };
    },
    async readdir(dirPath: string): Promise<string[]> {
      const norm = path.resolve(dirPath);
      if (!dirs.has(norm)) throw makeErrno('ENOENT');
      return [...files.keys()]
        .filter((k) => path.dirname(k) === norm)
        .map((k) => path.basename(k));
    },
  };

  return {
    files,
    dirs,
    openHandles,
    openWriteCalls,
    unlinkCalls,
    fsAdapter,
    defaultReadFile,
    defaultOpenWrite,
    defaultRename,
    setOpenWriteOverride(fn?: typeof openWriteOverride) {
      openWriteOverride = fn;
    },
    setReadFileOverride(fn?: typeof readFileOverride) {
      readFileOverride = fn;
    },
    setRenameOverride(fn?: typeof renameOverride) {
      renameOverride = fn;
    },
  };
}

function createMockNodeFsPromises(initialFiles: Record<string, string> = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const renameCalls: Array<[string, string]> = [];
  let syncCalls = 0;

  for (const [k, v] of Object.entries(initialFiles)) {
    const norm = path.resolve(k);
    files.set(norm, v);
    dirs.add(path.dirname(norm));
  }

  const promises = {
    async mkdir(p: string) {
      dirs.add(path.resolve(p));
    },
    async access(p: string) {
      const norm = path.resolve(p);
      if (!files.has(norm) && !dirs.has(norm)) throw makeErrno('ENOENT');
    },
    async readFile(p: string) {
      const norm = path.resolve(p);
      if (!files.has(norm)) throw makeErrno('ENOENT', `ENOENT: ${norm}`);
      return files.get(norm)!;
    },
    async open(p: string, flags = 'w') {
      const norm = path.resolve(p);
      let written = '';
      if (flags === 'r+' && !files.has(norm)) throw makeErrno('ENOENT');
      return {
        async writeFile(data: string | Uint8Array) {
          written = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
        },
        async sync() {
          syncCalls += 1;
        },
        async close() {
          if (flags === 'w') {
            files.set(norm, written);
          }
        },
      };
    },
    async rename(src: string, dest: string) {
      renameCalls.push([src, dest]);
      const ns = path.resolve(src);
      const nd = path.resolve(dest);
      if (!files.has(ns)) throw makeErrno('ENOENT');
      const content = files.get(ns)!;
      files.delete(ns);
      files.set(nd, content);
    },
    async unlink(p: string) {
      const norm = path.resolve(p);
      if (!files.has(norm)) throw makeErrno('ENOENT');
      files.delete(norm);
    },
    async stat(p: string) {
      const norm = path.resolve(p);
      if (!files.has(norm)) throw makeErrno('ENOENT');
      return { isFile: () => true, size: Buffer.byteLength(files.get(norm)!, 'utf8') };
    },
    async readdir(p: string) {
      const norm = path.resolve(p);
      if (!dirs.has(norm)) throw makeErrno('ENOENT');
      return [...files.keys()]
        .filter((k) => path.dirname(k) === norm)
        .map((k) => path.basename(k));
    },
  } as unknown as typeof fs.promises;

  const fullFs = { promises } as unknown as typeof fs;
  return {
    files,
    dirs,
    promises,
    fullFs,
    renameCalls,
    getSyncCalls: () => syncCalls,
  };
}

describe('FileTranslationCache v2 (@yumeshelf/translator/file-cache)', () => {
  const fixedNow = () => 1700000000000;
  const translationsDir = path.resolve('/mock-translations');

  it('satisfies TranslationCacheWithStatsPort and exports ESM/CJS parity', () => {
    const mock = createMockCacheFs();
    const cache: TranslationCacheWithStatsPort = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });
    assert.equal(typeof cache.getMany, 'function');
    assert.equal(typeof cache.setMany, 'function');
    assert.equal(typeof cache.flush, 'function');
    assert.equal(typeof cache.flushAll, 'function');
    assert.equal(typeof cache.getStats, 'function');
    assert.equal(typeof cache.clearCache, 'function');

    assert.equal(cjs.DEFAULT_MAX_CACHE_ENTRIES_PER_LANG, DEFAULT_MAX_CACHE_ENTRIES_PER_LANG);
    assert.equal(typeof cjs.FileTranslationCache, 'function');
    assert.equal(typeof cjs.createNodeTranslationCacheFs, 'function');
  });

  it('creates parent directories recursively, batches multiple setMany into one atomic v2 write on flush, and accepts both node:fs and node:fs/promises', async () => {
    const mockA = createMockNodeFsPromises();
    const mockB = createMockNodeFsPromises();
    const cacheA = new FileTranslationCache({
      translationsDir: '/nested/a',
      fileSystem: createNodeTranslationCacheFs(mockA.promises),
      nowProvider: fixedNow,
    });
    const cacheB = new FileTranslationCache({
      translationsDir: '/nested/b',
      fileSystem: createNodeTranslationCacheFs(mockB.fullFs),
      nowProvider: fixedNow,
    });

    await cacheA.setMany('en', new Map([['HP', 'Health']]));
    await cacheA.setMany('en', new Map([['MP', 'Mana']]));
    assert.equal(mockA.getSyncCalls(), 0);

    assert.deepEqual(await cacheA.flush('en'), { ok: true });
    assert.equal(mockA.getSyncCalls(), 1);

    await cacheB.setMany('ja', new Map([['Gold', 'お金']]));
    assert.deepEqual(await cacheB.flush('ja'), { ok: true });

    assert.equal(mockA.dirs.has(path.resolve('/nested/a')), true);
    assert.equal(mockB.dirs.has(path.resolve('/nested/b')), true);

    const targetA = path.join('/nested/a', 'save_editor_translations_en.json');
    const parsedA = JSON.parse(mockA.files.get(path.resolve(targetA))!);
    assert.deepEqual(parsedA, {
      schemaVersion: 2,
      entries: {
        HP: { v: 'Health', t: 1700000000000 },
        MP: { v: 'Mana', t: 1700000000000 },
      },
    });
  });

  it('closes handle in inner finally and unlinks temp file in outer catch on sync/rename failure while keeping dirty flag', async () => {
    const mock = createMockCacheFs();
    let closeCount = 0;
    mock.setOpenWriteOverride(async () => ({
      async writeFile() {},
      async sync() {
        throw makeErrno('ENOSPC');
      },
      async close() {
        closeCount += 1;
      },
    }));

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });
    await cache.setMany('en', new Map([['a', 'b']]));
    const res = await cache.flush('en');
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /ENOSPC/);

    assert.equal(closeCount, 1);
    assert.equal(mock.unlinkCalls.length, 1);
    assert.equal([...mock.files.keys()].some((k) => k.includes('.tmp.')), false);

    // Clear failure; subsequent flush retries because dirtyLangs was not cleared on failure
    mock.setOpenWriteOverride(undefined);
    const retryRes = await cache.flush('en');
    assert.deepEqual(retryRes, { ok: true });
    assert.equal(
      mock.files.has(path.resolve(path.join(translationsDir, 'save_editor_translations_en.json'))),
      true
    );
  });

  it('returns empty on ENOENT silently, logs sanitized warning on EACCES, and quarantines SyntaxError/invalid root with monotonic sequence suffixes', async () => {
    const warnings: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const errors: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const corruptPath = path.join(translationsDir, 'save_editor_translations_corrupt.json');
    const arrayPath = path.join(translationsDir, 'save_editor_translations_arr.json');

    const mock = createMockCacheFs({
      [corruptPath]: '{ broken',
      [arrayPath]: '["not", "an", "object"]',
    });

    const renameCalls: Array<[string, string]> = [];
    mock.setRenameOverride(async (src, dest) => {
      renameCalls.push([src, dest]);
      return mock.defaultRename(src, dest);
    });

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      logger: {
        warn(message, context) {
          warnings.push({ message, context });
        },
        error(message, context) {
          errors.push({ message, context });
        },
      },
      sanitizeErrorMessage: (msg) => msg.replace(/C:\\Users\\alice/gi, '<USER_DIR>'),
      nowProvider: fixedNow,
    });

    assert.deepEqual(await cache.getAll('missing'), {});
    assert.equal(warnings.length, 0);

    let failLocked = true;
    mock.setReadFileOverride(async (p) => {
      if (failLocked && p.includes('save_editor_translations_locked.json')) {
        failLocked = false;
        throw makeErrno('EACCES', 'EACCES at C:\\Users\\alice\\locked.json');
      }
      return mock.defaultReadFile(p);
    });

    assert.deepEqual(await cache.getAll('locked'), {});
    assert.equal(warnings.length, 1);
    assert.equal(JSON.stringify(warnings[0]).includes('alice'), false);
    assert.equal(JSON.stringify(warnings[0]).includes('<USER_DIR>'), true);

    assert.deepEqual(await cache.getAll('corrupt'), {});
    assert.equal(mock.files.has(path.resolve(`${corruptPath}.corrupt.1700000000000.1`)), true);

    assert.deepEqual(await cache.getAll('arr'), {});
    assert.equal(mock.files.has(path.resolve(`${arrayPath}.corrupt.1700000000000.2`)), true);

    assert.deepEqual(renameCalls, [
      [corruptPath, `${corruptPath}.corrupt.1700000000000.1`],
      [arrayPath, `${arrayPath}.corrupt.1700000000000.2`],
    ]);
    assert.equal(errors.length, 0);
  });

  it('sanitizes all logger context path/error fields and flush() error strings across legacy migration, quarantine, readFile, and write failures', async () => {
    const userDir = path.resolve('/Users/alice');
    const aliceTranslationsDir = path.join(userDir, 'appData', 'translations');
    const sanitize = (msg: string) =>
      msg
        .replaceAll(userDir, '<USER_DIR>')
        .replace(/C:\\Users\\alice/gi, '<USER_DIR>')
        .replace(/\/Users\/alice/gi, '<USER_DIR>');

    const warnings: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const errors: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const logger = {
      warn(message: string, context?: Readonly<Record<string, unknown>>) {
        warnings.push({ message, context });
      },
      error(message: string, context?: Readonly<Record<string, unknown>>) {
        errors.push({ message, context });
      },
    };

    // (a) Legacy en migration rename failure
    const legacyEnPath = path.join(aliceTranslationsDir, 'save_editor_translations.json');
    const mockLegacy = createMockCacheFs({
      [legacyEnPath]: JSON.stringify({ HP: 'Health' }),
    });
    mockLegacy.setRenameOverride(async () => {
      throw makeErrno('EPERM', `EPERM renaming ${legacyEnPath}`);
    });
    const cacheLegacy = new FileTranslationCache({
      translationsDir: aliceTranslationsDir,
      fileSystem: mockLegacy.fsAdapter,
      logger,
      sanitizeErrorMessage: sanitize,
      nowProvider: fixedNow,
    });
    await cacheLegacy.getAll('en');
    const legacyWarn = warnings.find((w) => w.message.includes('migrate legacy'));
    assert.ok(legacyWarn);
    assert.match(String(legacyWarn.context?.legacyPath ?? ''), /<USER_DIR>/);
    assert.equal(String(legacyWarn.context?.legacyPath ?? '').includes('alice'), false);
    assert.match(String(legacyWarn.context?.error ?? ''), /<USER_DIR>/);
    assert.equal(String(legacyWarn.context?.error ?? '').includes('alice'), false);

    // (b) Malformed JSON quarantine (including rename failure)
    const corruptPath = path.join(aliceTranslationsDir, 'save_editor_translations_bad.json');
    const mockCorrupt = createMockCacheFs({
      [corruptPath]: '{ invalid',
    });
    mockCorrupt.setRenameOverride(async () => {
      throw makeErrno('EBUSY', `EBUSY quarantining ${corruptPath}`);
    });
    const cacheCorrupt = new FileTranslationCache({
      translationsDir: aliceTranslationsDir,
      fileSystem: mockCorrupt.fsAdapter,
      logger,
      sanitizeErrorMessage: sanitize,
      nowProvider: fixedNow,
    });
    await cacheCorrupt.getAll('bad');
    const quarantineWarn = warnings.find((w) => w.message.includes('Quarantining malformed'));
    assert.ok(quarantineWarn);
    assert.match(String(quarantineWarn.context?.path ?? ''), /<USER_DIR>/);
    assert.equal(String(quarantineWarn.context?.path ?? '').includes('alice'), false);
    assert.match(String(quarantineWarn.context?.corruptPath ?? ''), /<USER_DIR>/);
    assert.equal(String(quarantineWarn.context?.corruptPath ?? '').includes('alice'), false);

    const quarantineFailWarn = warnings.find((w) => w.message.includes('Failed to quarantine'));
    assert.ok(quarantineFailWarn);
    assert.match(String(quarantineFailWarn.context?.path ?? ''), /<USER_DIR>/);
    assert.equal(String(quarantineFailWarn.context?.path ?? '').includes('alice'), false);
    assert.match(String(quarantineFailWarn.context?.error ?? ''), /<USER_DIR>/);
    assert.equal(String(quarantineFailWarn.context?.error ?? '').includes('alice'), false);

    // (c) Failing readFile (EACCES) and failing flush write (ENOSPC)
    const mockIo = createMockCacheFs();
    mockIo.setReadFileOverride(async (p) => {
      if (p.includes('save_editor_translations_eacces.json')) {
        throw makeErrno('EACCES', `EACCES reading ${p}`);
      }
      throw makeErrno('ENOENT', `ENOENT: ${p}`);
    });
    mockIo.setOpenWriteOverride(async (p) => {
      throw makeErrno('ENOSPC', `ENOSPC writing ${p}`);
    });
    const cacheIo = new FileTranslationCache({
      translationsDir: aliceTranslationsDir,
      fileSystem: mockIo.fsAdapter,
      logger,
      sanitizeErrorMessage: sanitize,
      nowProvider: fixedNow,
    });

    await cacheIo.getAll('eacces');
    const readWarn = warnings.find((w) => w.message.includes('Failed to read translation file'));
    assert.ok(readWarn);
    assert.match(String(readWarn.context?.path ?? ''), /<USER_DIR>/);
    assert.equal(String(readWarn.context?.path ?? '').includes('alice'), false);
    assert.match(String(readWarn.context?.error ?? ''), /<USER_DIR>/);
    assert.equal(String(readWarn.context?.error ?? '').includes('alice'), false);

    await cacheIo.setMany('en', new Map([['Gold', 'Coins']]));
    const flushRes = await cacheIo.flush('en');
    assert.equal(flushRes.ok, false);
    assert.match(flushRes.error ?? '', /<USER_DIR>/);
    assert.equal((flushRes.error ?? '').includes('alice'), false);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0].context?.path ?? ''), /<USER_DIR>/);
    assert.equal(String(errors[0].context?.path ?? '').includes('alice'), false);
    assert.match(String(errors[0].context?.error ?? ''), /<USER_DIR>/);
    assert.equal(String(errors[0].context?.error ?? '').includes('alice'), false);
  });

  it('aggregates partial failures on no-arg flush() and retains only failed languages in dirtyLangs', async () => {
    const userDir = path.resolve('/Users/alice');
    const aliceTranslationsDir = path.join(userDir, 'cache');
    const sanitize = (msg: string) => msg.replaceAll(userDir, '<USER_DIR>');
    const mock = createMockCacheFs();

    let failJa = true;
    mock.setOpenWriteOverride(async (filePath, flags) => {
      if (failJa && filePath.includes('save_editor_translations_ja.json')) {
        throw makeErrno('ENOSPC', `ENOSPC writing ${filePath}`);
      }
      return mock.defaultOpenWrite(filePath, flags);
    });

    const cache = new FileTranslationCache({
      translationsDir: aliceTranslationsDir,
      fileSystem: mock.fsAdapter,
      sanitizeErrorMessage: sanitize,
      nowProvider: fixedNow,
    });

    await cache.setMany('en', new Map([['HP', 'Health']]));
    await cache.setMany('ja', new Map([['MP', '魔力']]));

    const firstFlush = await cache.flush();
    assert.equal(firstFlush.ok, false);
    assert.match(firstFlush.error ?? '', /ja:/);
    assert.match(firstFlush.error ?? '', /<USER_DIR>/);
    assert.equal((firstFlush.error ?? '').includes('alice'), false);

    const enCallsBefore = mock.openWriteCalls.filter((p) => p.includes('save_editor_translations_en.json')).length;
    const jaCallsBefore = mock.openWriteCalls.filter((p) => p.includes('save_editor_translations_ja.json')).length;
    assert.equal(enCallsBefore, 1);
    assert.equal(jaCallsBefore, 1);

    failJa = false;
    const secondFlush = await cache.flush();
    assert.deepEqual(secondFlush, { ok: true });

    const enCallsAfter = mock.openWriteCalls.filter((p) => p.includes('save_editor_translations_en.json')).length;
    const jaCallsAfter = mock.openWriteCalls.filter((p) => p.includes('save_editor_translations_ja.json')).length;
    assert.equal(enCallsAfter - enCallsBefore, 0);
    assert.equal(jaCallsAfter - jaCallsBefore, 1);

    const jaPath = path.resolve(path.join(aliceTranslationsDir, 'save_editor_translations_ja.json'));
    assert.equal(mock.files.has(jaPath), true);
  });

  it('migrates schemaVersion 1 and legacy save_editor_translations.json to schemaVersion 2 without data loss', async () => {
    const legacyEnPath = path.join(translationsDir, 'save_editor_translations.json');
    const v1JaPath = path.join(translationsDir, 'save_editor_translations_ja.json');
    const mock = createMockCacheFs({
      [legacyEnPath]: JSON.stringify({ HP: 'Health', Same: 'Same' }),
      [v1JaPath]: JSON.stringify({ schemaVersion: 1, translations: { Gold: 'ゴールド', Same: 'Same' } }),
    });

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });

    assert.deepEqual(await cache.getAll('en'), { HP: 'Health' });
    const migratedEnPath = path.resolve(path.join(translationsDir, 'save_editor_translations_en.json'));
    assert.equal(mock.files.has(path.resolve(legacyEnPath)), false);
    assert.deepEqual(JSON.parse(mock.files.get(migratedEnPath)!), {
      schemaVersion: 2,
      entries: { HP: { v: 'Health', t: 1700000000000 } },
    });

    assert.deepEqual(await cache.getAll('ja'), { Gold: 'ゴールド' });
    assert.deepEqual(JSON.parse(mock.files.get(path.resolve(v1JaPath))!), {
      schemaVersion: 2,
      entries: { Gold: { v: 'ゴールド', t: 1700000000000 } },
    });
  });

  it('treats schemaVersion > 2 as read-only (FUTURE_SCHEMA_VERSION) without mutating Map or disk', async () => {
    const futurePath = path.join(translationsDir, 'save_editor_translations_de.json');
    const rawFuture = JSON.stringify({ schemaVersion: 3, entries: { A: { v: 'B', t: 1 } } });
    const mock = createMockCacheFs({
      [futurePath]: rawFuture,
    });

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });

    await cache.setMany('de', new Map([['C', 'D']]));
    await cache.deleteMany('de', ['A']);
    assert.deepEqual(await cache.flush('de'), { ok: false, error: 'FUTURE_SCHEMA_VERSION' });
    assert.equal(mock.files.get(path.resolve(futurePath)), rawFuture);
  });

  it('filters __proto__ on getAll seeded from JSON.parse while preserving valid entries', async () => {
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const payload = '{"schemaVersion":2,"entries":{"__proto__":{"v":"evil","t":1},"HP":{"v":"HP","t":1}}}';
    assert.equal(Object.hasOwn(JSON.parse(payload).entries, '__proto__'), true);

    const mock = createMockCacheFs({
      [enPath]: payload,
    });

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });

    const result = await cache.getAll('en');
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(result.HP, 'HP');
  });

  it('enforces maxEntriesPerLang LRU eviction in O(1) using ascending t load order and getMany/setMany recency', async () => {
    let tick = 100;
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const mock = createMockCacheFs({
      [enPath]: JSON.stringify({
        schemaVersion: 2,
        entries: {
          k2: { v: 'v2', t: 20 },
          k1: { v: 'v1', t: 10 },
          k3: { v: 'v3', t: 30 },
        },
      }),
    });

    const cache = new FileTranslationCache({
      translationsDir,
      maxEntriesPerLang: 3,
      fileSystem: mock.fsAdapter,
      nowProvider: () => ++tick,
    });

    // Touch k1 via getMany so k2 becomes the oldest
    const hit = await cache.getMany('en', ['k1']);
    assert.equal(hit.get('k1'), 'v1');

    // Insert k4 -> should evict k2 (oldest), keeping k1, k3, k4
    await cache.setMany('en', new Map([['k4', 'v4']]));
    const all = await cache.getAll('en');
    assert.deepEqual(all, { k1: 'v1', k3: 'v3', k4: 'v4' });
  });

  it('clamps invalid maxEntriesPerLang values (0, -1, 0.5, NaN, Infinity) to DEFAULT_MAX_CACHE_ENTRIES_PER_LANG', async () => {
    const mock = createMockCacheFs();
    const overflowEntries = new Map<string, string>();
    for (let i = 0; i < DEFAULT_MAX_CACHE_ENTRIES_PER_LANG + 1; i += 1) {
      overflowEntries.set(`k${i}`, `v${i}`);
    }

    for (const invalidLimit of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const cache = new FileTranslationCache({
        translationsDir,
        maxEntriesPerLang: invalidLimit,
        fileSystem: mock.fsAdapter,
        nowProvider: fixedNow,
      });

      await cache.setMany('en', new Map([['keep1', 'v1'], ['keep2', 'v2']]));
      assert.deepEqual(await cache.getAll('en'), { keep1: 'v1', keep2: 'v2' });

      await cache.clearCache('en');
      await cache.setMany('en', overflowEntries);
      const stats = await cache.getStats('en');
      assert.equal(
        stats.totalEntries,
        DEFAULT_MAX_CACHE_ENTRIES_PER_LANG,
        `expected limit ${String(invalidLimit)} to fall back to ${DEFAULT_MAX_CACHE_ENTRIES_PER_LANG}`
      );
    }
  });

  it('supports cold-start getStats() and clearCache() discovery while ignoring .corrupt.* / .tmp.* and DANGEROUS_KEYS', async () => {
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const jaPath = path.join(translationsDir, 'save_editor_translations_ja.json');
    const corruptArtifact = path.join(translationsDir, 'save_editor_translations_en.json.corrupt.123');
    const tmpArtifact = path.join(translationsDir, 'save_editor_translations_en.json.tmp.123');
    const protoFile = path.join(translationsDir, 'save_editor_translations___proto__.json');

    const mock = createMockCacheFs({
      [enPath]: JSON.stringify({ schemaVersion: 2, entries: { HP: { v: 'Health', t: 1 } } }),
      [jaPath]: JSON.stringify({ schemaVersion: 2, entries: { MP: { v: '魔力', t: 2 }, GP: { v: '金', t: 3 } } }),
      [corruptArtifact]: 'bad',
      [tmpArtifact]: 'tmp',
      [protoFile]: JSON.stringify({ schemaVersion: 2, entries: { X: { v: 'Y', t: 1 } } }),
    });

    const freshCache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });

    const stats = await freshCache.getStats();
    assert.equal(stats.totalEntries, 3);
    assert.ok(stats.totalBytes > 0);
    assert.deepEqual(Object.keys(stats.languages).sort(), ['en', 'ja']);
    assert.equal(Object.hasOwn(stats.languages, '__proto__'), false);

    await freshCache.clearCache();
    assert.equal(mock.files.has(path.resolve(enPath)), false);
    assert.equal(mock.files.has(path.resolve(jaPath)), false);
    assert.equal(mock.files.has(path.resolve(corruptArtifact)), true);
    assert.equal(mock.files.has(path.resolve(tmpArtifact)), true);

    const afterStats = await freshCache.getStats();
    assert.deepEqual(afterStats, { totalEntries: 0, totalBytes: 0, languages: {} });
  });

  it('self-heals poisoned non-target-script identity entries on v2 load and skips them in setMany', async () => {
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const zhPath = path.join(translationsDir, 'save_editor_translations_zh.json');
    const mock = createMockCacheFs({
      [enPath]: JSON.stringify({
        schemaVersion: 2,
        entries: {
          HP: { v: 'HP', t: 1 },
          '鸡腿肉': { v: '鸡腿肉', t: 2 },
          'ローカル1': { v: 'ローカル1', t: 3 },
          '小块兽肉': { v: 'small pieces of animal meat', t: 4 },
        },
      }),
      [zhPath]: JSON.stringify({
        schemaVersion: 2,
        entries: {
          '鸡腿肉': { v: '鸡腿肉', t: 1 },
        },
      }),
    });

    const cache = new FileTranslationCache({
      translationsDir,
      fileSystem: mock.fsAdapter,
      nowProvider: fixedNow,
    });

    const enLoaded = await cache.getAll('en');
    assert.deepEqual(enLoaded, {
      HP: 'HP',
      '小块兽肉': 'small pieces of animal meat',
    });

    // Disk file should be persisted without the poisoned entries
    const persistedEn = JSON.parse(mock.files.get(path.resolve(enPath))!);
    assert.deepEqual(Object.keys(persistedEn.entries).sort(), ['HP', '小块兽肉']);

    // Target-script identity for zh is preserved
    assert.deepEqual(await cache.getAll('zh'), { '鸡腿肉': '鸡腿肉' });

    // setMany must also ignore poisoned non-target-script identity entries
    await cache.setMany(
      'en',
      new Map([
        ['大块兽肉', '大块兽肉'],
        ['Gold', 'Gold'],
        ['鸡腿肉', 'Chicken thigh'],
      ])
    );
    assert.deepEqual(await cache.getAll('en'), {
      HP: 'HP',
      '小块兽肉': 'small pieces of animal meat',
      Gold: 'Gold',
      '鸡腿肉': 'Chicken thigh',
    });
  });
});

describe('createNodeTranslationCacheFs', () => {
  it('forwards openWrite(filePath, flags).sync() directly to the underlying FileHandle.sync()', async () => {
    const mock = createMockNodeFsPromises();
    const adapter = createNodeTranslationCacheFs(mock.promises);
    const target = path.resolve('/adapter-test/file.tmp');

    const handle = await adapter.openWrite(target, 'w');
    await handle.writeFile('hello', 'utf-8');
    await handle.sync?.();
    await handle.close();

    assert.equal(mock.getSyncCalls(), 1);
    assert.equal(mock.files.get(target), 'hello');
  });

  it('preserves ENOENT error code verbatim on readFile, stat, readdir, and unlink while exists returns false', async () => {
    const mock = createMockNodeFsPromises();
    const adapter = createNodeTranslationCacheFs(mock.promises);
    const missing = path.resolve('/adapter-test/missing.json');

    assert.equal(await adapter.exists(missing), false);
    await assert.rejects(
      () => adapter.readFile(missing, 'utf-8'),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
    );
    await assert.rejects(
      () => adapter.stat(missing),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
    );
    await assert.rejects(
      () => adapter.readdir(path.resolve('/adapter-test/missing-dir')),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
    );
    await assert.rejects(
      () => adapter.unlink(missing),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
    );
  });

  it('delegates rename(src, dest) to custom renameFn and falls back to resolvedFs.rename when omitted', async () => {
    const src = path.resolve('/adapter-test/a.tmp');
    const dest = path.resolve('/adapter-test/a.json');
    const mock = createMockNodeFsPromises({ [src]: 'payload' });

    const customCalls: Array<[string, string]> = [];
    const customAdapter = createNodeTranslationCacheFs(mock.promises, async (s, d) => {
      customCalls.push([s, d]);
    });
    await customAdapter.rename(src, dest);
    assert.deepEqual(customCalls, [[src, dest]]);
    assert.equal(mock.renameCalls.length, 0);

    const defaultAdapter = createNodeTranslationCacheFs(mock.promises);
    await defaultAdapter.rename(src, dest);
    assert.deepEqual(mock.renameCalls, [[src, dest]]);
    assert.equal(mock.files.get(dest), 'payload');
  });

  it('unwraps both { promises: fsPromises } and bare fsPromises shapes cleanly', async () => {
    const filePath = path.resolve('/adapter-test/shape.json');
    const mock = createMockNodeFsPromises({ [filePath]: '{"ok":true}' });

    const fromFullFs = createNodeTranslationCacheFs(mock.fullFs);
    const fromPromises = createNodeTranslationCacheFs(mock.promises);

    assert.equal(await fromFullFs.exists(filePath), true);
    assert.equal(await fromPromises.exists(filePath), true);
    assert.equal(await fromFullFs.readFile(filePath, 'utf-8'), '{"ok":true}');
    assert.equal(await fromPromises.readFile(filePath, 'utf-8'), '{"ok":true}');
  });
});
